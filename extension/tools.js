// Mirrored from shared/protocol.ts (source of truth).
// Browser tools executed by the extension on behalf of the helper MCP server.

export const HOST_NAME = "com.aisidepanel.helper";
export const PROTOCOL_VERSION = 1;

export const BROWSER_TOOL_NAMES = [
  "list_tabs",
  "get_page_text",
  "get_selection",
  "get_accessibility_tree",
  "search_history",
  "navigate",
  "click",
  "type",
  "scroll",
  "screenshot",
];

const PHASE_2_TOOLS = new Set([
  "navigate",
  "click",
  "type",
  "scroll",
  "screenshot",
]);

/**
 * Resolves the target tab.
 * If tabId is omitted / null / undefined, returns the active tab of the last focused window.
 */
async function resolveTargetTab(tabId) {
  if (tabId !== undefined && tabId !== null) {
    if (typeof tabId !== "number" || !Number.isInteger(tabId)) {
      throw new Error(`Invalid tabId: expected integer, got ${typeof tabId}`);
    }
    try {
      const tab = await chrome.tabs.get(tabId);
      if (!tab) {
        throw new Error(`Tab ${tabId} not found`);
      }
      return tab;
    } catch (err) {
      throw new Error(`Tab ${tabId} not found: ${err?.message || err}`);
    }
  }

  // tabId omitted -> the active tab of the last focused window
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tabs && tabs.length > 0 && tabs[0]?.id !== undefined) {
    return tabs[0];
  }

  // Fallback to active tab in any window
  const fallbackTabs = await chrome.tabs.query({ active: true });
  if (fallbackTabs && fallbackTabs.length > 0 && fallbackTabs[0]?.id !== undefined) {
    return fallbackTabs[0];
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

  // PDF documents (Chrome's built-in PDF viewer)
  try {
    const parsed = new URL(url);
    if (parsed.pathname.toLowerCase().endsWith(".pdf")) {
      throw new Error(
        `Cannot access PDF document at "${url}". Chrome's built-in PDF viewer does not permit script injection.`
      );
    }
  } catch (err) {
    if (err.message.includes("PDF viewer")) throw err;
  }
}

/**
 * Injects and executes a function in the context of the given tab.
 */
async function executeScriptOnTab(tab, func, args = []) {
  assertScriptableTab(tab);
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func,
      args,
    });
    if (!results || results.length === 0) {
      throw new Error("Script execution returned no results.");
    }
    return results[0].result;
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
  const tabs = await chrome.tabs.query({});
  return tabs.map((t) => ({
    id: t.id,
    title: t.title ?? "",
    url: t.url ?? "",
    active: Boolean(t.active),
    windowId: t.windowId,
  }));
}

/**
 * Content script function for get_page_text.
 * Prefers <article>/<main>, falls back to body; returns { title, url, text, truncated }
 * with whitespace collapsed, capped at 200,000 characters.
 */
function extractPageTextInContent() {
  const root =
    document.querySelector("article") ||
    document.querySelector("main") ||
    document.body;

  if (!root) {
    return {
      title: document.title || "",
      url: window.location.href || "",
      text: "",
      truncated: false,
    };
  }

  // innerText gets visible rendered text, ignoring script/style and hidden elements
  const rawText = root.innerText || root.textContent || "";
  const collapsed = rawText.trim().replace(/\s+/g, " ");

  const MAX_CHARS = 200000;
  const truncated = collapsed.length > MAX_CHARS;
  const text = truncated ? collapsed.slice(0, MAX_CHARS) : collapsed;

  return {
    title: document.title || "",
    url: window.location.href || "",
    text,
    truncated,
  };
}

/**
 * Tool: get_page_text { tabId? }
 * Returns: { title, url, text, truncated }
 */
export async function getPageText(args = {}) {
  if (args && typeof args !== "object") {
    throw new Error("Invalid arguments: expected an object");
  }
  const tab = await resolveTargetTab(args?.tabId);
  const data = await executeScriptOnTab(tab, extractPageTextInContent);

  return {
    title: data?.title || tab.title || "",
    url: data?.url || tab.url || "",
    text: data?.text || "",
    truncated: Boolean(data?.truncated),
  };
}

/**
 * Content script function for get_selection.
 * Checks active input/textarea or document selection.
 */
function extractSelectionInContent() {
  const activeEl = document.activeElement;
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
 * role, accessible name, value/state, and a stable ref (data-aisp-ref). Capped size.
 */
function extractAccessibilityTreeInContent(maxElements = 500) {
  // Find highest existing numeric ref to ensure stable, non-colliding new refs
  let maxExistingRef = 0;
  const existingElements = document.querySelectorAll("[data-aisp-ref]");
  existingElements.forEach((el) => {
    const val = parseInt(el.getAttribute("data-aisp-ref"), 10);
    if (!Number.isNaN(val) && val > maxExistingRef) {
      maxExistingRef = val;
    }
  });

  let nextRef = maxExistingRef + 1;
  function getOrAssignRef(el) {
    let ref = el.getAttribute("data-aisp-ref");
    if (!ref) {
      ref = String(nextRef++);
      el.setAttribute("data-aisp-ref", ref);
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
    return true;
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
      try {
        const labelEl = document.querySelector(
          `label[for="${CSS.escape(el.id)}"]`
        );
        if (labelEl) {
          const text = (labelEl.innerText || labelEl.textContent || "").trim();
          if (text) return text;
        }
      } catch {}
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
      if (el.type === "password") {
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

  const results = [];
  for (const el of candidates) {
    if (results.length >= maxElements) break;
    if (!isVisible(el)) continue;

    const role = getRole(el);
    if (!role || role === "generic") continue;

    const name = getAccessibleName(el);
    const { value, state } = getValueAndState(el, role);

    // Skip uninformative structural wrappers lacking an accessible name
    if (!name && (role === "group" || role === "form")) continue;

    const ref = getOrAssignRef(el);

    const item = {
      ref,
      role,
      name,
    };

    if (value !== undefined) {
      item.value = value;
    }

    if (Object.keys(state).length > 0) {
      item.state = state;
    }

    results.push(item);
  }

  return results;
}

/**
 * Tool: get_accessibility_tree { tabId? }
 * Returns: compact list of meaningful/interactive elements.
 */
export async function getAccessibilityTree(args = {}) {
  if (args && typeof args !== "object") {
    throw new Error("Invalid arguments: expected an object");
  }
  const tab = await resolveTargetTab(args?.tabId);
  const tree = await executeScriptOnTab(tab, extractAccessibilityTreeInContent, [500]);
  return Array.isArray(tree) ? tree : [];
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

/**
 * Executes a browser tool by name.
 * Never throws out of service worker when called safely.
 */
export async function executeTool(tool, args = {}) {
  if (typeof tool !== "string") {
    throw new Error("Invalid tool name: expected a string");
  }

  if (PHASE_2_TOOLS.has(tool)) {
    throw new Error(`Tool "${tool}" is not available until Phase 2.`);
  }

  switch (tool) {
    case "list_tabs":
      return await listTabs(args);
    case "get_page_text":
      return await getPageText(args);
    case "get_selection":
      return await getSelection(args);
    case "get_accessibility_tree":
      return await getAccessibilityTree(args);
    case "search_history":
      return await searchHistory(args);
    default:
      throw new Error(`Unknown tool: "${tool}".`);
  }
}
