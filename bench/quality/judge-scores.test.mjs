import { test } from "node:test";
import assert from "node:assert/strict";
import { parseScores, DIMS, quality, GATE, pageText } from "./judge-scores.mjs";
test("judge page text keeps code whitespace and literals", () => {
  const t = pageText(`<h1>a.py</h1><pre><code>def f(x):\n    if x &lt; 2 and x &gt; 0:\n        return "a  b"\n</code></pre><p>Use   <code>x  &amp;&amp; y</code>   here. &amp;lt;</p>`);
  assert.ok(t.includes(`def f(x):\n    if x < 2 and x > 0:\n        return "a  b"`), t);
  assert.ok(t.endsWith("Use x  && y here. &lt;"), t);
});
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
  assert.ok(quality({ ...all(5), conciseness: 1 }) > quality({ ...all(5), accuracy: 3 }), "accuracy weighs more than length");
});
