import { test } from "node:test";
import assert from "node:assert/strict";
import { suiteFingerprint, validateSelection, reusable, orderedTrials } from "./run-plan.mjs";
test("resume invalidates changed fixtures, instructions and implementation while keeping legacy opt-in", () => {
  const cases = [{ id: "x", fullPrompt: "question", tabs: ["x.html"] }];
  const current = { suiteHash: suiteFingerprint(cases, [["cases.mjs", "fixture v1"]]), implementationHash: "one" };
  assert.ok(reusable(current, current));
  assert.ok(!reusable({}, current));
  assert.ok(reusable({}, current, { reuseLegacy: true }));
  assert.ok(!reusable({ ...current, implementationHash: "old" }, current));
  const arm = (assistantPrompt) => ({ ...current, config: { assistantPrompt } });
  assert.ok(!reusable(arm("append"), arm("off")), "one A/B arm never resumes the other");
  assert.ok(reusable(arm("append"), arm("append")));
  assert.ok(reusable(current, { ...current, config: {} }), "records from before configs ran with none");
  assert.notEqual(current.suiteHash, suiteFingerprint(cases, [["cases.mjs", "fixture v2"]]));
  assert.notEqual(current.suiteHash, suiteFingerprint([{ ...cases[0], fullPrompt: "changed" }], [["cases.mjs", "fixture v1"]]));
});
test("invalid experiment selections fail before provider startup", () => {
  const c = [{ id: "x" }];
  for (const n of [0, -1, 1.5, Infinity, NaN, 101]) assert.throws(() => validateSelection(c, null, n, ["gemini"]));
  assert.throws(() => validateSelection(c, ["typo"], 1, ["gemini"]));
  assert.throws(() => validateSelection(c, null, 1, ["gmini"]));
  assert.throws(() => validateSelection(c, null, 1, ["gemini", "gemini"]));
  assert.doesNotThrow(() => validateSelection(c, ["x"], 3, ["gemini"]));
});
test("trial order is repeatable and preserves every case/sample", () => {
  const input = Array.from({ length: 30 }, (_, i) => [{ id: `case-${i}` }, i % 3]);
  assert.deepEqual(orderedTrials(input, "a"), orderedTrials(input, "a"));
  assert.notDeepEqual(orderedTrials(input, "a"), orderedTrials(input, "b"));
  assert.equal(orderedTrials(input, "a").length, input.length);
  assert.deepEqual(input.map(([c, s]) => `${c.id}:${s}`).sort(), orderedTrials(input, "a").map(([c, s]) => `${c.id}:${s}`).sort());
});
