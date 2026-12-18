import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_ROUTINES, MAX_ROUTINE_STEPS, ROUTINES_KEY, pageOf, newRecording, recordTool, findStepTarget, describeStep, handOffText,
  readRoutines, saveRoutine, deleteRoutine,
} from "../routines.js";

const PAGE = "https://mail.example.com/compose?draft=1#top";
const tree = [
  { ref: "1", role: "textbox", name: "Subject" },
  { ref: "2", role: "button", name: "Next" },
  { ref: "3", role: "button", name: "Delete" },
  { ref: "4", role: "button", name: "Delete" },
];
const acted = (role, name, url = PAGE) => ({ done: "…", acted: { role, name, url } });

function localStorage(data = {}) {
  return {
    data,
    async get(keys) { const out = {}; for (const k of keys) if (k in data) out[k] = data[k]; return out; },
    async set(values) { Object.assign(data, values); },
  };
}

test("pageOf keeps origin and path, drops query and hash, and ignores non-web pages", () => {
  assert.equal(pageOf(PAGE), "https://mail.example.com/compose");
  assert.equal(pageOf("chrome://settings"), "");
  assert.equal(pageOf("not a url"), "");
});

test("recordTool builds steps from performed actions, with the target as acted on and its position among same-named elements", () => {
  const rec = newRecording();
  recordTool(rec, "get_accessibility_tree", {}, tree);
  recordTool(rec, "type", { ref: "1", text: "Hello  there", submit: true }, acted("textbox", "Subject"));
  recordTool(rec, "click", { ref: "4" }, acted("button", "Delete"));
  recordTool(rec, "scroll", { direction: "down" }, { done: "…", scrollY: 400, atBottom: false, acted: { role: "", name: "", url: PAGE } });
  recordTool(rec, "navigate", { url: "https://example.org/next" }, { tabId: 7, url: "https://example.org/next", title: "Next", status: "complete" });
  assert.deepEqual(rec.steps, [
    { tool: "type", page: "https://mail.example.com/compose", target: { role: "textbox", name: "Subject" }, nth: 0, text: "Hello  there", submit: true },
    { tool: "click", page: "https://mail.example.com/compose", target: { role: "button", name: "Delete" }, nth: 1 },
    { tool: "scroll", page: "https://mail.example.com/compose", direction: "down" },
    { tool: "navigate", destination: "https://example.org/next" },
  ]);
  assert.equal(rec.host, "example.org");
  assert.equal(rec.tabId, 7);
});

test("recordTool keeps no step for a dry run, but remembers the tab it ran in", () => {
  const rec = newRecording();
  recordTool(rec, "get_accessibility_tree", { tabId: 3 }, tree);
  recordTool(rec, "click", { ref: "2", tabId: 3 }, 'Dry run: not performed (would click "Next")');
  assert.deepEqual(rec.steps, []);
  assert.equal(rec.tabId, 3);
  assert.equal(rec.host, "");
});

test("findStepTarget: the one match, the same position among several, otherwise nothing", () => {
  const now = [
    { ref: "10", role: "Button", name: "  next " },
    { ref: "11", role: "button", name: "Delete" },
    { ref: "12", role: "button", name: "delete" },
  ];
  assert.equal(findStepTarget(now, { target: { role: "button", name: "Next" } }).ref, "10", "unique: case and spaces do not matter");
  assert.equal(findStepTarget(now, { target: { role: "button", name: "Delete" }, nth: 1 }).ref, "12", "duplicates: same position as when saved");
  assert.equal(findStepTarget(now, { target: { role: "button", name: "Delete" } }), null, "duplicates without a saved position");
  assert.equal(findStepTarget(now, { target: { role: "button", name: "Delete" }, nth: 2 }), null, "fewer duplicates than when saved");
  assert.equal(findStepTarget(now, { target: { role: "link", name: "Next" } }), null, "role must match too");
  assert.equal(findStepTarget(now, { target: { role: "button", name: "Send" } }), null, "not found");
});

test("describeStep says each step in plain words, with the whole typed text", () => {
  const page = "https://mail.example.com/compose";
  const long = "x".repeat(200);
  assert.equal(describeStep({ tool: "click", page, target: { role: "button", name: "Next" } }), 'Click the button "Next" on mail.example.com/compose');
  assert.equal(describeStep({ tool: "click", page, target: { role: "link", name: "" } }), "Click the unnamed link on mail.example.com/compose");
  assert.equal(describeStep({ tool: "type", page, target: { role: "textbox", name: "Subject" }, text: long, submit: true }), `Type "${long}" into the textbox "Subject" and press Enter on mail.example.com/compose`);
  assert.equal(describeStep({ tool: "scroll", page, direction: "up" }), "Scroll up on mail.example.com/compose");
  assert.equal(describeStep({ tool: "scroll", page, target: { role: "region", name: "Footer" } }), 'Scroll to the region "Footer" on mail.example.com/compose');
  assert.equal(describeStep({ tool: "navigate", destination: "https://example.org/" }), "Open https://example.org/");
});

test("handOffText lists the steps left from the one that failed, and why", () => {
  const steps = [
    { tool: "type", page: "https://a.example/f", target: { role: "textbox", name: "Subject" }, text: "Hi" },
    { tool: "click", page: "https://a.example/f", target: { role: "button", name: "Next" } },
    { tool: "click", page: "https://a.example/g", target: { role: "button", name: "Send" } },
  ];
  assert.equal(handOffText({ name: "Mail", steps }, 1, "https://a.example/f", 'the button "Next" was not found.'),
    'Continue this routine from step 2 of 3 on https://a.example/f:\n2. Click the button "Next" on a.example/f\n3. Click the button "Send" on a.example/g\nStep 2 stopped here: the button "Next" was not found.');
});

test("routines are saved in local storage, replace one of the same name, and keep their caps", async () => {
  const storage = localStorage();
  const steps = [{ tool: "click", page: "https://a.example/", target: { role: "button", name: "Go" } }];
  await assert.rejects(saveRoutine({ name: "  ", steps }, storage), /name/);
  await assert.rejects(saveRoutine({ name: "Empty", steps: [] }, storage), /no steps/);
  await assert.rejects(saveRoutine({ name: "Long", steps: Array(MAX_ROUTINE_STEPS + 1).fill(steps[0]) }, storage), /at most 30 steps/);
  await assert.rejects(saveRoutine({ name: "Big", steps: [{ ...steps[0], tool: "type", text: "x".repeat(30_000) }] }, storage), /too long/);
  const first = await saveRoutine({ name: " Morning   check ", steps }, storage);
  assert.equal(first.name, "Morning check");
  await saveRoutine({ name: "morning CHECK", steps: [...steps, ...steps] }, storage);
  let list = await readRoutines(storage);
  assert.equal(list.length, 1, "same name (any case) replaces");
  assert.equal(list[0].steps.length, 2);
  storage.data[ROUTINES_KEY] = Array.from({ length: MAX_ROUTINES }, (_, i) => ({ id: `r${i}`, name: `R${i}`, steps }));
  await assert.rejects(saveRoutine({ name: "One more", steps }, storage), /most there can be/);
  await saveRoutine({ name: "R3", steps }, storage); // replacing one is still allowed at the cap
  await deleteRoutine("r0", storage);
  list = await readRoutines(storage);
  assert.equal(list.length, MAX_ROUTINES - 1);
  assert.ok(!list.some((r) => r.id === "r0"));
  storage.data[ROUTINES_KEY] = [{ name: "broken" }, null, { id: "x", name: "ok", steps }];
  assert.deepEqual((await readRoutines(storage)).map((r) => r.name), ["ok"], "damaged entries are skipped");
});
