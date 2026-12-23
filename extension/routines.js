// Routines: steps the AI performed in Act mode, saved by the user and replayed later without the model (panel-routines.js).
// A step names its target by role and name, never by ref: refs do not survive a page load.
// Storage (chrome.storage.local): "routines" -> [{ id, name, steps, blanks? }].

import { locked } from "./chat-store.js";

export const ROUTINES_KEY = "routines";
export const MAX_ROUTINES = 30;
export const MAX_ROUTINE_STEPS = 30;
const MAX_NAME = 80;
const MAX_ROUTINE_CHARS = 20_000;
const BLANK_TOKEN_RE = /\{([^{}]+)\}/g;
const BLANK_NAME_RE = /^[\p{L}\p{N}_-](?:[\p{L}\p{N} _-]{0,28}[\p{L}\p{N}_-])?$/u;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const isWordChar = (ch) => ch !== undefined && WORD_CHAR_RE.test(ch);
const HOST_BLANK_MSG = "In an address, a blank can only go after the site name (in the path, query or hash).";

const localStore = () => globalThis.chrome?.storage?.local;
// The same comparison as the in-page check in act.js, so a match here is not refused there.
const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/** The page a step ran on: origin and path, without the query or hash. */
export function pageOf(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.origin + u.pathname : "";
  } catch { return ""; }
}

/** What one turn did, built from the panel's tool_done messages. */
export const newRecording = () => ({ trees: new Map(), steps: [], tabId: undefined, host: "" });

/**
 * Adds a finished tool call to the recording. Trees are kept to find a target's position among same-named elements.
 * A dry run returns a string and an action that failed never arrives, so only performed actions become steps.
 */
export function recordTool(rec, tool, args = {}, result) {
  rec.tabId = (tool === "navigate" && result?.tabId) || args.tabId; // the tab the turn worked in: its site gets the lessons
  if (tool === "get_accessibility_tree") {
    if (Array.isArray(result)) rec.trees.set(args.tabId ?? "", result).set("last", result);
    return;
  }
  if (!result || typeof result !== "object") return;
  if (tool === "navigate") {
    rec.host = hostOf(result.url) || rec.host;
    return void rec.steps.push({ tool, destination: String(args.url) });
  }
  const acted = result.acted ?? {}; // act.js: the element as acted on, and its page
  rec.host = hostOf(acted.url) || rec.host;
  const step = { tool, page: pageOf(acted.url) };
  if (args.ref !== undefined) {
    step.target = { role: String(acted.role ?? ""), name: String(acted.name ?? "") };
    const tree = rec.trees.get(args.tabId ?? "") ?? rec.trees.get("last") ?? [];
    const nth = sameTargets(tree, step.target).findIndex((e) => String(e.ref) === String(args.ref));
    if (nth >= 0) step.nth = nth;
  }
  if (tool === "type") {
    step.text = String(args.text ?? "");
    if (args.submit === true) step.submit = true;
  }
  if (tool === "scroll" && args.direction) step.direction = args.direction;
  rec.steps.push(step);
}

const hostOf = (url) => (pageOf(url) ? new URL(url).hostname : "");
const sameTargets = (tree, target) => tree.filter((e) => norm(e.role) === norm(target.role) && norm(e.name) === norm(target.name));

/** The element of the current tree a step acts on: the only one with its role and name, or the same one among several. */
export function findStepTarget(tree, step) {
  const matches = sameTargets(Array.isArray(tree) ? tree : [], step.target);
  if (matches.length === 1) return matches[0];
  return matches.length > 1 && step.nth !== undefined ? matches[step.nth] ?? null : null;
}

/** A step's target in words: the button "Next", or the unnamed link. */
export const describeTarget = (t) => (t?.name ? `the ${t.role || "element"} "${t.name}"` : `the unnamed ${t?.role || "element"}`);

/** A step in plain words, with the full typed text: the hand-off message relies on it. */
export function describeStep(step) {
  const on = step.page ? ` on ${step.page.replace(/^https?:\/\//, "")}` : "";
  switch (step.tool) {
    case "navigate": return `Open ${step.destination}`;
    case "click": return `Click ${describeTarget(step.target)}${on}`;
    case "type": return `Type "${step.text}" into ${describeTarget(step.target)}${step.submit ? " and press Enter" : ""}${on}`;
    case "scroll": return step.target ? `Scroll to ${describeTarget(step.target)}${on}` : `Scroll ${step.direction || "down"}${on}`;
    default: return `${step.tool}${on}`;
  }
}

/** The chat message that hands a routine the panel could not finish to the AI. index: the step that failed (0-based). */
export function handOffText(routine, index, page, why) {
  const n = routine.steps.length;
  const rest = routine.steps.slice(index).map((s, i) => `${index + i + 1}. ${describeStep(s)}`);
  return `Continue this routine from step ${index + 1} of ${n} on ${page || "this page"}:\n${rest.join("\n")}\nStep ${index + 1} stopped here: ${why}`;
}

/** Whether a blank name is 1 to 30 letters, digits, spaces, - or _, without leading or trailing spaces. */
export const isValidBlankName = (name) => typeof name === "string" && BLANK_NAME_RE.test(name);

const cloneStep = (s) => (s && typeof s === "object" ? { ...s, ...(s.target ? { target: { ...s.target } } : {}) } : s);
const routineSignature = (r) => JSON.stringify({ name: r.name, steps: r.steps, blanks: Array.isArray(r.blanks) ? r.blanks : [] });

function tokensIn(text) {
  const out = [];
  for (const m of String(text ?? "").matchAll(BLANK_TOKEN_RE)) out.push(m[1]);
  return out;
}

function stepTemplateText(step) {
  if (step?.tool === "type") return String(step.text ?? "");
  if (step?.tool === "navigate") return String(step.destination ?? "");
  return "";
}

function splitDestination(dest) {
  const m = /^https?:\/\//i.exec(String(dest ?? ""));
  if (!m) return null;
  const afterScheme = dest.slice(m[0].length);
  const cut = afterScheme.search(/[/?#\\]/);
  const authority = cut === -1 ? afterScheme : afterScheme.slice(0, cut);
  const rest = cut === -1 ? "" : afterScheme.slice(cut);
  // Reject backslashes before the path: URL parsers treat "\" like "/" in http(s) URLs.
  if (!authority || authority.includes("\\") || rest.startsWith("\\")) return null;
  try {
    const u = new URL(m[0] + authority);
    if (!/^https?:$/.test(u.protocol) || !u.hostname) return null;
    return { scheme: m[0], authority, rest, origin: u.origin };
  } catch {
    return null;
  }
}

function usedBlanks(steps, allowed) {
  const allowedSet = allowed instanceof Set ? allowed : new Set(allowed);
  if (!allowedSet.size) return [];
  const seen = new Set();
  for (const step of Array.isArray(steps) ? steps : []) {
    for (const name of tokensIn(stepTemplateText(step))) {
      if (allowedSet.has(name)) seen.add(name);
    }
  }
  return [...seen];
}

function validateBlanks(blanks, steps) {
  if (!Array.isArray(blanks)) throw new Error("Invalid blanks list.");
  const seen = new Set();
  for (const name of blanks) {
    if (!isValidBlankName(name)) {
      throw new Error(`Blank name "${String(name ?? "").slice(0, 40)}" must be 1 to 30 letters, digits, spaces, - or _.`);
    }
    seen.add(name);
  }
  if (!seen.size) return [];
  for (const step of Array.isArray(steps) ? steps : []) {
    if (step?.tool !== "navigate") continue;
    const dest = String(step.destination ?? "");
    if (!tokensIn(dest).some((n) => seen.has(n))) continue;
    const parts = splitDestination(dest);
    if (!parts || tokensIn(parts.authority).some((n) => seen.has(n))) throw new Error(HOST_BLANK_MSG);
  }
  return usedBlanks(steps, seen);
}

/** Valid blank names found in the typed text and navigate addresses of steps, in first-seen order. */
export function findBlanks(steps) {
  const seen = new Set();
  for (const step of Array.isArray(steps) ? steps : []) {
    for (const name of tokensIn(stepTemplateText(step))) {
      if (isValidBlankName(name)) seen.add(name);
    }
  }
  return [...seen];
}

/** Only the valid blank names stored with a routine that actually appear in its steps. */
export function getRoutineBlanks(routine) {
  if (!Array.isArray(routine?.blanks) || !routine.blanks.length) return [];
  return usedBlanks(routine.steps, routine.blanks.filter(isValidBlankName));
}

function replaceBlanks(str, blankSet, values, encode) {
  // Single pass with a replacer function so a value containing "{x}" or "$&" is never expanded again.
  return String(str ?? "").replace(BLANK_TOKEN_RE, (match, name) => {
    if (!blankSet.has(name)) return match;
    const val = Object.hasOwn(values ?? {}, name) ? values[name] : undefined;
    if (typeof val !== "string" || !val.trim()) throw new Error(`Enter a value for "${name}".`);
    return encode ? encodeURIComponent(val) : val;
  });
}

const pathOf = (rest) => (rest.split(/[?#]/)[0] || "/").split("/");

/** How a page address changes when a navigate step's address is edited from one path to another; null when it does not. */
function pageChange(from, to) {
  const a = splitDestination(from), b = splitDestination(to);
  if (!a || !b) return null;
  const old = pathOf(a.rest), now = pathOf(b.rest);
  if (a.origin === b.origin && old.join("/") === now.join("/")) return null;
  return (page) => {
    const p = splitDestination(page);
    if (p?.origin !== a.origin) return page;
    let path = pathOf(p.rest);
    if (old.length === now.length) {
      path = path.map((part, i) => {
        if (part === old[i]) return now[i];
        const moved = part ? old.findIndex((o, j) => o === part && o !== now[j]) : -1; // a redirect can put the same id elsewhere
        return moved < 0 ? part : now[moved];
      });
    } else if (old.every((part, i) => part === path[i])) path = [...now, ...path.slice(old.length)];
    return b.scheme + b.authority + path.join("/");
  };
}

/** After the user edits a navigate step's address, the steps that follow it expect the edited page, not the recorded one. */
export function movePages(recorded, edited) {
  let change = null;
  return edited.map((step, i) => {
    if (step.tool === "navigate") { change = pageChange(recorded[i].destination, step.destination); return step; }
    return change && step.page ? { ...step, page: change(step.page) } : step;
  });
}

/** Returns a copy of step with only the listed blank names replaced by values. */
export function fillStep(step, blanks, values) {
  const filled = fillText(step, blanks, values);
  if (!filled?.page || !tokensIn(filled.page).length) return filled;
  const page = replaceBlanks(filled.page, new Set(blanks), values, true);
  return { ...filled, page: pageOf(page) || page };
}

function fillText(step, blanks, values) {
  const blankSet = new Set(Array.isArray(blanks) ? blanks.filter(isValidBlankName) : []);
  if (!blankSet.size || !step) return cloneStep(step);
  if (step.tool === "type") {
    const text = String(step.text ?? "");
    if (!tokensIn(text).some((n) => blankSet.has(n))) return cloneStep(step);
    return { ...cloneStep(step), text: replaceBlanks(text, blankSet, values, false) };
  }
  if (step.tool === "navigate") {
    const dest = String(step.destination ?? "");
    if (!tokensIn(dest).some((n) => blankSet.has(n))) return cloneStep(step);
    const parts = splitDestination(dest);
    if (!parts || tokensIn(parts.authority).some((n) => blankSet.has(n))) throw new Error(HOST_BLANK_MSG);
    const filled = parts.scheme + parts.authority + replaceBlanks(parts.rest, blankSet, values, true);
    try {
      if (new URL(filled).origin !== parts.origin) throw new Error(HOST_BLANK_MSG);
    } catch {
      throw new Error(HOST_BLANK_MSG);
    }
    return { ...cloneStep(step), destination: filled };
  }
  return cloneStep(step);
}

function valueEntries(blanks, values, encoded) {
  const byNeedle = new Map();
  for (const name of Array.isArray(blanks) ? blanks : []) {
    if (!isValidBlankName(name) || !Object.hasOwn(values ?? {}, name)) continue;
    const val = values[name];
    if (typeof val !== "string" || !val) continue;
    if (encoded) {
      const enc = encodeURIComponent(val);
      if (enc && !byNeedle.has(enc)) byNeedle.set(enc, name);
    }
    if (!byNeedle.has(val)) byNeedle.set(val, name);
  }
  return [...byNeedle.entries()]
    .map(([needle, name]) => ({ needle, name }))
    .sort((a, b) => b.needle.length - a.needle.length);
}

function replaceExactValues(str, entries) {
  if (!str || !entries.length) return str;
  let out = "";
  let i = 0;
  while (i < str.length) {
    let matched = null;
    for (const entry of entries) {
      const n = entry.needle;
      if (!str.startsWith(n, i)) continue;
      const beforeOk = !isWordChar(n[0]) || !isWordChar(str[i - 1]);
      const afterOk = !isWordChar(n[n.length - 1]) || !isWordChar(str[i + n.length]);
      const inBraces = str[i - 1] === "{" && str[i + n.length] === "}";
      if (beforeOk && afterOk && !inBraces) { matched = entry; break; }
    }
    if (matched) {
      out += `{${matched.name}}`;
      i += matched.needle.length;
    } else {
      out += str[i];
      i += 1;
    }
  }
  return out;
}

/**
 * Turns exact run values in new steps back into {name} blanks (including encoded forms after a URL host).
 * kept: the routine's earlier steps. Only a blank used in an address can be part of a page the steps expect.
 */
export function restoreBlanks(steps, blanks, values, kept = []) {
  const list = Array.isArray(steps) ? steps : [];
  if (!Array.isArray(blanks) || !blanks.length || !values) return list.map(cloneStep);
  const rawEntries = valueEntries(blanks, values, false);
  const urlEntries = valueEntries(blanks, values, true);
  const restored = list.map((step) => {
    const copy = cloneStep(step);
    if (copy?.tool === "type" && typeof copy.text === "string") {
      copy.text = replaceExactValues(copy.text, rawEntries);
    } else if (copy?.tool === "navigate" && typeof copy.destination === "string") {
      const parts = splitDestination(copy.destination);
      if (parts) copy.destination = parts.scheme + parts.authority + replaceExactValues(parts.rest, urlEntries);
    }
    return copy;
  });
  const inAddress = usedBlanks([...kept, ...restored].filter((s) => s?.tool === "navigate"), blanks);
  const pageEntries = valueEntries(inAddress, values, true);
  for (const step of restored) {
    const parts = step?.page && splitDestination(step.page);
    if (parts) step.page = parts.scheme + parts.authority + replaceExactValues(parts.rest, pageEntries);
  }
  return restored;
}

/** Whether any typed text or navigate address in steps still contains a value given for a blank in this run. */
export function hasAnyBlankValue(steps, blanks, values) {
  if (!Array.isArray(blanks) || !blanks.length || !values) return false;
  for (const s of Array.isArray(steps) ? steps : []) {
    if (s?.tool === "type" && typeof s.text === "string") {
      for (const name of blanks) {
        const v = Object.hasOwn(values, name) ? values[name] : "";
        if (typeof v === "string" && v && s.text.includes(v)) return true;
      }
    } else if (s?.tool === "navigate" && typeof s.destination === "string") {
      for (const name of blanks) {
        const v = Object.hasOwn(values, name) ? values[name] : "";
        if (typeof v !== "string" || !v) continue;
        if (s.destination.includes(v) || s.destination.includes(encodeURIComponent(v))) return true;
      }
    }
  }
  return false;
}

const storedRoutines = async (storage) => {
  const list = (await storage?.get([ROUTINES_KEY]))?.[ROUTINES_KEY];
  return Array.isArray(list) ? list.filter((r) => r?.name && Array.isArray(r.steps) && r.steps.length) : [];
};

/** Saved routines, oldest first. */
export async function readRoutines(storage = localStore()) {
  try { return await storedRoutines(storage); } catch { return []; }
}

/** One change at a time across the panel and Options, so none undoes another. A failed read throws and saves nothing. */
const updateRoutines = (storage, change) => locked("aisp-routines", async () => {
  const { list, result } = change(await storedRoutines(storage));
  await storage.set({ [ROUTINES_KEY]: list });
  return result;
});

/** Saves a routine; one with the same name is replaced. Throws a message for the user when a cap or blank rule fails. */
export async function saveRoutine({ name, steps, blanks }, storage = localStore()) {
  name = String(name ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
  if (!name) throw new Error("Give the routine a name.");
  if (!steps?.length) throw new Error("There are no steps to save.");
  if (steps.length > MAX_ROUTINE_STEPS) throw new Error(`A routine can have at most ${MAX_ROUTINE_STEPS} steps; this one has ${steps.length}.`);
  if (JSON.stringify(steps).length > MAX_ROUTINE_CHARS) throw new Error("These steps are too long to save as a routine.");
  const keptBlanks = blanks === undefined ? [] : validateBlanks(blanks, steps);
  const routine = { id: Date.now().toString(36), name, steps: steps.map(cloneStep) };
  if (keptBlanks.length) routine.blanks = keptBlanks;
  return updateRoutines(storage, (list) => {
    const others = list.filter((r) => norm(r.name) !== norm(name));
    if (others.length >= MAX_ROUTINES) throw new Error(`You have ${MAX_ROUTINES} routines, the most there can be. Delete one in Options first.`);
    return { list: [...others, routine], result: routine };
  });
}

/**
 * Replaces a routine's steps from failedIndex to the end, keeping its id, name, earlier steps and still-used blanks.
 * Refuses to overwrite if the routine was deleted or changed since expected was captured.
 */
export async function repairRoutine(repair, storage = localStore()) {
  if (!repair.newSteps?.length) throw new Error("There are no new steps to save.");
  return updateRoutines(storage, (list) => repaired(list, repair));
}

function repaired(list, { id, expected, failedIndex, newSteps }) {
  const idx = list.findIndex((r) => r.id === id);
  if (idx < 0) throw new Error("This routine was deleted, so it was not updated.");
  const current = list[idx];
  if (!expected || routineSignature(current) !== routineSignature(expected)) {
    throw new Error("This routine changed since it ran, so it was not overwritten.");
  }
  if (!Number.isInteger(failedIndex) || failedIndex < 0 || failedIndex > current.steps.length) {
    throw new Error("Cannot replace steps from that position.");
  }
  const steps = [...current.steps.slice(0, failedIndex).map(cloneStep), ...newSteps.map(cloneStep)];
  if (steps.length > MAX_ROUTINE_STEPS) throw new Error(`A routine can have at most ${MAX_ROUTINE_STEPS} steps; this one would have ${steps.length}.`);
  if (JSON.stringify(steps).length > MAX_ROUTINE_CHARS) throw new Error("These steps are too long to save as a routine.");
  const blanks = Array.isArray(current.blanks) ? usedBlanks(steps, current.blanks.filter(isValidBlankName)) : [];
  validateBlanks(blanks, steps);
  const updated = { ...current, steps };
  if (blanks.length) updated.blanks = blanks;
  else delete updated.blanks;
  const next = [...list];
  next[idx] = updated;
  return { list: next, result: updated };
}

export async function deleteRoutine(id, storage = localStore()) {
  await updateRoutines(storage, (list) => ({ list: list.filter((r) => r.id !== id) }));
}
