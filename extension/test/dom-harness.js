// Small DOM double for parser/stream regression tests; no layout or browser timing.
export function createDocument() {
  let allocations = 0;
  class Node {
    constructor(tag = "#text", text = "") {
      allocations++;
      this.tagName = tag;
      this.data = text;
      this.childNodes = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.dataset = {};
      this.style = {};
      this.listeners = new Map();
      this.value = "";
      this.scrollHeight = this.scrollTop = this.clientHeight = 0;
      if (tag === "template") this.content = new Node("#fragment");
    }
    get children() { return this.childNodes.filter(n => n.tagName !== "#text"); }
    get firstChild() { return this.childNodes[0] ?? null; }
    get nextSibling() {
      const siblings = this.parentNode?.childNodes ?? [];
      return siblings[siblings.indexOf(this) + 1] ?? null;
    }
    append(...nodes) {
      for (let node of nodes) {
        if (!(node instanceof Node)) node = new Node("#text", String(node));
        if (node.tagName === "#fragment") { this.append(...[...node.childNodes]); continue; }
        node.remove();
        node.parentNode = this;
        this.childNodes.push(node);
      }
    }
    appendChild(node) { this.append(node); return node; }
    prepend(node) {
      const previous = [...this.childNodes];
      this.replaceChildren(node, ...previous);
    }
    replaceChildren(...nodes) {
      for (const child of this.childNodes) child.parentNode = null;
      this.childNodes = [];
      this.append(...nodes);
    }
    remove() {
      if (!this.parentNode) return;
      const siblings = this.parentNode.childNodes;
      siblings.splice(siblings.indexOf(this), 1);
      this.parentNode = null;
    }
    set textContent(text) { this.replaceChildren(String(text)); }
    get textContent() { return this.tagName === "#text" ? this.data : this.childNodes.map(n => n.textContent).join(""); }
    appendData(text) { this.data += text; }
    set innerHTML(html) { this.content.replaceChildren(html); }
    setAttribute(key, value) { this.attributes.set(key, value); }
    removeAttribute(key) { this.attributes.delete(key); }
    addEventListener(type, fn) { this.listeners.set(type, fn); }
    querySelector(selector) {
      for (const node of this.childNodes) {
        if (selector.startsWith(".") && node.className?.split(" ").includes(selector.slice(1))) return node;
        const nested = node.querySelector(selector);
        if (nested) return nested;
      }
      return null;
    }
    querySelectorAll(selector) { // class selectors only
      return this.childNodes.flatMap(n => [...(selector.startsWith(".") && n.className?.split(" ").includes(selector.slice(1)) ? [n] : []), ...n.querySelectorAll(selector)]);
    }
    focus() {}
    contains(node) { for (let n = node; n; n = n.parentNode) if (n === this) return true; return false; }
  }
  const ids = new Map();
  return {
    compatMode: "CSS1Compat",
    createElement: tag => new Node(tag),
    createDocumentFragment: () => new Node("#fragment"),
    createTextNode: text => new Node("#text", text),
    getElementById: id => {
      if (!ids.has(id)) ids.set(id, new Node("div"));
      return ids.get(id);
    },
    get allocations() { return allocations; },
    resetAllocations() { allocations = 0; },
  };
}

export function serialize(node) {
  if (node.tagName === "#text") return node.data;
  const attrs = [...node.attributes].map(([k, v]) => ` ${k}=${JSON.stringify(v)}`).join("");
  const children = node.childNodes.map(serialize).join("");
  if (node.tagName === "#fragment") return children;
  return `<${node.tagName}${attrs}${node.className ? ` class=${node.className}` : ""}${node.href ? ` href=${node.href}` : ""}>${children}</${node.tagName}>`;
}
