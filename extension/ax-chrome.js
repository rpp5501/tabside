// Optional: take roles and names from Chrome's own accessibility tree (over the debugger) for the tree we send the model.
// The merge is pure and unit-tested; enrichWithChromeAx does the chrome.* work and never throws (the heuristic tree stands).
// __aispSeen is not touched: act.js compares it with the heuristic at action time.

// Chrome roles that mean the same as the role words our tree uses; anything else (generic, StaticText, ...) keeps ours.
const ROLES = new Set(["button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "listbox", "option", "slider",
  "spinbutton", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "heading", "img", "form", "navigation", "main",
  "banner", "contentinfo", "complementary", "article", "group", "dialog", "tablist", "menu", "tree", "treeitem", "grid", "cell", "table", "row"]);

// byRef: { ref: { role, name } } as Chrome computed them. Returns a new tree; entries without a clean value are unchanged.
export function mergeChromeAx(tree, byRef) {
  return tree.map((item) => {
    const c = byRef[item.ref];
    if (!c) return item;
    const role = ROLES.has(c.role) ? c.role : item.role;
    const name = typeof c.name === "string" && c.name.trim() ? c.name.trim().slice(0, 200) : item.name;
    return { ...item, role, name };
  });
}

// nodes: Accessibility.getFullAXTree nodes; backendByRef: { ref: backendNodeId }. Returns { ref: { role, name } }.
export function chromeAxByRef(nodes, backendByRef) {
  const byBackend = new Map();
  for (const n of nodes) if (n.backendDOMNodeId != null && !n.ignored) byBackend.set(n.backendDOMNodeId, n);
  const out = {};
  for (const [ref, id] of Object.entries(backendByRef)) {
    const n = byBackend.get(id);
    if (n) out[ref] = { role: n.role?.value, name: n.name?.value };
  }
  return out;
}

// In the page (isolated world): tag each ref's element, or remove the tags again.
function tagInPage(nonce, refs) {
  for (const el of document.querySelectorAll("[data-aisp-tmp]")) el.removeAttribute("data-aisp-tmp");
  for (const ref of refs ?? []) {
    const el = globalThis.__aispRefEl?.(ref) ?? document.querySelector('[data-aisp-ref="' + CSS.escape(ref) + '"]');
    el?.setAttribute("data-aisp-tmp", nonce + ":" + ref);
  }
}

export async function enrichWithChromeAx(tab, tree) {
  if (!tree.length || !chrome.debugger) return tree;
  const target = { tabId: tab.id };
  let attached = false;
  try {
    const { agentMode, chromeAx } = await chrome.storage.sync.get({ agentMode: "guide", chromeAx: false });
    if (!chromeAx || (agentMode !== "dryrun" && agentMode !== "act")) return tree;
    if (!(await chrome.permissions.contains({ permissions: ["debugger"] }))) return tree;
    await chrome.debugger.attach(target, "1.3");
    attached = true;
    const nonce = crypto.randomUUID();
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: tagInPage, args: [nonce, tree.map((i) => i.ref)] });
    const send = (method, params) => chrome.debugger.sendCommand(target, method, params);
    const { root } = await send("DOM.getDocument", { depth: 0 });
    const { nodeIds } = await send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: "[data-aisp-tmp]" });
    const backendByRef = {}, tagged = new Set();
    await Promise.all(nodeIds.map(async (nodeId) => {
      const { node } = await send("DOM.describeNode", { nodeId });
      const i = node.attributes?.indexOf("data-aisp-tmp");
      const v = i >= 0 ? node.attributes[i + 1] : "";
      if (!v.startsWith(nonce + ":")) return;
      const ref = v.slice(nonce.length + 1);
      if (tagged.has(ref)) backendByRef[ref] = undefined; // a page script copied our tag onto a decoy: keep the heuristic values
      else { tagged.add(ref); backendByRef[ref] = node.backendNodeId; }
    }));
    const { nodes } = await send("Accessibility.getFullAXTree");
    return mergeChromeAx(tree, chromeAxByRef(nodes, backendByRef));
  } catch {
    return tree;
  } finally {
    if (attached) {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: tagInPage, args: ["", []] }).catch(() => {});
      await chrome.debugger.detach(target).catch(() => {});
    }
  }
}
