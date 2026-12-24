// Safe markdown -> DOM parser with MathML (Temml) support.
// Model output is untrusted: only Temml's MathML output is inserted via template;
// all other text is added via textContent / text nodes.

// Temml (~480 KB) loads right after the panel is up instead of delaying every open; until then math shows as TeX.
let temml = globalThis.temml;
export const mathReady = temml ? Promise.resolve() : import("./vendor/temml.mjs").then((m) => { temml = m.default; });

export const el = (tag, cls, ...kids) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...kids);
  return e;
};

/** Copies text for a "Copy" button, which reads "Copied" for a moment. */
export function copyFrom(btn, text) {
  const done = () => { btn.textContent = "Copied"; setTimeout(() => { btn.textContent = "Copy"; }, 1500); };
  const copy = navigator.clipboard?.writeText ? navigator.clipboard.writeText(text) : Promise.reject();
  copy.then(done).catch(() => {
    try {
      const ta = el("textarea");
      ta.value = text;
      ta.style.cssText = "position:fixed;opacity:0";
      document.body.append(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      done();
    } catch {}
  });
}

export function safeUrl(s) {
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

function renderMath(tex, displayMode) {
  try {
    let mathml = temml.renderToString(tex.trim(), { displayMode, throwOnError: true, trust: false });
    mathml = mathml.replace(/<mo>(&gt;|>)(<\/mo>)/g, "<mo>$1&#x200b;$2");
    const tmpl = document.createElement("template");
    tmpl.innerHTML = mathml;
    tmpl.content.firstElementChild?.setAttribute("data-tex", tex.trim()); // the source, so the quality bench reads math as TeX
    return tmpl.content;
  } catch {
    // TeX that Temml can't parse (or Temml not loaded yet) reads as its source, not as a "ParseError: ..." message.
    return el("code", "math-source", tex.trim());
  }
}

// Inline tokens, in match order:
// 1. inline code `...`
// 2. display math \[...\]
// 3. display math $$...$$
// 4. inline math \(...\)
// 5. inline math $...$ (no space after opening $, no space before closing $)
// 6. bold **...**
// 7. italic *...*
// 8. strikethrough ~~...~~
// 9. citation [p. N] / [pp. N-M] / [p. N | d-<12hex>] / [pp. N–M | d-<12hex>]
// 10. link [text](url)
//
// The rules are the ones the single INLINE regex used to express, but a failure
// now costs O(1) instead of rescanning to the end of the text: each delimiter's
// closer is looked up in a table of "next closer from here" positions built in
// one backward pass, so an unmatched `*a *a ...` run stops being quadratic.
const SPACE = /\s/;
const DIGIT = /\d/;
const ESCAPABLE = /[!-/:-@[-`{-~]/; // ASCII punctuation
const WORD = /[*\w]/;
const CITATION = /\[(pp?\.\s*\d+(?:\s*[\u2013\u2014\-]\s*\d+)?)(?:\s*\\?\|\s*(d-[0-9a-fA-F]{12}))?\](?!\()/y;
export const CITATION_ALIAS_KEY = /^d-[0-9a-f]{12}$/;
const MAX_CITATION_PAGE = 1_000_000;
const WEB_CITATION = /\[(w-(?:0|[1-9]\d*)):\s*([^\[\]\r\n]{1,240})\](?!\()/y;
const WEB_SOURCE_KEY = /^w-(?:0|[1-9]\d*)$/;
export const WEB_SOURCE_STATUSES = new Set(["included", "partial", "unavailable"]);
const MAX_WEB_QUOTE_LEN = 240;

export function isValidWebSourceKey(key) {
  if (!WEB_SOURCE_KEY.test(key) || key.length > 18) return false;
  return Number.isSafeInteger(Number(key.slice(2)));
}

export function safeWebSourceUrl(s) {
  if (typeof s !== "string") return null;
  const trimmed = s.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (u.username || u.password) return null;
    return u.href;
  } catch {
    return null;
  }
}

function normalizeWebQuote(raw) {
  if (typeof raw !== "string") return "";
  return raw.replace(/\s+/g, " ").trim().slice(0, MAX_WEB_QUOTE_LEN);
}

function encodeTextFragment(phrase) {
  return encodeURIComponent(phrase).replace(/-/g, "%2D");
}

function safeWebCitationUrl(s, quote) {
  const base = safeWebSourceUrl(s);
  const phrase = normalizeWebQuote(quote);
  if (!base || !phrase) return null;
  try {
    const u = new URL(base);
    u.hash = `:~:text=${encodeTextFragment(phrase)}`;
    return u.href;
  } catch {
    return null;
  }
}

function getWebCitationContext(ctx) {
  if (!ctx || typeof ctx !== "object" || ctx.webSources === undefined) return null;
  const sources = new Map();
  const raw = ctx.webSources;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const key of Object.keys(raw)) {
      if (!isValidWebSourceKey(key)) continue;
      const entry = raw[key];
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const status = WEB_SOURCE_STATUSES.has(entry.status) ? entry.status : null;
      const title = typeof entry.title === "string" ? entry.title.trim().slice(0, 500) : "";
      const url = status === "included" || status === "partial" ? safeWebSourceUrl(entry.url) : null;
      sources.set(key, { id: key, title, url, status });
    }
  }
  return sources;
}

function resolveWebCitation(sourceId, quote, sources) {
  if (!isValidWebSourceKey(sourceId)) return { sourceId, source: null, targetUrl: null };
  const source = sources.get(sourceId) ?? null;
  const targetUrl = source && (source.status === "included" || source.status === "partial") && source.url
    ? safeWebCitationUrl(source.url, quote)
    : null;
  return { sourceId, source, targetUrl };
}

function parseCitationPage(label) {
  const nums = label.match(/\d+/g);
  if (!nums || !nums.length) return null;
  let first = null;
  for (const raw of nums) {
    const trimmed = raw.replace(/^0+/, "");
    if (!trimmed || trimmed.length > 7) return null;
    const value = Number(trimmed);
    if (!Number.isSafeInteger(value) || value < 1 || value > MAX_CITATION_PAGE) return null;
    if (first === null) first = String(value);
  }
  return first;
}

function safeCitationUrl(s, pageNum) {
  if (typeof s !== "string") return null;
  const trimmed = s.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "http:" && u.protocol !== "https:" && u.protocol !== "file:") return null;
    u.hash = `page=${pageNum}`;
    return u.href;
  } catch {
    return null;
  }
}

function getCitationContext(ctx) {
  if (typeof ctx === "string") return { docUrl: ctx, hasExplicitSources: false, sources: null };
  if (!ctx || typeof ctx !== "object") return { docUrl: null, hasExplicitSources: false, sources: null };
  const docUrl = typeof ctx.docUrl === "string" ? ctx.docUrl : null;
  if (ctx.citationSources === undefined) return { docUrl, hasExplicitSources: false, sources: null };
  const sources = new Map();
  const raw = ctx.citationSources;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const key of Object.keys(raw)) {
      if (!CITATION_ALIAS_KEY.test(key)) continue;
      const entry = raw[key];
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      sources.set(key, {
        id: key,
        url: typeof entry.url === "string" ? entry.url : null,
        title: typeof entry.title === "string" ? entry.title.trim() : "",
      });
    }
  }
  return { docUrl, hasExplicitSources: true, sources };
}

function resolveCitation(pageLabel, rawAlias, info) {
  const pageNum = parseCitationPage(pageLabel);
  let source = null;
  let url = null;
  let ambiguous = false;

  if (rawAlias) {
    const alias = rawAlias.toLowerCase();
    source = info.hasExplicitSources ? (info.sources.get(alias) ?? null) : null;
    url = source?.url ?? null;
  } else if (info.hasExplicitSources) {
    if (info.sources.size === 1) {
      source = info.sources.values().next().value;
      url = source.url;
    } else if (info.sources.size > 1) {
      ambiguous = true;
    }
  } else {
    url = info.docUrl;
  }

  const targetUrl = pageNum && url ? safeCitationUrl(url, pageNum) : null;
  return { pageNum, source, targetUrl, ambiguous };
}
const DELIMITER = /[`\\$*~\[]/;
// `[^x\n]` token bodies only stop at a newline; `.` bodies stop at any line terminator.
const NEWLINE = /\n/;
const LINE_BREAK = /[\n\r\u2028\u2029]/;

// table[i] = nearest j >= i whose token matches `hit`, or -1. `brk` bounds the
// search to the current line, since those tokens cannot contain a line break.
function closerTable(text, hit, brk) {
  const n = text.length;
  const table = new Int32Array(n + 1).fill(-1);
  let nearest = -1;
  for (let i = n - 1; i >= 0; i--) {
    if (brk && brk.test(text[i])) nearest = -1;
    else if (hit(text, i)) nearest = i;
    table[i] = nearest;
  }
  return table;
}

const isBacktick = (t, i) => t[i] === "`";
const isDollar = (t, i) => t[i] === "$";
const isDoubleDollar = (t, i) => t[i] === "$" && t[i + 1] === "$";
const isEscBracket = (t, i) => t[i] === "\\" && t[i + 1] === "]";
const isEscParen = (t, i) => t[i] === "\\" && t[i + 1] === ")";
const isStrongOpen = (t, i) => t[i] === "*" && t[i + 1] === "*";
const isEmClose = (t, i) => i > 0 && t[i] === "*" && !SPACE.test(t[i - 1]) && t[i + 1] !== "*";
const isTilde = (t, i) => t[i] === "~";
const isBracketClose = (t, i) => t[i] === "]";

// End of a link destination per `(?:[^()\s]|\([^()\s]*\))+\)`: balanced parens,
// no whitespace, at least one character, closing `)`.
function linkEnd(text, from) {
  for (let i = from; i < text.length;) {
    const ch = text[i];
    if (ch === ")") return i > from ? i : -1;
    if (SPACE.test(ch)) return -1;
    if (ch !== "(") { i++; continue; }
    let close = i + 1;
    while (close < text.length && text[close] !== ")" && text[close] !== "(" && !SPACE.test(text[close])) close++;
    if (text[close] !== ")") return -1;
    i = close + 1;
  }
  return -1;
}

export function inline(parent, text, ctx) {
  if (!DELIMITER.test(text)) { parent.append(text); return; }
  const n = text.length;
  let tables = null;
  const nextCloser = (key, brk, hit, from) => {
    if (!tables) tables = new Map();
    let table = tables.get(key);
    if (!table) tables.set(key, table = closerTable(text, hit, brk));
    return table[from];
  };
  let last = 0;
  let i = 0;
  let citationCtx = null;
  let webCtx;
  const append = node => { parent.append(text.slice(last, i)); parent.append(node); };
  while (i < n) {
    const c = text[i];
    let handled = false;
    if (c === "`") {
      const end = nextCloser("code", NEWLINE, isBacktick, i + 1);
      if (end >= i + 2) { append(el("code", "", text.slice(i + 1, end))); i = last = end + 1; handled = true; }
    } else if (c === "\\" && text[i + 1] === "[") {
      const end = nextCloser("mathBracket", null, isEscBracket, i + 3);
      if (end >= 0) { append(renderMath(text.slice(i + 2, end), true)); i = last = end + 2; handled = true; }
    } else if (c === "\\" && text[i + 1] === "(") {
      const end = nextCloser("mathParen", null, isEscParen, i + 3);
      if (end >= 0) { append(renderMath(text.slice(i + 2, end), false)); i = last = end + 2; handled = true; }
    }
    // A backslash-escaped punctuation mark is that literal character (CommonMark): "\$5" is a price, not math.
    if (!handled && c === "\\" && ESCAPABLE.test(text[i + 1] ?? "")) {
      append(text[i + 1]); i = last = i + 2; handled = true;
    } else if (c === "$") {
      if (text[i + 1] === "$") {
        const end = nextCloser("mathDisplay", null, isDoubleDollar, i + 3);
        if (end >= 0) { append(renderMath(text.slice(i + 2, end), true)); i = last = end + 2; handled = true; }
      }
      if (!handled && text[i + 1] !== undefined && text[i + 1] !== "$" && !SPACE.test(text[i + 1])) {
        const end = nextCloser("mathInline", NEWLINE, isDollar, i + 1);
        // Pandoc's rule: a closing $ is not followed by a digit, so "$5-$10" stays prices.
        if (end >= i + 2 && !SPACE.test(text[end - 1]) && !DIGIT.test(text[end + 1] ?? "")) { append(renderMath(text.slice(i + 1, end), false)); i = last = end + 1; handled = true; }
      }
    } else if (c === "*") {
      if (text[i + 1] === "*") {
        const end = nextCloser("strong", LINE_BREAK, isStrongOpen, i + 3);
        if (end >= 0 && !LINE_BREAK.test(text[i + 2] ?? "\n")) {
          const strong = el("strong");
          append(strong);
          inline(strong, text.slice(i + 2, end), ctx);
          i = last = end + 2;
          handled = true;
        }
      }
      if (!handled && (i === 0 || !WORD.test(text[i - 1])) && text[i + 1] !== undefined && !SPACE.test(text[i + 1])) {
        const end = nextCloser("em", LINE_BREAK, isEmClose, i + 2);
        if (end >= 0) {
          const em = el("em");
          append(em);
          inline(em, text.slice(i + 1, end), ctx);
          i = last = end + 1;
          handled = true;
        }
      }
    } else if (c === "~" && text[i + 1] === "~") {
      const end = nextCloser("tilde", NEWLINE, isTilde, i + 2);
      if (end >= i + 3 && text[end + 1] === "~") {
        const del = el("del");
        append(del);
        inline(del, text.slice(i + 2, end), ctx);
        i = last = end + 2;
        handled = true;
      }
    } else if (c === "[") {
      CITATION.lastIndex = i;
      const cite = CITATION.exec(text);
      if (cite) {
        const citText = cite[2] ? cite[0].replace("\\|", "|") : cite[0];
        if (!citationCtx) citationCtx = getCitationContext(ctx);
        const { pageNum, source, targetUrl, ambiguous } = resolveCitation(cite[1], cite[2], citationCtx);
        if (targetUrl) {
          const a = el("a", "citation link citation-link");
          a.href = targetUrl;
          a.dataset.page = pageNum;
          a.dataset.url = targetUrl;
          if (source?.id) a.dataset.source = source.id;
          if (source?.title) a.setAttribute("title", source.title);
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = citText;
          append(a);
        } else {
          const badge = el("span", "citation badge citation-badge");
          if (source?.id) badge.dataset.source = source.id;
          if (source?.title) badge.setAttribute("title", source.title);
          else if (ambiguous) badge.setAttribute("title", "Ambiguous citation");
          badge.textContent = citText;
          append(badge);
        }
        i = last = i + cite[0].length;
        handled = true;
      } else {
        WEB_CITATION.lastIndex = i;
        const webCite = WEB_CITATION.exec(text);
        const webQuote = webCite ? normalizeWebQuote(webCite[2]) : "";
        if (webCite && webQuote) {
          if (webCtx === undefined) webCtx = getWebCitationContext(ctx);
          if (webCtx) {
            const citText = webCite[0];
            const { sourceId, source, targetUrl } = resolveWebCitation(webCite[1], webQuote, webCtx);
            if (targetUrl) {
              const sourceLabel = source.title || sourceId;
              const statusNote = source.status === "partial" ? " (partial)" : "";
              const title = `${sourceLabel}${statusNote}: "${webQuote}"`;
              const a = el("a", "citation link citation-link web-citation");
              a.href = targetUrl;
              a.dataset.source = sourceId;
              a.dataset.url = targetUrl;
              if (source.status === "partial") a.dataset.status = "partial";
              a.setAttribute("title", title);
              a.setAttribute("aria-label", `Source ${title}`);
              a.target = "_blank";
              a.rel = "noopener noreferrer";
              // Alone in its table cell or line, the quote is the content; beside a claim it is only the source.
              a.textContent = text.trim() === citText ? `"${webQuote}"` : `[${sourceLabel.length > 30 ? `${sourceLabel.slice(0, 29).trimEnd()}…` : sourceLabel}]`;
              append(a);
            } else {
              const sourceLabel = source?.title || "Source unavailable";
              const reason = !source ? "missing" : source.status === "unavailable" ? "unavailable" : source.status === null ? "unsupported" : "unlinked";
              const title = `${sourceLabel} (${reason}): "${webQuote}"`;
              const badge = el("span", "citation badge citation-badge web-citation");
              badge.dataset.source = sourceId;
              if (source?.status) badge.dataset.status = source.status;
              badge.setAttribute("title", title);
              badge.textContent = "Source unavailable";
              append(badge);
            }
            i = last = i + citText.length;
            handled = true;
          } else { // a later answer citing an earlier comparison: no link is known, so the words stay without the tab's number
            append(document.createTextNode(webQuote));
            i = last = i + webCite[0].length;
            handled = true;
          }
        }
        if (!handled) {
          const close = nextCloser("bracket", NEWLINE, isBracketClose, i + 1);
          if (close >= i + 2 && text[close + 1] === "(") {
            const end = linkEnd(text, close + 2);
            if (end >= 0) {
              const href = safeUrl(text.slice(close + 2, end));
              if (href) {
                const a = el("a");
                a.href = href;
                a.target = "_blank";
                a.rel = "noopener noreferrer";
                append(a);
                inline(a, text.slice(i + 1, close), ctx);
              } else append(text.slice(i + 1, close));
              i = last = end + 1;
              handled = true;
            }
          }
        }
      }
    }
    if (!handled) i++;
  }
  parent.append(text.slice(last));
}

function renderItemContent(parent, raw, ctx) {
  const lines = raw.split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if ((m = /^([^>]*?:\s*)>\s?([\s\S]*)$/.exec(line))) {
      if (m[1].trim()) inline(parent, m[1], ctx);
      const q = [m[2]];
      for (i++; i < lines.length && /^\s*>\s?([\s\S]*)$/.test(lines[i]); i++) {
        q.push(lines[i].replace(/^\s*>\s?/, ""));
      }
      inline(parent.appendChild(el("blockquote")), q.join("\n"), ctx);
    } else if (/^\s*>\s?([\s\S]*)$/.test(line)) {
      const q = [];
      for (; i < lines.length && /^\s*>\s?([\s\S]*)$/.test(lines[i]); i++) {
        q.push(lines[i].replace(/^\s*>\s?/, ""));
      }
      inline(parent.appendChild(el("blockquote")), q.join("\n"), ctx);
    } else {
      const textLines = [];
      for (; i < lines.length && !/^\s*>\s?/.test(lines[i]) && !/^[^>]*?:\s*>\s?/.test(lines[i]); i++) {
        textLines.push(lines[i]);
      }
      inline(parent, textLines.join("\n"), ctx);
    }
  }
}

function splitTableRow(rowStr) {
  let s = rowStr.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells = [];
  let cur = "";
  let inCode = false;
  for (let idx = 0; idx < s.length; idx++) {
    const ch = s[idx];
    if (ch === "\\") {
      cur += ch + (s[idx + 1] || "");
      idx++;
    } else if (ch === "`") {
      inCode = !inCode;
      cur += ch;
    } else if (ch === "[" && !inCode) {
      CITATION.lastIndex = idx;
      const cite = CITATION.exec(s);
      if (cite) {
        cur += cite[0];
        idx += cite[0].length - 1;
      } else {
        cur += ch;
      }
    } else if (ch === "|" && !inCode) {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseAlignments(delimStr) {
  if (!delimStr || (!delimStr.includes("|") && !delimStr.includes("-"))) return null;
  const cells = splitTableRow(delimStr);
  if (!cells.length) return null;
  const alignments = [];
  for (const c of cells) {
    if (!/^:?-{1,}:?$/.test(c.trim())) return null;
    const trimmed = c.trim();
    const left = trimmed.startsWith(":");
    const right = trimmed.endsWith(":");
    if (left && right) alignments.push("center");
    else if (right) alignments.push("right");
    else if (left) alignments.push("left");
    else alignments.push("");
  }
  return alignments;
}

const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const HR = /^\s*([-*_])(?:\s*\1){2,}\s*$/;

export function renderMarkdown(src, ctx, progress) {
  const frag = document.createDocumentFragment();
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  // Keep two trailing blocks mutable: an incomplete list marker can still join
  // the preceding list, and a table delimiter can reinterpret its header.
  const lineOffsets = [0];
  if (progress) for (const m of src.matchAll(/\r\n?|\n/g)) lineOffsets.push(m.index + m[0].length);
  const blockStarts = [];
  const appendBlock = (node, line) => {
    if (progress) blockStarts.push(lineOffsets[line]);
    return frag.appendChild(node);
  };
  let para = [];
  let paraStart = 0;
  const flush = () => {
    if (para.length) inline(appendBlock(el("p"), paraStart), para.join("\n"), ctx);
    para = [];
  };
  let i = 0;
  while (i < lines.length) {
    const blockLine = i;
    const line = lines[i];
    let m;
    if ((m = /^\s*(`{3,}|~{3,})(.*)$/.exec(line))) {
      flush();
      const fenceChar = m[1][0];
      const fenceLen = m[1].length;
      const lang = m[2].trim().split(/\s+/)[0];
      const close = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
      const body = [];
      for (i++; i < lines.length && !close.test(lines[i]); i++) body.push(lines[i]);
      i++; // unclosed fence (still streaming) just runs to the end
      const codeText = body.join("\n");

      const codeWrap = el("div", "code-block");
      const header = el("div", "code-header");
      if (lang) {
        header.append(el("span", "code-lang", lang));
      }
      const copyBtn = el("button", "code-copy", "Copy");
      copyBtn.type = "button";
      copyBtn.setAttribute("aria-label", "Copy code");
      copyBtn.addEventListener("click", () => copyFrom(copyBtn, codeText));
      header.append(copyBtn);
      codeWrap.append(header);

      const pre = el("pre");
      const code = el("code", "", codeText);
      pre.append(code);
      codeWrap.append(pre);
      appendBlock(codeWrap, blockLine);
    } else if (HR.test(line)) {
      flush();
      appendBlock(el("hr"), blockLine);
      i++;
    } else if (line.includes("|") && i + 1 < lines.length && parseAlignments(lines[i + 1])) {
      const headerCells = splitTableRow(line);
      const alignments = parseAlignments(lines[i + 1]);
      if (alignments && headerCells.length === alignments.length) {
        flush();
        i += 2;
        const bodyRows = [];
        while (i < lines.length) {
          const curLine = lines[i];
          if (curLine.trim() === "" || !curLine.includes("|")) break;
          if (HR.test(curLine) || /^\s*(`{3,}|~{3,})/.test(curLine)) break;
          bodyRows.push(splitTableRow(curLine));
          i++;
        }
        const wrap = el("div", "table-wrap");
        const table = el("table");
        const thead = el("thead");
        const hTr = el("tr");
        headerCells.forEach((cellText, colIdx) => {
          const th = el("th");
          const align = alignments[colIdx];
          if (align) th.style.textAlign = align;
          inline(th, cellText, ctx);
          hTr.append(th);
        });
        thead.append(hTr);
        table.append(thead);

        const tbody = el("tbody");
        bodyRows.forEach((rowCells) => {
          const tr = el("tr");
          for (let c = 0; c < headerCells.length; c++) {
            const td = el("td");
            const align = alignments[c];
            if (align) td.style.textAlign = align;
            const text = rowCells[c] != null ? rowCells[c] : "";
            inline(td, text, ctx);
            tr.append(td);
          }
          tbody.append(tr);
        });
        table.append(tbody);
        wrap.append(table);
        appendBlock(wrap, blockLine);
        continue;
      }
      if (!para.length) paraStart = i;
      para.push(line);
      i++;
    } else if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
      flush();
      inline(appendBlock(el(`h${m[1].length}`), blockLine), m[2], ctx);
      i++;
    } else if (LIST.test(line)) {
      flush();
      const firstMatch = LIST.exec(line);
      const baseIndent = firstMatch[1].length;
      const isOrdered = /\d/.test(firstMatch[2]);
      const rootTag = isOrdered ? "ol" : "ul";
      const rootList = el(rootTag);
      if (isOrdered) {
        const num = parseInt(firstMatch[2], 10);
        if (!isNaN(num)) rootList.setAttribute("start", String(num));
      }

      const allItems = [];
      const stack = [{
        listEl: rootList,
        indent: baseIndent,
        tag: rootTag,
        curLi: null
      }];

      while (i < lines.length) {
        const curLine = lines[i];
        if (curLine.trim() === "") {
          let j = i + 1;
          while (j < lines.length && lines[j].trim() === "") j++;
          if (j >= lines.length) break;
          const nextM = LIST.exec(lines[j]);
          if (nextM) {
            const nextIndent = nextM[1].length;
            const nextTag = /\d/.test(nextM[2]) ? "ol" : "ul";
            if (nextIndent > baseIndent || (nextIndent === baseIndent && nextTag === rootTag)) {
              i = j;
              continue;
            }
          } else if (/^\s+\S/.test(lines[j])) {
            i = j;
            continue;
          }
          break;
        }

        const lm = LIST.exec(curLine);
        if (lm) {
          const indent = lm[1].length;
          const marker = lm[2];
          const text = lm[3];
          const isOrd = /\d/.test(marker);
          const tag = isOrd ? "ol" : "ul";

          if (indent > stack[stack.length - 1].indent) {
            const parentLi = stack[stack.length - 1].curLi;
            const subList = el(tag);
            if (isOrd) {
              const num = parseInt(marker, 10);
              if (!isNaN(num)) subList.setAttribute("start", String(num));
            }
            if (parentLi) parentLi.append(subList);
            else stack[stack.length - 1].listEl.append(subList);
            const subLi = el("li");
            subLi.raw = text;
            allItems.push(subLi);
            subList.append(subLi);
            stack.push({ listEl: subList, indent, tag, curLi: subLi });
          } else {
            while (stack.length > 1 && stack[stack.length - 1].indent > indent) {
              stack.pop();
            }
            const top = stack[stack.length - 1];
            if (indent === top.indent && tag === top.tag) {
              const li = el("li");
              li.raw = text;
              allItems.push(li);
              top.listEl.append(li);
              top.curLi = li;
            } else if (stack.length === 1 && (indent < top.indent || tag !== top.tag)) {
              break;
            } else {
              while (stack.length > 1 && (stack[stack.length - 1].indent > indent || (stack[stack.length - 1].indent === indent && stack[stack.length - 1].tag !== tag))) {
                stack.pop();
              }
              const curTop = stack[stack.length - 1];
              if (curTop.indent === indent && curTop.tag === tag) {
                const li = el("li");
                li.raw = text;
                allItems.push(li);
                curTop.listEl.append(li);
                curTop.curLi = li;
              } else if (indent > curTop.indent) {
                const subList = el(tag);
                if (isOrd) {
                  const num = parseInt(marker, 10);
                  if (!isNaN(num)) subList.setAttribute("start", String(num));
                }
                if (curTop.curLi) curTop.curLi.append(subList);
                else curTop.listEl.append(subList);
                const subLi = el("li");
                subLi.raw = text;
                allItems.push(subLi);
                subList.append(subLi);
                stack.push({ listEl: subList, indent, tag, curLi: subLi });
              } else {
                break;
              }
            }
          }
          i++;
        } else if (/^\s+\S/.test(curLine)) {
          const cur = stack[stack.length - 1].curLi;
          if (cur) cur.raw = (cur.raw || "") + "\n" + curLine.trim();
          i++;
        } else {
          break;
        }
      }

      for (const item of allItems) {
        if (item.raw) {
          const contentFrag = document.createDocumentFragment();
          renderItemContent(contentFrag, item.raw, ctx);
          item.prepend(contentFrag);
          delete item.raw;
        }
      }
      appendBlock(rootList, blockLine);
    } else if (/^\s*>/.test(line)) {
      flush();
      const q = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) q.push(lines[i].replace(/^\s*>\s?/, ""));
      inline(appendBlock(el("blockquote"), blockLine), q.join("\n"), ctx);
    } else if (line.trim() === "") {
      flush();
      i++;
    } else {
      if (!para.length) paraStart = i;
      para.push(line);
      i++;
    }
  }
  flush();
  if (progress) {
    progress.stableNodes = Math.max(0, blockStarts.length - 2);
    progress.stableLength = progress.stableNodes ? blockStarts[progress.stableNodes] : 0;
  }
  return frag;
}
