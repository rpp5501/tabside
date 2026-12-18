// Routines: steps the AI performed in Act mode, saved by the user and replayed later without the model (panel-routines.js).
// A step names its target by role and name, never by ref: refs do not survive a page load.
// Storage (chrome.storage.local): "routines" -> [{ id, name, steps }].

export const ROUTINES_KEY = "routines";
export const MAX_ROUTINES = 30;
export const MAX_ROUTINE_STEPS = 30;
const MAX_NAME = 80;
const MAX_ROUTINE_CHARS = 20_000;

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

/** Saved routines, oldest first. */
export async function readRoutines(storage = localStore()) {
  try {
    const list = (await storage?.get([ROUTINES_KEY]))?.[ROUTINES_KEY];
    return Array.isArray(list) ? list.filter((r) => r?.name && Array.isArray(r.steps) && r.steps.length) : [];
  } catch { return []; }
}

/** Saves a routine; one with the same name is replaced. Throws a message for the user when a cap would be passed. */
export async function saveRoutine({ name, steps }, storage = localStore()) {
  name = String(name ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME);
  if (!name) throw new Error("Give the routine a name.");
  if (!steps?.length) throw new Error("There are no steps to save.");
  if (steps.length > MAX_ROUTINE_STEPS) throw new Error(`A routine can have at most ${MAX_ROUTINE_STEPS} steps; this one has ${steps.length}.`);
  if (JSON.stringify(steps).length > MAX_ROUTINE_CHARS) throw new Error("These steps are too long to save as a routine.");
  const others = (await readRoutines(storage)).filter((r) => norm(r.name) !== norm(name));
  if (others.length >= MAX_ROUTINES) throw new Error(`You have ${MAX_ROUTINES} routines, the most there can be. Delete one in Options first.`);
  const routine = { id: Date.now().toString(36), name, steps };
  await storage.set({ [ROUTINES_KEY]: [...others, routine] });
  return routine;
}

export async function deleteRoutine(id, storage = localStore()) {
  await storage.set({ [ROUTINES_KEY]: (await readRoutines(storage)).filter((r) => r.id !== id) });
}
