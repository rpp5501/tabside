import { test } from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { createDocument, serialize } from "./dom-harness.js";
import { inline, renderMarkdown, mathReady } from "../markdown.js";
await mathReady;

globalThis.document = createDocument();

function inlineHtml(text) {
  const host = document.createElement("div");
  inline(host, text);
  return serialize(host);
}

// Exact legacy delimiter behaviour: emphasis is only `*` (`_` never emphasises),
// intraword `*`/`_` stays literal, and an unmatched opener stays literal.
const cases = [
  ["nested em in strong", "**bold *ital* end**", "<div><strong>bold <em>ital</em> end</strong></div>"],
  ["nested em inside strong", "**a *b* c**", "<div><strong>a <em>b</em> c</strong></div>"],
  ["strong inside em opener", "*em **strong** end*", "<div><em>em *</em>strong** end*</div>"],
  ["baseline em", "*a*", "<div><em>a</em></div>"],
  ["baseline strong", "**a**", "<div><strong>a</strong></div>"],
  ["unmatched emphasis", "*a *a ", "<div>*a *a </div>"],
  ["unmatched strong", "**a ", "<div>**a </div>"],
  ["lone star", "*", "<div>*</div>"],
  ["intraword underscore", "a_b_c", "<div>a_b_c</div>"],
  ["underscore never emphasises", "_a_ __b__", "<div>_a_ __b__</div>"],
  ["intraword star", "a*b*c", "<div>a*b*c</div>"],
  ["**a* opens em on the second star", "**a*", "<div><em>*a</em></div>"],
  ["three stars", "***a***", "<div><strong>*a</strong>*</div>"],
  ["strikethrough", "~~a~~", "<div><del>a</del></div>"],
  ["unmatched backtick", "`a", "<div>`a</div>"],
  ["unmatched link", "[a", "<div>[a</div>"],
  ["unsafe link keeps its text only", "[a](javascript:alert(1))", "<div>a</div>"],
];

test("emphasis delimiter edge cases keep the legacy output", () => {
  for (const [name, input, expected] of cases) assert.equal(inlineHtml(input), expected, name);
});

// Streaming re-renders on every chunk; before the fix each failed opener rescanned to the
// end of the text, so an unmatched run was quadratic and froze the panel.
test("20k unmatched openers render in linear time", () => {
  const inputs = [
    "*a ".repeat(20_000),
    "_a ".repeat(20_000),
    "**a ".repeat(20_000),
    "`a ".repeat(20_000),
    "[a".repeat(20_000),
  ];
  let slowest = 0;
  for (const src of inputs) {
    renderMarkdown(src, {}); // warm up the JIT
    let best = Infinity; // of three runs, so one pause on a busy CI machine is not read as slow code
    for (let run = 0; run < 3; run++) {
      const start = performance.now();
      renderMarkdown(src, {});
      best = Math.min(best, performance.now() - start);
    }
    slowest = Math.max(slowest, best);
  }
  assert.ok(slowest < 200, `20k-opener run took ${slowest.toFixed(1)}ms (expected < 200ms)`);
});

// A run with no closer at all stays literal text rather than pairing delimiters.
test("20k unmatched openers stay literal", () => {
  const literals = ["*a ".repeat(20_000), "_a ".repeat(20_000), "[a".repeat(20_000)];
  for (const src of literals) {
    const host = document.createElement("div");
    host.append(renderMarkdown(src, {}));
    assert.equal(serialize(host), `<div><p>${src}</p></div>`);
  }
});

// A line separator inside a list item used to loop forever: the `>`-branch test could not
// span U+2028 while the loop guard could, so the item index never advanced.
test("line separators inside list items terminate", () => {
  const start = performance.now();
  const html = serialize(renderMarkdown("- item\n  > a\u2028b\n"));
  assert.ok(performance.now() - start < 200);
  assert.equal(html, "<ul><li>item<blockquote>a\u2028b</blockquote></li></ul>");
});
