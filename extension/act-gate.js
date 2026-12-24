// The safety gate for the action tools (click, type, scroll, navigate). Pure functions: no chrome.* and no page access,
// so the rules are unit-tested in one place. tools.js and act.js gather the facts about the target; this file decides.
// The mode list is mirrored in shared/protocol.ts (the helper's copy).

export const AGENT_MODES = ["read", "guide", "dryrun", "act"];
export const DEFAULT_MODE = "guide";
export const MODE_INFO = {
  read: { label: "Look only", hint: "The AI can read the pages you share. It cannot point at anything or act." },
  guide: { label: "Guide", hint: "The AI can read the pages you share and point at things on them. It never clicks or types." },
  dryrun: { label: "Dry run", hint: "The AI shows what it would click or type by marking it on the page, but nothing is done." },
  act: { label: "Act", hint: "The AI can click, type and open pages in tabs you share. You approve every step, and Esc twice stops it." },
};
export const normalizeMode = (m) => (AGENT_MODES.includes(m) ? m : DEFAULT_MODE);

// Names of things that cannot be taken back once done.
const IRREVERSIBLE_NAME = /\b(send|submit|post|publish|delete|remove|pay|buy|purchase|order|book|reserve|checkout|check out|confirm|transfer|sign out|sign off|log out|logout|unsubscribe|donate)\b/i;
// Pages where any button is likely to spend money or finish an order.
const MONEY_PAGE = /\/(checkout|payment|payments|billing|purchase|order|pay)(\/|$|\.)/i;
// Links that act when merely opened.
const ACTING_PATH = /\/(logout|log-out|signout|sign-out|unsubscribe|delete|remove|checkout|purchase)(\/|$|\.|\?)/i;
const CLICKABLE = new Set(["button", "link", "menuitem", "menuitemradio", "menuitemcheckbox", "tab", "option", "switch", "focusable"]);

// Browser-internal pages: the AI never acts there, whatever the mode or the user's Allow.
export function internalPageReason(url) {
  const u = String(url || "").trim().toLowerCase();
  if (!u) return "This tab has no page loaded.";
  if (/^(chrome|chrome-extension|chrome-untrusted|edge|devtools|about|view-source|brave|opera|vivaldi):/.test(u)) return "This is a browser page; the AI never acts on browser pages.";
  if (/^https?:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/.test(u)) return "The Chrome Web Store is a browser page; the AI never acts on it.";
  return null;
}

// One host per non-blank line of the user's site list: URLs and "*." reduce to the host, "#" starts a comment, ports and trailing dots go.
export function parseSiteList(text) {
  const hosts = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*/, "").trim().replace(/^\*\./, "");
    if (!line) continue;
    try { hosts.push(new URL(line.includes("://") ? line : `http://${line}`).hostname.replace(/\.$/, "").toLowerCase()); } catch { /* not a host */ }
  }
  return hosts;
}
const onList = (host, hosts) => hosts.some((h) => host === h || host.endsWith(`.${h}`));

// Why the user's site lists forbid acting on this page, or null. sites: { allow, deny } as typed in Options (text); empty allow = any site.
export function siteReason(url, { allow = "", deny = "" } = {}) {
  let host;
  try { host = new URL(url).hostname.replace(/\.$/, "").toLowerCase(); } catch { return null; }
  const only = parseSiteList(allow);
  if (onList(host, parseSiteList(deny)) || (only.length && !onList(host, only))) return `The user doesn't allow the AI to act on ${host}.`;
  return null;
}

// Why an action is refused outright, or null. secret: the target is a password, card number or code field.
export function refusalReason({ tool, url, secret, sites }) {
  const internal = internalPageReason(url);
  if (internal) return internal;
  const site = sites && siteReason(url, sites);
  if (site) return site;
  if (tool === "type" && secret) return "That is a password, card or code field. The AI never types into those; ask the user to fill it in themselves.";
  return null;
}

// { risk: "low" | "irreversible", reason }. submitsForm: the click would submit a form (a submit button, or a button in a form with no other type).
export function classifyAction({ tool, role = "", name = "", inputType = "", submitsForm = false, url = "", submit = false }) {
  const irreversible = (reason) => ({ risk: "irreversible", reason });
  if (tool === "navigate") {
    let path = "";
    try { path = new URL(url).pathname; } catch { /* not a URL: the tool refuses it anyway */ }
    return ACTING_PATH.test(path) ? irreversible("This address does something when opened (sign out, delete, checkout).") : { risk: "low", reason: "" };
  }
  if (tool === "scroll") return { risk: "low", reason: "" };
  if (tool === "type") return submit ? irreversible("It presses Enter, which can send the form.") : { risk: "low", reason: "" };
  if (tool !== "click") return irreversible("Unknown action.");
  if (submitsForm || ["submit", "image"].includes(String(inputType).toLowerCase())) return irreversible("It submits a form.");
  const r = String(role).toLowerCase();
  if (CLICKABLE.has(r) && IRREVERSIBLE_NAME.test(name)) return irreversible(`"${String(name).slice(0, 60)}" usually can't be undone.`);
  let path = "";
  try { path = new URL(url).pathname; } catch { /* no page URL */ }
  if (r === "button" && MONEY_PAGE.test(path)) return irreversible("This looks like a payment or order page.");
  return { risk: "low", reason: "" };
}

const host = (url) => { try { return new URL(url).host || url; } catch { return String(url || "this page"); } };
const clip = (s, n) => { s = String(s ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const target = (name, role) => (name ? `"${clip(name, 60)}"` : `the unnamed ${role || "element"}`);

// Plain words for the Allow card: what will happen, and where.
export function describeAction({ tool, name = "", role = "", url = "", text = "", submit = false, direction = "", destination = "", newTab = false }) {
  const where = host(url);
  switch (tool) {
    case "click": return `Click ${target(name, role)} on ${where}`;
    case "type": return `Type "${clip(text, 60)}" into ${target(name, role)} on ${where}${submit ? " and press Enter" : ""}`;
    case "scroll": return name ? `Scroll to ${target(name, role)} on ${where}` : `Scroll ${direction || "down"} on ${where}`;
    case "navigate": return `Open ${clip(destination, 100)}${newTab ? " in a new background tab" : ` in the tab showing ${where}`}`;
    default: return `Run ${tool}`;
  }
}

// The short label drawn on the page in a dry run, and the text the agent gets back.
export function dryRunLabel({ tool, name = "", role = "", text = "", destination = "", submit = false, direction = "" }) {
  const t = target(name, role);
  const what = tool === "click" ? `click ${t}` : tool === "type" ? `type "${clip(text, 40)}" into ${t}${submit ? " and press Enter" : ""}` :
    tool === "scroll" ? (name ? `scroll to ${t}` : `scroll ${direction || "down"}`) : `open ${clip(destination, 80)}`;
  return { label: tool === "click" ? `Would click: ${clip(name, 40) || t}` : `Would ${what}`, result: `Dry run: not performed (would ${what})` };
}
