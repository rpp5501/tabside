import { test } from "node:test";
import assert from "node:assert/strict";
import { parseScores, DIMS, quality, GATE, MAX_FLAWS, pageText } from "./judge-scores.mjs";
test("judge page text keeps code whitespace and literals", () => {
  const t = pageText(`<h1>a.py</h1><pre><code>def f(x):
    if x &lt; 2 and x &gt; 0:
        return "a  b"
</code></pre><p>Use   <code>x  &amp;&amp; y</code>   here. &amp;lt;</p>`);
  assert.ok(t.includes(`def f(x):
    if x < 2 and x > 0:
        return "a  b"`), t);
  assert.ok(t.endsWith("Use x  && y here. &lt;"), t);
});
test("malformed judging is missing assessment rather than fabricated 1/5", () => {
  const valid = Object.fromEntries(DIMS.map(k => [k, 4]));
  assert.deepEqual(parseScores(JSON.stringify({ ...valid, length: "too_long" })), { ...valid, flaws: [], length: "too_long", note: "" });
  assert.equal(parseScores(JSON.stringify({ ...valid, length: "huge" })).length, null);
  for (const value of [undefined, null, "4", 0, 6, 2.5]) {
    assert.equal(parseScores(JSON.stringify({ ...valid, accuracy: value })), null);
  }
  const { writing, ...v4 } = valid;
  assert.equal(parseScores(JSON.stringify(v4)), null, "a v4 reply without writing is not a v5 assessment");
  assert.equal(parseScores('{"note":"could not evaluate"}'), null);
  assert.equal(parseScores("not JSON"), null);
});
test("flaws come first, are capped at six, and hold their dimension to at most 4", () => {
  const all5 = Object.fromEntries(DIMS.map(k => [k, 5]));
  const s = parseScores(`{"flaws":["Accuracy: step 3 drops the minus sign","writing: stock opener",""," "],${JSON.stringify(all5).slice(1)}`);
  assert.deepEqual(s.flaws, ["Accuracy: step 3 drops the minus sign", "writing: stock opener"]);
  assert.equal(s.accuracy, 4); assert.equal(s.writing, 4); assert.equal(s.understanding, 5);
  assert.equal(parseScores(JSON.stringify({ flaws: ["accuracy: wrong total"], ...all5, accuracy: 2 })).accuracy, 2, "the cap never raises a score");
  assert.equal(parseScores(JSON.stringify({ flaws: Array.from({ length: 9 }, (_, i) => `depth: flaw ${i}`), ...all5 })).flaws.length, MAX_FLAWS);
  assert.deepEqual(parseScores(JSON.stringify({ flaws: "not a list", ...all5 })).flaws, []);
});
test("quality is 0-1, weighted, and capped for wrong or invented answers", () => {
  const all = (v) => Object.fromEntries(DIMS.map(k => [k, v]));
  assert.equal(DIMS.length, 9);
  assert.equal(quality(all(5)), 1);
  assert.equal(quality(all(1)), 0);
  assert.equal(quality({ ...all(5), accuracy: 2 }), GATE);
  assert.equal(quality({ ...all(5), faithfulness: 1 }), GATE);
  assert.ok(quality({ ...all(5), conciseness: 1 }) > quality({ ...all(5), accuracy: 3 }), "accuracy weighs more than length");
  assert.ok(Math.abs(quality({ ...all(5), writing: 1 }) - quality({ ...all(5), understanding: 1 })) < 1e-12, "writing weighs like understanding");
});
