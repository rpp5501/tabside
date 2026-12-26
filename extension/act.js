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
 * Summarizes before/after page observations from actInContent into a compact `effect` object.
 * Pure helper (unit-tested in Node): never echoes typed values or URL query/hash strings.
 * submit: the action was meant to submit a form (type with submit, or a click on a submit button).
 */
export function summarizeEffect({ tool, submit = false, before = {}, after = {} } = {}) {
  if (after?.navigating) return { verified: false, navigating: true, changes: [] };
  if (after?.uncertain) return { verified: false, uncertain: true, changes: [] };

  const clip = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  const changes = [];
  const urlChanged = Boolean(after?.urlChanged);
  const newPath = urlChanged && after?.pathChanged && typeof after.newPath === "string" ? after.newPath : undefined;
  if (urlChanged) changes.push(newPath ? `navigated to ${newPath}` : "URL changed");
  if (after?.submitted) changes.push("form submitted");

  // The typed text, the submit event and the focus on an invalid field are all there when a form is rejected: once a
  // submission was sent (or typing asked for one), only a new URL confirms it.
  const isVerified = () => {
    if (after?.submitted || (tool === "type" && submit)) return urlChanged;
    return changes.length > (submit && after?.focusTarget ? 1 : 0);
  };

  const addDialogAndFocus = () => {
    for (const d of Array.isArray(after?.openedDialogs) ? after.openedDialogs : []) {
      const label = clip(d);
      changes.push(label ? `dialog opened: ${label}` : "dialog opened");
    }
    if (after?.focusTarget) {
      const role = String(after.focusTarget.role || "").trim();
      const name = clip(after.focusTarget.name);
      const desc = [role, name ? `"${name}"` : ""].filter(Boolean).join(" ");
      changes.push(desc ? `focus moved to ${desc}` : "focus moved");
    }
  };

  if (tool === "type") {
    const valueMatches = Boolean(after?.valueMatches);
    if (valueMatches) changes.push("value matched");
    addDialogAndFocus();
    const effect = { verified: isVerified(), valueMatches, changes, urlChanged };
    if (newPath) effect.newPath = newPath;
    if (submit || after?.submitted) effect.submitted = Boolean(after?.submitted);
    return effect;
  }

  if (tool === "click") {
    if (after?.targetGone) {
      changes.push("target disappeared");
    } else {
      const attrs = [
        ["expanded", "expanded", "collapsed", "aria-expanded"],
        ["pressed", "pressed", "unpressed", "aria-pressed"],
        ["checked", "checked", "unchecked", "checked"],
        ["selected", "selected", "unselected", "selected"],
      ];
      for (const [key, onWord, offWord, attr] of attrs) {
        if (after?.[key] === undefined || before?.[key] === after[key]) continue;
        const from = before?.[key] === null || before?.[key] === undefined ? "unset" : String(before[key]);
        const to = after[key] === null ? "unset" : String(after[key]);
        if (after[key] === true) changes.push(`${onWord} (${from}→${to})`);
        else if (after[key] === false) changes.push(`${offWord} (${from}→${to})`);
        else changes.push(`${attr}: ${from}→${to}`);
      }
    }
    addDialogAndFocus();
    const effect = { verified: isVerified(), changes, urlChanged };
    if (newPath) effect.newPath = newPath;
    if (after?.submitted) effect.submitted = true;
    return effect;
  }

  return { verified: changes.length > 0, changes, urlChanged };
}

const fmtHost = (url) => { try { return new URL(url).host || url; } catch { return String(url || "this page"); } };
const fmtClip = (s, n) => { s = String(s ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const fmtTarget = (name, role) => (name ? `"${fmtClip(name, 60)}"` : `the unnamed ${role || "element"}`);

/** Formats the `done` message for an executed action; never echoes typed values. */
export function formatDoneMessage({ tool, info = {}, submit = false, direction = "", effect } = {}) {
  if (tool === "scroll") return describeAction({ tool, ...info, direction });
  const t = fmtTarget(info.name, info.role);
  const where = fmtHost(info.url);
  const base = tool === "click"
    ? `Clicked ${t} on ${where}`
    : `Typed into ${t} on ${where}${submit ? " and pressed Enter" : ""}`;
  if (effect?.navigating) return `${base} — navigation in progress (read the page after it loads instead of repeating this action)`;
  if (effect?.uncertain) return `${base} — action was sent, but its outcome is unknown (inspect the page with get_accessibility_tree or get_page_text; do not repeat it)`;
  if (effect?.submitted && !effect.verified) {
    return `${base} — the form was submitted, but the result is not confirmed (read the page to see it; do not submit again)`;
  }
  if (tool === "click" && !effect?.verified) {
    return `${base} — no visible change yet (it may still have worked; read the page to check before clicking again, and if it shows nothing, say the outcome is not confirmed, not that it failed)`;
  }
  if (tool === "type" && !effect?.verified) {
    return effect?.valueMatches === false
      ? `${base} — value did not match (read the page once to check before repeating)`
      : `${base} — ${submit ? "the text is in, but no submission was seen" : "no visible change yet"} (read the page once to check before repeating)`;
  }
  return base;
}

/** True for errors thrown by assertScriptableTab before chrome.scripting.executeScript was invoked. */
export function isPreDispatchScriptError(message) {
  return /^(Cannot access page at "|Cannot access extension page at "|Cannot access view-source page at "|Cannot access Chrome Web Store at "|This tab is a PDF document\.|Target tab does not have a valid id\.|Cannot access tab \d+:)/.test(String(message || ""));
}

/** True for Chrome script errors indicating the frame or execution context disappeared. */
export function isFrameGoneError(message) {
  return /frame .*removed|execution context was destroyed|cannot access contents|no tab with id|message port closed|target closed/i.test(String(message || ""));
}

/**
 * Runs in the page (isolated world). One function so the checks just before acting and the action are the same code.
 * spec: { tool, ref?, expect?, text?, submit?, direction?, perform }. Without perform it only checks and describes.
 */
async function actInContent(spec) {
  const fail = (error) => ({ ok: false, error });
  const clip = (s) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  const boolAttr = (node, attr) => {
    const v = node.getAttribute?.(attr);
    return v === "true" ? true : v === "false" ? false : v === "mixed" ? "mixed" : null;
  };
  const isCheckable = (node) => node.tagName === "INPUT" && (node.type === "checkbox" || node.type === "radio");
  const isVisibleNow = (node) => {
    const s = getComputedStyle(node), b = node.getBoundingClientRect();
    return !(node.hidden || s.display === "none" || s.visibility === "hidden" || s.opacity === "0" || !b.width || !b.height || node.closest?.('[hidden],[aria-hidden="true"],[inert]'));
  };
  const deepActiveElement = () => {
    let cur = document.activeElement;
    while (cur?.shadowRoot?.activeElement) cur = cur.shadowRoot.activeElement;
    return cur;
  };
  const containsDeep = (ancestor, node) => {
    let cur = node;
    while (cur) {
      if (cur === ancestor || ancestor.contains?.(cur)) return true;
      const r = cur.getRootNode?.();
      cur = r && r !== cur && r.host ? r.host : null;
    }
    return false;
  };
  const isLabelForTarget = (target, hit) => {
    if (target.labels) {
      for (const lbl of target.labels) if (containsDeep(lbl, hit)) return true;
    }
    const lbl = hit.closest?.("label");
    if (lbl && lbl.ownerDocument === target.ownerDocument) {
      if (lbl.contains(target) || (target.id && lbl.htmlFor === target.id)) return true;
    }
    return false;
  };
  const describeCover = (target, hit) => {
    const modal = hit.closest?.('[role="dialog"],[role="alertdialog"],dialog[open],[aria-modal="true"]');
    const chosen = modal && !containsDeep(modal, target) ? modal : hit;
    const d = globalThis.__aispDescribe?.(chosen) || {};
    const tag = (chosen.tagName || "element").toLowerCase();
    const role = d.role || (tag === "dialog" ? "dialog" : tag);
    // Avoid leaking long container text for generic wrappers.
    const rawName = chosen.getAttribute?.("aria-label") || (d.role && d.role !== "generic" ? d.name : "") || "";
    const name = clip(rawName);
    return name ? `${role} "${name}"` : role;
  };
  const visibleDialogs = () => [...document.querySelectorAll('[role="dialog"],dialog[open],[aria-modal="true"]')].filter((d) => {
    try { return isVisibleNow(d); } catch { return false; }
  });
  const dialogName = (d) => {
    const label = d.getAttribute?.("aria-label");
    if (label && label.trim()) return clip(label);
    const labelledBy = d.getAttribute?.("aria-labelledby");
    if (labelledBy) {
      const text = labelledBy.split(/\s+/).map((id) => document.getElementById(id)?.textContent?.trim() || "").filter(Boolean).join(" ");
      if (text) return clip(text);
    }
    return "";
  };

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

  let el = null, now = null, clickX = 0, clickY = 0, needsFocus = false;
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
    if (!isVisibleNow(el))
      return fail(`Element ${ref} ("${now.name}") is not visible now, so nothing was done.`);
    if (spec.tool !== "scroll" && (el.matches(":disabled") || el.getAttribute("aria-disabled") === "true")) return fail(`Element ${ref} ("${now.name}") is disabled, so nothing was done.`);
    if (spec.tool === "type") {
      if (el.readOnly || el.getAttribute("aria-readonly") === "true") return fail(`Element ${ref} ("${now.name}") is read-only.`);
      if (!(el.tagName === "SELECT" || el.isContentEditable || (el instanceof HTMLTextAreaElement) ||
        (el instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit", "reset", "image", "file", "range", "color"].includes(el.type))))
        return fail(`Element ${ref} ("${now.name}") is a ${now.role}, not something to type into. Use click for buttons, checkboxes and links.`);
      needsFocus = deepActiveElement() !== el;
    }

    // Obstruction check runs for both inspect (including dry run) and perform, right before dispatch.
    if (spec.tool === "click" || (spec.tool === "type" && needsFocus)) {
      el.scrollIntoView({ block: "center", inline: "nearest" });
      const at = el.getBoundingClientRect();
      clickX = at.left + at.width / 2;
      clickY = at.top + at.height / 2;
      try {
        const root = typeof el.getRootNode === "function" ? el.getRootNode() : document;
        const doc = el.ownerDocument || document;
        const win = doc.defaultView;
        const canHit = win && (typeof root?.elementFromPoint === "function" || typeof doc?.elementFromPoint === "function");
        if (canHit) {
          const vw = win.innerWidth || doc.documentElement?.clientWidth || 0;
          const vh = win.innerHeight || doc.documentElement?.clientHeight || 0;
          const left = Math.max(0, at.left), right = Math.min(vw, at.right);
          const top = Math.max(0, at.top), bottom = Math.min(vh, at.bottom);
          if (right > left && bottom > top) {
            const pointHit = (x, y) => {
              // Check light DOM first for shadow-hosted targets so a page-level overlay is not missed.
              if (root !== doc && root?.host && typeof doc?.elementFromPoint === "function") {
                const outer = doc.elementFromPoint(x, y);
                if (outer && outer !== root.host && !containsDeep(outer, el)) return outer;
              }
              if (typeof root?.elementFromPoint === "function") return root.elementFromPoint(x, y);
              if (typeof doc?.elementFromPoint === "function") return doc.elementFromPoint(x, y);
              return null;
            };
            const isClear = (hit) => Boolean(hit && (containsDeep(el, hit) || isLabelForTarget(el, hit)));
            const p1 = clickX >= left && clickX < right && clickY >= top && clickY < bottom
              ? [clickX, clickY]
              : [(left + right) / 2, (top + bottom) / 2];
            const p2 = [left + (right - left) * 0.25, top + (bottom - top) * 0.25];
            const hit1 = pointHit(p1[0], p1[1]);
            if (isClear(hit1)) {
              [clickX, clickY] = p1;
            } else {
              const hit2 = (p2[0] !== p1[0] || p2[1] !== p1[1]) ? pointHit(p2[0], p2[1]) : null;
              if (isClear(hit2)) {
                [clickX, clickY] = p2;
              } else {
                const blocker = hit1 || hit2;
                if (blocker) {
                  return fail(`Element ${ref} ("${now.name}") is covered by another element (${describeCover(el, blocker)}), so nothing was done. Close or deal with it first, then read the tree again.`);
                }
              }
            }
          }
        }
      } catch { /* conservatively skip obstruction checks when a frame cannot be evaluated */ }
    }
  }
  const type = (el?.type || "").toLowerCase();
  const form = el ? (el.form || el.closest("form")) : null;
  const info = {
    role: now?.role ?? "", name: now?.name ?? "", secret: !!now?.secret, url: location.href, inputType: type, tag: el?.tagName ?? "",
    submitsForm: !!form && ((el.tagName === "BUTTON" && el.type === "submit") || (el.tagName === "INPUT" && (type === "submit" || type === "image"))),
  };
  if (!spec.perform) return { ok: true, info };

  if (spec.tool === "scroll") {
    let loads = 0, mayHaveMore = false;
    if (el) el.scrollIntoView({ block: "center", inline: "nearest" });
    else {
      const page = Math.max(200, Math.round(innerHeight * 0.8)), root = document.scrollingElement || document.documentElement;
      if (spec.direction === "top") scrollTo(0, 0);
      else if (spec.direction === "bottom") {
        // An endless list adds to itself at the end: go on until it stops, or each batch costs the AI another step.
        for (const end = Date.now() + 20_000; ;) {
          const height = root.scrollHeight;
          scrollTo(0, height);
          for (const quiet = Date.now() + 1500; root.scrollHeight <= height && Date.now() < quiet && !globalThis.__aispTaken;) await new Promise((r) => setTimeout(r, 50));
          if (root.scrollHeight <= height || globalThis.__aispTaken) break;
          loads++;
          if (Date.now() >= end) { mayHaveMore = true; break; }
        }
      }
      else scrollBy(0, spec.direction === "up" ? -page : page);
    }
    const root = document.scrollingElement || document.documentElement;
    return { ok: true, info, scrollY: Math.round(scrollY), atBottom: scrollY + innerHeight >= root.scrollHeight - 2, ...(loads ? { loads } : {}), ...(mayHaveMore ? { mayHaveMore } : {}) };
  }

  // Validate SELECT option before marking dispatched so an invalid option stays a safe pre-dispatch refusal.
  let selectOption = null;
  if (spec.tool === "type" && el.tagName === "SELECT") {
    const text = String(spec.text);
    selectOption = [...el.options].find((o) => o.value === text || o.text.trim() === text.trim());
    if (!selectOption) return fail(`"${text}" is not one of the options: ${[...el.options].map((o) => o.text.trim()).slice(0, 20).join(", ")}.`);
  }

  const beforeHref = location.href;
  const before = {
    path: location.pathname,
    expanded: boolAttr(el, "aria-expanded"),
    pressed: boolAttr(el, "aria-pressed"),
    checked: isCheckable(el) ? Boolean(el.checked) : boolAttr(el, "aria-checked"),
    selected: boolAttr(el, "aria-selected"),
  };
  const beforeDialogs = new Set(visibleDialogs());
  const beforeActive = deepActiveElement();
  let submitted = false;
  let navigating = false;
  let dispatched = false;
  const waitState = { mutated: false };
  let onMutate = null;
  let stopWait = () => {};
  const onSubmit = (e) => { if (!form || e.target === form) submitted = true; };
  const onNav = () => { waitState.mutated = true; onMutate?.(); };
  const onHide = () => { navigating = true; stopWait(); };
  const obs = typeof MutationObserver === "function" && document.documentElement
    ? new MutationObserver(() => { waitState.mutated = true; onMutate?.(); })
    : null;
  if (form && (spec.tool === "click" || spec.submit)) {
    form.addEventListener("submit", onSubmit, { capture: true, once: true });
  }
  addEventListener("pagehide", onHide, { once: true });
  addEventListener("hashchange", onNav, { once: true });
  addEventListener("popstate", onNav, { once: true });
  obs?.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });

  try {
    if (spec.tool === "click") {
      const init = { bubbles: true, cancelable: true, composed: true, view: window, clientX: clickX, clientY: clickY, button: 0 };
      dispatched = true;
      for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
        el.dispatchEvent(new (t.startsWith("pointer") ? PointerEvent : MouseEvent)(t, init));
      }
      el.click();
    } else if (spec.tool === "type") {
      if (needsFocus) {
        el.scrollIntoView({ block: "center", inline: "nearest" });
        el.focus();
      }
      const text = String(spec.text);
      dispatched = true;
      if (el.tagName === "SELECT") {
        el.value = selectOption.value;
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
    }

    if (!navigating) {
      await new Promise((resolve) => {
        let settled = false;
        let settle = null;
        const done = () => {
          if (settled) return;
          settled = true;
          onMutate = null;
          clearTimeout(cap);
          clearTimeout(settle);
          resolve();
        };
        stopWait = done;
        onMutate = () => { if (!settle) settle = setTimeout(done, 30); };
        if (waitState.mutated) onMutate();
        // A page that shows nothing at once may be sending something: a button or a submission gets time to show its result,
        // or the AI reads the old page and reports a booking that went through as failed.
        const slow = spec.submit || (spec.tool === "click" && info.role === "button" && !isCheckable(el));
        const cap = setTimeout(done, slow ? 5000 : 300);
      });
    }
    if (navigating) return { ok: true, dispatched: true, info, before, after: { navigating: true } };

    const afterHref = location.href;
    const afterPath = location.pathname;
    const targetGone = !el.isConnected || !isVisibleNow(el);
    const openedDialogs = visibleDialogs()
      .filter((d) => !beforeDialogs.has(d))
      .map(dialogName)
      .slice(0, 5);
    const afterActive = deepActiveElement();
    let focusTarget = null;
    if (afterActive && afterActive !== beforeActive && afterActive !== document.body && afterActive !== document.documentElement) {
      const fd = globalThis.__aispDescribe?.(afterActive) || {};
      focusTarget = {
        role: fd.role || afterActive.tagName?.toLowerCase() || "element",
        name: clip(fd.name || afterActive.getAttribute?.("aria-label") || "", 60),
      };
    }
    let valueMatches;
    if (spec.tool === "type") {
      const text = String(spec.text);
      if (el.tagName === "SELECT") {
        valueMatches = el.isConnected && (el.value === selectOption.value || [...el.selectedOptions].some((o) => o.value === text || o.text.trim() === text.trim()));
      } else if (el.isContentEditable) {
        valueMatches = el.isConnected && el.textContent === text;
      } else {
        valueMatches = el.isConnected && el.value === text;
      }
    }
    const after = {
      urlChanged: afterHref !== beforeHref,
      pathChanged: afterPath !== before.path,
      ...(afterHref !== beforeHref ? { newPath: afterPath } : {}),
      expanded: targetGone ? undefined : boolAttr(el, "aria-expanded"),
      pressed: targetGone ? undefined : boolAttr(el, "aria-pressed"),
      checked: targetGone ? undefined : (isCheckable(el) ? Boolean(el.checked) : boolAttr(el, "aria-checked")),
      selected: targetGone ? undefined : boolAttr(el, "aria-selected"),
      targetGone,
      openedDialogs,
      focusTarget,
      submitted,
      ...(spec.tool === "type" ? { valueMatches } : {}),
    };
    return { ok: true, dispatched: true, info, before, after };
  } catch (err) {
    if (dispatched) {
      return { ok: true, dispatched: true, info, before, after: navigating ? { navigating: true } : { uncertain: true } };
    }
    return fail(`${err?.message || err} (before dispatch; nothing was done).`);
  } finally {
    obs?.disconnect();
    if (form) form.removeEventListener("submit", onSubmit, { capture: true });
    removeEventListener("pagehide", onHide);
    removeEventListener("hashchange", onNav);
    removeEventListener("popstate", onNav);
  }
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
    const { risk, reason } = classifyAction({ tool, ...info, submit: args.submit === true });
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
  const outcomeAfterDispatch = async (errMsg) => {
    // Inspect passed moments ago; if the page unloaded or the frame disappeared, never invite a retry.
    const tabNow = await chrome.tabs.get(tab.id).catch(() => null);
    const tabNavigating = Boolean(
      tabNow && (tabNow.status === "loading" || (tabNow.pendingUrl && tabNow.pendingUrl !== info.url) || (tabNow.url && tabNow.url !== info.url))
    );
    if (tabNavigating) return { ok: true, dispatched: true, info, after: { navigating: true } };
    if (isFrameGoneError(errMsg) || tool === "click" || tool === "type") {
      return { ok: true, dispatched: true, info, after: { uncertain: true } };
    }
    return null;
  };
  let res;
  try {
    res = await executeScriptOnTab(tab, actInContent, [{ ...spec, perform: true }]);
  } catch (err) {
    const msg = err?.message || String(err);
    if (isPreDispatchScriptError(msg)) throw err;
    res = await outcomeAfterDispatch(msg);
    if (!res) throw err;
  }
  if (res == null && (tool === "click" || tool === "type")) {
    res = await outcomeAfterDispatch("Script execution returned no results.");
  }
  if (!res?.ok) throw new Error(res?.error || "The page did not answer.");
  if (tool === "scroll") {
    if (args.ref !== undefined) await clearMarks([tab.id]);
    const out = { done: describeAction({ tool, ...info, direction: args.direction }) };
    if (res.scrollY !== undefined) Object.assign(out, { scrollY: res.scrollY, atBottom: res.atBottom, loads: res.loads, mayHaveMore: res.mayHaveMore });
    out.acted = { role: info.role, name: info.name, url: info.url }; // the panel saves steps as a routine by these (routines.js)
    return out;
  }
  const effect = summarizeEffect({ tool, submit: tool === "click" ? info.submitsForm : spec.submit, before: res.before, after: res.after });
  if (args.ref !== undefined && !effect.navigating && !effect.uncertain) { // flash the box where it happened, unless the page changed under it
    if ((await mark(tab, args.ref, tool === "click" ? "Clicked" : "Typed"))?.shown?.length) fadeMark(tab.id);
  }
  return {
    done: formatDoneMessage({ tool, info, submit: spec.submit, effect }),
    effect,
    acted: { role: info.role, name: info.name, url: info.url }, // the panel saves steps as a routine by these (routines.js)
  };
}

async function clearMarks(tabIds) {
  for (const id of tabIds) {
    try { await chrome.scripting.executeScript({ target: { tabId: id }, func: () => globalThis.__aispGuideClear?.() }); } catch { /* the tab is gone or not scriptable */ }
  }
}

// Takes the box away after a moment without holding up the action's answer; a box drawn in the meantime stays.
function fadeMark(tabId) {
  void chrome.scripting.executeScript({ target: { tabId }, func: () => {
    const clear = globalThis.__aispGuideClear;
    setTimeout(() => { if (globalThis.__aispGuideClear === clear) clear?.(); }, 1300);
  } }).catch(() => {}); // the tab is gone or not scriptable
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
