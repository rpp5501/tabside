// The action tools: click, type, scroll, navigate. They run only in Dry run or Act mode (Options), only in tabs the helper
// allows (attached to the chat, or opened by the agent), and only after the safety gate in act-gate.js. chrome.scripting only.
//
// shortcut: clicks and typing are synthetic DOM events (isTrusted=false), so a site that insists on trusted input rejects them.
// Upgrade path if that matters: input driven through the browser's debugger protocol (a new permission, so a separate decision).
import { resolveTargetTab, executeScriptOnTab, highlightInContent } from "./tools.js";
import { classifyAction, describeAction, dryRunLabel, normalizeMode, refusalReason } from "./act-gate.js";

const TAKEN_MSG = "The user took over this tab; ask them before continuing.";
const STATE_KEY = "aispActing"; // { driven: tabIds the agent acted on, taken: tabIds where the user took over }; survives a worker restart

async function readState() {
  const r = (await chrome.storage.session.get(STATE_KEY))[STATE_KEY];
  return { driven: new Set(r?.driven), taken: new Set(r?.taken) };
}
async function writeState({ driven, taken }) {
  await chrome.storage.session.set({ [STATE_KEY]: { driven: [...driven], taken: [...taken] } });
}

// The user's site lists (Options); an empty "only" list means any site.
async function gate(args) {
  const sites = await (chrome.storage?.sync || chrome.storage?.local)?.get({ siteAllow: "", siteDeny: "" });
  return refusalReason({ ...args, sites: { allow: sites?.siteAllow, deny: sites?.siteDeny } });
}

async function currentMode() {
  const storage = chrome.storage?.sync || chrome.storage?.local;
  return normalizeMode((await storage?.get({ agentMode: "guide" }))?.agentMode);
}

/**
 * Runs in the page (isolated world). One function so the checks just before acting and the action are the same code.
 * spec: { tool, ref?, expect?, text?, submit?, direction?, perform }. Without perform it only checks and describes.
 */
function actInContent(spec) {
  const fail = (error) => ({ ok: false, error });
  // Watch for the user: any real (trusted) click or key press in this tab pauses acting; Esc twice stops everything.
  if (!globalThis.__aispWatch) {
    globalThis.__aispWatch = true;
    let lastEsc = 0;
    const say = (type) => { try { chrome.runtime.sendMessage({ type }).catch(() => {}); } catch { /* extension reloaded */ } };
    const onInput = (e) => {
      if (!e.isTrusted) return; // the agent's own synthetic events never count
      if (e.type === "keydown" && e.key === "Escape") {
        const now = Date.now();
        if (now - lastEsc < 1000) { lastEsc = 0; globalThis.__aispTaken = true; globalThis.__aispGuideClear?.(); say("aisp_esc2"); say("aisp_taken"); return; }
        lastEsc = now;
      }
      if (!globalThis.__aispTaken) say("aisp_taken");
      globalThis.__aispTaken = true;
    };
    for (const type of ["mousedown", "click", "keydown"]) addEventListener(type, onInput, true);
  }
  if (spec.perform && globalThis.__aispTaken) return fail("The user took over this tab; ask them before continuing.");

  let el = null, now = null;
  if (spec.tool !== "scroll" || spec.ref !== undefined) {
    if (!globalThis.__aispDescribe) return fail("Read the page with get_accessibility_tree first; refs come from it (and are lost when the page reloads).");
    const ref = String(spec.ref);
    el = globalThis.__aispRefEl(ref);
    if (!el || !el.isConnected) return fail(`Element ${ref} is no longer on the page, so nothing was done. The page changed: call get_accessibility_tree again for current refs.`);
    now = globalThis.__aispDescribe(el);
    const seen = spec.expect ?? globalThis.__aispSeen?.[ref];
    if (!seen) return fail(`Element ${ref} was never shown by get_accessibility_tree. Read the tree first and use a ref from it.`);
    const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
    if (seen.role !== undefined && norm(seen.role) !== norm(now.role)) return fail(`Element ${ref} changed: it was a ${seen.role}, now it is a ${now.role}. Nothing was done; call get_accessibility_tree again.`);
    // A text box's name can legitimately change as it is filled in, so only its role is compared.
    if (seen.name !== undefined && now.role !== "textbox" && norm(seen.name) !== norm(now.name)) return fail(`Element ${ref} changed: it was "${seen.name}", now it is "${now.name}". Nothing was done; call get_accessibility_tree again.`);
    const style = getComputedStyle(el), box = el.getBoundingClientRect();
    if (el.hidden || style.display === "none" || style.visibility === "hidden" || style.opacity === "0" || !box.width || !box.height || el.closest('[hidden],[aria-hidden="true"],[inert]'))
      return fail(`Element ${ref} ("${now.name}") is not visible now, so nothing was done.`);
    if (spec.tool !== "scroll" && (el.matches(":disabled") || el.getAttribute("aria-disabled") === "true")) return fail(`Element ${ref} ("${now.name}") is disabled, so nothing was done.`);
    if (spec.tool === "type") {
      if (el.readOnly || el.getAttribute("aria-readonly") === "true") return fail(`Element ${ref} ("${now.name}") is read-only.`);
      if (!(el.tagName === "SELECT" || el.isContentEditable || (el instanceof HTMLTextAreaElement) ||
        (el instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit", "reset", "image", "file", "range", "color"].includes(el.type))))
        return fail(`Element ${ref} ("${now.name}") is a ${now.role}, not something to type into. Use click for buttons, checkboxes and links.`);
    }
  }
  const type = (el?.type || "").toLowerCase();
  const form = el ? (el.form || el.closest("form")) : null;
  const info = {
    role: now?.role ?? "", name: now?.name ?? "", secret: !!now?.secret, url: location.href, inputType: type, tag: el?.tagName ?? "",
    submitsForm: !!form && ((el.tagName === "BUTTON" && el.type === "submit") || (el.tagName === "INPUT" && (type === "submit" || type === "image"))),
  };
  if (!spec.perform) return { ok: true, info };

  if (spec.tool === "click") {
    el.scrollIntoView({ block: "center", inline: "nearest" });
    const at = el.getBoundingClientRect();
    const init = { bubbles: true, cancelable: true, composed: true, view: window, clientX: at.left + at.width / 2, clientY: at.top + at.height / 2, button: 0 };
    for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup"]) el.dispatchEvent(new (t.startsWith("pointer") ? PointerEvent : MouseEvent)(t, init));
    el.click();
  } else if (spec.tool === "type") {
    el.scrollIntoView({ block: "center", inline: "nearest" });
    el.focus();
    const text = String(spec.text);
    if (el.tagName === "SELECT") {
      const option = [...el.options].find((o) => o.value === text || o.text.trim() === text.trim());
      if (!option) return fail(`"${text}" is not one of the options: ${[...el.options].map((o) => o.text.trim()).slice(0, 20).join(", ")}.`);
      el.value = option.value;
    } else if (el.isContentEditable) {
      document.execCommand("selectAll");
      if (!document.execCommand("insertText", false, text)) el.textContent = text;
    } else {
      // The native setter, then input and change: React and other frameworks only notice a value changed this way.
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, text);
    }
    el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: text, inputType: "insertText" }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    if (spec.submit) {
      if (form) form.requestSubmit();
      else for (const t of ["keydown", "keypress", "keyup"]) el.dispatchEvent(new KeyboardEvent(t, { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }));
    }
  } else if (spec.tool === "scroll") {
    if (el) el.scrollIntoView({ block: "center", inline: "nearest" });
    else {
      const page = Math.max(200, Math.round(innerHeight * 0.8)), root = document.scrollingElement || document.documentElement;
      if (spec.direction === "top") scrollTo(0, 0);
      else if (spec.direction === "bottom") scrollTo(0, root.scrollHeight);
      else scrollBy(0, spec.direction === "up" ? -page : page);
    }
    const root = document.scrollingElement || document.documentElement;
    return { ok: true, info, scrollY: Math.round(scrollY), atBottom: scrollY + innerHeight >= root.scrollHeight - 2 };
  }
  return { ok: true, info };
}

const clearTakeover = () => { globalThis.__aispTaken = false; };

function parseUrl(raw) {
  let url;
  try { url = new URL(String(raw)); } catch { throw new Error(`"${raw}" is not a full web address (it needs https:// or http://).`); }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("The AI only opens http and https pages.");
  return url;
}

function waitForLoad(tabId, ms = 15_000) {
  return new Promise((resolve) => {
    const done = () => { chrome.tabs.onUpdated.removeListener(onUpdated); clearTimeout(timer); resolve(); };
    const onUpdated = (id, change) => { if (id === tabId && change.status === "complete") done(); };
    const timer = setTimeout(done, ms);
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

// What the target is, for the gate. Throws (with a message for the agent) when the element fails the checks.
async function inspect(tab, tool, args) {
  const refusal = await gate({ tool, url: tab.url || tab.pendingUrl, secret: false });
  if (refusal) throw new Error(refusal);
  const spec = { tool, ref: args.ref, expect: args.expect, text: args.text, submit: args.submit === true, direction: args.direction, perform: false };
  const res = await executeScriptOnTab(tab, actInContent, [spec]);
  if (!res?.ok) throw new Error(res?.error || "The page did not answer.");
  return res.info;
}

// Draws a box on the target and remembers the tab, so Stop and Esc twice can clear it.
async function mark(tab, ref, label) {
  const state = await readState();
  state.driven.add(tab.id);
  await writeState(state);
  return executeScriptOnTab(tab, highlightInContent, [[String(ref)], [label]]).catch(() => null);
}

// Refuses a target the gate forbids; for a password-like field it also points at the field.
async function checkTarget(tab, tool, args, info) {
  const refusal = await gate({ tool, url: info.url, secret: info.secret });
  if (!refusal) return;
  if (tool === "type" && info.secret && args.ref !== undefined) await mark(tab, args.ref, "Fill this in yourself");
  throw new Error(refusal);
}

async function checkTakeover(tab) {
  if ((await readState()).taken.has(tab.id)) throw new Error(TAKEN_MSG);
}

/** Tool: describe_action { tool, ref?, text?, submit?, direction?, url?, tabId?, expect? }: for the Allow card; never changes a page. */
export async function describeActionTool(args) {
  const tool = args.tool;
  try {
    if (await currentMode() !== "act") throw new Error("Acting on pages is not turned on.");
    if (tool === "navigate") {
      const url = parseUrl(args.url);
      const tab = args.tabId === undefined ? null : await resolveTargetTab(args.tabId);
      const refusal = await gate({ tool, url: url.href }) || (tab && await gate({ tool, url: tab.url || tab.pendingUrl }));
      if (refusal) throw new Error(refusal);
      const { risk, reason } = classifyAction({ tool, url: url.href });
      return { summary: describeAction({ tool, url: tab?.url, destination: url.href, newTab: !tab }), risk, reason };
    }
    const tab = await resolveTargetTab(args.tabId);
    await checkTakeover(tab);
    const info = await inspect(tab, tool, args);
    await checkTarget(tab, tool, args, info);
    if (args.ref !== undefined) await mark(tab, args.ref, "Waiting for your Allow");
    const text = tool === "type" ? String(args.text) : "";
    const { risk, reason } = classifyAction({ tool, ...info, url: info.url, submit: args.submit === true });
    return { summary: describeAction({ tool, ...info, text, submit: args.submit === true, direction: args.direction }), risk, reason };
  } catch (error) {
    return { summary: `${tool} (refused)`, risk: "irreversible", refusal: error?.message || String(error) };
  }
}

/** Tools: click, type, scroll { tabId?, ref, ... } and navigate { url, tabId? }. dryRun: true marks the target and changes nothing. */
export async function actionTool(tool, args = {}) {
  const mode = await currentMode();
  if (mode !== "act" && mode !== "dryrun") throw new Error("Acting on pages is turned off. The user can turn on Dry run or Act in the extension's options.");
  const dry = mode === "dryrun" || args.dryRun === true; // either side saying "dry" wins: a dry run can never change a page
  if (tool === "scroll" && args.ref === undefined && !["up", "down", "top", "bottom"].includes(args.direction)) throw new Error("scroll needs a direction (up, down, top or bottom) or a ref.");

  if (tool === "navigate") {
    const url = parseUrl(args.url);
    const tab = args.tabId === undefined ? null : await resolveTargetTab(args.tabId);
    const refusal = await gate({ tool, url: url.href }) || (tab && await gate({ tool, url: tab.url || tab.pendingUrl }));
    if (refusal) throw new Error(refusal);
    if (tab && !dry) await checkTakeover(tab);
    if (dry) return dryRunLabel({ tool, destination: url.href }).result;
    const opened = tab ? await chrome.tabs.update(tab.id, { url: url.href }) : await chrome.tabs.create({ url: url.href, active: false });
    await waitForLoad(opened.id);
    const state = await readState();
    state.driven.add(opened.id);
    await writeState(state);
    const now = await chrome.tabs.get(opened.id);
    return { tabId: opened.id, url: now.url, title: now.title, status: now.status };
  }

  const tab = await resolveTargetTab(args.tabId);
  if (!dry) await checkTakeover(tab);
  const info = await inspect(tab, tool, args);
  await checkTarget(tab, tool, args, info);
  const spec = { tool, ref: args.ref, expect: args.expect, text: args.text, submit: args.submit === true, direction: args.direction };

  if (dry) {
    const { label, result } = dryRunLabel({ tool, ...info, text: args.text, submit: spec.submit, direction: args.direction });
    if (args.ref !== undefined) await mark(tab, args.ref, label);
    return result;
  }
  const res = await executeScriptOnTab(tab, actInContent, [{ ...spec, perform: true }]);
  if (!res?.ok) throw new Error(res?.error || "The page did not answer.");
  if (args.ref !== undefined) { // flash the box where it happened, unless the page changed under it
    if (tool === "scroll") await clearMarks([tab.id]);
    else if ((await mark(tab, args.ref, tool === "click" ? "Clicked" : "Typed"))?.shown?.length) { await new Promise((r) => setTimeout(r, 1300)); await clearMarks([tab.id]); }
  }
  const out = { done: describeAction({ tool, ...info, text: args.text, submit: spec.submit, direction: args.direction }) };
  if (res.scrollY !== undefined) Object.assign(out, { scrollY: res.scrollY, atBottom: res.atBottom });
  out.acted = { role: info.role, name: info.name, url: info.url }; // the panel saves steps as a routine by these (routines.js)
  return out;
}

async function clearMarks(tabIds) {
  for (const id of tabIds) {
    try { await chrome.scripting.executeScript({ target: { tabId: id }, func: () => globalThis.__aispGuideClear?.() }); } catch { /* the tab is gone or not scriptable */ }
  }
}

/** Hands taken-over tabs back: the user's next message does this, and so does a routine they start (panel-routines.js). */
export async function endTakeover() {
  const s = await readState();
  for (const id of s.taken) chrome.scripting.executeScript({ target: { tabId: id }, func: clearTakeover }).catch(() => {});
  s.taken.clear();
  await writeState(s);
}

// The user's next message ends a take-over; Stop and Esc twice clear the marks the AI drew.
if (globalThis.chrome?.runtime?.onMessage && typeof document === "undefined") { // the service worker only: the panel imports tools.js too
  chrome.runtime.onMessage.addListener((msg, sender) => {
    const tabId = sender?.tab?.id;
    if (msg?.type === "aisp_taken" && tabId !== undefined) {
      void readState().then((s) => { s.taken.add(tabId); return writeState(s); });
    } else if (msg?.type === "aisp_esc2") {
      chrome.runtime.sendMessage({ type: "act_stop" }).catch(() => {}); // the panel stops its turn
    } else if (msg?.type === "aisp_new_prompt") {
      void endTakeover();
    } else if (msg?.type === "aisp_stop_marks") {
      void readState().then((s) => clearMarks(s.driven));
    }
  });
}
