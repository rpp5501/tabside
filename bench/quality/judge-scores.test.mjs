import { test } from "node:test";
import assert from "node:assert/strict";
import { parseScores, DIMS, quality, GATE } from "./judge-scores.mjs";
test("malformed judging is missing assessment rather than fabricated 1/5", () => {
  const valid = Object.fromEntries(DIMS.map(k => [k, 4]));
  assert.deepEqual(parseScores(JSON.stringify({ ...valid, length: "too_long" })), { ...valid, length: "too_long", note: "" });
  assert.equal(parseScores(JSON.stringify({ ...valid, length: "huge" })).length, null);
  for (const value of [undefined, null, "4", 0, 6, 2.5]) {
    assert.equal(parseScores(JSON.stringify({ ...valid, accuracy: value })), null);
  }
  assert.equal(parseScores('{"note":"could not evaluate"}'), null);
  assert.equal(parseScores("not JSON"), null);
});
test("quality is 0-1, weighted, and capped for wrong or invented answers", () => {
  const all = (v) => Object.fromEntries(DIMS.map(k => [k, v]));
  assert.equal(quality(all(5)), 1);
  assert.equal(quality(all(1)), 0);
  assert.equal(quality({ ...all(5), accuracy: 2 }), GATE);
  assert.equal(quality({ ...all(5), faithfulness: 1 }), GATE);
  assert.ok(quality({ ...all(5), verbosity: 1 }) > quality({ ...all(5), accuracy: 3 }), "accuracy weighs more than length");
});
