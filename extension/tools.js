// Browser tools executed by the extension on behalf of the helper MCP server.

import { actionTool, describeActionTool } from "./act.js";
import { asLocalPdf } from "./local-pdf.js";
import { isPdfBytes, viewerFile, viewerFileText } from "./viewer-files.js";
import { INSPECT_SECRET, narrow, scriptFacts, tableText } from "./script-facts.js";

// act.js knows this error by its first words, and the readers below by "doc_outline".
const pdfTabError = (tab) => new Error(`This tab is a PDF document. Use doc_outline, doc_search, or doc_read with tabId ${tab.id} instead.`);

/**
 * Converts a file:// URL to a local Windows file path.
 * E.g. "file:///C:/a%20b.pdf" -> "C:\a b.pdf"
 * E.g. "file://server/share/file.pdf" -> "\\server\share\file.pdf"
 */
export function fileUrlToWindowsPath(fileUrl) {
  if (typeof fileUrl !== "string" && !(fileUrl instanceof URL)) {
    throw new Error("Invalid file URL: expected a string or URL");
  }
  const parsed = fileUrl instanceof URL ? fileUrl : new URL(fileUrl);
  if (parsed.protocol !== "file:") {
    throw new Error(`Not a file URL: ${fileUrl}`);
  }

  const decodedPath = decodeURIComponent(parsed.pathname);

  // UNC path: file://server/share/path (parsed.host is "server")
  if (parsed.host) {
    const fullPath = `\\\\${parsed.host}${decodedPath}`;
    return fullPath.replace(/\//g, "\\");
  }

  // Windows drive letter: /C:/path -> C:\path
  let pathStr = decodedPath;
  if (/^\/[a-zA-Z]:/.test(pathStr)) {
    pathStr = pathStr.slice(1);
  }

  return pathStr.replace(/\//g, "\\");
}

/**
 * Encodes a Uint8Array into a Base64 string in chunks without blowing the call stack.
 */
export function uint8ArrayToBase64(bytes) {
  if (!bytes || bytes.length === 0) return "";
  // 48 KB chunk size is a multiple of 3 (avoids intermediate base64 padding)
  // and well below the V8 argument length limit for Function.prototype.apply (65536).
  const CHUNK_SIZE = 48 * 1024;
  const chunks = [];
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const end = Math.min(i + CHUNK_SIZE, bytes.length);
    const slice = bytes.subarray(i, end);
    chunks.push(btoa(String.fromCharCode.apply(null, slice)));
  }
  return chunks.join("");
}

// Action tools: run by act.js, and only in Dry run or Act mode (the Options setting), behind the safety gate in act-gate.js.
const ACTION_TOOLS = new Set(["navigate", "click", "type", "scroll"]);

/**
 * Resolves the target tab.
 * If tabId is omitted / null / undefined, returns the active tab of the last focused window.
 */
export async function resolveTargetTab(tabId) {
  if (tabId !== undefined && tabId !== null) {
    if (typeof tabId !== "number" || !Number.isInteger(tabId)) {
      throw new Error(`Invalid tabId: expected integer, got ${typeof tabId}`);
    }
    try {
      const tab = await chrome.tabs.get(tabId);
      if (!tab) {
        throw new Error(`Tab ${tabId} not found`);
      }
      return asLocalPdf(tab);
    } catch (err) {
      throw new Error(`Tab ${tabId} not found: ${err?.message || err}`);
    }
  }

  // tabId omitted -> the active tab of the last focused window
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tabs && tabs.length > 0 && tabs[0]?.id !== undefined) {
    return asLocalPdf(tabs[0]);
  }

  // Fallback to active tab in any window
  const fallbackTabs = await chrome.tabs.query({ active: true });
  if (fallbackTabs && fallbackTabs.length > 0 && fallbackTabs[0]?.id !== undefined) {
    return asLocalPdf(fallbackTabs[0]);
  }

  throw new Error("No active tab found in the last focused window");
}

/**
 * Checks if a tab's URL can be accessed by chrome.scripting.
 * Throws a clear, actionable error for restricted URLs (chrome://, Web Store, PDF viewer, etc.).
 */
function assertScriptableTab(tab) {
  if (!tab || typeof tab.id !== "number") {
    throw new Error("Target tab does not have a valid id.");
  }

  const url = tab.url || tab.pendingUrl || "";
  if (!url) {
    throw new Error(
      `Cannot access tab ${tab.id}: tab has no loaded URL or permission is denied.`
    );
  }

  const lowerUrl = url.toLowerCase();

  // Browser internal pages
  if (
    lowerUrl.startsWith("chrome://") ||
    lowerUrl.startsWith("edge://") ||
    lowerUrl.startsWith("chrome-untrusted://") ||
    lowerUrl.startsWith("devtools://") ||
    lowerUrl.startsWith("about:")
  ) {
    throw new Error(
      `Cannot access page at "${url}". Extensions cannot run scripts on browser internal pages (${lowerUrl.split("/")[0]}//).`
    );
  }

  // Extension internal pages
  if (lowerUrl.startsWith("chrome-extension://")) {
    throw new Error(
      `Cannot access extension page at "${url}". Extensions cannot inject scripts into chrome-extension:// pages.`
    );
  }

  // View-source pages
  if (lowerUrl.startsWith("view-source:")) {
    throw new Error(`Cannot access view-source page at "${url}".`);
  }

  // Chrome Web Store
  if (
    lowerUrl.includes("chromewebstore.google.com") ||
    lowerUrl.includes("chrome.google.com/webstore")
  ) {
    throw new Error(
      `Cannot access Chrome Web Store at "${url}". Chrome blocks extensions from scripting on the Web Store.`
    );
  }
}

/** An address that ends in .pdf shows a PDF, unless the tab holds an ordinary web page, such as GitHub's page around the file. */
async function showsPdfPath(tab) {
  let path = "";
  try { path = new URL(tab.url || tab.pendingUrl).pathname; } catch { /* no address yet */ }
  return looksLikePdfPath(path) && !(await inspectTabDocument(tab)).isOrdinaryHtml;
}

function looksLikePdfPath(pathname) {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {}
  return pathname.toLowerCase().endsWith(".pdf") || decoded.toLowerCase().endsWith(".pdf");
}

/**
 * Inspects a tab's main document for PDF viewer markers or a confirmed complete ordinary HTML page.
 */
async function inspectTabDocument(tab) {
  if (!tab || typeof tab.id !== "number") return { isPdf: false, isOrdinaryHtml: false, url: "" };
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const contentType = (document.contentType || "").toLowerCase();
        const hasEmbed = Boolean(document.querySelector("embed") || document.querySelector("object"));
        let hasPdfEmbed = Boolean(document.querySelector('embed[type="application/pdf"]'));
        if (!hasPdfEmbed && hasEmbed) {
          try { hasPdfEmbed = Boolean(document.querySelector('embed[type="application/pdf" i]')); } catch {}
        }
        const isPdf =
          contentType === "application/pdf" ||
          hasPdfEmbed ||
          Boolean(document.querySelector("pdf-viewer"));
        const href = window.location?.href || "";
        const docUrl = document.URL || href;
        const isOrdinaryHtml =
          !isPdf &&
          !hasEmbed &&
          contentType === "text/html" &&
          document.readyState === "complete" &&
          Boolean(href) &&
          href === docUrl;
        return { isPdf, isOrdinaryHtml, url: href };
      },
    });
    const result = results && results[0]?.result;
    return {
      isPdf: Boolean(result?.isPdf),
      isOrdinaryHtml: Boolean(result?.isOrdinaryHtml),
      url: typeof result?.url === "string" ? result.url : "",
    };
  } catch {
    return { isPdf: false, isOrdinaryHtml: false, url: "" };
  }
}

function isConfirmedHtmlDocument(tab, url, parsedUrl, docState) {
  if (!tab || !url || !parsedUrl || !docState) return false;
  if (tab.pendingUrl || tab.status !== "complete" || loadingTabs.has(tab.id)) return false;
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") return false;
  if (looksLikePdfPath(parsedUrl.pathname)) return false;
  return docState.isOrdinaryHtml === true && docState.url === url;
}

/**
 * Detects if a tab is a PDF document.
 * Checks URL pathname ending, Chrome PDF viewer extension, DOM inspection, and Content-Type header.
 */
export async function isPdfTab(tab) {
  if (!tab) return false;
  const url = tab.url || tab.pendingUrl || "";
  if (!url) return false;

  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    return false;
  }

  // 1. URL pathname ends with .pdf (ignoring query/hash)
  if (looksLikePdfPath(parsedUrl.pathname)) return showsPdfPath(tab);

  // 2. Chrome internal PDF viewer URL
  if (
    parsedUrl.protocol === "chrome-extension:" &&
    (parsedUrl.hostname === "mhjfbmdgcfjbbpaeojofohoefgiehjai" ||
      parsedUrl.pathname.toLowerCase().includes("pdf"))
  ) {
    return true;
  }

  // 3. Inspect live DOM; skip HTTP probe only for a confirmed complete ordinary HTML document.
  const docState = await inspectTabDocument(tab);
  if (docState.isPdf) {
    return true;
  }
  if (isConfirmedHtmlDocument(tab, url, parsedUrl, docState)) {
    return false;
  }

  // 4. For http/https, check Content-Type via HEAD request
  if (parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:") {
    try {
      const resp = await fetch(url, { method: "HEAD", credentials: "include" });
      const ct = resp.headers.get("content-type") || "";
      if (ct.toLowerCase().includes("application/pdf")) {
        return true;
      }
    } catch {
      // HEAD may fail; in fetchDocument, GET will be tried
    }
  }

  return false;
}

// Runs in each frame: does a video, canvas or large image/drawing cover at least 10% of the frame's viewport?
// That content (a lecture video, a chart, a slide) never shows up in the page text.
function showsVisualMediaInContent() {
  const vw = innerWidth, vh = innerHeight;
  return [...document.querySelectorAll("video, canvas, img, svg, embed, object")].some((el) => {
    const r = el.getBoundingClientRect();
    const w = Math.min(r.right, vw) - Math.max(r.left, 0);
    const h = Math.min(r.bottom, vh) - Math.max(r.top, 0);
    return w > 0 && h > 0 && w * h >= 0.1 * vw * vh;
  });
}

/** True when the tab's visible area shows a video, canvas or large image in any frame; false if it can't be scripted. */
export async function tabShowsVisualMedia(tab) {
  try {
    const frames = await executeScriptOnTab(tab, showsVisualMediaInContent, [], { allFrames: true, patient: false });
    return frames.some((f) => f.result === true);
  } catch {
    return false;
  }
}

const slowTabs = new Map(); // tab id -> { url, until, busy }: what inEveryFrame just found out, so that the next read doesn't wait again
/**
 * chrome.scripting.executeScript in every frame of a tab. Chrome waits until each frame has loaded, and an advert may never do so.
 * So after a second this takes what the frames hold by then, and later only the page itself, in case a frame is too busy to answer.
 * In those cases `func` can run twice in a frame. With `patient` false only the page itself has to be loaded.
 */
async function inEveryFrame(tab, injection, patient = true) {
  const run = (more, allFrames = true) => chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames }, ...injection, ...more });
  const within = (ms, work) => {
    let timer;
    return Promise.race([...work, new Promise((r) => { timer = setTimeout(r, ms); })]).finally(() => clearTimeout(timer));
  };
  const known = slowTabs.get(tab.id), slow = known?.url === tab.url && known.until > Date.now() ? known : undefined;
  if (slow?.busy) return run({ injectImmediately: true }, false);
  const runs = [];
  if (!slow) {
    if (patient) {
      runs.push(run());
      const quick = await within(1000, runs);
      if (quick) return quick;
    }
    await within(5000, [...runs, chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => {} })]); // the page itself gets longer to load
    if (patient) slowTabs.set(tab.id, { url: tab.url, until: Date.now() + 20_000 });
  }
  runs.push(run({ injectImmediately: true }));
  const partly = await within(1500, runs);
  if (partly) return partly;
  slowTabs.set(tab.id, { url: tab.url, until: Date.now() + 20_000, busy: true });
  return Promise.race([...runs, run({ injectImmediately: true }, false)]);
}

/**
 * Injects and executes a function in the context of the given tab.
 */
export async function executeScriptOnTab(tab, func, args = [], { allFrames = false, patient = true, world = "ISOLATED" } = {}) {
  assertScriptableTab(tab);
  if (await showsPdfPath(tab)) throw pdfTabError(tab);
  try {
    const injection = { func, args, ...(world === "MAIN" && { world }) };
    const results = allFrames ? await inEveryFrame(tab, injection, patient) : await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames }, ...injection });
    if (!results || results.length === 0) {
      throw new Error("Script execution returned no results.");
    }
    return allFrames ? results : results[0].result;
  } catch (err) {
    const msg = err?.message || String(err);
    if (
      msg.includes("cannot be scripted") ||
      msg.includes("Cannot access") ||
      msg.includes("extensions gallery") ||
      msg.includes("The extensions gallery cannot be scripted")
    ) {
      throw new Error(
        `Cannot access page on tab ${tab.id} (${tab.url}): ${msg}`
      );
    }
    throw err;
  }
}

/**
 * Tool: list_tabs
 * Returns: [{ id, title, url, active, windowId }]
 */
export async function listTabs(args = {}) {
  if (args && typeof args !== "object") {
    throw new Error("Invalid arguments: expected an object");
  }
  const tabs = (await chrome.tabs.query({})).map(asLocalPdf);
  const focused = (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id; // the helper resolves "the active tab" with this
  return tabs.map((t) => ({
    focused: t.id === focused,
    id: t.id,
    title: t.title ?? "",
    url: t.url ?? "",
    active: Boolean(t.active),
    windowId: t.windowId,
  }));
}

/**
 * Content script function for get_page_text, run in every frame.
 * Extracts the whole document: <article>/<main> first, then the rest of the body,
 * including collapsed content (hidden tabs, closed <details>), shadow roots (closed ones too) and same-origin iframes.
 * Pictures give their alt text and, when large, a number for get_page_images; SVG drawings their labels, videos their loaded captions,
 * wordless icons their names, and form fields their values (never those of secret fields).
 * Text that CSS writes before or after an element is included, and what the page tells search engines but doesn't show goes last.
 * Block elements become line breaks, table cells are joined with " | ", <pre> keeps its whitespace.
 * A frame whose parent can read it (same origin) returns { skip: true }: the parent already walked it.
 * Returns only the prefix needed for this page, plus the full length for frame offsets.
 */
function extractPageTextInContent(maxChars, search) {
  if (window !== top && (window.frameElement || innerWidth < 2 || innerHeight < 2)) return { skip: true }; // the second: a frame nobody sees
  if (
    document.contentType === "application/pdf" ||
    document.querySelector('embed[type="application/pdf"]') ||
    document.querySelector("pdf-viewer")
  ) {
    return { isPdf: true };
  }
  const searchOpts = search && typeof search === "object" ? search : null;
  if (searchOpts) {
    const contentType = String(document.contentType || "").toLowerCase();
    if (contentType && contentType !== "text/html" && contentType !== "application/xhtml+xml") {
      return { notHtml: true, contentType, url: window.location.href || "" };
    }
  }

  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "OBJECT", "EMBED"]);
  const BLOCK = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BR|CAPTION|DD|DETAILS|DIALOG|DIV|DL|DT|FIELDSET|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|IFRAME|LI|MAIN|NAV|OL|P|PRE|SECTION|SUMMARY|TABLE|TR|UL)$/;
  const HOST = /-|^(ARTICLE|ASIDE|BLOCKQUOTE|DIV|FOOTER|H[1-6]|HEADER|MAIN|NAV|P|SECTION|SPAN)$/; // the only tags that can hold a shadow root
  const BREAK = "\u0001"; // structural line break, merged with surrounding spaces at the end; real newlines in <pre> stay
  const out = [];
  let lead = null; // walked first, then skipped in the body pass
  // Math reads as TeX. Rendered glyphs flatten x² to "x2", and KaTeX, MathJax and Wikipedia repeat each formula in a
  // hidden MathML or TeX copy, so the plain walk gave garbled duplicates.
  const math = (tex, display) => out.push(display ? `${BREAK}$$${tex}$$${BREAK}` : `$${tex}$`);
  const mathml = (n) => { // MathML without a TeX annotation (MathJax 3 assistive MathML, native MathML)
    const k = [...n.children].map(mathml);
    switch (n.localName) {
      case "mi": case "mn": case "mo": case "ms": return n.textContent.trim();
      case "mtext": return `\\text{${n.textContent}}`;
      case "mfrac": return `\\frac{${k[0]}}{${k[1]}}`;
      case "msqrt": return `\\sqrt{${k.join(" ")}}`;
      case "mroot": return `\\sqrt[${k[1]}]{${k[0]}}`;
      case "msup": return `{${k[0]}}^{${k[1]}}`;
      case "msub": return `{${k[0]}}_{${k[1]}}`;
      case "msubsup": case "munderover": return `{${k[0]}}_{${k[1]}}^{${k[2]}}`;
      case "munder": return `\\underset{${k[1]}}{${k[0]}}`;
      case "mover": return `\\overset{${k[1]}}{${k[0]}}`;
      case "mtable": return `\\begin{matrix} ${k.join(" \\\\ ")} \\end{matrix}`;
      case "mtr": case "mlabeledtr": return k.join(" & ");
      case "annotation": case "annotation-xml": case "mphantom": return "";
      default: return k.filter(Boolean).join(" ");
    }
  };
  const texOf = (m) => (m.querySelector('annotation[encoding*="tex" i]')?.textContent || m.getAttribute("alttext") || mathml(m))
    .trim().replace(/^\{\\(?:display|text)style\s*([\s\S]*)\}$/, "$1").trim(); // Wikipedia wraps its TeX in {\displaystyle ...}
  const renderedCopy = (n) => n.nodeType === Node.ELEMENT_NODE && (/^MathJax-Element-\d+-Frame$/.test(n.id) || n.classList?.contains("MathJax_Preview") ||
    (n.classList?.contains("katex-html") && n.getAttribute("aria-hidden") === "true")); // MathJax 2 output (its TeX is in a script) and KaTeX glyphs
  // The rule of isSecretField in extractAccessibilityTreeInContent; keep them in step.
  const secret = (el) => el.type === "password" || (/password|one-time-code|cc-number|cc-csc|cc-exp/i.test(el.getAttribute("autocomplete") || "") && !(el.getAttribute("autocomplete") === "new-password" && /\b(search|address|city|zip)\b/i.test(el.placeholder))) ||
    /passw|pwd|cvv|cvc|card.?num|cc.?num|security.?code|one.?time.?code|social.?security|(^|[^a-z])(csc|ssn|otp|pin)([^a-z]|$)/i.test(
      [el.name, el.id, el.getAttribute("aria-label"), el.placeholder].filter(Boolean).join(" "));
  // What the user filled in or chose: it is on the screen but not in the document's text.
  const fieldText = (el, tag) => {
    const type = tag === "INPUT" ? el.type : "";
    if (/^(hidden|file|image)$/.test(type)) return "";
    if (/^(submit|button|reset)$/.test(type)) return el.value;
    if (type === "checkbox" || type === "radio") return el.checked ? "[x]" : "[ ]";
    const value = tag === "SELECT" ? [...el.selectedOptions].map(o => o.textContent.trim()).filter(Boolean).join(", ") : el.value;
    if (value.length > 500 && !el.checkVisibility()) return ""; // a site's own store: Baidu keeps 200,000 characters of CSS in one
    if (!value) return el.placeholder ? `[empty: ${el.placeholder}]` : "";
    return secret(el) || (getComputedStyle(el).webkitTextSecurity || "none") !== "none" ? "[value hidden]" : `[${tag === "SELECT" ? "selected" : "value"}: ${value}]`;
  };
  // Labels of a drawn chart or diagram. Icons are left out by size.
  const drawingText = (svg) => {
    const { width, height } = svg.getBoundingClientRect();
    if (width < 64 || height < 40) return "";
    const labels = [svg.getAttribute("aria-label"), ...[...svg.querySelectorAll("title, text, foreignObject > :not(style)")].map(n => n.innerText ?? n.textContent)];
    return [...new Set(labels.map(t => (t || "").replace(/\s+/g, " ").trim()).filter(Boolean))].join("; ");
  };
  const hasMath = Boolean(document.querySelector("math"));
  // A picture keeps its number for as long as the page is open. The numbers live in the extension's own world, where get_page_images finds them.
  const pictures = window === top ? (globalThis.__aispPictures ??= { list: [], of: new WeakMap() }) : null; // shortcut: pictures in frames of other sites get no number
  const numberOf = (el) => {
    if (!pictures.of.has(el)) pictures.of.set(el, pictures.list.push(new WeakRef(el)));
    return pictures.of.get(el);
  };
  const pictureText = (el, alt) => {
    const { width, height } = el.getBoundingClientRect();
    // A grey stand-in lies behind the real picture on some news sites; it is worth no number.
    const standIn = /placeholder[^/]*$/i.test(el.currentSrc || "") && !el.dataset.src && !el.dataset.srcset;
    const number = pictures && !standIn && width >= 100 && height >= 80 ? ` ${numberOf(el)}` : "";
    return number || alt ? ` [Image${number}${alt ? `: ${alt}` : ""}] ` : "";
  };
  const imageAlt = (img) => {
    const alt = (img.getAttribute("alt") || "").replace(/\s+/g, " ").trim(), { width } = img.getBoundingClientRect();
    if (!alt || (width > 0 && width < 32) || /^(image|photo|picture|logo|icon|img)$/i.test(alt)) return "";
    return img.closest("a, figure")?.textContent.includes(alt) ? "" : alt; // its link or caption says the same
  };
  // Words a style sheet writes on the page ("Sold out" on a badge). Icon fonts and bullets have no letters or digits.
  let cssChecks = 30_000; // about 4 ms per 1,000 on a real page
  const cssText = (el, side) => {
    if (el.nodeType !== Node.ELEMENT_NODE || cssChecks-- <= 0) return;
    const style = getComputedStyle(el, side), { content } = style;
    if (!content?.startsWith('"') || !/[\p{L}\p{N}]/u.test(content) || style.opacity === "0" || style.visibility === "hidden" || style.display === "none") return; // a tooltip waits unseen
    out.push(` ${[...content.replace(/ \/ .*$/, "").matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\(.)/g, "$1")).join("")} `);
  };
  // An old price is only told from the new one by the line through it. The style is checked first: a parent can hold the whole page.
  const crossedOut = (text) => {
    if (text.length > 40 || !/\d/.test(text.data)) return false;
    let line = false;
    for (let el = text.parentElement, i = 0; el && i < 3 && !line; el = el.parentElement, i++) line = getComputedStyle(el).textDecorationLine.includes("line-through");
    return line && /\p{Sc}|\b(USD|EUR|GBP|kr|zł)\b/u.test(text.parentElement.parentElement?.textContent.slice(0, 200) || "");
  };
  // Which tab, page or option is active, and how far a bar is: drawn by CSS, written only in the ARIA attributes.
  const stateText = (el, tag) => {
    const is = (name) => el.getAttribute?.(name);
    if (tag === "PROGRESS" || tag === "METER") return el.hasAttribute("value") ? `[${el.value} of ${el.max}]` : "";
    if (/^(progressbar|meter|slider)$/.test(is("role"))) return is("aria-valuetext") || is("aria-valuenow") ? `[${is("aria-valuetext") || is("aria-valuenow")}]` : "";
    if (/^(true|false|mixed)$/.test(is("aria-checked"))) return { true: "[x]", false: "[ ]", mixed: "[-]" }[is("aria-checked")];
    return is("aria-selected") === "true" || is("aria-pressed") === "true" || /^(true|page|step|date|time|location)$/.test(is("aria-current")) ? "[selected]" : "";
  };
  const hiddenParts = [];
  const shown = (selector) => [...document.querySelectorAll(selector)].find((el) => el.checkVisibility());
  const mainShown = shown("main, [role=main]");
  let inHidden = false;
  const walk = (node, pre) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const data = pre ? node.data : node.data.replace(/\s+/g, " ");
      out.push(crossedOut(node) ? ` ~~${data.trim()}~~ ` : data);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
    const tag = node.nodeName.toUpperCase();
    if (tag === "SCRIPT" && /^math\/tex/i.test(node.type)) { math(node.textContent.trim(), /mode\s*=\s*display/i.test(node.type)); return; }
    if (SKIP.has(tag) || (node === lead && out.length) || renderedCopy(node)) return;
    if (node.hasAttribute?.("inert") && node.getRootNode().host?.localName.startsWith("number-flow")) return; // a rolling digit (Yahoo Finance's prices) holds 0 to 9 and shows one
    const hides = !inHidden && node.nodeType === Node.ELEMENT_NODE && getComputedStyle(node).display === "none";
    if (hides && mainShown && (/^main$/i.test(node.getAttribute("role") || tag) || node.querySelector("main, [role=main]"))) return; // another view: ChatGPT keeps the chats opened before
    if (hides) {
      const start = out.length;
      inHidden = true;
      walkElement(node, tag, pre);
      inHidden = false;
      // A closed menu or answer stays in its place. A long one, such as Gmail's inbox behind an open mail, goes last.
      if (out.slice(start).join("").length > 2000) hiddenParts.push(...out.splice(start), BREAK);
      return;
    }
    walkElement(node, tag, pre);
  };
  const walkElement = (node, tag, pre) => {
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") { const field = fieldText(node, tag); if (field) out.push(` ${field} `); return; }
    if (tag === "SVG") { const labels = drawingText(node); if (labels) out.push(`${BREAK}[Drawing: ${labels}]${BREAK}`); return; }
    if (tag === "IMG") {
      if (!(hasMath && node.parentElement?.querySelector("math"))) out.push(pictureText(node, imageAlt(node))); // Wikipedia's picture of a formula already read as TeX
      return;
    }
    if (tag === "CANVAS") { if (pictures) out.push(pictureText(node, "")); return; }
    if (tag === "VIDEO" || tag === "AUDIO") { // captions the player has loaded, usually once they are turned on
      const cues = [...node.textTracks].flatMap(t => [...(t.cues || [])]).map(c => (c.text || "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim()).filter(Boolean);
      if (cues.length) out.push(`${BREAK}[Captions: ${[...new Set(cues)].join(" ")}]${BREAK}`);
      return;
    }
    const formula = tag === "MATH" ? node : tag === "MJX-CONTAINER" ? node.querySelector("math") : null;
    if (formula) { math(texOf(formula), formula.getAttribute("display") === "block"); return; }
    const block = BLOCK.test(tag);
    if (block) out.push(BREAK);
    // Stars drawn by CSS have no text; the value is only in the label or in the class ("star-rating Three", "stars-4-5").
    const label = node.getAttribute?.("aria-label") || node.getAttribute?.("title") || "";
    const cls = node.getAttribute?.("class") || "";
    if (tag !== "BUTTON" && /star(?!t)|rating/i.test(`${label} ${cls}`) && !/[\p{L}\p{N}]{3}|\d/u.test(node.textContent.replace(/star\w*/gi, ""))) {
      const stars = /\d/.test(label) ? label : /(^|\s)(one|two|three|four|five|[0-5])(\s|$)|(stars?|rating)[-_]?[0-5]([-_.]\d)?(\s|$)/i.test(cls) ? cls : "";
      if (stars) { out.push(` [${stars.trim().slice(0, 60)}] `); if (block) out.push(BREAK); return; }
    }
    if ((tag === "TD" || tag === "TH") && node.cellIndex > 0) out.push(" | ");
    pre = pre || tag === "PRE";
    // chrome.dom also opens closed shadow roots, which many web components use.
    const root = node.shadowRoot || (HOST.test(tag) && node.namespaceURI?.endsWith("xhtml") ? chrome.dom.openOrClosedShadowRoot(node) : null);
    let children = root ? root.childNodes : node.childNodes;
    if (tag === "SLOT") {
      const assigned = node.assignedNodes({ flatten: true });
      if (assigned.length) children = assigned;
    } else if (tag === "IFRAME") {
      let body = null;
      try { body = node.contentDocument?.body; } catch {} // cross-origin: read by its own injection
      children = body ? [body] : [];
    }
    if (/url\(/.test(node.style?.backgroundImage)) out.push(pictureText(node, ""));
    cssText(node, "::before");
    const before = out.length;
    for (const child of children) walk(child, pre);
    cssText(node, "::after");
    // An icon with no words of its own: the label says what it is.
    if (label && !node.getAttribute("href")?.startsWith("#") && /^(BUTTON|A)$|^(button|link|img|tab)$/.test(tag === "BUTTON" || tag === "A" ? tag : node.getAttribute?.("role")) && !out.slice(before).join("").trim()) out.push(` [${label.trim().slice(0, 80)}] `);
    const state = node.nodeType === Node.ELEMENT_NODE ? stateText(node, tag) : "";
    if (state) out.push(` ${state} `);
    if (block) out.push(BREAK);
  };

  // What the page tells search engines and link previews: often a product's code, stock or rating, or a place's opening hours.
  const unshownFacts = (shown) => {
    const plain = (v) => String(v).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    const description = document.querySelector('meta[name="description" i], meta[property="og:description"]')?.content;
    const data = document.querySelectorAll('script[type="application/ld+json" i]');
    if (!description && !data.length) return "";
    const all = shown.replace(/\s+/g, " "), lines = new Set();
    const add = (name, value) => {
      const v = plain(value).replace(/^https?:\/\/schema\.org\//, "");
      if (v && !/^(https?:)?\/\//.test(v) && !all.includes(v.slice(0, 80))) lines.add(`${name}: ${v.slice(0, 400)}`);
    };
    const leaves = (value, path, depth) => {
      if (value === null || typeof value === "boolean" || depth > 6 || lines.size >= 60) return;
      if (typeof value !== "object") return add(path, value);
      if (Array.isArray(value)) { for (const v of value.slice(0, 20)) leaves(v, path, depth + 1); return; }
      if (/^(BreadcrumbList|WebSite|ImageObject|SearchAction)$/.test(value["@type"])) return;
      for (const [k, v] of Object.entries(value)) if (k === "@graph" || !/^@|^(url|image|logo|sameAs|thumbnailUrl|potentialAction|breadcrumb|mainEntityOfPage|inLanguage)$/.test(k)) leaves(v, k === "@graph" ? path : `${path || value["@type"] || ""}.${k}`.replace(/^\./, ""), depth + 1);
    };
    if (description) add("description", description);
    for (const el of data) try { leaves(JSON.parse(el.textContent), "", 0); } catch {} // broken data is common
    return lines.size ? `\n[Not shown on the page, from its description and product data]\n${[...lines].join("\n").slice(0, 3000)}` : "";
  };

  const body = document.body;
  if (body) {
    lead = shown("article") || shown("main") || null;
    if (lead) walk(lead, false);
    walk(body, false);
    if (hiddenParts.length) out.push(BREAK, "[Hidden on the page now, such as a closed section or an earlier view]", BREAK, ...hiddenParts);
  }
  // The lookbehind keeps a long run of spaces without a break linear: only its first space starts a match.
  // Soft hyphens and zero-width spaces only mark where a line may break.
  let text = out.join("").replace(/[\u00AD\u200B\u2060\uFEFF]/g, "").replace(new RegExp(`(?<! ) *${BREAK}[ ${BREAK}]*`, "g"), "\n").trim();
  if (window === top) text += unshownFacts(text);
  if (searchOpts) {
    const query = typeof searchOpts.query === "string" ? searchOpts.query : "";
    const contextChars = Math.max(0, Math.min(400, Number(searchOpts.contextChars) || 0));
    const maxMatches = Math.max(1, Math.min(25, Number(searchOpts.maxMatches) || 10));
    const maxScannedChars = Math.max(0, Number.isFinite(searchOpts.maxScannedChars) ? searchOpts.maxScannedChars : text.length);
    const caseSensitive = Boolean(searchOpts.caseSensitive);
    const scanEnd = Math.min(text.length, maxScannedChars);
    const scanText = scanEnd < text.length ? text.slice(0, scanEnd) : text;
    const matches = [];
    let hasMoreMatches = false;

    if (query.length > 0 && scanEnd > 0) {
      let haystack = scanText;
      let needle = query;
      let caseFoldedExact = false;
      if (!caseSensitive) {
        const foldedText = scanText.toLowerCase();
        const foldedQuery = query.toLowerCase();
        if (foldedText.length === scanText.length) {
          haystack = foldedText;
          needle = foldedQuery;
          caseFoldedExact = true;
        }
      }
      if (caseSensitive || caseFoldedExact) {
        let fromIndex = 0;
        while (fromIndex <= haystack.length - needle.length) {
          const idx = haystack.indexOf(needle, fromIndex);
          if (idx === -1) break;
          if (matches.length >= maxMatches) {
            hasMoreMatches = true;
            break;
          }
          const matchEnd = idx + needle.length;
          const snippetStart = Math.max(0, idx - contextChars);
          const snippetEnd = Math.min(scanEnd, matchEnd + contextChars);
          matches.push({
            offset: idx,
            length: needle.length,
            snippetOffset: snippetStart,
            snippet: scanText.slice(snippetStart, snippetEnd),
          });
          fromIndex = matchEnd;
        }
      } else {
        // Rare Unicode case-folding length expansion (e.g. "İ" -> "i\u0307"):
        // compare code-point-by-code-point to preserve exact UTF-16 offsets in scanText.
        const targetLower = query.toLowerCase();
        const qLen = targetLower.length;
        for (let i = 0; i < scanText.length; ) {
          let ti = 0;
          let j = i;
          while (ti < qLen && j < scanText.length) {
            const cp = scanText.codePointAt(j);
            const ch = String.fromCodePoint(cp);
            const chLower = ch.toLowerCase();
            if (!targetLower.startsWith(chLower, ti)) break;
            ti += chLower.length;
            j += ch.length;
          }
          if (ti === qLen) {
            if (matches.length >= maxMatches) {
              hasMoreMatches = true;
              break;
            }
            const snippetStart = Math.max(0, i - contextChars);
            const snippetEnd = Math.min(scanEnd, j + contextChars);
            matches.push({
              offset: i,
              length: j - i,
              snippetOffset: snippetStart,
              snippet: scanText.slice(snippetStart, snippetEnd),
            });
            i = j > i ? j : i + 1;
          } else {
            i += scanText.codePointAt(i) > 0xffff ? 2 : 1;
          }
        }
      }
    }

    return {
      title: document.title || "",
      url: window.location.href || "",
      totalChars: text.length,
      scannedChars: scanEnd,
      scanTruncated: scanEnd < text.length,
      matches,
      hasMoreMatches,
    };
  }
  return { title: document.title || "", url: window.location.href || "", text: text.slice(0, maxChars), totalChars: text.length };
}

/**
 * Runs in the page's own world, where chart libraries leave the numbers they drew: on their global, on the chart's
 * elements, or in the props of the React component around it. Reads only; returns one line per series.
 * shortcut: Chart.js, ECharts and uPlot bundled without a global and without React aren't found; the screenshot covers those.
 */
function readChartsInPage() {
  const POINTS = 200, CHARTS = 30, DEPTH = 15;
  const charts = [], seen = new Set();
  const show = (v) => typeof v === "number" ? String(+v.toPrecision(8)) : v instanceof Date ? v.toISOString() : String(v ?? "").slice(0, 80);
  const flat = (o) => Object.entries(o).filter(([k, v]) => /^(string|number)$/.test(typeof v) && !/colou?r|fill|stroke|^_/i.test(k)).slice(0, 8).map(([k, v]) => `${k} ${show(v)}`).join(", ");
  const point = (p, label) => {
    const v = p?.value ?? p;
    const text = Array.isArray(v) ? v.map(show).join(", ") : v && typeof v === "object" && !(v instanceof Date) ? flat(v) : show(v);
    const name = label ?? p?.name;
    return name === undefined || name === "" ? text : `${show(name)}: ${text}`;
  };
  const line = (name, data, labels) => {
    const all = Array.from(data || []);
    const points = all.slice(0, POINTS).map((p, i) => point(p, labels?.[i])).filter(Boolean);
    return points.length ? `${name ? `${show(name)}: ` : ""}${points.join("; ")}${all.length > POINTS ? `; and ${all.length - POINTS} more points` : ""}` : "";
  };
  const chartjs = (d) => d.datasets.map((s) => line(s.label, s.data, d.labels));
  const echart = (o) => {
    const axis = [o.xAxis, o.yAxis].flat().find((a) => a?.data?.length);
    return [o.series].flat().filter(Boolean).map((s) => line(s.name, s.data, axis?.data?.map((l) => l?.value ?? l)));
  };
  const props = (p) => {
    if (p?.data?.datasets) return chartjs(p.data);
    if (p?.option?.series) return echart(p.option);
    if (Array.isArray(p?.data) && p.data.length && p.data.every((d) => d && typeof d === "object") && /\d/.test(flat(p.data[0]))) return [line("", p.data)];
  };
  const react = (el) => {
    let key;
    for (let i = 0; el && i < 5 && !(key = Object.keys(el).find((k) => k.startsWith("__reactFiber$"))); i++) el = el.parentElement;
    for (let f = key && el[key], i = 0; f && i < DEPTH; f = f.return, i++) {
      const found = props(f.memoizedProps);
      if (found) return found;
    }
  };
  const read = (el, root) => {
    if (el.nodeName === "CANVAS") {
      const chart = window.Chart?.getChart?.(el);
      if (chart) return chartjs(chart.data);
    }
    const ec = window.echarts?.getInstanceByDom?.(root);
    if (ec) return echart(ec.getOption());
    if (root.classList.contains("js-plotly-plot") && root.data) return root.data.map((t) => line(t.name, t.y ?? t.values ?? t.z, t.x ?? t.labels));
    const inner = [...root.querySelectorAll("*")].slice(0, 3000);
    const high = inner.find((n) => n.point?.series?.chart)?.point.series.chart;
    if (high) return high.series.map((s) => line(s.name, s.points.map((p) => p.y), s.points.map((p) => p.category ?? p.name ?? p.x)));
    if (root.classList.contains("apexcharts-canvas")) return [...root.querySelectorAll(".apexcharts-series")].map((g) => line(g.getAttribute("seriesName"), [...g.querySelectorAll("[val]")].map((n) => n.getAttribute("val"))));
    const found = react(el) || inner.slice(0, 5).map(react).find(Boolean);
    if (found) return found;
    const data = new Set(inner.map((n) => n.__data__?.datum ?? n.__data__?.data ?? n.__data__).filter((d) => d !== undefined && d !== null));
    return [line("", [...data].map((d) => typeof d === "object" ? flat(d) : show(d)).filter((d) => /\d/.test(d)))];
  };
  for (const el of document.querySelectorAll("canvas, svg")) {
    const { width, height } = el.getBoundingClientRect();
    if (width < 100 || height < 60 || charts.length >= CHARTS) continue;
    const root = el.closest("[_echarts_instance_], .highcharts-container, .apexcharts-canvas, .js-plotly-plot") || el;
    if (seen.has(root)) continue;
    seen.add(root);
    try {
      const lines = read(el, root).filter(Boolean);
      if (!lines.length) continue;
      let title = "";
      for (let a = root.parentElement, i = 0; a && !title && i < 5; a = a.parentElement, i++) title = a.querySelector("h1, h2, h3, h4, h5, h6, figcaption")?.textContent.replace(/\s+/g, " ").trim().slice(0, 100) || "";
      charts.push(`${title ? ` under "${title}"` : ""}]\n${lines.join("\n")}`);
    } catch {} // a page can put anything on its elements; its text is still read
  }
  return [...new Set(charts)].map((c, i) => `[Chart ${i + 1} data${c}`).join("\n");
}

/**
 * Runs in the page's own world. Charts and maps that a site paints as one picture, read from the site's own objects: stock charts
 * (TradingView, and ChartIQ as on Yahoo Finance), graphs (Desmos, GeoGebra), Windy's forecast, and the maps a page keeps in a global variable.
 * Reads only. shortcut: a map kept in a private variable isn't found; its picture is all there is, and the screenshot shows it.
 */
async function readPicturesInPage() {
  const BARS = 200, out = [];
  const num = (v) => typeof v === "number" && Number.isFinite(v) ? String(+v.toPrecision(8)) : "";
  const text = (v, n = 200) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const attempt = async (f) => { try { await f(); } catch {} }; // a site can change its objects at any time; the page's text is still read
  const bars = (name, rows, all) => {
    const shown = rows.slice(-BARS);
    if (shown.length) out.push(`[Chart data: ${name}, ${shown.length < all ? `the last ${shown.length} of ${all} bars` : `all ${all} bars`}; time UTC, open, high, low, close, volume]\n${shown.join("\n")}`);
  };
  const time = (ms) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");

  await attempt(() => {
    const api = window.TradingViewApi;
    for (let i = 0; i < Math.min(api?.chartsCount?.() ?? 0, 8); i++) {
      const chart = api.chart(i), data = chart._chartWidget.model().mainSeries().bars(), rows = [];
      data.each((_, v) => { rows.push([time(v[0] * 1000), ...[...v].slice(1, 6).map(num)].join(", ")); });
      bars(`${text(chart.symbol())}, interval ${text(chart.resolution())}`, rows, rows.length);
    }
  });
  const holders = new Set();
  for (const canvas of document.querySelectorAll("canvas")) {
    if (canvas.clientWidth < 100 || canvas.clientHeight < 60) continue;
    for (let el = canvas, i = 0; el && i < 6; el = el.parentElement, i++) if (el.stx?.chart?.dataSegment) { holders.add(el.stx); break; }
  }
  for (const stx of holders) await attempt(() => {
    const { interval, timeUnit, periodicity } = stx.layout || {}, rows = stx.chart.dataSegment.filter((b) => b?.DT);
    bars(`${text(stx.chart.symbol)}, interval ${[Number(interval) * (periodicity || 1) || text(interval), timeUnit].filter(Boolean).join(" ")}, the part on screen`, rows.map((b) => [time(+new Date(b.DT)), ...[b.Open, b.High, b.Low, b.Close, b.Volume].map(num)].join(", ")), rows.length);
  });

  const windy = window.W;
  if (windy?.interpolator && windy.map && windy.store) await attempt(async () => {
    const name = windy.store.get("overlay"), overlay = windy.overlays[name];
    if (!["wind", "gust", "temp", "pressure", "rain"].includes(name)) return; // the others keep their values in ways not checked
    const at = await Promise.race([windy.interpolator.getLatLonInterpolator(), new Promise((r) => setTimeout(r, 1500))]);
    const b = (windy.map.map || windy.map).getBounds(), [s, w, n, e] = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()], rows = [];
    for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) {
      const lat = n - ((n - s) * (y + 0.5)) / 5, lon = w + ((e - w) * (x + 0.5)) / 5, v = await at({ lat, lon });
      if (Array.isArray(v) || ArrayBuffer.isView(v)) rows.push(`${lat.toFixed(2)}, ${lon.toFixed(2)}: ${text(overlay.convertValue(name === "wind" ? Math.hypot(v[0], v[1]) : v[0]))}`);
    }
    if (rows.length) out.push(`[Map data: Windy, ${text(name)}, model ${text(windy.store.get("product"))}, forecast for ${time(windy.store.get("timestamp"))} UTC, at 25 evenly spaced points of the map on screen; latitude, longitude: value]\n${rows.join("\n")}`);
  });

  const seen = new Set();
  for (const key of Object.getOwnPropertyNames(window)) {
    if (out.length >= 12) break;
    const o = Object.getOwnPropertyDescriptor(window, key)?.value; // never runs a page's getter
    if (!o || typeof o !== "object" || o === window || o instanceof Node || seen.has(o)) continue;
    seen.add(o);
    await attempt(() => {
      if (typeof o.getExpressions === "function" && typeof o.getState === "function") {
        const rows = o.getExpressions().map((x) => x.type === "table" ? (x.columns || []).map((c) => `${text(c.latex)}: ${(c.values || []).slice(0, 200).map((v) => text(v, 40)).join(", ")}`).join("; ") : text(x.latex || x.text, 500) && `${text(x.latex || x.text, 500)}${x.hidden ? " (hidden)" : ""}`).filter(Boolean).slice(0, 300);
        const m = o.graphpaperBounds?.mathCoordinates;
        if (rows.length) out.push(`[Graph data: Desmos${m ? `, x from ${num(m.left)} to ${num(m.right)}, y from ${num(m.bottom)} to ${num(m.top)} on screen` : ""}]\n${rows.join("\n")}`);
      } else if (typeof o.getAllObjectNames === "function" && typeof o.getValueString === "function") {
        const rows = [...o.getAllObjectNames()].slice(0, 300).map((n) => `${text(o.getObjectType(n))} ${text(o.getValueString(n), 300) || text(n)}${o.getVisible(n) ? "" : " (hidden)"}`);
        if (rows.length) out.push(`[Graph data: GeoGebra]\n${rows.join("\n")}`);
      } else if (typeof o.getCenter === "function" && typeof o.getZoom === "function" && typeof o.getContainer === "function" && o.getContainer()?.checkVisibility?.()) {
        const c = o.getCenter(), rows = new Set();
        o.eachLayer?.((l) => { // Leaflet
          const at = l.getLatLng?.(), popup = l.getPopup?.()?.getContent?.(), tip = l.getTooltip?.()?.getContent?.();
          if (!at || rows.size >= 500) return;
          const plain = (h) => typeof h === "string" ? text(new DOMParser().parseFromString(h, "text/html").body.textContent, 300) : text(h?.textContent, 300);
          const words = [...new Set([l.options?.title, l.options?.alt, l.feature?.properties?.name, plain(tip), plain(popup)].map((t) => text(t, 300)).filter((t) => t && t !== "Marker"))].join("; ");
          rows.add(`${at.lat.toFixed(5)}, ${at.lng.toFixed(5)}${words ? `: ${words}` : ""}`);
        });
        if (typeof o.queryRenderedFeatures === "function") for (const f of o.queryRenderedFeatures()) { // Mapbox, MapLibre
          const name = text(f.properties?.name_en || f.properties?.name, 100);
          if (name && rows.size < 500) rows.add(name);
        }
        out.push(`[Map data: centre ${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}, zoom ${num(o.getZoom())}${rows.size ? "; the places and markers on it" : ""}]${rows.size ? `\n${[...rows].join("\n")}` : ""}`);
      }
    });
  }
  return out.join("\n");
}

/**
 * Runs in the page's own world. A long list draws only the rows on screen and keeps the rest in the page's code: in React
 * or Vue components, or on AG Grid's elements. Reads only. A column is given only when the rows on screen show its values,
 * because the data can hold fields the site never shows.
 * shortcut: a list whose rows sit in a private variable isn't found, and a column shown in another format (a date) is left out; both need scrolling.
 */
function readListsInPage() {
  const ROWS = 5000, LISTS = 10, CHARS = 300_000, end = performance.now() + 300;
  const lists = [], used = new Set();
  let size = 0;
  const plain = (v) => String(v).replace(/\s+/g, " ").trim();
  const leaves = (row) => {
    if (typeof row === "string" || typeof row === "number") return [["", row]];
    const found = [];
    const walk = (o, path, depth) => {
      for (const k of Object.keys(o).slice(0, 40)) {
        const v = o[k];
        if (typeof v === "string" || typeof v === "number") found.push([path + k, v]);
        else if (depth < 2 && v && typeof v === "object" && !(v instanceof Node)) walk(v, `${path}${k}.`, depth + 1);
      }
    };
    if (row && typeof row === "object" && !(row instanceof Node)) walk(row, "", 0);
    return found;
  };
  // As a value of its own (the 5 in "item-5" or "1.5" isn't the number 5), a number also as 4,182 or 12.50.
  const forms = (v) => typeof v === "number" ? [String(v), v.toLocaleString("en-US"), v.toFixed(2), v.toLocaleString("en-US", { minimumFractionDigits: 2 })] : [plain(v)];
  const shows = (text, v, as = forms(v)) => as.some((s) => {
    for (let i = s ? text.indexOf(s) : -1; i >= 0; i = text.indexOf(s, i + 1)) {
      if (!/[\p{L}\p{N}_@\/-]$|\p{N}[.,:]$/u.test(text.slice(Math.max(0, i - 2), i)) && !/^[\p{L}\p{N}_@\/-]|^[.,:]\p{N}/u.test(text.slice(i + s.length, i + s.length + 2))) return true;
    }
    return false;
  });
  // The list's own array has a run of rows on screen and more rows than that; gives back the columns those rows show.
  const columns = (rows, text) => {
    if (!Array.isArray(rows) || rows.length < 5) return;
    let first = -1, last = -1;
    for (let i = 0; i < Math.min(rows.length, ROWS); i++) {
      const on = leaves(rows[i]).some(([, v]) => plain(v).length > 2 && shows(text, v, [plain(v)])); // formatting numbers is slow, and this runs over every row
      if (on) { if (first < 0) first = i; last = i; } else if (last - first >= 2) break; else first = last = -1;
    }
    if (last - first < 2 || last - first + 1 >= rows.length) return;
    const count = new Map();
    for (const row of rows.slice(first, last + 1)) for (const [k, v] of leaves(row)) {
      const c = count.get(k) || [0, 0];
      count.set(k, [c[0] + (plain(v) === "" || shows(text, v) ? 1 : 0), c[1] + 1]);
    }
    // The rows at the edges can be drawn in part, so one in five may be missing.
    return [...count].filter(([, [on, all]]) => on >= all * 0.8).map(([k]) => k);
  };
  const SKIP = /^(return|child|sibling|alternate|stateNode|_owner|_debug.*)$/;
  const hunt = (start, text) => {
    const queue = [[start, 0]], seen = new Set();
    for (let n = 0; n < queue.length && n < 4000 && performance.now() < end; n++) {
      const [o, depth] = queue[n];
      if (!o || typeof o !== "object" || o instanceof Node || o === window || seen.has(o)) continue;
      seen.add(o);
      const cols = columns(o, text);
      if (cols?.length) return { rows: o, cols };
      if (depth > 6 || (Array.isArray(o) && o.length > 30)) continue;
      for (const k of Object.keys(o).slice(0, 100)) if (!SKIP.test(k)) try { if (typeof o[k] === "object") queue.push([o[k], depth + 1]); } catch {}
    }
  };
  const grid = (el, text) => {
    for (const n of el.querySelectorAll(".ag-cell, .ag-row")) for (const k of Object.getOwnPropertyNames(n)) {
      if (!k.startsWith("__AG_")) continue;
      for (const c of Object.values(n[k] || {})) {
        const model = c?.beans?.rowModel;
        const each = model?.forEachNodeAfterFilterAndSort ?? model?.forEachNode;
        if (!each) continue;
        const rows = [];
        each.call(model, (r) => r.data && rows.push(r.data));
        const cols = columns(rows, text);
        return cols?.length ? { rows, cols } : undefined;
      }
    }
  };
  const react = (el, text) => {
    const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
    for (let f = key && el[key], i = 0; f && i < 25; f = f.return, i++) {
      const found = hunt(f.memoizedProps, text) || hunt(f.memoizedState, text);
      if (found) return found;
    }
  };
  const vue = (el, text) => {
    while (el && !el._vnode) el = el.parentElement;
    const queue = [el?._vnode];
    for (let n = 0; n < queue.length && n < 5000; n++) {
      const v = queue[n], c = v?.component;
      const found = c && (hunt(c.props, text) || hunt(c.setupState, text) || hunt(c.data, text));
      if (found) return found;
      if (c) queue.push(c.subTree);
      if (Array.isArray(v?.children)) queue.push(...v.children);
    }
  };
  for (const el of document.querySelectorAll("div, ul, ol, table, tbody, section, main")) {
    if (lists.length >= LISTS || performance.now() > end) break;
    // Either a box that scrolls, or the tall empty holder that a list scrolling with the page needs.
    const box = el.clientHeight > 60 && el.scrollHeight > el.clientHeight * 1.5 && /auto|scroll/.test(getComputedStyle(el).overflowY);
    if (!(el.classList.contains("ag-root-wrapper") || box || parseFloat(el.style.height) > innerHeight * 2) || el.closest("[aria-hidden=true]")) continue;
    try {
      const text = plain(el.innerText).slice(0, 20_000);
      const found = text && (el.classList.contains("ag-root-wrapper") ? grid(el, text) : react(el, text) || vue(el, text));
      if (!found || used.has(found.rows)) continue;
      used.add(found.rows);
      let title = "";
      for (let a = el, i = 0; a && !title && i < 5; a = a.parentElement, i++) title = a.previousElementSibling?.matches("h1, h2, h3, h4, h5, h6") ? plain(a.previousElementSibling.textContent).slice(0, 100) : "";
      const lines = [found.cols.join(" | ")];
      let n = 0;
      for (const row of found.rows.slice(0, ROWS)) {
        const values = new Map(leaves(row));
        const line = found.cols.map((c) => plain(values.get(c) ?? "").slice(0, 300)).join(" | ");
        if ((size += line.length + 1) > CHARS) break;
        lines.push(line);
        n++;
      }
      lists.push(`${n < found.rows.length ? `first ${n}` : "all"} ${n < found.rows.length ? "of " : ""}${found.rows.length} rows${title ? ` under "${title}"` : ""}]\n${lines.filter(Boolean).join("\n")}`);
    } catch {} // a page can put anything on its elements; its text is still read
  }
  return lists.map((l, i) => `[List ${i + 1}, ${l}`).join("\n");
}

const PAGE_TEXT_CHUNK = 200_000; // per call, keeps one tool result a sane size for the model; the rest pages via offset
const PAGE_TEXT_MAX_CHARS = 3_000_000; // ceiling for internal helper page reads

function resolvePageTextLimit(maxChars) {
  if (maxChars === undefined || maxChars === null) return PAGE_TEXT_CHUNK;
  if (typeof maxChars !== "number" || !Number.isSafeInteger(maxChars) || maxChars < 0) {
    throw new Error("Invalid argument: maxChars must be a non-negative integer");
  }
  return Math.min(maxChars, PAGE_TEXT_MAX_CHARS);
}

/** Runs in the page. The whole text of code editors, which draw only the lines on screen. */
function readEditorsInPage() {
  const out = [], seen = new Set();
  let size = 0;
  const lines = (s) => s.split("\n").length;
  const flat = (s) => s.replace(/[\s\u200b]+/g, "");
  // Only an editor that shows some of its text, and not all of it, adds anything to the page's text.
  const add = (text, drawn) => {
    if (typeof text !== "string" || size > 400_000 || seen.has(text) || lines(text) <= drawn) return;
    seen.add(text);
    const cut = text.slice(0, 300_000);
    out.push(`[Editor ${out.length + 1}, all ${lines(text)} lines${cut.length < text.length ? `, cut after ${lines(cut)}` : ""}]\n${cut}`);
    size += cut.length;
  };
  const each = (selector, read) => { for (const el of [...document.querySelectorAll(selector)].slice(0, 200)) try { if (el.checkVisibility()) read(el); } catch {} };
  each(".cm-content", (el) => { // CodeMirror 6
    const view = el.cmView?.view ?? el.cmView?.rootView?.view ?? el.cmTile?.view ?? el.cmTile?.root?.view;
    add(view.state.doc.toString(), el.querySelectorAll(".cm-line").length);
  });
  each(".CodeMirror", (el) => add(el.CodeMirror.getValue(), el.querySelectorAll(".CodeMirror-line").length));
  each(".ace_editor", (el) => add(el.env.editor.getValue(), el.querySelectorAll(".ace_line").length));
  each(".monaco-editor", (el) => {
    const drawn = [...el.querySelectorAll(".view-line")], shown = drawn.map((l) => flat(l.textContent)).filter((l) => l.length > 3).slice(0, 5);
    const holds = (s) => typeof s === "string" && shown.length > 0 && shown.every((l) => flat(s).includes(l));
    const models = globalThis.monaco?.editor?.getModels?.() ?? [];
    let text = models.map((m) => m.getValue()).find(holds);
    // A page that keeps Monaco to itself may still hold the text in the React component around the editor.
    for (let node = el, up = 0; !text && node && up < 6; node = node.parentElement, up++) {
      const key = Object.keys(node).find((k) => k.startsWith("__reactFiber$"));
      for (let f = key && node[key], i = 0; f && i < 25 && !text; f = f.return, i++) text = Object.values(f.memoizedProps ?? {}).find(holds);
      if (key) break;
    }
    if (text) add(text, drawn.length);
    // The element behind the lines is as high as the whole text, plus up to a screenful.
    else if (shown.length && el.querySelector(".view-lines").offsetHeight > el.clientHeight * 2) out.push(`[Editor ${out.length + 1}: only the ${drawn.length} lines on screen could be read; the rest can be read after scrolling]`);
  });
  // GitHub's file page keeps the file in a hidden field for the cursor, or in the data it was built from.
  const file = document.querySelector("#read-only-cursor-text-area"), rows = document.querySelectorAll(".react-file-line").length;
  if (file) add(file.value, rows);
  else each(".react-code-lines", () => {
    const data = JSON.parse(document.querySelector('script[data-target="react-app.embeddedData"]').text), find = (o, d) => {
      if (!o || typeof o !== "object" || d > 6) return;
      if (Array.isArray(o.rawLines)) return o;
      for (const v of Object.values(o)) { const hit = find(v, d + 1); if (hit) return hit; }
    };
    const blob = find(data, 0);
    if (location.pathname.endsWith(encodeURI(data.payload?.path ?? blob?.path ?? "")) && flat(blob.rawLines.join("")).includes(flat(document.querySelector(".react-file-line").textContent))) add(blob.rawLines.join("\n"), rows);
  });
  return out.join("\n");
}

/**
 * Runs in the page. How many screens of its main scrolling part hold neither text nor pictures: sites such as ChatGPT and Drive
 * keep the place of what they haven't drawn yet. "" when at most one does, as on a page with an ordinary gap.
 */
function readGapsInPage() {
  if (window !== top) return "";
  // Both open a long chat with its last messages and leave no trace of the others.
  const chat = [...document.querySelectorAll("[data-chat-scrollport], .thread-scroll-container")].some((el) => /(^|\.)(gemini\.google|chatgpt)\.com$/.test(location.hostname) && el.clientHeight && el.scrollHeight > el.clientHeight * 3);
  if (chat && globalThis.aispWhole !== location.href) return "[This site loads a long chat in parts: its earliest messages may be missing here until someone scrolls up to them.]";
  // Drive adds 50 files at a time and never says that there are more.
  const files = location.hostname === "drive.google.com" && [...document.querySelectorAll("[aria-rowcount]")].find((el) => el.checkVisibility());
  if (files && Number(files.getAttribute("aria-rowcount")) % 50 === 0 && globalThis.aispWhole !== location.href) return `[Not loaded yet: Drive adds files as someone scrolls down, so this list of ${files.getAttribute("aria-rowcount")} may be incomplete.]`;
  // A table that draws only some of its rows says how many it has, as Spotify's playlists do.
  for (const el of document.querySelectorAll("[aria-rowcount]")) {
    const rows = Number(el.getAttribute("aria-rowcount")), drawn = el.querySelectorAll("tr, [role=row]").length;
    if (drawn > 1 && rows > drawn + 2 && el.checkVisibility()) return `[Not loaded yet: a table on this page has ${rows} rows, and the text here holds ${drawn} of them; the others load when someone scrolls to them.]`;
  }
  const root = document.scrollingElement;
  let box = root;
  for (const el of document.querySelectorAll("div, main, section, article, ul, ol")) {
    if (el.scrollHeight > Math.max(box.scrollHeight, innerHeight * 3) && el.clientHeight > innerHeight * 0.4 && el.clientWidth > innerWidth * 0.4 && /auto|scroll/.test(getComputedStyle(el).overflowY)) box = el;
  }
  const screen = box === root ? innerHeight : box.clientHeight, screens = Math.min(Math.floor(box.scrollHeight / screen), 2000);
  if (screens < 3) return "";
  const from = box === root ? -scrollY : box.getBoundingClientRect().top - box.scrollTop, filled = new Set();
  const fill = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width > 1 && r.height > 1) for (let i = Math.max(0, Math.floor((r.top - from) / screen)); i <= Math.min(screens, (r.bottom - from) / screen); i++) filled.add(i);
  };
  const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(), last; n; n = walk.nextNode()) if (n.parentElement !== last && n.data.trim()) fill(last = n.parentElement);
  // What this can't see into, such as a closed component, counts as filled.
  for (const el of box.querySelectorAll("*")) if (/^(IMG|CANVAS|VIDEO|IFRAME|OBJECT|EMBED|svg|INPUT|TEXTAREA)$/.test(el.tagName) || el.tagName.includes("-") || getComputedStyle(el).backgroundImage !== "none") fill(el);
  let blank = 0;
  for (let i = 0; i < screens; i++) if (!filled.has(i)) blank++;
  return blank > 1 ? `[Not loaded yet: ${blank} of this page's ${screens} screens are blank until someone scrolls to them, so the text here is incomplete.]` : "";
}

/**
 * Runs in the page. ChatGPT keeps only the messages near the screen in the page and the whole chat in its React components.
 * "" when the page itself holds all of it, or when ChatGPT has changed how it keeps a chat.
 */
function readChatInPage() {
  const turns = [...document.querySelectorAll("[data-virtualized-turn]")].filter((el) => (el.firstElementChild ?? el).checkVisibility() && el.textContent.trim());
  if (!turns.length) return "";
  let rows;
  let fiber = turns[0][Object.keys(turns[0]).find((k) => k.startsWith("__reactFiber$"))];
  for (let i = 0; fiber && i < 15 && !Array.isArray(rows); i++, fiber = fiber.return) rows = fiber.memoizedProps?.list?.rows;
  if (!Array.isArray(rows) || rows.length <= turns.length) return "";
  const lines = [];
  for (const item of rows.flatMap((r) => r?.turn?.items ?? [])) {
    const [who, text] = item?.type === "user-message" ? ["User", item.message] : item?.type === "assistant-message" ? ["ChatGPT", item.content] : [];
    if (typeof text === "string" && text.trim()) lines.push(`${who}: ${text.replace(/\ue200[^\ue201]*\ue201/g, "").trim()}`); // marks where a source link goes
  }
  return lines.length ? `[Chat, the ${lines.length} messages loaded so far, with those off the screen]\n${lines.join("\n\n")}` : "";
}

/**
 * Runs in the page. Loads what a site leaves out until someone scrolls: the earlier messages of a chat, or the rest of a list.
 * A chat then stays in the page, so the ordinary read finds it. A list drops the rows that leave the screen, so this keeps
 * the text of each step. The person sees the page move for a moment; it goes back to where it was, and stops when they use it.
 * Returns { text, done, why? }. shortcut: only the page's largest scrolling part, for at most 25 seconds.
 */
async function readWholeInPage(limitMs) {
  if (document.hidden) return { text: "", done: false, why: "the tab is in the background or another window covers it, so the site loads nothing more; it has to be visible on the screen" };
  const end = performance.now() + limitMs, CHARS = 600_000;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const scrolls = (el) => el.scrollHeight > el.clientHeight * 1.2 && /auto|scroll/.test(getComputedStyle(el).overflowY);
  const around = (el) => { while (el && !scrolls(el)) el = el.parentElement; return el; };
  const chat = [...document.querySelectorAll("[data-chat-scrollport], .thread-scroll-container")].find((el) => el.clientHeight && scrolls(el));
  const table = [...document.querySelectorAll("[aria-rowcount]")].find((el) => el.checkVisibility() && Number(el.getAttribute("aria-rowcount")) > el.querySelectorAll("tr, [role=row]").length);
  let box = chat || (table && around(table));
  if (!box) {
    box = document.scrollingElement;
    let most = innerHeight * 1.2;
    for (const el of document.querySelectorAll("*")) { // Drive scrolls inside an element of its own kind
      if (el.scrollHeight > Math.max(most, box.scrollHeight) && el.clientHeight > innerHeight * 0.4 && el.clientWidth > innerWidth * 0.4 && scrolls(el)) most = (box = el).scrollHeight;
    }
  }
  const root = box === document.scrollingElement, screen = root ? innerHeight : box.clientHeight;
  const reversed = getComputedStyle(box).flexDirection === "column-reverse"; // such a chat counts up from its end: 0 is the bottom
  const go = (top) => box.scrollTo({ top, behavior: "instant" });
  const start = box.scrollTop, fromEnd = box.scrollHeight - start;
  let stopped = "";
  const used = (e) => { if (e.isTrusted) stopped = "the person used the page"; };
  const events = ["wheel", "pointerdown", "keydown", "touchstart"];
  for (const e of events) addEventListener(e, used, { capture: true, passive: true });
  const late = () => !stopped && performance.now() > end ? (stopped = `${Math.round(limitMs / 1000)} seconds were up`) : stopped;
  try {
    // A page left at its end is most likely a chat, whose earlier part comes in above.
    if (chat || fromEnd - screen < screen / 2) {
      for (let grew = true; grew && !late();) {
        const height = box.scrollHeight;
        go(reversed ? -height : 0);
        grew = false;
        for (let t = 0; t < 30 && !grew && !late(); t++) { await wait(100); grew = box.scrollHeight > height + 20; }
        // The new part grows over several frames.
        for (let h = 0; grew && h !== box.scrollHeight && !late();) { h = box.scrollHeight; await wait(250); }
      }
      if (chat && !stopped) globalThis.aispWhole = location.href; // for readGapsInPage, until the page reloads
      if (chat || reversed) return { text: "", done: !stopped, ...(stopped && { why: stopped }) };
    }
    const lines = () => (root ? document.body : box).innerText.split("\n").map((l) => l.trim()).filter(Boolean);
    // Rows can come in empty and be filled later. A height counts as filled when a part of the page there has text or a picture, not just the list's holder.
    const blank = () => {
      const r = root ? { left: 0, top: 0, width: innerWidth, height: innerHeight } : box.getBoundingClientRect();
      const filled = (x, y) => {
        const el = document.elementFromPoint(r.left + r.width * x, r.top + r.height * y);
        return !!el && (!box.contains(el) || /^(IMG|VIDEO|CANVAS|IFRAME|svg|path)$/.test(el.tagName) || (el.offsetHeight < r.height * 0.6 && !!el.innerText?.trim()));
      };
      return [0.2, 0.35, 0.5, 0.65, 0.8, 0.93].filter((y) => ![0.02, 0.06, 0.15, 0.3, 0.5, 0.75].some((x) => filled(x, y))).length > 1;
    };
    const settle = async (before, longest, change) => { // change: at the end of the page, wait for more to come in
      let last = before, still = 0, changed = !change;
      for (let t = 0; t < longest && !late(); t += 100) {
        await wait(100);
        const now = lines();
        const same = now.length === last.length && now.every((l, i) => l === last[i]);
        still = same ? still + 1 : 0;
        changed ||= !same;
        last = now;
        if (changed && still >= 2 && !blank()) break;
      }
      return last;
    };
    go(0);
    const all = [];
    let size = 0, prev = [];
    // The lines of `now` that weren't there a step ago. What both steps show is one unbroken stretch, so this looks for the longest one, then
    // on either side of it. A short match counts only when it can't be another row's, as an artist's name under every song could be.
    const newer = (p, q) => {
      if (!p.length || !q.length) return q;
      let same = 0;
      while (same < p.length && p[same] === q[same]) same++;
      if (same > 2) return newer(p.slice(same), q.slice(same));
      if (p.length * q.length > 9_000_000) return q;
      let long = 0, pe = 0, qe = 0, row = new Uint16Array(q.length + 1);
      for (let i = 0; i < p.length; i++) {
        const next = new Uint16Array(q.length + 1);
        for (let j = 0; j < q.length; j++) if (p[i] === q[j] && (next[j + 1] = row[j] + 1) > long) { long = next[j + 1]; pe = i + 1; qe = j + 1; }
        row = next;
      }
      if (!long || (long < 3 && q.indexOf(q[qe - long]) !== q.lastIndexOf(q[qe - long]))) return q;
      return [...newer(p.slice(0, pe - long), q.slice(0, qe - long)), ...newer(p.slice(pe), q.slice(qe))];
    };
    const add = (now) => {
      const fresh = newer(prev, now);
      for (const l of fresh) { all.push(l); size += l.length + 1; }
      prev = now;
      return fresh.length;
    };
    const first = await settle(lines(), 1500);
    add(first);
    const at = all.length;
    while (!late()) {
      if (size > CHARS) { stopped = "the list is very long"; break; }
      const top = box.scrollTop;
      go(top + screen * 0.8);
      const atEnd = box.scrollTop - top < 2;
      if (!add(await settle(prev, atEnd ? 2000 : 1500, atEnd)) && atEnd && box.scrollHeight - box.scrollTop - screen < 4) break;
    }
    if (!stopped) globalThis.aispWhole = location.href;
    return { text: all.length > at ? all.join("\n") : "", done: !stopped, ...(stopped && { why: stopped }) };
  } finally {
    for (const e of events) removeEventListener(e, used, { capture: true });
    if (stopped !== "the person used the page") go(reversed || !chat ? start : box.scrollHeight - fromEnd);
  }
}

/** The numbers behind the page's charts, the rows of its long lists and the text of its code editors, or "" when there are none or the page can't be read. */
async function pageData(tab, whole) {
  const read = async (func, world = "MAIN") => {
    try {
      const frames = await inEveryFrame(tab, { func, world });
      return frames.map((f) => f.result).filter((t) => typeof t === "string" && t).join("\n");
    } catch {
      return "";
    }
  };
  const [charts, pictures, lists, editors, chat, gaps] = await Promise.all([read(readChartsInPage), read(readPicturesInPage), read(readListsInPage), read(readEditorsInPage), read(readChatInPage), read(readGapsInPage, "ISOLATED")]);
  const missing = whole?.done || /^\[(List|Editor) \d+, all /m.test(`${lists}\n${editors}`) ? "" : gaps;
  const scrolled = [
    whole?.text && `[${whole.done ? "The whole list" : "The list as far as it was read"}, collected by scrolling; its first rows may also be above]\n${whole.text}`,
    whole?.why && `[Not read to the end: ${whole.why}.]`,
  ].filter(Boolean).join("\n");
  return { incomplete: !!missing, extra: [charts.slice(0, 50_000), pictures.slice(0, 50_000), lists.slice(0, 400_000), editors.slice(0, 400_000), chat.slice(0, 1_000_000), scrolled, missing].filter(Boolean).join("\n") };
}

/** Joins the page's text (or HTML) with that of its other-site frames, each given as a clipped prefix with its full length, and cuts out one page of it. */
function pageRange(parts, requestedOffset, limit) {
  const totalChars = parts.reduce((sum, part) => sum + part.totalChars, 0);
  const offset = Math.min(requestedOffset, totalChars);
  const rangeEnd = offset + limit;
  let text = "", position = 0;
  // Advance by full lengths, not clipped prefixes, to keep paging across frames exact.
  for (const part of parts) {
    if (position >= rangeEnd) break;
    text += part.text.slice(Math.max(0, offset - position), Math.max(0, rangeEnd - position));
    position += part.totalChars;
  }
  // Never end inside a surrogate pair: half a character is invalid text to the AI's API. The next chunk starts with all of it.
  if (offset + text.length < totalChars && text.length > 1 && /[\ud800-\udbff]$/.test(text)) text = text.slice(0, -1);
  const end = offset + text.length;
  return { text, truncated: end < totalChars, totalChars, ...(end < totalChars ? { nextOffset: end } : {}) };
}

/**
 * Tool: get_page_text { tabId?, offset?, whole? } (helper may attach internal maxChars up to 3,000,000)
 * Returns: { title, url, text, truncated, totalChars, nextOffset?, incomplete? }; incomplete: a part hasn't loaded, and `whole` may get it.
 */
const wholeReads = new Map(); // tab id -> { url, until, result }: the later parts of a long text come from the same scroll
export async function getPageText(args = {}) {
  if (args && typeof args !== "object") {
    throw new Error("Invalid arguments: expected an object");
  }
  const limit = resolvePageTextLimit(args?.maxChars);
  const tab = await resolveTargetTab(args?.tabId);

  try {
    const requestedOffset = Math.max(0, args?.offset ?? 0);
    const kept = wholeReads.get(tab.id);
    let whole = (requestedOffset || args?.whole) && kept?.url === tab.url && kept.until > Date.now() ? kept.result : undefined;
    if (args?.whole && !whole) {
      whole = await executeScriptOnTab(tab, readWholeInPage, [25_000]);
      if (whole.text) wholeReads.set(tab.id, { url: tab.url, until: whole.done ? Date.now() + 120_000 : 0, result: whole });
    }
    const frames = await executeScriptOnTab(tab, extractPageTextInContent, [requestedOffset + limit], { allFrames: true });
    const data = frames.find((f) => f.frameId === 0)?.result;
    if (data?.isPdf) {
      throw pdfTabError(tab);
    }
    // Cross-origin frames (embeds, widgets) were injected separately; append them after the page.
    const parts = [{ text: data?.text || "", totalChars: data?.totalChars || 0 }];
    for (const frame of frames) {
      if (frame.frameId === 0 || !frame.result?.totalChars) continue;
      const header = `\n\n[Frame: ${frame.result.url}]\n`;
      parts.push({ text: header + frame.result.text, totalChars: header.length + frame.result.totalChars });
    }
    const [file, { extra, incomplete }] = await Promise.all([viewerFileText(tab.url, tab.title), pageData(tab, whole)]);
    if (file || viewerFile(tab.url)) {
      const before = file ? `${file}\n\n[The page around the file]\n` : `[This page shows a file, and only the part it has loaded is below. If it is a PDF, doc_read with tabId ${tab.id} may read all of it.]\n\n`;
      parts.unshift({ text: before, totalChars: before.length });
    }
    if (extra) parts.push({ text: `\n\n${extra}`, totalChars: extra.length + 2 });
    return { title: data?.title || tab.title || "", url: data?.url || tab.url || "", ...pageRange(parts, requestedOffset, limit), ...(incomplete && { incomplete }) };
  } catch (err) {
    if (err.message.includes("doc_outline")) {
      throw err;
    }
    if (await isPdfTab(tab)) {
      throw pdfTabError(tab);
    }
    throw err;
  }
}

const FIND_IN_PAGE_MAX_RESULT_BYTES = 8 * 1024;
const FIND_IN_PAGE_MAX_QUERY_CHARS = 512;
const FIND_IN_PAGE_DEFAULT_CONTEXT_CHARS = 120;
const FIND_IN_PAGE_MAX_CONTEXT_CHARS = 400;
const FIND_IN_PAGE_DEFAULT_MAX_MATCHES = 10;
const FIND_IN_PAGE_MAX_MATCHES = 25;
const FIND_IN_PAGE_DEFAULT_MAX_SCAN_CHARS = 10_000_000; // the whole text is read anyway; searching it adds milliseconds
const FIND_IN_PAGE_MAX_SCAN_CHARS = 10_000_000;
const FIND_IN_PAGE_MAX_TITLE_CHARS = 240;
const FIND_IN_PAGE_MAX_URL_CHARS = 512;
const FIND_IN_PAGE_MAX_FRAME_URL_CHARS = 160;
const FIND_IN_PAGE_MAX_FRAME_ENTRIES = 16;
const FIND_IN_PAGE_ENCODER = new TextEncoder();

function jsonByteLength(value) {
  return FIND_IN_PAGE_ENCODER.encode(JSON.stringify(value)).byteLength;
}

function clipTextSafe(value, maxChars) {
  if (typeof value !== "string") return "";
  if (value.length <= maxChars) return value;
  let end = Math.max(0, maxChars);
  if (end > 0 && end < value.length) {
    const prev = value.charCodeAt(end - 1);
    const next = value.charCodeAt(end);
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      end -= 1;
    }
  }
  return value.slice(0, end);
}

function resolveBoundedInt(value, fallback, min, max, name) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) {
    throw new Error(`Invalid argument: ${name} must be an integer >= ${min}`);
  }
  return Math.min(value, max);
}

function trimMatchToFit(result, match, maxBytes) {
  const fullSnippet = match.snippet;
  const matchLocalStart = match.offset - match.snippetOffset;
  const matchLocalEnd = matchLocalStart + match.length;
  let before = Math.max(0, matchLocalStart);
  let after = Math.max(0, fullSnippet.length - matchLocalEnd);

  while (true) {
    const start = matchLocalStart - before;
    const end = matchLocalEnd + after;
    const candidate = {
      ...match,
      snippetOffset: match.snippetOffset + start,
      snippet: fullSnippet.slice(start, end),
    };
    result.matches.push(candidate);
    const fits = jsonByteLength(result) <= maxBytes;
    result.matches.pop();
    if (fits) return candidate;
    if (before === 0 && after === 0) return null;
    before = Math.floor(before / 2);
    after = Math.floor(after / 2);
  }
}

/**
 * Internal aisp_browser MCP bounded, read-only literal search across an explicitly specified HTML tab.
 * Reuses extractPageTextInContent normalization so full-page text is searched before slicing.
 * Never published externally; callers wire it through the guarded bridge.
 */
export async function findInPage(args = {}) {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("Invalid arguments: expected an object");
  }
  if (typeof args.tabId !== "number" || !Number.isSafeInteger(args.tabId) || args.tabId < 0) {
    throw new Error("Invalid argument: tabId must be an explicit integer");
  }
  if (typeof args.query !== "string") {
    throw new Error("Invalid argument: query must be a non-empty string");
  }
  if (args.query.length > FIND_IN_PAGE_MAX_QUERY_CHARS) {
    throw new Error(`Invalid argument: query must be at most ${FIND_IN_PAGE_MAX_QUERY_CHARS} characters`);
  }
  const query = args.query.trim();
  if (query.length === 0) {
    throw new Error("Invalid argument: query must be a non-empty string");
  }
  if (args.caseSensitive !== undefined && typeof args.caseSensitive !== "boolean") {
    throw new Error("Invalid argument: caseSensitive must be a boolean");
  }
  if (args.expectedUrl !== undefined && typeof args.expectedUrl !== "string") {
    throw new Error("Invalid argument: expectedUrl must be a string");
  }

  const caseSensitive = args.caseSensitive ?? false;
  const contextChars = resolveBoundedInt(
    args.contextChars,
    FIND_IN_PAGE_DEFAULT_CONTEXT_CHARS,
    0,
    FIND_IN_PAGE_MAX_CONTEXT_CHARS,
    "contextChars"
  );
  const maxMatches = resolveBoundedInt(
    args.maxMatches,
    FIND_IN_PAGE_DEFAULT_MAX_MATCHES,
    1,
    FIND_IN_PAGE_MAX_MATCHES,
    "maxMatches"
  );
  const maxScannedChars = resolveBoundedInt(
    args.maxScannedChars,
    FIND_IN_PAGE_DEFAULT_MAX_SCAN_CHARS,
    0,
    FIND_IN_PAGE_MAX_SCAN_CHARS,
    "maxScannedChars"
  );

  const tab = await resolveTargetTab(args.tabId);
  const tabUrl = tab.url || tab.pendingUrl || "";
  if (args.expectedUrl !== undefined && tabUrl !== args.expectedUrl) {
    throw new Error(`Stale navigation: tab ${tab.id} URL changed from "${args.expectedUrl}" to "${tabUrl}".`);
  }
  if (tab.pendingUrl && tab.pendingUrl !== tab.url) {
    throw new Error(`Tab ${tab.id} is navigating to "${tab.pendingUrl}". Retry after navigation completes.`);
  }

  if (viewerFile(tabUrl)) throw new Error("This page shows a file, which find_in_page can't search. Use get_page_text, or doc_search if the file is a PDF.");

  let frames;
  try {
    frames = await executeScriptOnTab(
      tab,
      extractPageTextInContent,
      [0, { query, contextChars, maxMatches, maxScannedChars, caseSensitive }],
      { allFrames: true }
    );
  } catch (err) {
    if (err.message.includes("doc_outline")) {
      throw err;
    }
    if (await isPdfTab(tab)) {
      throw pdfTabError(tab);
    }
    throw err;
  }

  const mainFrame = frames.find((f) => f.frameId === 0);
  const data = mainFrame?.result;
  if (data?.isPdf) {
    throw pdfTabError(tab);
  }
  if (data?.notHtml) {
    throw new Error(`Tab ${tab.id} is not an HTML document (${data.contentType || "unknown content type"}).`);
  }
  if (!data || mainFrame?.error || typeof data.totalChars !== "number") {
    throw new Error(`Main frame unavailable on tab ${tab.id} (it may have navigated or reloaded).`);
  }

  const mainUrl = typeof data.url === "string" && data.url ? data.url : tabUrl;
  if (tabUrl && mainUrl !== tabUrl) {
    throw new Error(`Stale navigation: tab ${tab.id} navigated from "${tabUrl}" to "${mainUrl}" during search.`);
  }
  if (args.expectedUrl !== undefined && mainUrl !== args.expectedUrl) {
    throw new Error(`Stale navigation: tab ${tab.id} URL changed from "${args.expectedUrl}" to "${mainUrl}".`);
  }

  let afterTab;
  try {
    afterTab = await chrome.tabs.get(tab.id);
  } catch (err) {
    throw new Error(`Stale navigation: tab ${tab.id} unavailable after search: ${err?.message || err}`);
  }
  if (!afterTab) {
    throw new Error(`Stale navigation: tab ${tab.id} unavailable after search.`);
  }
  const afterUrl = afterTab.pendingUrl || afterTab.url || "";
  if ((afterTab.pendingUrl && afterTab.pendingUrl !== mainUrl) || (afterUrl && afterUrl !== mainUrl)) {
    throw new Error(`Stale navigation: tab ${tab.id} navigated from "${mainUrl}" to "${afterUrl}" during search.`);
  }

  const reasons = new Set();
  const candidates = [];
  const frameSummaries = [];
  let totalChars = 0;
  let scannedChars = 0;
  let searchedFrames = 0;
  let mergedSameOriginFrames = 0;
  let unreadableFrames = 0;
  let truncatedFrames = 0;
  let truncated = false;

  const collectFrame = (frameId, result, frameError, isMain) => {
    if (!result || frameError) {
      unreadableFrames += 1;
      reasons.add("unreadable_frame");
      frameSummaries.push({ frameId, status: "unreadable" });
      return;
    }
    if (result.skip) {
      mergedSameOriginFrames += 1;
      return;
    }
    if (result.isPdf) {
      unreadableFrames += 1;
      reasons.add("pdf_frame");
      frameSummaries.push({ frameId, url: clipTextSafe(result.url || "", FIND_IN_PAGE_MAX_FRAME_URL_CHARS), status: "pdf" });
      return;
    }
    if (result.notHtml) {
      unreadableFrames += 1;
      reasons.add("non_html_frame");
      frameSummaries.push({ frameId, url: clipTextSafe(result.url || "", FIND_IN_PAGE_MAX_FRAME_URL_CHARS), status: "non_html" });
      return;
    }
    if (!isMain && !result.totalChars) {
      return;
    }

    const frameUrl = typeof result.url === "string" ? result.url : "";
    const headerLen = isMain ? 0 : `\n\n[Frame: ${frameUrl}]\n`.length;
    const frameBaseOffset = totalChars + headerLen;
    totalChars += headerLen + (result.totalChars || 0);
    scannedChars += result.scannedChars || 0;
    searchedFrames += 1;

    const frameTruncated = Boolean(result.scanTruncated);
    if (frameTruncated) {
      truncatedFrames += 1;
      truncated = true;
      reasons.add("scan_limit");
    }
    if (result.hasMoreMatches) {
      truncated = true;
      reasons.add("match_limit");
    }

    const frameMatches = Array.isArray(result.matches) ? result.matches : [];
    for (const m of frameMatches) {
      candidates.push({
        frameId,
        offset: frameBaseOffset + m.offset,
        frameOffset: m.offset,
        length: m.length,
        snippetOffset: frameBaseOffset + m.snippetOffset,
        snippet: m.snippet,
      });
    }

    frameSummaries.push({
      frameId,
      url: clipTextSafe(frameUrl, FIND_IN_PAGE_MAX_FRAME_URL_CHARS),
      totalChars: result.totalChars || 0,
      scannedChars: result.scannedChars || 0,
      matchCount: frameMatches.length,
      truncated: frameTruncated,
      ...(result.hasMoreMatches ? { hasMoreMatches: true } : {}),
    });
  };

  collectFrame(0, data, mainFrame?.error, true);
  for (const frame of frames) {
    if (frame.frameId === 0) continue;
    collectFrame(frame.frameId, frame.result, frame.error, false);
  }

  const markPartial = (reason) => {
    if (reason) reasons.add(reason);
    result.coverage.reasons = [...reasons];
    result.coverage.complete = false;
    result.coverage.status = "partial";
  };

  const result = {
    tabId: tab.id,
    title: clipTextSafe(data.title || tab.title || "", FIND_IN_PAGE_MAX_TITLE_CHARS),
    url: clipTextSafe(mainUrl, FIND_IN_PAGE_MAX_URL_CHARS),
    query,
    caseSensitive,
    matches: [],
    frames: [],
    truncated,
    coverage: {
      status: reasons.size === 0 ? "complete" : "partial",
      complete: reasons.size === 0,
      totalChars,
      scannedChars,
      totalFrames: frames.length,
      searchedFrames,
      mergedSameOriginFrames,
      unreadableFrames,
      truncatedFrames,
      reasons: [...reasons],
    },
  };

  if (jsonByteLength(result) > FIND_IN_PAGE_MAX_RESULT_BYTES) {
    result.title = clipTextSafe(result.title, 80);
    result.url = clipTextSafe(result.url, 160);
    result.truncated = true;
    markPartial("result_cap");
  }

  // Reserve space for compact frame coverage evidence before filling remaining bytes with matches.
  const orderedFrames = [
    ...frameSummaries.filter((f) => f.frameId === 0 || f.matchCount > 0 || f.truncated || f.hasMoreMatches || f.status),
    ...frameSummaries.filter((f) => f.frameId !== 0 && !f.matchCount && !f.truncated && !f.hasMoreMatches && !f.status),
  ];
  let framesOmitted = 0;
  for (const summary of orderedFrames) {
    if (result.frames.length >= FIND_IN_PAGE_MAX_FRAME_ENTRIES) {
      framesOmitted += 1;
      continue;
    }
    result.frames.push(summary);
    if (jsonByteLength(result) > FIND_IN_PAGE_MAX_RESULT_BYTES - 512) {
      result.frames.pop();
      framesOmitted += 1;
    }
  }
  if (framesOmitted > 0) {
    result.coverage.framesOmitted = framesOmitted;
  }

  for (let i = 0; i < candidates.length; i += 1) {
    if (result.matches.length >= maxMatches) {
      result.truncated = true;
      markPartial("match_limit");
      break;
    }
    const candidate = candidates[i];
    result.matches.push(candidate);
    if (jsonByteLength(result) <= FIND_IN_PAGE_MAX_RESULT_BYTES) {
      continue;
    }
    result.matches.pop();
    result.truncated = true;
    markPartial("result_cap");
    const trimmed = trimMatchToFit(result, candidate, FIND_IN_PAGE_MAX_RESULT_BYTES);
    if (trimmed) {
      result.matches.push(trimmed);
    }
    break;
  }

  while (jsonByteLength(result) > FIND_IN_PAGE_MAX_RESULT_BYTES && result.matches.length > 0) {
    result.matches.pop();
    result.truncated = true;
    markPartial("result_cap");
  }
  while (jsonByteLength(result) > FIND_IN_PAGE_MAX_RESULT_BYTES && result.frames.length > 0) {
    result.frames.pop();
    result.coverage.framesOmitted = (result.coverage.framesOmitted || 0) + 1;
  }

  return result;
}

/**
 * Content script function for get_selection.
 * Checks active input/textarea or document selection.
 */
function extractSelectionInContent() {
  const activeEl = document.activeElement;
  // Secret fields are never read; keep in step with isSecretField in extractAccessibilityTreeInContent and selection.js.
  const secret = el => el?.type === "password" || (/password|one-time-code|cc-number|cc-csc|cc-exp/i.test(el?.getAttribute?.("autocomplete") || "") && !(el?.getAttribute?.("autocomplete") === "new-password" && /\b(search|address|city|zip)\b/i.test(el?.placeholder))) ||
    /passw|pwd|cvv|cvc|card.?num|cc.?num|security.?code|one.?time.?code|social.?security|(^|[^a-z])(csc|ssn|otp|pin)([^a-z]|$)/i.test(
      [el?.name, el?.id, el?.getAttribute?.("aria-label"), el?.placeholder].filter(Boolean).join(" "));
  if (secret(activeEl)) return "";
  if (
    activeEl &&
    (activeEl.tagName === "TEXTAREA" ||
      (activeEl.tagName === "INPUT" &&
        /^(text|search|url|tel|password)$/i.test(activeEl.type || ""))) &&
    typeof activeEl.selectionStart === "number" &&
    typeof activeEl.selectionEnd === "number" &&
    activeEl.selectionStart !== activeEl.selectionEnd
  ) {
    return activeEl.value.slice(activeEl.selectionStart, activeEl.selectionEnd);
  }

  const selection = window.getSelection();
  return selection ? selection.toString() : "";
}

/**
 * Tool: get_selection { tabId? }
 * Returns: selected text string ("" if none).
 */
export async function getSelection(args = {}) {
  if (args && typeof args !== "object") {
    throw new Error("Invalid arguments: expected an object");
  }
  const tab = await resolveTargetTab(args?.tabId);
  const text = await executeScriptOnTab(tab, extractSelectionInContent);
  return typeof text === "string" ? text : "";
}

/**
 * Content script function for get_accessibility_tree.
 * Returns a compact list of meaningful/interactive elements:
 * role, accessible name, value/state, and a ref that stays the same across reads of this document. Capped size.
 * Optional filter { role, name } is applied before the element cap.
 */
function extractAccessibilityTreeInContent(maxElements = 500, filter = null) {
  // Refs live only in the extension's isolated world, never in the page's DOM: a page can neither read them nor put one on a decoy.
  const refs = (globalThis.__aispRefs ??= new Map()); // ref -> WeakRef(element)
  const refOf = (globalThis.__aispRefOf ??= new WeakMap()); // element -> ref
  globalThis.__aispRefEl = (ref) => { const el = refs.get(String(ref))?.deref(); return el?.isConnected ? el : null; };
  function getOrAssignRef(el) {
    let ref = refOf.get(el);
    if (!ref) {
      ref = String(refs.size + 1); // entries are never removed, so a ref is never reused for another element
      refs.set(ref, new WeakRef(el));
      refOf.set(el, ref);
    }
    return ref;
  }

  function isVisible(el) {
    if (el.hidden || el.getAttribute("aria-hidden") === "true") return false;
    const style = window.getComputedStyle(el);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.opacity === "0"
    ) {
      return false;
    }
    // A closed menu hides its items through an ancestor. An element without a box of its own (display: contents) shows if its parent does.
    return (style.display === "contents" ? el.parentElement : el)?.checkVisibility?.() !== false;
  }

  // Their text is not a name: it is everything inside them, which the list and get_page_text already have.
  const CONTAINER_ROLES = new Set(["main", "navigation", "banner", "contentinfo", "complementary", "region", "search", "form", "group", "radiogroup",
    "dialog", "article", "feed", "document", "application", "list", "listbox", "menu", "menubar", "tablist", "tabpanel", "toolbar", "tree", "treegrid",
    "table", "grid", "rowgroup", "presentation", "none"]);

  // The first <label for> of each id, collected once per read: a query per element would scan the whole page each time.
  let labels = null;
  function labelFor(id) {
    if (!labels) {
      labels = new Map();
      for (const label of document.querySelectorAll("label[for]")) {
        const target = label.getAttribute("for");
        if (!labels.has(target)) labels.set(target, label);
      }
    }
    return labels.get(id);
  }

  function getAccessibleName(el) {
    // 1. aria-labelledby
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const parts = labelledBy
        .split(/\s+/)
        .map((id) => {
          const target = document.getElementById(id);
          return target ? (target.innerText || target.textContent || "").trim() : "";
        })
        .filter(Boolean);
      if (parts.length > 0) return parts.join(" ");
    }

    // 2. aria-label
    const ariaLabel = el.getAttribute("aria-label");
    if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();

    // 3. Associated <label for="id">
    if (el.id) {
      const labelEl = labelFor(el.id);
      if (labelEl) {
        const text = (labelEl.innerText || labelEl.textContent || "").trim();
        if (text) return text;
      }
    }

    // 4. Wrapping <label>
    const parentLabel = el.closest("label");
    if (parentLabel) {
      try {
        const clone = parentLabel.cloneNode(true);
        const nestedInputs = clone.querySelectorAll(
          "input, select, textarea, button"
        );
        nestedInputs.forEach((i) => i.remove());
        const labelText = (clone.innerText || clone.textContent || "").trim();
        if (labelText) return labelText;
      } catch {}
    }

    // 5. fieldset -> legend
    if (el.tagName === "FIELDSET") {
      const legend = el.querySelector("legend");
      if (legend) {
        const text = (legend.innerText || legend.textContent || "").trim();
        if (text) return text;
      }
    }

    // 6. Native input value / placeholder / title / alt
    if (el.placeholder) return el.placeholder.trim();
    if (el.title) return el.title.trim();
    if (el.alt) return el.alt.trim();
    if (
      el.tagName === "INPUT" &&
      (el.type === "submit" || el.type === "button" || el.type === "reset") &&
      el.value
    ) {
      return el.value.trim();
    }

    // 7. Subtree text for buttons, links, headings
    if (CONTAINER_ROLES.has(getRole(el))) return "";
    const textContent = (el.innerText || el.textContent || "")
      .trim()
      .replace(/\s+/g, " ");
    if (textContent) return textContent;

    return "";
  }

  function getRole(el) {
    const explicitRole = el.getAttribute("role");
    if (explicitRole) return explicitRole.trim().toLowerCase();

    const tag = el.tagName.toLowerCase();
    switch (tag) {
      case "a":
        return el.hasAttribute("href") ? "link" : "generic";
      case "button":
        return "button";
      case "input": {
        const type = (el.type || "text").toLowerCase();
        if (type === "button" || type === "submit" || type === "reset") {
          return "button";
        }
        if (type === "checkbox") return "checkbox";
        if (type === "radio") return "radio";
        if (type === "image") return "button";
        if (type === "range") return "slider";
        return "textbox";
      }
      case "textarea":
        return "textbox";
      case "select":
        return "combobox";
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6":
        return "heading";
      case "form":
        return "form";
      case "nav":
        return "navigation";
      case "main":
        return "main";
      case "article":
        return "article";
      case "header":
        return "banner";
      case "footer":
        return "contentinfo";
      case "aside":
        return "complementary";
      case "fieldset":
        return "group";
      case "img":
        return "img";
      case "summary":
        return "button";
      default:
        if (el.isContentEditable) return "textbox";
        if (el.hasAttribute("tabindex") && el.getAttribute("tabindex") !== "-1") {
          return "focusable";
        }
        return null;
    }
  }

  // Passwords, card numbers and codes, one-time codes, PINs and SSNs: the value is never sent, only whether it is filled.
  // Keep in step with extractSelectionInContent, screenshotPrepInContent and selection.js (each runs in the page, so none can share code).
  // "new-password" on a search or address box only turns autofill off (Zillow).
  function isSecretField(el) {
    return el.type === "password" || (/password|one-time-code|cc-number|cc-csc|cc-exp/i.test(el.getAttribute("autocomplete") || "") && !(el.getAttribute("autocomplete") === "new-password" && /\b(search|address|city|zip)\b/i.test(el.placeholder))) ||
      /passw|pwd|cvv|cvc|card.?num|cc.?num|security.?code|one.?time.?code|social.?security|(^|[^a-z])(csc|ssn|otp|pin)([^a-z]|$)/i.test(
        [el.name, el.id, el.getAttribute("aria-label"), el.placeholder].filter(Boolean).join(" "));
  }

  function getValueAndState(el, role) {
    const state = {};
    let value = undefined;

    // Disabled state
    if (el.disabled || el.getAttribute("aria-disabled") === "true") {
      state.disabled = true;
    }

    // Required state
    if (el.required || el.getAttribute("aria-required") === "true") {
      state.required = true;
    }

    // ReadOnly state
    if (el.readOnly || el.getAttribute("aria-readonly") === "true") {
      state.readOnly = true;
    }

    // Checked state
    if (
      role === "checkbox" ||
      role === "radio" ||
      el.type === "checkbox" ||
      el.type === "radio"
    ) {
      state.checked = Boolean(
        el.checked || el.getAttribute("aria-checked") === "true"
      );
    }

    // Expanded state
    if (el.hasAttribute("aria-expanded")) {
      state.expanded = el.getAttribute("aria-expanded") === "true";
    }

    // Selected state
    if (el.hasAttribute("aria-selected")) {
      state.selected = el.getAttribute("aria-selected") === "true";
    }

    // Heading level
    if (role === "heading") {
      const match = el.tagName.match(/^H([1-6])$/i);
      if (match) {
        state.level = parseInt(match[1], 10);
      } else if (el.getAttribute("aria-level")) {
        state.level = parseInt(el.getAttribute("aria-level"), 10);
      }
    }

    // Control value
    if (
      role === "textbox" ||
      role === "combobox" ||
      role === "slider" ||
      el.tagName === "INPUT" ||
      el.tagName === "TEXTAREA" ||
      el.tagName === "SELECT"
    ) {
      if (isSecretField(el)) {
        value = el.value ? "••••••••" : "";
      } else {
        value = el.value ?? "";
      }
    }

    return { value, state };
  }

  const candidates = document.querySelectorAll(
    "a[href], button, input, select, textarea, [role], h1, h2, h3, h4, h5, h6, [tabindex], form, fieldset, summary"
  );

  // For the action tools (act.js), which run in this same isolated world: how an element reads now, and what the agent last saw.
  const seen = (globalThis.__aispSeen ??= {});
  globalThis.__aispDescribe = (el) => {
    labels = null; // called later, when the page may have changed
    return { role: getRole(el), name: getAccessibleName(el), secret: isSecretField(el) };
  };

  const normFilter = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const roleFilter = typeof filter?.role === "string" ? filter.role.trim().toLowerCase() : "";
  const nameFilter = typeof filter?.name === "string" ? normFilter(filter.name) : "";

  const results = [];
  let more = false;
  for (const el of candidates) {
    const role = getRole(el);
    if (!role || role === "generic") continue;
    if (roleFilter && role !== roleFilter) continue;
    if (!isVisible(el)) continue;

    const name = getAccessibleName(el);

    // Skip uninformative structural wrappers lacking an accessible name
    if (!name && (role === "group" || role === "form")) continue;
    if (nameFilter && !normFilter(name).includes(nameFilter)) continue;

    // One match past the cap is enough to say there are more; counting them all would read every element of a huge page.
    if (results.length >= maxElements) { more = true; break; }

    const { value, state } = getValueAndState(el, role);
    const ref = getOrAssignRef(el);

    const item = {
      ref,
      role,
      name,
    };
    seen[ref] = { role, name }; // what the agent was shown: the action tools refuse an element that no longer matches

    if (value !== undefined) {
      item.value = value;
    }

    if (Object.keys(state).length > 0) {
      item.state = state;
    }

    results.push(item);
  }

  if (more) {
    results.push({
      role: "note",
      name: `Showing the first ${maxElements} matching elements; there are more. Call again with role and/or name to narrow it.`,
    });
  }

  return results;
}

/**
 * Tool: get_accessibility_tree { tabId?, role?, name? }
 * Returns: compact list of meaningful/interactive elements (with a trailing note entry when capped).
 */
export async function getAccessibilityTree(args = {}) {
  if (args && typeof args !== "object") {
    throw new Error("Invalid arguments: expected an object");
  }
  if (args?.role !== undefined && typeof args.role !== "string") {
    throw new Error("Invalid argument: role must be a string");
  }
  if (args?.name !== undefined && typeof args.name !== "string") {
    throw new Error("Invalid argument: name must be a string");
  }
  const tab = await resolveTargetTab(args?.tabId);
  const filter = args?.role !== undefined || args?.name !== undefined
    ? { role: args?.role ?? "", name: args?.name ?? "" }
    : null;
  const tree = await executeScriptOnTab(tab, extractAccessibilityTreeInContent, [500, filter]);
  return Array.isArray(tree) ? tree : [];
}

/**
 * Content script function for highlight_elements (Guide mode, after Freefall's): boxes, numbered when there are
 * several, over elements found by their ref. Draws only, never clicks or types. The boxes ignore the pointer,
 * follow scrolling, and go away on Esc, on the next call, or on an empty list. Runs in the extension's isolated world,
 * so the clear and hide functions kept on globalThis are not visible to the page.
 */
export function highlightInContent(refs, labels) {
  globalThis.__aispGuideClear?.();
  const found = [], missing = [];
  refs.forEach((ref, i) => {
    const el = globalThis.__aispRefEl?.(ref);
    if (el) found.push({ el, ref, text: [refs.length > 1 ? `${i + 1}` : "", labels[i] || ""].filter(Boolean).join(". ") });
    else missing.push(ref);
  });
  if (!found.length) return { shown: [], missing };

  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true"); // the panel's answer says it in words; the boxes are for sighted users
  host.setAttribute("popover", "manual"); // the top layer: above the page's own modal dialogs
  host.style.cssText = "all:initial;position:fixed;inset:0;width:auto;height:auto;margin:0;padding:0;border:0;background:transparent;overflow:visible;pointer-events:none;z-index:2147483647";
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = `.box{position:fixed;box-sizing:border-box;border:3px solid #f59e0b;border-radius:6px;background:#f59e0b1f;box-shadow:0 0 0 4px #f59e0b55}
    .tag{position:absolute;left:-3px;bottom:100%;margin-bottom:4px;max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
      font:600 12px/1.4 system-ui,sans-serif;color:#1c1917;background:#f59e0b;padding:2px 7px;border-radius:4px}
    .below .tag{bottom:auto;top:100%;margin:4px 0 0}`;
  root.append(style);
  const boxes = found.map(({ text }) => {
    const box = document.createElement("div");
    box.className = "box";
    if (text) {
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = text;
      box.append(tag);
    }
    root.append(box);
    return box;
  });
  const place = () => found.forEach(({ el }, i) => {
    const r = el.getBoundingClientRect();
    boxes[i].style.display = el.isConnected && (r.width || r.height) ? "" : "none";
    Object.assign(boxes[i].style, { left: `${r.left - 4}px`, top: `${r.top - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
    boxes[i].classList.toggle("below", r.top < 28);
  });
  let frame = 0;
  const schedule = () => { frame ||= requestAnimationFrame(() => { frame = 0; place(); }); };
  const onKey = e => { if (e.key === "Escape") clear(); };
  const clear = () => {
    removeEventListener("scroll", schedule, true);
    removeEventListener("resize", schedule);
    removeEventListener("keydown", onKey, true);
    cancelAnimationFrame(frame);
    host.remove();
    globalThis.__aispGuideClear = globalThis.__aispGuideHide = undefined;
  };
  addEventListener("scroll", schedule, true);
  addEventListener("resize", schedule);
  addEventListener("keydown", onKey, true);
  globalThis.__aispGuideClear = clear;
  globalThis.__aispGuideHide = (hidden) => { host.style.visibility = hidden ? "hidden" : "visible"; }; // the screenshot tool's capture leaves the boxes out
  document.documentElement.append(host);
  try { host.showPopover(); } catch {} // still drawn as a fixed overlay where the top layer is unavailable
  place();
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  found[0].el.scrollIntoView({ block: "center", inline: "nearest", behavior: reduce ? "auto" : "smooth" });
  return { shown: found.map(f => f.ref), missing };
}

/**
 * Tool: highlight_elements { tabId?, refs, labels? }
 * Returns: { tabId, shown, missing } (refs drawn, refs no longer on the page). An empty refs list clears the page.
 */
export async function highlightElements(args = {}) {
  if (!args || typeof args !== "object") {
    throw new Error("Invalid arguments: expected an object");
  }
  const strings = v => Array.isArray(v) && v.every(s => typeof s === "string");
  if (!strings(args.refs) || args.refs.length > 10) {
    throw new Error("Invalid argument: refs must be a list of at most 10 element refs");
  }
  if (args.labels !== undefined && !strings(args.labels)) {
    throw new Error("Invalid argument: labels must be a list of strings");
  }
  const tab = await resolveTargetTab(args.tabId);
  const labels = (args.labels ?? []).map(l => l.slice(0, 120));
  const result = await executeScriptOnTab(tab, highlightInContent, [args.refs, labels]);
  if (args.refs.length && !result?.shown?.length) {
    throw new Error("None of these refs are on the page now (it may have changed or reloaded). Call get_accessibility_tree again for current refs.");
  }
  return { tabId: tab.id, ...result };
}

/**
 * Tool: search_history { query, maxResults?=20 }
 * Returns: [{ title, url, lastVisitTime }]
 */
export async function searchHistory(args = {}) {
  if (!args || typeof args !== "object") {
    throw new Error("Invalid arguments: expected an object");
  }
  if (typeof args.query !== "string") {
    throw new Error("Invalid argument: query must be a string");
  }

  let maxResults = 20;
  if (args.maxResults !== undefined && args.maxResults !== null) {
    if (
      typeof args.maxResults !== "number" ||
      !Number.isInteger(args.maxResults) ||
      args.maxResults <= 0
    ) {
      throw new Error(
        "Invalid argument: maxResults must be a positive integer"
      );
    }
    maxResults = args.maxResults;
  }

  const items = await chrome.history.search({
    text: args.query,
    maxResults,
  });

  return items.map((item) => ({
    title: item.title ?? "",
    url: item.url ?? "",
    lastVisitTime: item.lastVisitTime ?? 0,
  }));
}

// Length alone cannot detect same-size replacements. Scope that fallback to the current load;
// a restarted service worker also gets a fresh token rather than trusting an old helper entry.
const pdfLoads = new Map();
const PDF_CHECK_MS = 3_000, PDF_ANSWER_MS = 20_000, PDF_STALL_MS = 10_000, PDF_LOAD_MS = 40_000; // how long the site may take to say whether its PDF changed, to begin sending it, to send nothing in between, and in all (the helper stops waiting after 60 s)
const loadingTabs = new Set();
globalThis.chrome?.tabs?.onUpdated?.addListener((tabId, change, tab) => {
  if (change?.status === "loading") {
    loadingTabs.add(tabId);
    if (tab?.url) pdfLoads.delete(tab.url);
  } else if (change?.status === "complete") {
    loadingTabs.delete(tabId);
  }
});
globalThis.chrome?.tabs?.onRemoved?.addListener?.((tabId) => {
  loadingTabs.delete(tabId);
});

/**
 * Tool: fetch_document { tabId? }
 * Resolves the tab (active tab if omitted), detects if it is a PDF:
 * - Tab URL ends with .pdf (ignoring query/hash)
 * - Tab is showing Chrome's PDF viewer
 * - HEAD/GET reports content-type application/pdf
 *
 * Results:
 * - file:// -> { url, title, contentType: "application/pdf", filePath }
 * - http(s) -> { url, title, contentType, data: base64 } (capped at 48 MB)
 * - Not a PDF -> throws "This tab is not a PDF"
 */
export async function fetchDocument(args = {}) {
  if (args && typeof args !== "object") {
    throw new Error("Invalid arguments: expected an object");
  }
  const tab = await resolveTargetTab(args?.tabId);
  const url = tab.url || tab.pendingUrl || "";
  const title = tab.title || "";

  if (!url) {
    throw new Error("This tab is not a PDF");
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error("This tab is not a PDF");
  }

  // The page may show a file kept at another address. Until its first bytes say PDF, it can be any kind of file.
  const file = viewerFile(url), source = file?.url ?? url;
  if (file?.google) throw new Error("This tab is not a PDF");
  const isPdfExtension = !file && looksLikePdfPath(parsedUrl.pathname);
  const isViewerUrl =
    parsedUrl.protocol === "chrome-extension:" &&
    (parsedUrl.hostname === "mhjfbmdgcfjbbpaeojofohoefgiehjai" ||
      parsedUrl.pathname.toLowerCase().includes("pdf"));

  let isViewer = isViewerUrl;
  let docState = null;
  if (!file && !isViewer && !isPdfExtension) {
    docState = await inspectTabDocument(tab);
    isViewer = docState.isPdf;
  }

  // Handle file:// URL
  if (parsedUrl.protocol === "file:") {
    if (!isPdfExtension && !isViewer) {
      throw new Error("This tab is not a PDF");
    }
    // Windows is the shipped platform; elsewhere the helper needs the plain POSIX path (fileUrlToWindowsPath would give "\\tmp\\a.pdf").
    const filePath = /Windows/i.test(globalThis.navigator?.userAgent ?? "") ? fileUrlToWindowsPath(url) : decodeURIComponent(parsedUrl.pathname);
    return {
      url,
      title,
      contentType: "application/pdf",
      filePath,
    };
  }

  // Handle http: and https: URLs
  if (parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:") {
    const hasCachedPdf =
      (Array.isArray(args?.cachedUrls) && args.cachedUrls.includes(url)) ||
      Boolean(args?.cachedValidators && Object.prototype.hasOwnProperty.call(args.cachedValidators, url));
    if (!file && !isViewer && !isPdfExtension && !hasCachedPdf && isConfirmedHtmlDocument(tab, url, parsedUrl, docState)) {
      throw new Error("This tab is not a PDF");
    }
    const validatorOf = response => {
      const values = ["etag", "last-modified", "content-length"].map(name => response.headers.get(name));
      if (!values.some(Boolean)) return undefined;
      if (!values[0] && !values[1]) {
        if (!pdfLoads.has(url)) pdfLoads.set(url, crypto.randomUUID());
        values.push(pdfLoads.get(url));
      }
      return JSON.stringify(values);
    };
    let headCt = "", headValidator;
    try {
      const headResp = await fetch(source, { method: "HEAD", credentials: file?.credentials ?? "include", cache: "no-store", signal: AbortSignal.timeout(PDF_CHECK_MS) });
      if (headResp.ok) {
        headCt = (headResp.headers.get("content-type") || "").toLowerCase();
        headValidator = validatorOf(headResp);
      }
    } catch (err) {
      // No answer: a download would hang too, and this check runs before every lookup. Keep the copy that this load of the page gave.
      if (err?.name === "TimeoutError" && args?.cachedUrls?.includes?.(url) && args.cachedValidators?.[url]) return { url, title, contentType: "application/pdf", validator: args.cachedValidators[url], cached: true };
      // HEAD failed; fall back to GET rather than trusting an unvalidated cache entry.
    }
    if (!file && !isPdfExtension && !isViewer) {
      if (headCt.includes("application/pdf")) isViewer = true;
      // An ordinary web page: don't download it just to learn that.
      else if (headCt) throw new Error("This tab is not a PDF");
    }

    // Reuse converted bytes only when the server still reports the same validator.
    if (Array.isArray(args?.cachedUrls) && args.cachedUrls.includes(url) && headValidator && args.cachedValidators?.[url] === headValidator) {
      return { url, title, contentType: "application/pdf", validator: headValidator, cached: true };
    }

    let response;
    const slow = new AbortController();
    let timer;
    const allow = ms => { clearTimeout(timer); timer = setTimeout(() => slow.abort(), ms); };
    allow(PDF_ANSWER_MS);
    const total = setTimeout(() => slow.abort(), PDF_LOAD_MS), stop = () => { clearTimeout(timer); clearTimeout(total); };
    try {
      response = await fetch(source, { credentials: file?.credentials ?? "include", cache: "no-store", signal: slow.signal });
    } catch (err) {
      stop();
      // Seen with arxiv.org: one download hung for minutes while another at the same time took 0.3 s. The helper tries once more.
      if (slow.signal.aborted && (isPdfExtension || isViewer)) return { url, title, contentType: "application/pdf", tooLarge: true, slow: true };
      // An unreachable ordinary page (error page, offline server) is just "not a PDF"; only real PDFs report fetch failures.
      if (!isPdfExtension && !isViewer) throw new Error("This tab is not a PDF");
      throw new Error(`Failed to fetch document: ${err?.message || err}`);
    }

    if (!response.ok) {
      stop();
      if (!isPdfExtension && !isViewer) throw new Error("This tab is not a PDF");
      throw new Error(`Failed to fetch document (HTTP ${response.status} ${response.statusText})`);
    }

    const rawCt = response.headers.get("content-type") || "";
    const isPdfContentType = rawCt.toLowerCase().includes("application/pdf");

    if (!file && !isPdfExtension && !isViewer && !isPdfContentType) {
      stop();
      throw new Error("This tab is not a PDF");
    }

    // Chrome refuses native messages over 64 MiB, and base64 adds a third: larger PDFs must be opened from disk (file://) instead.
    const MAX_BYTES = 48 * 1024 * 1024;
    // Too big to pass over native messaging: the helper downloads it itself (public PDFs; no browser cookies there).
    const validator = validatorOf(response);
    const tooLarge = { url, title, contentType: "application/pdf", validator, tooLarge: true, ...(file && { downloadUrl: source }) };
    // A sign-in or error page served in place of the file isn't a document, and a video in Drive shouldn't be downloaded at all.
    const wrongKind = (bytes) => (file ? !isPdfBytes(bytes) : !isPdfContentType && /^\s*<(!doctype html|html)/i.test(new TextDecoder().decode(bytes.subarray(0, 256))));
    const contentLength = response.headers.get("content-length");
    if (contentLength) {
      const len = parseInt(contentLength, 10);
      if (!Number.isNaN(len) && len > MAX_BYTES) {
        stop();
        if (file && !isPdfContentType) throw new Error("This tab is not a PDF");
        await response.body?.cancel();
        return tooLarge;
      }
    }

    let uint8Array;
    try {
      if (response.body && typeof response.body.getReader === "function") {
        const reader = response.body.getReader();
        const chunks = [];
        let totalBytes = 0;
        while (true) {
          allow(PDF_STALL_MS); // a large file may take long, as long as it keeps coming
          const { done, value } = await reader.read();
          if (done) break;
          if (!totalBytes && value.byteLength && wrongKind(value)) {
            await reader.cancel();
            throw new Error("This tab is not a PDF");
          }
          totalBytes += value.byteLength;
          if (totalBytes > MAX_BYTES) {
            await reader.cancel();
            return tooLarge;
          }
          chunks.push(value);
        }
        uint8Array = new Uint8Array(totalBytes);
        let offset = 0;
        for (const chunk of chunks) {
          uint8Array.set(chunk, offset);
          offset += chunk.byteLength;
        }
      } else {
        const buffer = await response.arrayBuffer();
        if (buffer.byteLength > MAX_BYTES) {
          return tooLarge;
        }
        uint8Array = new Uint8Array(buffer);
        if (wrongKind(uint8Array)) throw new Error("This tab is not a PDF");
      }
    } catch (err) {
      if (slow.signal.aborted) return { ...tooLarge, slow: true };
      throw err;
    } finally {
      stop();
    }

    const base64Data = uint8ArrayToBase64(uint8Array);
    const contentType = isPdfContentType
      ? rawCt.split(";")[0]?.trim() || "application/pdf"
      : "application/pdf";

    return {
      url,
      title,
      contentType,
      validator,
      data: base64Data,
    };
  }

  // Any other protocol
  throw new Error("This tab is not a PDF");
}

const SCREENSHOT_MAX_EDGE = 2000; // as the panel's image attachments: small text stays legible at 2x device pixels

/**
 * Content script function for screenshot, run in every frame just before the capture: hides the guide's boxes (the model
 * should see the page, not our overlay) and returns the viewport rects of secret fields, which are painted over in the image.
 * A frame of another site can't know where it sits, so it names its top-level frame by index and the page gives that one's rect.
 */
function screenshotPrepInContent() {
  const hide = globalThis.__aispGuideHide;
  hide?.(true);
  // The rule of isSecretField in extractAccessibilityTreeInContent; keep them in step.
  const secret = (el) => el.type === "password" || (/password|one-time-code|cc-number|cc-csc|cc-exp/i.test(el.getAttribute("autocomplete") || "") && !(el.getAttribute("autocomplete") === "new-password" && /\b(search|address|city|zip)\b/i.test(el.placeholder))) ||
    /passw|pwd|cvv|cvc|card.?num|cc.?num|security.?code|one.?time.?code|social.?security|(^|[^a-z])(csc|ssn|otp|pin)([^a-z]|$)/i.test(
      [el.name, el.id, el.getAttribute("aria-label"), el.placeholder].filter(Boolean).join(" "));
  const rects = [];
  for (const el of document.querySelectorAll("input, select, textarea")) {
    if (!secret(el)) continue;
    const r = el.getBoundingClientRect(); // only the part inside the viewport
    const x = Math.max(0, r.left), y = Math.max(0, r.top), w = Math.min(innerWidth, r.right) - x, h = Math.min(innerHeight, r.bottom) - y;
    if (w > 0 && h > 0) rects.push({ x, y, w, h });
  }
  let outer = window;
  while (outer !== top && outer.parent !== top) outer = outer.parent;
  const frame = Array.from({ length: top.length }, (_, i) => top[i]).indexOf(outer); // -1 in the page itself, or inside a shadow root
  const frames = Array.from({ length: window === top ? length : 0 }, () => null);
  if (window === top) for (const el of document.querySelectorAll("iframe, frame, object, embed")) {
    const i = frames.findIndex((_, n) => window[n] === el.contentWindow);
    if (i >= 0) { const r = el.getBoundingClientRect(); frames[i] = { x: r.left, y: r.top, w: r.width, h: r.height }; }
  }
  return new Promise((resolve) => {
    const done = () => resolve({ vw: innerWidth, rects, frame, frames });
    if (!hide) return done();
    requestAnimationFrame(() => requestAnimationFrame(done)); // let the hidden boxes leave the screen first
    setTimeout(done, 200); // no animation frames while the window is covered by another
  });
}

/**
 * The visible pixels of `tab` as a data URL. captureVisibleTab takes a window, not a tab, so the image is discarded when
 * another tab or page is showing afterwards: it would be labelled, and its secret fields painted over, as the wrong page.
 * shortcut: a switch away and back within the capture is not noticed; upgrade by listening to tabs.onActivated.
 */
export async function captureTab(tab) {
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
  const now = await chrome.tabs.get(tab.id);
  if (!now.active || now.windowId !== tab.windowId || asLocalPdf(now).url !== asLocalPdf(tab).url) throw new Error(`Tab ${tab.id} changed while it was being captured, so the image was discarded. Try again.`);
  return dataUrl;
}

/**
 * Tool: screenshot { tabId? }
 * Returns: { tabId, url, width, height, mimeType, data } (width x height: the viewport; data: base64)
 */
export async function screenshot(args = {}) {
  if (args && typeof args !== "object") {
    throw new Error("Invalid arguments: expected an object");
  }
  const tab = await resolveTargetTab(args?.tabId);
  // captureVisibleTab sees only the selected tab of a window, so say why instead of capturing the wrong tab.
  const minimized = (await chrome.windows.get(tab.windowId)).state === "minimized";
  if (!tab.active || minimized) {
    throw new Error(`Tab ${tab.id} is not visible (${minimized ? "its window is minimized" : "another tab is showing in its window"}), so it cannot be captured. Ask the user to switch to it, then try again.`);
  }
  const found = await executeScriptOnTab(tab, screenshotPrepInContent, [], { allFrames: true }).catch(() => []); // PDF viewer, chrome:// pages: captured as they are
  const page = found.find((f) => f.frameId === 0)?.result;
  const masks = [...(page?.rects ?? [])];
  let dataUrl;
  try {
    // A frame that shows a secret field is painted over whole: only its place on the page is known.
    for (const f of found) if (f.frameId !== 0 && f.result?.rects.length) {
      const rect = page?.frames[f.result.frame];
      if (!rect) throw new Error("The page shows a password, card or code field in an embedded frame that can't be painted over, so no screenshot was taken. Read the page text instead.");
      masks.push(rect);
    }
    dataUrl = await captureTab(tab);
  } finally {
    if (page) await executeScriptOnTab(tab, () => globalThis.__aispGuideHide?.(false)).catch(() => {});
  }
  const shot = await (await fetch(dataUrl)).blob();
  const bmp = await createImageBitmap(shot);
  const s = bmp.width / page?.vw; // CSS px -> image px: one uniform factor, as panel.js cropRects
  const image = await encodeForModel(bmp, masks.length ? null : shot, (g, k) => {
    g.fillStyle = "#000";
    for (const r of masks) g.fillRect(Math.floor(r.x * s * k), Math.floor(r.y * s * k), Math.ceil(r.w * s * k) + 1, Math.ceil(r.h * s * k) + 1);
  });
  return { tabId: tab.id, url: tab.url || "", width: tab.width, height: tab.height, ...image };
}

/** Scales a picture down to what a model reads well, and gives { mimeType, data } in the smaller of two formats. Closes the bitmap. `png` is used as it is when nothing has to change. */
async function encodeForModel(bmp, png, paint) {
  try {
    const k = Math.min(1, SCREENSHOT_MAX_EDGE / Math.max(bmp.width, bmp.height));
    // In the panel, OffscreenCanvas.convertToBlob waits for idle time: seconds while the panel is hidden. A service worker doesn't wait, and has no document.
    const canvas = globalThis.document?.createElement("canvas") ?? new OffscreenCanvas(1, 1);
    canvas.width = Math.max(1, Math.round(bmp.width * k));
    canvas.height = Math.max(1, Math.round(bmp.height * k));
    const encode = async (type, quality) => canvas.toDataURL ? (await fetch(canvas.toDataURL(type, quality))).blob() : canvas.convertToBlob({ type, quality });
    const g = canvas.getContext("2d");
    g.fillStyle = "#fff"; // JPEG has no transparency and would show black
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    paint?.(g, k);
    if (k < 1 || !png) png = await encode("image/png");
    const jpg = await encode("image/jpeg", 0.85);
    const best = png.size <= jpg.size ? png : jpg; // PNG keeps text and line art crisp; JPEG wins on photos
    return { mimeType: best === png ? "image/png" : "image/jpeg", data: uint8ArrayToBase64(new Uint8Array(await best.arrayBuffer())) };
  } finally {
    bmp.close();
  }
}

/** Runs in the page: where each numbered picture (extractPageTextInContent) comes from. A canvas has no address, so it gives its pixels. */
function pictureSourcesInContent(numbers) {
  const list = globalThis.__aispPictures?.list ?? [];
  return numbers.map((number) => {
    const el = list[number - 1]?.deref();
    if (!el?.isConnected) return { number, error: "no picture with this number is on the page now; read the page text again for current numbers" };
    try {
      if (el.nodeName === "CANVAS") {
        const blank = document.createElement("canvas");
        blank.width = el.width; blank.height = el.height;
        const src = el.toDataURL();
        return src === blank.toDataURL() ? { number, error: "this drawing can't be read from the page; take a screenshot while it is in view" } : { number, src };
      }
    } catch {
      return { number, error: "the page protects this drawing; take a screenshot while it is in view" };
    }
    // A site that loads pictures late keeps a tiny stand-in in src until the picture scrolls into view.
    const waiting = el.nodeName === "IMG" && el.complete && (el.naturalWidth <= 2 || /placeholder[^/]*$/i.test(el.currentSrc));
    const late = el.naturalWidth > 2 && !waiting ? "" : el.dataset.src || el.dataset.original || el.dataset.srcset?.trim().split(/[\s,]/)[0] || "";
    if (waiting && !late && (el.naturalWidth || !el.currentSrc)) return { number, error: "it hasn't loaded yet: it loads once the page is scrolled to it. Then ask for it again" };
    const raw = el.nodeName === "IMG" ? late || el.currentSrc || el.src : /url\("?(.*?)"?\)/.exec(el.style.backgroundImage)?.[1];
    if (!raw) return { number, error: "it has no address" };
    return { number, alt: (el.getAttribute("alt") || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 200), src: new URL(raw, el.baseURI).href };
  });
}

/** Runs in the page, where an SVG picture can be drawn; a service worker can't decode one. */
function drawSvgInContent(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve(null);
    img.onload = () => {
      const w = img.naturalWidth || 1000, h = img.naturalHeight || 1000, k = 1600 / Math.max(w, h);
      const canvas = document.createElement("canvas");
      canvas.width = w * k; canvas.height = h * k;
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL());
    };
    img.src = src;
  });
}

/**
 * The pictures Chrome already holds for a tab, address -> Blob, out of a saved copy of the page (MHTML). This is the only way
 * to a picture that its site serves once. The saved HTML is dropped here: it can hold passwords and hidden codes.
 */
export async function savedPictures(tabId, wanted) {
  const found = new Map();
  try {
    // Chrome's first save after it starts often can't be read back (NotFoundError, seen in Chrome 159); saving again works.
    const save = async () => (await chrome.pageCapture.saveAsMHTML({ tabId })).arrayBuffer();
    const text = new TextDecoder("latin1").decode(await save().catch(save).catch(save));
    const boundary = /boundary="([^"]+)"/.exec(text.slice(0, 5000))?.[1];
    if (!boundary) return found;
    for (const part of text.split(`--${boundary}`)) {
      const split = part.indexOf("\r\n\r\n");
      const head = part.slice(0, split).replace(/\r\n[ \t]+/g, "");
      const type = /^content-type: *(image\/[\w.+-]+)/im.exec(head)?.[1], at = /^content-location: *(\S+)/im.exec(head)?.[1];
      if (!type || !wanted.has(at)) continue;
      const body = part.slice(split + 4);
      const bytes = /^content-transfer-encoding: *base64/im.test(head) ? atob(body.replace(/\s+/g, ""))
        : /^content-transfer-encoding: *quoted-printable/im.test(head) ? body.replace(/=\r\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))) : body; // SVG comes as text
      found.set(at, new Blob([Uint8Array.from(bytes, (c) => c.charCodeAt(0))], { type }));
    }
  } catch {} // Chrome can't save this page: its pictures are fetched instead
  return found;
}

const PAGE_IMAGES_MAX = 4; // per call
// shortcut: a public name that points at a local address isn't caught; only the network stack knows that.
const LOCAL_HOST = /^(localhost|.*\.(localhost|local|internal|lan)|0\.0\.0\.0|(127|10|192\.168|169\.254|172\.(1[6-9]|2\d|3[01]))\.[\d.]+|\[(::1?|f[cd].*|fe80.*|::ffff:.*)\])$/;

/**
 * Tool: get_page_images { images: [number], tabId? }
 * Returns: { tabId, url, images: [{ number, alt, mimeType, data } | { number, error }] }
 */
export async function getPageImages(args = {}) {
  const numbers = [...new Set(Array.isArray(args?.images) ? args.images : [])];
  if (!numbers.length || !numbers.every((n) => Number.isSafeInteger(n) && n > 0)) throw new Error("Invalid argument: images must list picture numbers from the page text, such as [3]");
  if (numbers.length > PAGE_IMAGES_MAX) throw new Error(`Invalid argument: at most ${PAGE_IMAGES_MAX} pictures per call`);
  const tab = await resolveTargetTab(args.tabId);
  const sources = await executeScriptOnTab(tab, pictureSourcesInContent, [numbers]);
  const wanted = new Set(sources.map((s) => s.src).filter((src) => /^(https?|file|blob):/.test(src ?? "")));
  const saved = wanted.size ? await savedPictures(tab.id, wanted) : new Map();
  const images = await Promise.all(sources.map(async ({ number, alt = "", src, error }) => {
    if (error) return { number, error };
    try {
      let blob = saved.get(src);
      if (!blob) {
        if (!/^(https?|data):/.test(src)) throw new Error("Chrome doesn't hold a copy of it");
        // Not loaded yet: further down the page. Cookies go only to the page's own site, so a page can't show the AI a picture from the user's account elsewhere.
        const { origin, hostname } = new URL(src), own = origin === new URL(tab.url).origin;
        if (!own && LOCAL_HOST.test(hostname)) throw new Error("its address is on the user's own network");
        const response = await fetch(src, { credentials: own ? "include" : "omit", signal: AbortSignal.timeout(15_000) });
        if (!response.ok) throw new Error(`its site answered ${response.status}`);
        blob = await response.blob();
      }
      if (/svg/.test(blob.type)) {
        const drawn = await executeScriptOnTab(tab, drawSvgInContent, [`data:image/svg+xml;base64,${uint8ArrayToBase64(new Uint8Array(await blob.arrayBuffer()))}`]);
        if (!drawn) throw new Error("it can't be drawn");
        blob = await (await fetch(drawn)).blob();
      }
      const bmp = await createImageBitmap(blob);
      // Numbered pictures show at 100 x 80 or more, so a file this small is a blank or blurred stand-in, often a CSS background.
      if (bmp.width < 50 && bmp.height < 50) { bmp.close(); return { number, error: "it hasn't loaded yet: it loads once the page is scrolled to it. Then ask for it again" }; }
      return { number, alt, ...(await encodeForModel(bmp)) };
    } catch (err) {
      return { number, error: `it could not be opened: ${err?.message || err}` };
    }
  }));
  if (images.every((i) => i.error)) throw new Error(images.map((i) => `Picture ${i.number}: ${i.error}.`).join(" "));
  return { tabId: tab.id, url: tab.url || "", images };
}

/**
 * Content script function for get_page_html, run in every frame: the live document as HTML, with closed shadow roots and
 * same-origin frames in place. Scripts, styles and the insides of drawings are left out; so is what the page keeps from the user's
 * eyes: secret and hidden fields' values, and tokens in attributes and addresses.
 */
function extractPageHtmlInContent(maxChars, selector, containing) {
  if (window !== top && window.frameElement) return { skip: true };
  const SKIP = /^(SCRIPT|STYLE|LINK|NOSCRIPT|TEMPLATE)$/, VOID = /^(AREA|BASE|BR|COL|EMBED|HR|IMG|INPUT|META|SOURCE|TRACK|WBR)$/;
  const HOST = /-|^(ARTICLE|ASIDE|BLOCKQUOTE|DIV|FOOTER|H[1-6]|HEADER|MAIN|NAV|P|SECTION|SPAN)$/;
  // The rule of isSecretField in extractAccessibilityTreeInContent; keep them in step.
  const secret = (el) => el.type === "password" || (/password|one-time-code|cc-number|cc-csc|cc-exp/i.test(el.getAttribute("autocomplete") || "") && !(el.getAttribute("autocomplete") === "new-password" && /\b(search|address|city|zip)\b/i.test(el.placeholder))) ||
    /passw|pwd|cvv|cvc|card.?num|cc.?num|security.?code|one.?time.?code|social.?security|(^|[^a-z])(csc|ssn|otp|pin)([^a-z]|$)/i.test(
      [el.name, el.id, el.getAttribute("aria-label"), el.placeholder].filter(Boolean).join(" "));
  const KEY = /csrf|xsrf|token|nonce|secret|passw|credential|signature|api[-_]?key|access[-_]?key|session[-_]?(id|key)|(^|[-_])(auth|sig|sid|jwt|otp|session)$/i;
  const escape = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const attributes = (el) => {
    let text = "";
    const field = /^(INPUT|SELECT|TEXTAREA)$/.test(el.nodeName);
    const hide = field ? el.type === "hidden" || secret(el) || (getComputedStyle(el).webkitTextSecurity || "none") !== "none" : el.nodeName === "META" && KEY.test(`${el.name} ${el.getAttribute("property")}`);
    for (const { name, value } of el.attributes) {
      if (/^(on|style$|nonce$|integrity$|srcdoc$)/.test(name)) continue;
      let v = value;
      if (KEY.test(name) || (hide && /^(value|content)$/.test(name)) || /eyJ[\w-]{10,}\.[\w-]{10,}/.test(v)) v = v && "[hidden]";
      else if (/^(href|src|action|poster|data-src)$/.test(name) && v && !v.startsWith("#")) try {
        const url = new URL(v, el.baseURI);
        if (/^(data|javascript|blob):/.test(url.protocol)) v = url.protocol;
        else {
          if (url.password) url.password = "";
          for (const part of ["search", "hash"]) url[part] = url[part].replace(/([?&#;])([^=&;]+)=([^&;]+)/g, (all, sep, k) => KEY.test(k) || /^(code|key|state)$/i.test(k) ? `${sep}${k}=[hidden]` : all);
          v = url.href;
        }
      } catch {}
      text += v ? ` ${name}="${escape(v).replace(/"/g, "&quot;")}"` : ` ${name}`;
    }
    return text;
  };
  const rootOf = (el) => el.shadowRoot || (HOST.test(el.nodeName) && el.namespaceURI?.endsWith("xhtml") ? chrome.dom.openOrClosedShadowRoot(el) : null);
  const mainShown = [...document.querySelectorAll("main, [role=main]")].some((el) => el.checkVisibility());
  const out = [];
  const write = (node, keep) => {
    if (node.nodeType === Node.TEXT_NODE) { out.push(escape(keep ? node.data : node.data.replace(/\s+/g, " "))); return; }
    if (node.nodeType !== Node.ELEMENT_NODE || SKIP.test(node.nodeName.toUpperCase())) return;
    const tag = node.localName, name = tag.toUpperCase();
    if (mainShown && getComputedStyle(node).display === "none" && node.querySelector("main, [role=main]")) return; // an earlier view, as in extractPageTextInContent
    out.push(`<${tag}${attributes(node)}>`);
    if (VOID.test(name)) return;
    if (name === "SVG") { out.push("</svg>"); return; } // its labels are in the page text
    if (name === "TEXTAREA" || name === "SELECT") {
      if (!secret(node) && (getComputedStyle(node).webkitTextSecurity || "none") === "none") for (const child of node.childNodes) write(child, true);
    } else {
      const root = rootOf(node);
      if (root) { out.push(`<template shadowrootmode="${root.mode}">`); for (const child of root.childNodes) write(child, keep); out.push("</template>"); }
      let inner = null;
      if (name === "IFRAME") try { inner = node.contentDocument?.documentElement; } catch {} // another site's frame is read by its own injection
      for (const child of name === "IFRAME" ? (inner ? [inner] : []) : node.childNodes) write(child, keep || name === "PRE");
    }
    out.push(`</${tag}>`);
  };
  if (selector) {
    // Matches inside components too; one inside another match is already written.
    const done = new Set(), words = (t) => t.replace(/\s+/g, " ").trim().toLowerCase(), wanted = words(containing);
    const search = (root) => {
      for (const el of root.querySelectorAll(selector)) {
        if (wanted && !words(`${el.textContent} ${el.getAttribute("aria-label") || ""} ${el.getAttribute("title") || ""}`).includes(wanted)) continue;
        for (let up = el.parentElement; up; up = up.parentElement) if (done.has(up)) { done.add(el); break; }
        if (!done.has(el)) { done.add(el); write(el, false); out.push("\n"); }
      }
      for (const el of root.querySelectorAll("*")) {
        const inner = rootOf(el);
        if (inner) search(inner);
        if (el.nodeName === "IFRAME") try { if (el.contentDocument) search(el.contentDocument); } catch {}
      }
    };
    try { search(document); } catch (err) { return { error: String(err?.message || err) }; }
  } else if (document.documentElement) write(document.documentElement, false);
  const html = out.join("").replace(/(\s)\s+(?=<)/g, "$1");
  return { title: document.title || "", url: window.location.href || "", text: html.slice(0, maxChars), totalChars: html.length };
}

/**
 * Tool: get_page_html { tabId?, selector?, containing?, offset? }
 * Returns: { title, url, html, truncated, totalChars, nextOffset? }
 */
export async function getPageHtml(args = {}) {
  const tab = await resolveTargetTab(args?.tabId);
  if (await isPdfTab(tab)) throw pdfTabError(tab);
  const offset = Math.max(0, args?.offset ?? 0);
  const frames = await executeScriptOnTab(tab, extractPageHtmlInContent, [offset + PAGE_TEXT_CHUNK, args?.selector || (args?.containing ? "a[href]" : ""), args?.containing ?? ""], { allFrames: true });
  const main = frames.find((f) => f.frameId === 0)?.result;
  if (main?.error) throw new Error(`Invalid argument: selector: ${main.error}`);
  const parts = [{ text: main?.text || "", totalChars: main?.totalChars || 0 }];
  for (const { frameId, result } of frames) {
    if (frameId === 0 || !result?.totalChars) continue;
    const header = `\n<!-- Frame: ${result.url} -->\n`;
    parts.push({ text: header + result.text, totalChars: header.length + result.totalChars });
  }
  const { text: html, ...range } = pageRange(parts, offset, PAGE_TEXT_CHUNK);
  return { title: main?.title || tab.title || "", url: tab.url || "", html, ...range };
}

/**
 * Runs in the page for inspect_page: its scripts, the requests it made, and the secret values it holds, which are only used to
 * take them out of what the tool returns. With `open`, the answer to one request, only from Chrome's own store: nothing is sent.
 */
async function pageInsidesInContent(open) {
  if (window !== top && (innerWidth < 80 || innerHeight < 25)) return null; // a frame that nobody sees
  const all = performance.getEntriesByType("resource"), data = (e) => /xmlhttprequest|fetch|beacon/.test(e.initiatorType);
  const secrets = [...document.querySelectorAll("input")].filter((i) => i.type === "password" || (i.type === "hidden" && /^(?=.*\d)\S{16,}$/.test(i.value)) || (getComputedStyle(i).webkitTextSecurity || "none") !== "none" ||
    /passw|pwd|cvv|cvc|csc|otp|ssn|one-time-code|cc-|card.?num|security.?code/i.test(`${/\b(search|address|city|zip)\b/i.test(i.placeholder) ? i.autocomplete.replace("new-password", "") : i.autocomplete} ${i.name} ${i.id}`)).map((i) => i.value).filter((v) => v.length > 3);
  for (const m of document.querySelectorAll("meta")) if (/csrf|xsrf|token|nonce/i.test(m.name) && m.content.length > 3) secrets.push(m.content);
  // Sites keep copies of their cookies in script data (seen on a real shop).
  try { for (const c of document.cookie.split("; ")) { const v = c.slice(c.indexOf("=") + 1); if (/^(?=.*\d).{12,}$/.test(v)) secrets.push(v, decodeURIComponent(v)); } } catch {}
  if (open) {
    const entry = all.findLast((e) => data(e) && e.name.includes(open));
    if (!entry) return { error: `no data request on this page has "${open}" in its address` };
    if (new URL(entry.name).origin !== location.origin) return { error: "that answer came from another site, so it can't be read" };
    try {
      const response = await fetch(entry.name, { cache: "only-if-cached", mode: "same-origin" });
      if (response.ok) return { secrets, answer: await response.text() };
    } catch {}
    return { error: "Chrome no longer has that answer" };
  }
  const code = [...document.scripts].filter((s) => !s.type || /javascript|module/.test(s.type));
  return {
    secrets, listed: all.length, url: location.href,
    // What the user sees on the elements that scripts know by id
    labels: Object.fromEntries([...document.querySelectorAll("[id]")].slice(0, 3000).filter((e) => /^(BUTTON|A|INPUT|SELECT|TEXTAREA|FORM)$/.test(e.nodeName)).map((e) =>
      [e.id, `${{ A: "link", INPUT: "field", TEXTAREA: "field", SELECT: "menu" }[e.nodeName] ?? e.nodeName.toLowerCase()}${((t) => t ? ` "${t}"` : "")((e.labels?.[0]?.textContent || e.getAttribute("aria-label") || (/^(BUTTON|A)$/.test(e.nodeName) ? e.textContent : e.placeholder) || "").replace(/\s+/g, " ").trim().slice(0, 60))}`])),
    inline: code.filter((s) => !s.src).map((s) => s.text).filter((t) => t.trim()),
    files: [...new Set([...code.map((s) => s.src), ...all.filter((e) => e.initiatorType === "script" || /\.m?js(\?|$)/.test(e.name)).filter((e) => !data(e)).map((e) => e.name)])].filter((u) => /^https?:/.test(u)),
    requests: all.filter((e) => e.responseStatus >= 400 || data(e)).map((e) => ({ url: e.name, status: e.responseStatus })),
  };
}

/** Runs in the page's own world for inspect_page: values with one of the words, in JSON blocks and in what the page's scripts keep on window. Never runs a getter. */
function findPageDataInPage(words, secretName) {
  const secret = new RegExp(secretName, "i"), found = [], seen = new WeakSet();
  let budget = 400_000; // values looked at, about 0.2 s
  const walk = (value, path, name, depth) => {
    if (budget-- < 0 || depth > 14 || found.length >= 40 || value == null || typeof value === "function" || secret.test(name)) return;
    if (typeof value !== "object" || seen.has(value) || value instanceof Node || value === window) return;
    seen.add(value);
    let keys; try { keys = Object.keys(value).slice(0, 3000); } catch { return; }
    // A value with one of the words comes with the other values of its record, such as the price beside a size.
    const plain = [], record = {};
    for (const key of keys) {
      let v; try { v = Object.getOwnPropertyDescriptor(value, key)?.value; } catch { continue; }
      if (v && typeof v === "object") walk(v, `${path}.${key}`, key, depth + 1);
      else if (/^(string|number|boolean)$/.test(typeof v) && v !== "" && !secret.test(key) && String(v).length < 5000 && !/^(data:|(https?:)?\/\/\S+\.(png|jpe?g|gif|svg|webp|avif|css|m?js)\b)|^(?=\S*\d)[\w-]{24,}$/.test(v)) plain.push([key, v]);
    }
    const hit = plain.filter(([k, v]) => words.some((w) => `${k} ${v}`.toLowerCase().includes(w)));
    if (!hit.length) return;
    const list = Array.isArray(value);
    for (const [k, v] of [...hit, ...(list ? [] : plain)].slice(0, 14)) record[k] = typeof v === "string" ? v.slice(0, 300) : v;
    found.push({ path, record: list ? Object.values(record) : record });
  };
  for (const s of document.querySelectorAll('script[type*="json" i]')) try { walk(JSON.parse(s.text), s.id || "JSON", "", 0); } catch {}
  // A fresh window tells the browser's own names from the page's.
  const frame = document.createElement("iframe");
  frame.style.display = "none";
  document.documentElement.append(frame);
  const own = new Set(Object.getOwnPropertyNames(frame.contentWindow ?? window));
  frame.remove();
  for (const key of Object.getOwnPropertyNames(window)) if (!own.has(key) && !/^(\d+$|dataLayer|goog|ga$|gtag|pbjs|apstag|OneTrust|Optanon|didomi|permutive|_satellite|utag|optimizely|newrelic|NREUM|_*sentry)/i.test(key)) walk(Object.getOwnPropertyDescriptor(window, key)?.value, key, key, 0);
  return found;
}

/** Takes keys, tokens and the page's own secret field values out of code and data. */
export function hideSecrets(text, secrets = []) {
  for (const s of secrets) text = text.replaceAll(s, "[hidden]");
  return text.replace(/\b(Bearer|Basic)\s+(?=\S*\d)[\w+/=.~-]{8,}/gi, "$1 [hidden]").replace(/eyJ[\w-]{10,}\.[\w-]{10,}(\.[\w-]*)?/g, "[hidden]")
    .replace(/((?:csrf|xsrf|token|nonce|secret|passw|credential|signature|api[-_]?key|access[-_]?key|session[-_]?id|authorization)[\w-]*\\?["']?\s*[:=]\s*\\?["'`])[^"'`\\\s]{6,}/gi, "$1[hidden]")
    .replace(/([?&](?:[\w-]*(?:token|key|secret|signature|auth|session)[\w-]*|sig|sid|code)=)[^&"'`\s]+/gi, "$1[hidden]")
    .replace(/\b(?=\w*\d)(?=\w*[a-z])\w{32,}\b/gi, "[hidden]");
}

/**
 * Runs in the page's own world. What the page knows of the buttons, links and fields whose words were asked about: the functions its
 * library keeps on them, the names its code could find them by, and what the HTML itself says they do.
 */
export function buttonsInPage(words) {
  const EVENT = /^(?:on|\$\$|__|__zone_symbol__)?(click|submit|change|input|press|keydown|mousedown|pointerdown|select|toggle|tap|openchange|valuechange|checkedchange|dblclick)/i;
  const squash = (t) => (t ?? "").replace(/\s+/g, " ").trim();
  const roots = [document];
  for (let i = 0; i < roots.length && i < 200; i++) for (const e of roots[i].querySelectorAll("*")) if (e.shadowRoot) roots.push(e.shadowRoot);
  const all = (selector) => roots.flatMap((r) => [...r.querySelectorAll(selector)]);
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2; };
  const label = (e) => squash(e.labels?.[0]?.innerText || e.getAttribute("aria-label") || e.innerText || e.title || (/^(submit|button|reset)$/.test(e.type) ? e.value : e.placeholder || e.name) || e.querySelector?.("img[alt],svg title")?.alt || e.querySelector?.("svg title")?.textContent);
  const score = (e) => { const t = label(e).toLowerCase(), id = `${e.id} ${e.name ?? ""}`.toLowerCase(); return Math.max(0, ...words.map((w) => t === w ? 4 : t.length < 200 && t.includes(w) ? (t.startsWith(w) ? 3 : 2) : id.includes(w) ? 1 : 0)); };
  let found = all("button,[role=button],[role=tab],[role=switch],[role=menuitem],[role=checkbox],input:not([type=hidden]),select,textarea,summary,a").filter((e) => seen(e) && score(e));
  if (!found.length) found = all("div,span,li,td,img,label,p").filter((e) => e.children.length < 4 && score(e) && seen(e) && getComputedStyle(e).cursor === "pointer");
  found.sort((a, b) => score(b) - score(a));

  const source = (f) => {
    for (let i = 0; i < 4; i++) { const inner = f.__sentry_original__ ?? f.__original ?? (typeof f.value === "function" ? f.value : undefined); if (typeof inner !== "function" || inner === f) break; f = inner; }
    try {
      for (let i = 0; i < 3 && /("__ngUnwrap__"\s*===?\s*[\w$]+|===?\s*("__ngUnwrap__"|Function))\)\s*\{?\s*return\b/.test(Function.prototype.toString.call(f)); i++) { const inner = f(/__ngUnwrap__/.test(Function.prototype.toString.call(f)) ? "__ngUnwrap__" : Function); if (typeof inner !== "function") break; f = inner; } // Angular's wrappers give back what they wrap when asked like this
      return Function.prototype.toString.call(f);
    } catch { return ""; }
  };
  // Vue 3 keeps the way from an element to its components only in its own tree: element -> what the components around it were given
  let vue;
  const parts = () => {
    if (vue) return vue;
    vue = new Map();
    const wanted = new Set(found.slice(0, 60)), todo = all("*").filter((e) => e._vnode).map((e) => [e._vnode, []]);
    for (let n = 0; todo.length && n < 60_000; n++) {
      const [node, around] = todo.pop();
      if (!node || typeof node !== "object") continue;
      if (node.component) todo.push([node.component.subTree, [...around, node.props].slice(-6)]);
      else if (wanted.has(node.el)) vue.set(node.el, around.toReversed());
      if (!node.component) for (const c of Array.isArray(node.children) ? node.children : node.ssContent ? [node.ssContent] : []) todo.push([c, node.el?.nodeType === 1 && typeof node.type === "string" ? [] : around]);
    }
    return vue;
  };
  const handlers = (el) => {
    const out = [], told = new Set(), drawnBy = [], given = [], around = [];
    // Functions that the components around the button hand down: where its handler calls onSave(…), this is what onSave does.
    const pass = (p) => { if (p && typeof p === "object" && !Array.isArray(p) && !(p instanceof Node)) for (const k of Object.keys(p).slice(0, 60)) { const v = Object.getOwnPropertyDescriptor(p, k)?.value; if (typeof v === "function" && /^(on|handle|set|toggle|open|close)[A-Z]/.test(k) && given.length < 24 && !given.some((g) => g.name === k)) { const src = source(v); if (src.length > 8 && src.length < 20_000 && !/\[native code\]/.test(src)) given.push({ name: k, src }); } } };
    const add = (f, type) => { if (typeof f !== "function" || out.length > 11) return; const src = source(f); if (src.length > 6 && !/\[native code\]|\{\s*\}$|_sentryCaptured|__ngNextListenerFn__/.test(src) && !told.has(src)) { told.add(src); out.push({ type, src }); } };
    const dig = (v, type, left = 3) => {
      if (typeof v === "function") return left && Array.isArray(v.value) ? dig(v.value, type, left - 1) : add(v, type);
      if (!v || typeof v !== "object" || !left || v instanceof Node) return;
      if (Array.isArray(v)) return v.slice(0, 20).forEach((x) => dig(x, type, left - 1));
      for (const k of ["handler", "value", "callback", "fn", "fns", "listener"]) try { dig(v[k], type, left - 1); } catch {}
    };
    const props = (p) => { for (const k in p) { const type = k.startsWith("on") && EVENT.exec(k)?.[1]; if (type) dig(p[k], type.toLowerCase()); } };
    for (let e = el, depth = 0; e && depth < 5 && e !== document.body; e = e.parentElement, depth++) {
      for (const key of Reflect.ownKeys(e)) {
        const name = String(key.description ?? key), v = e[key];
        if (!v) continue;
        if (/^__react(Props|EventHandlers)/.test(name)) props(v);
        else if (/^__react(Fiber|InternalInstance)/.test(name) && !depth) { // what the components around the button were given, and what they are
          for (let f = v.return, n = 0, own = true; f && n < 120; f = f.return, n++) {
            if (typeof f.type === "string") { own = false; continue; }
            if (own && n < 12) props(f.memoizedProps);
            const draws = [f.type, f.type?.render, f.type?.type, f.type?.type?.render].find((x) => typeof x === "function"), src = draws ? source(draws) : "";
            if (src) around.push(src);
            if (own && src.length > 40 && src.length < 60_000 && drawnBy.length < 8 && !drawnBy.includes(src)) drawnBy.push(src);
            if (n < 40) { pass(f.memoizedProps); pass(f.memoizedProps?.value); } // a context's value
          }
        }
        else if (name === "__vue__") { for (let c = v, n = 0; c && n < 4 && c.$el === e; c = c.$parent, n++) for (const k in c.$listeners) if (EVENT.test(k)) dig(c.$listeners[k], k); }
        else if (/^jQuery\d+/.test(name) && v.events) { for (const t in v.events) if (EVENT.test(t)) for (const h of v.events[t]) if (h.selector ? el.closest(h.selector) : !depth || t === "submit") add(h.handler, t); }
        else if (EVENT.test(name)) { if (!depth || !/^on/.test(name)) dig(v, EVENT.exec(name)[1].toLowerCase()); }
        else if (typeof v === "object" && !(v instanceof Node) && /vei|event|listen|^l$/i.test(name)) for (const k in v) if (EVENT.test(k)) dig(v[k], EVENT.exec(k)[1].toLowerCase());
      }
      for (const t of ["click", "submit", "change", "input", "mousedown"]) if ((!depth || t === "submit") && typeof e[`on${t}`] === "function") add(e[`on${t}`], t);
    }
    for (const p of parts().get(el) ?? []) { props(p); pass(p); }
    const page = window.jQuery?._data?.(document, "events") ?? {}; // jQuery handlers kept on the document for buttons added later
    for (const t of ["click", "change", "submit"]) for (const h of page[t] ?? []) if (h.selector) try { if (el.closest(h.selector)) add(h.handler, t); } catch {}
    for (const { src } of out) if (src.length < 100) { const from = around.find((t) => t.includes(src) && t.length < 60_000); if (from && !drawnBy.includes(from)) drawnBy.push(from); } // ()=>{open(true)} may be in a file often: the component says which one
    return { list: out.sort((a, b) => /^key/.test(a.type) - /^key/.test(b.type)), parts: drawnBy, given };
  };

  const buttons = [], told = new Set();
  for (const el of found.slice(0, 60)) {
    const kind = { A: "link", INPUT: /^(checkbox|radio|submit|button)$/.test(el.type) ? el.type === "submit" ? "button" : el.type : "field", TEXTAREA: "field", SELECT: "menu" }[el.nodeName] ?? (el.nodeName === "BUTTON" || el.getAttribute("role") === "button" ? "button" : "part");
    const attributes = [...el.attributes], keys = [], actions = [];
    const key = (k) => { if (/^[\w.-]{3,60}$/.test(k) && /[a-z]{3}/i.test(k) && !keys.includes(k)) keys.push(k); };
    if (!/[_:]r|\d{3}|:/.test(el.id)) key(el.id);
    for (const { name, value } of attributes) {
      if (!/^(data-|phx-|js)/.test(name) || /^data-(ga|gtm|analytics|track|qa|v)\b/.test(name)) continue;
      if (/test/.test(name)) { key(value); continue; } // only leads to the file
      if (/action$/.test(name)) for (const [, event, owner, method] of value.matchAll(/(?:([\w:]+)(?:@\w+)?->)?([\w-]+)[#.](\w+)/g)) actions.push({ event: event ?? "click", owner, method, near: attributes.filter((a) => a.name.startsWith(`data-${owner}-`)).flatMap((a) => a.name.endsWith("-target") ? a.value.split(/\s+/) : a.name.slice(owner.length + 6).split("-")[0]) });
      if (/^(phx-hook|data-(js|controller|module|component|behaviou?r|hook|widget|action|toggle|role))$/.test(name)) value.split(/[\s,]+/).forEach(key);
      if (name.length > 7 && !/^data-(value|name|type|title|text|state|id|index|label|slot|action|size|color|variant)$/.test(name)) { key(name); key(`dataset.${name.replace(/^data-/, "").replace(/-(\w)/g, (_, c) => c.toUpperCase())}`); }
    }
    // @click="save", data-bind="click: save", onclick="save(5)": the function's name is in the HTML
    for (const { name, value } of attributes) {
      const event = EVENT.exec(name.replace(/^(@|x-on:|v-on:|on:|wire:|ng-|\()/, ""))?.[1] ?? (name === "data-bind" ? /\b(click|submit|change)\s*:/.exec(value)?.[1] : undefined);
      if (event && !/^data-(?!bind)/.test(name)) for (const [, method] of (name === "data-bind" ? value.slice(value.indexOf(event) + event.length) : value).matchAll(/(?:^|[\s:.;($!])([a-z_$][\w$]{2,})(?=\s*(?:\(|$|,))/gi)) if (!/^(event|return|this|preventDefault|stopPropagation|if|console|log|window|true|false)$/.test(method) && actions.length < 5) actions.push({ event: event.toLowerCase(), owner: "", method, near: [] });
    }
    if (el.name) key(el.name);
    const classes = [...el.classList].filter((c) => !/[:[\]/!]|^(btn|button|active|hidden|flex|icon|link|open|is-|has-|text-|bg-|svelte-|css-)/.test(c)).map((c) => [document.getElementsByClassName(c).length, c]).filter(([n]) => n < 30).sort((a, b) => /^js-/.test(b[1]) - /^js-/.test(a[1]) || a[0] - b[0]);
    classes.slice(0, 5).forEach(([, c]) => key(c));

    // The element and those around it, so that a selector in the code can be tried on it
    const path = [];
    for (let e = el; e && path.length < 10; e = e.parentElement ?? e.getRootNode().host) path.push({ tag: e.localName, id: e.id, classes: [...e.classList], attributes: Object.fromEntries([...e.attributes].slice(0, 30).map((a) => [a.name, a.value.slice(0, 80)])) });

    // What the HTML alone makes it do
    const own = attributes.filter(({ name, value }) => value && (/^(on|hx-|x-|@|:|v-|wire:|ng-|data-(bind$|bs-|toggle|target|confirm|method|remote|turbo|dismiss|clipboard)|popovertarget|command|formaction|required|pattern|min|max|step|maxlength|accept|download)/.test(name))).map(({ name, value }) => `${name}="${value.slice(0, 160)}"`);
    const html = [el.disabled && "greyed out now", el.required && "must be filled in", ...own.slice(0, 8)].filter(Boolean);
    if (el.nodeName === "A" && el.getAttribute("href") && !/^(#|javascript:)/.test(el.getAttribute("href"))) html.push(`opens ${el.href.slice(0, 200)}`);
    else if (el.nodeName === "A" && el.hash.length > 1) { const to = document.getElementById(decodeURIComponent(el.hash.slice(1))); if (to) html.push(`jumps to the part of this page with the id "${to.id}"${/^H\d$/.test(to.nodeName) ? ` (${label(to).slice(0, 60)})` : ""}`); }
    // Pop-ups say so themselves, whatever they are made with
    const pops = { true: "menu", menu: "menu", listbox: "list", dialog: "dialog", tree: "tree", grid: "grid" }[el.getAttribute("aria-haspopup")], open = el.getAttribute("aria-expanded"), part = el.getRootNode().getElementById?.(el.getAttribute("aria-controls") ?? "");
    if (pops || open) html.push(`opens or closes ${pops ? `a ${pops}` : part?.getAttribute("aria-label") ? `"${part.getAttribute("aria-label").slice(0, 60)}"` : "a part of the page"}${open ? ` (now ${open === "true" ? "open" : "closed"})` : ""}`);
    else if (el.getAttribute("role") === "tab") html.push(`brings its tab to the front${el.getAttribute("aria-selected") === "true" ? " (it is in front now)" : ""}`);
    // Gradio keeps on the page which Python function each part runs, and with what
    const gradio = window.gradio_config;
    if (gradio?.dependencies) {
      const all = gradio.components ?? [], mark = +/^component-(\d+)$/.exec(el.closest("[id^=component-]")?.id)?.[1], same = all.filter((c) => c.type === "button" && c.props?.value === label(el)), component = mark || (same.length === 1 ? same[0].id : -1);
      const named = (ids) => ids.map((id) => { const c = all.find((c) => c.id === id); return c?.props?.label ? `"${c.props.label}"` : c?.type; }).filter(Boolean).slice(0, 8).join(", ") || "nothing";
      for (const d of gradio.dependencies.filter((d) => d.targets?.some(([id]) => id === component)).slice(0, 4)) html.push(`on ${d.targets.find(([id]) => id === component)[1]} ${d.backend_fn === false || d.js ? `runs a script on the page${d.js?.length < 100 ? ` (${d.js.replace(/\s+/g, " ").trim()})` : ""}` : `runs the server's function "${d.api_name || "unnamed"}"`} with ${named(d.inputs ?? [])} and puts the answer in ${named(d.outputs ?? [])}`);
    }
    if (el.form && /^(submit|image)$/.test(el.type)) {
      const must = [...el.form.elements].filter((f) => f.willValidate && (f.required || f.pattern || f.min || f.max || f.minLength > 0)).slice(0, 12).map((f) => `${label(f).slice(0, 40) || f.name}${[f.required && " must be filled in", f.pattern && ` must match ${f.pattern}`, f.min && ` at least ${f.min}`, f.max && ` at most ${f.max}`, f.minLength > 0 && ` at least ${f.minLength} characters`].filter(Boolean).join(",")}`);
      html.push(`sends its form by ${el.form.method.toUpperCase()} to ${(el.form.getAttribute("action") || "this address").slice(0, 200)}${must.length && !el.form.noValidate ? ` (checked first: ${must.join("; ")})` : ""}`);
    }
    const { list, parts, given } = handlers(el), name = `${kind} "${label(el).slice(0, 60)}"`, sign = JSON.stringify([name, list, html]);
    if (told.has(sign)) continue;
    told.add(sign);
    buttons.push({ name, handlers: list, parts, given, keys: keys.slice(0, 14), actions, html, path });
    if (buttons.length > 5) break;
  }
  return buttons;
}

/**
 * Tool: inspect_page { tabId?, find?, open? }: what Chrome's Inspect shows behind the page and the pages embedded in it.
 * Returns: text, facts instead of code (script-facts.js). Cookies and stored site data are never read; console messages can't be, once the page has loaded.
 */
export async function inspectPage(args = {}) {
  const words = String(args?.find ?? "").toLowerCase().split("|").map((w) => w.trim()).filter(Boolean);
  const tab = await resolveTargetTab(args?.tabId);
  if (await isPdfTab(tab)) throw pdfTabError(tab);
  const parts = (await executeScriptOnTab(tab, pageInsidesInContent, [args?.open || ""], { allFrames: true })).filter((f) => f.result).sort((a, b) => a.frameId - b.frameId);
  const [main, ...frames] = parts.map((f) => f.result), page = (main.error && frames.find((f) => f.answer !== undefined)) || main; // the page itself, then what is embedded in it
  if (page.error) throw new Error(`Invalid argument: open: ${page.error}.`);
  const clean = (text) => hideSecrets(text, parts.flatMap((f) => f.result.secrets ?? []));
  if (page.answer !== undefined) {
    let text = page.answer;
    try { text = tableText(JSON.parse(text), "", 1000); } catch {}
    const rows = text.split("\n");
    if (words.length && rows.length > 5) text = rows.filter((l, i) => !i || words.some((w) => l.toLowerCase().includes(w))).join("\n");
    return clean(text.slice(0, 20_000)) + (text.length > 20_000 ? `\n[cut at 20,000 of ${text.length} characters; pass find to get only the rows with those words]` : "");
  }

  const all = (what) => [main, ...frames].flatMap((f) => f[what]), scripts = all("inline").map((text) => ({ src: "", text }));
  await Promise.all([...new Set(all("files"))].slice(0, 200).map(async (src) => {
    let text = "";
    try {
      // As for pictures: cookies only to the page's own site, and never a local address of another one.
      const { origin, hostname } = new URL(src), own = origin === new URL(tab.url).origin;
      if (own || !LOCAL_HOST.test(hostname)) {
        const response = await fetch(src, { credentials: own ? "include" : "omit", signal: AbortSignal.timeout(10_000) });
        if (response.ok && !/html/.test(response.headers.get("content-type") ?? "")) text = await response.text();
      }
    } catch {}
    scripts.push({ src, text });
  }));
  const out = [`Behind the page ${tab.url || ""}${frames.length ? `\nand what is embedded in it: ${[...new Set(frames.map((f) => clean(f.url.split("?")[0].slice(0, 120))))].slice(0, 8).join(", ")}` : ""}`], site = new URL(tab.url).origin;
  const requests = all("requests"), failed = requests.filter((r) => r.status >= 400), others = requests.filter((r) => !(r.status >= 400));
  const lines = (list) => [...new Set(list)].slice(0, 25).join("\n");
  if (!page.listed) out.push("This site cleared Chrome's list of its requests, so it isn't known whether any failed.");
  else out.push(failed.length ? `Requests that failed:\n${lines(failed.map((r) => `${r.status} ${clean(r.url.slice(0, 220))}`))}` : "No listed request failed.");
  const own = others.filter((r) => r.url.startsWith(site)), away = others.filter((r) => !r.url.startsWith(site));
  const once = [...new Map(own.map((r) => [new URL(r.url).pathname, r])).values()]; // the same address with another query counts once
  if (own.length) out.push(`Data it fetched from its own site:\n${lines(once.map((r) => clean(r.url.slice(site.length, 200))))}`);
  if (away.length) out.push(`Other sites it fetched data from or sent data to:\n${lines(away.map((r) => { const u = new URL(r.url); return u.host + (u.pathname.length < 60 ? u.pathname : ""); }))}`);
  if (page.listed >= 250) out.push("Chrome may have stopped listing requests after the first 250.");
  const hosts = new Map();
  for (const { src } of scripts) if (src && !src.startsWith(site)) { const u = new URL(src); hosts.set(u.host, [...(hosts.get(u.host) ?? []), u.pathname.split("/").at(-1)]); }
  if (hosts.size) out.push(`Other sites it loads code from:\n${[...hosts].slice(0, 30).map(([host, files]) => words.length ? host : `${host}: ${[...new Set(files)].slice(0, 4).join(", ")}${files.length > 4 ? ", …" : ""}`).join(words.length ? ", " : "\n")}`);

  // The page's own code is usually in the small files, libraries in the large ones. A large file is read only when it has one of the words,
  // or leads to a button asked about: first the files with a function that the page keeps on it, then those with a name the button has.
  const seen = new Map(parts.map((f) => [f.frameId, f.result.url])), inFrames = async (func, given) => (await executeScriptOnTab(tab, func, given, { allFrames: true, world: "MAIN" }).catch(() => [])).filter((f) => seen.has(f.frameId)).flatMap((f) => (f.result ?? []).map((x) => ({ ...x, frame: f.frameId ? new URL(seen.get(f.frameId)).host || "this site" : "" })));
  const buttons = words.length ? (await inFrames(buttonsInPage, [words])).slice(0, 8).map((b) => b.frame ? { ...b, name: `${b.name} (embedded, ${b.frame})` } : b) : [];
  const sources = buttons.flatMap((b) => b.handlers.map((h) => h.src)), keys = [...new Set([...buttons.flatMap((b) => b.path.filter((e) => e.tag.includes("-")).map((e) => `["${e.tag}"`)), ...buttons.flatMap((b) => [...b.keys, ...b.actions.map((a) => a.method), ...b.path.slice(0, 4).flatMap((e) => [e.id, ...e.classes.filter((c) => /^[\w-]{6,}$/.test(c))]).filter(Boolean)])])];
  const rank = (text) => sources.some((src) => text.includes(src)) ? 0 : keys.some((k) => text.includes(k)) ? 1 : 2;
  const facts = [], stop = Date.now() + 3000;
  // Of a very large file only the parts with the button's code are read. One that trips it up must not cost the others.
  const quoted = (text, words) => { // each word as it is in the file's texts, not in its code
    const low = text.toLowerCase(), out = [];
    for (const w of words) for (let i = low.indexOf(w), n = 0, tries = 0; i >= 0 && n < 4 && tries < 300; i = low.indexOf(w, i + 1), tries++) if (/["'`>][^"'`<>\n]{0,40}$/.test(text.slice(Math.max(0, i - 41), i))) { out.push([text.slice(Math.max(0, i - 41), i + w.length), text.slice(i, i + w.length)]); n++; }
    return out;
  };
  const read = (text, options) => { try { return scriptFacts(text.length < 5_000_000 ? text : narrow(text, [...sources, ...(options.buttons ?? []).flatMap((b) => [...(b.given ?? []).map((g) => g.src), ...(b.parts ?? []).flatMap((p) => b.handlers.filter((h) => p.includes(h.src)).map((h) => [p, h.src]))]), ...keys.filter((k) => k.length > 5), ...quoted(text, options.words ?? [])], stop), options); } catch { return null; } };
  let unread = 0, big = 0, lost = 0, dropped = 0;
  for (const { text, src, order } of scripts.map((s) => ({ ...s, order: rank(s.text) })).sort((a, b) => a.order - b.order || a.text.length - b.text.length)) {
    if (!text) { lost++; continue; }
    const low = text.toLowerCase();
    if (text.length >= 40_000 && order === 2 && !words.some((w) => low.includes(w))) { big++; continue; }
    const found = Date.now() < stop ? read(text, { words, labels: page.labels, buttons, src, stop }) : null;
    if (found) facts.push(...found); else unread++;
    await new Promise((resolve) => setTimeout(resolve)); // the panel's other work goes on between files
  }
  // A handler written in the HTML, or made while the page runs, is in no file: the page's own copy is read.
  buttons.forEach((b, i) => { if (!facts.some((f) => f.button === i)) for (const h of b.handlers.slice(0, 3)) facts.push(...(read(`(${h.src})`, { buttons: [{ ...b, handlers: [h], keys: [], actions: [] }] }) ?? read(`({${h.src}})`, { buttons: [{ ...b, handlers: [h], keys: [], actions: [] }] }) ?? []).filter((f) => f.button === 0).map((f) => ({ ...f, button: i }))); });
  // Where a handler calls onSave(…) or tells the parts around it "save", what the part around it does then.
  const given = new Map(facts.filter((f) => f.kind === "given").map((f) => [`${f.button} ${f.name}`, f.text]));
  for (let n = facts.length; n--;) if (facts[n].kind === "given") facts.splice(n, 1);
  // Of the handlers found by name, only those with the closest match: the button's own id before a class that many have.
  buttons.forEach((_, i) => { const best = Math.min(...facts.filter((f) => f.button === i).map((f) => f.rank)); for (let n = facts.length; n--;) if (facts[n].button === i && facts[n].rank > best) facts.splice(n, 1); });
  for (const f of facts) if (f.button !== undefined) for (const [, call, event] of f.text.matchAll(/\b((?:on|handle|set|toggle|open|close)[A-Z]\w*)\(|tells the parts around it "([\w:-]+)"/g)) {
    const name = call ?? `on${event[0].toUpperCase()}${event.slice(1).replace(/-(\w)/g, (_, c) => c.toUpperCase())}`, key = `${f.button} ${name}`, src = buttons[f.button].given?.find((g) => g.name === name)?.src;
    if (!src) continue;
    if (!given.has(key) && Date.now() < stop) for (const { text } of scripts) if (text.includes(src)) { given.set(key, (read(text, { buttons: [{ name: "", handlers: [], keys: [], actions: [], given: [{ name, src }] }], stop }) ?? []).find((g) => g.kind === "given")?.text ?? ""); break; }
    if (given.get(key) && !f.text.includes(`\n${name}, `) && !f.text.includes(given.get(key))) f.text += `\n${name}, in the part of the page around it:\n${given.get(key)}`;
  }
  const told = buttons.filter((b) => b.html.length);
  if (told.length) out.push(clean(`In the page's HTML:\n${told.map((b) => `- ${b.name}: ${b.html.join(", ")}`).join("\n")}`));
  // Nothing found for a button: the nearest code itself, so that a miss is never silent.
  const known = (b, i) => facts.some((f) => f.button === i || (f.kind === "action" && f.text.startsWith("On ") && f.text.split("\n")[0].includes(b.name.slice(b.name.indexOf('"')))));
  const missed = buttons.filter((b, i) => (b.handlers.length || b.actions.length || !b.html.length) && !known(b, i));
  if (missed.length) {
    const near = (b) => { for (const k of [...b.handlers.map((h) => h.src), ...b.actions.map((a) => a.method), ...b.keys]) for (const { text } of scripts) { const at = text.indexOf(k); if (at >= 0) return text.slice(Math.max(0, at - 100), at + 300).replace(/\s+/g, " "); } };
    out.push(clean(missed.slice(0, 3).map((b) => { const code = near(b); return `What ${b.name} does couldn't be worked out.${code ? ` The nearest code: ${code}` : ""}`; }).join("\n")).slice(0, 1500));
  }
  const ORDER = { action: 0, shown: 0, load: 1, function: 2, table: 3, message: 4 };
  const most = words.length ? 5000 : 3000;
  let left = most, aside = buttons.some(known) ? 400 : words.length ? 1200 : most; // aside: for facts without any of the words
  for (let { text, hit } of facts.sort((a, b) => Math.sign(b.hit) - Math.sign(a.hit) || ORDER[a.kind] - ORDER[b.kind] || b.hit - a.hit)) {
    if (text.length > 2500) text = `${text.slice(0, 2500)}… [cut]`;
    if (text.length > (hit ? left : Math.min(left, aside))) { if (hit || !words.length) dropped++; continue; }
    if (!hit) aside -= text.length;
    left -= text.length;
    out.push(clean(text));
  }
  const omitted = [dropped && `${dropped} more facts (use more exact words)`, big && !words.length && `${big} large script files (pass find to search them)`, unread && `${unread} scripts that can't be summarised`, lost && `${lost} script files that can't be read`].filter(Boolean);
  if (omitted.length) out.push(`Left out: ${omitted.join(", ")}.`);
  if (words.length) {
    // Records from one list become one table.
    const lists = new Map();
    for (const { path, record } of await inFrames(findPageDataInPage, [words, INSPECT_SECRET])) {
      const list = Array.isArray(record) ? path : path.replace(/\.\d+$/, "");
      lists.set(list, [...(lists.get(list) ?? []), record]);
    }
    if (lists.size) out.push(clean(`Data the page keeps:\n${[...lists].map(([path, records]) => tableText(records.length > 1 ? records : records[0], path)).join("\n").slice(0, 4000)}`));
    if (!lists.size && !told.length && !facts.some((f) => f.hit)) out.push("None of these words are in the page's scripts or data.");
  }
  return out.join("\n\n");
}

/**
 * Executes a browser tool by name.
 * Never throws out of service worker when called safely.
 */
export async function executeTool(tool, args = {}) {
  if (typeof tool !== "string") {
    throw new Error("Invalid tool name: expected a string");
  }

  if (ACTION_TOOLS.has(tool)) return await actionTool(tool, args);
  if (tool === "describe_action") return await describeActionTool(args);

  switch (tool) {
    case "list_tabs":
      return await listTabs(args);
    case "get_page_text":
      return await getPageText(args);
    case "find_in_page":
      return await findInPage(args);
    case "get_selection":
      return await getSelection(args);
    case "get_accessibility_tree":
      return await getAccessibilityTree(args);
    case "search_history":
      return await searchHistory(args);
    case "fetch_document":
      return await fetchDocument(args);
    case "screenshot":
      return await screenshot(args);
    case "get_page_images":
      return await getPageImages(args);
    case "get_page_html":
      return await getPageHtml(args);
    case "inspect_page":
      return await inspectPage(args);
    case "highlight_elements":
      return await highlightElements(args);
    default:
      throw new Error(`Unknown tool: "${tool}".`);
  }
}
