import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createDocument, serialize } from "./dom-harness.js";
import { renderMarkdown, safeUrl, mathReady } from "../markdown.js";
await mathReady;

globalThis.document = createDocument();

function checkStream(source, step = 1, ctx) {
  const target = document.createElement("div");
  let offset = 0, nodes = 0;
  const progress = {};
  for (let end = step; end < source.length + step; end += step) {
    const raw = source.slice(0, end);
    const fragment = renderMarkdown(raw.slice(offset), ctx, progress);
    while (target.childNodes.length > nodes) target.childNodes[nodes].remove();
    target.append(fragment);
    offset += progress.stableLength;
    nodes += progress.stableNodes;
    assert.equal(target.childNodes.map(serialize).join(""), serialize(renderMarkdown(raw, ctx)), `prefix: ${JSON.stringify(raw)}`);
  }
  return { target, offset, nodes };
}

test("streaming markdown matches full rendering at every character", async () => {
  const sample = await readFile(new URL("./render-sample.md", import.meta.url), "utf8");
  const cases = [
    sample,
    "one\n\ntwo\n\nthree\n\nfour",
    "intro\n\n- first\n\n- second\n\n  continued\n\n# heading\n\ntext",
    "intro\n\n| h1 | h2 |\n| :--- | ---: |\n| a | b |\n\nend\n\nmore",
    "a\n\n```js\ninside\n\n# heading\n\n```\n\nnext\n\nlast",
    "a\n\n~~~~\n```\n\n~~~~\n\nnext\n\nlast",
    "a\n\n1. one\n   - nested\n\n   continuation\n2. two\n\n- other\n\nend",
    "a\n\n> quote\n> another\n\nend\n\nlast",
    "a\n\n**bold** [unsafe](javascript:alert(1)) <img onerror=evil()>\n\nend\n\nlast",
    "a\r\n\r\nb\r\n\r\nc\r\n\r\nd",
    "a\rb\r\rc\r\rd\r\re",
    "a\n\nInline $x^2$ and \\(x\\).\n\n$$x^2\n+y$$\n\nend\n\nlast",
  ];
  for (const source of cases) for (const step of [1, 7, 60]) checkStream(source, step);
});

test("streaming checkpoints preserve completed nodes and bound repeated parsing", () => {
  const first = "# First\n\nparagraph\n\n# Third\n\nlast";
  const progress = {};
  const root = document.createElement("div");
  root.append(renderMarkdown(first, undefined, progress));
  assert.ok(progress.stableLength > 0);
  const node = root.firstChild;
  const { target, offset } = checkStream("# First\n\nparagraph\n\n# Third\n\nlast\n\n".repeat(20), 30);
  assert.ok(offset > 500);
  assert.equal(node.tagName, target.firstChild.tagName);
  const original = root.firstChild;
  const tail = renderMarkdown(first.slice(progress.stableLength) + " more", {});
  while (root.childNodes.length > progress.stableNodes) root.childNodes[progress.stableNodes].remove();
  root.append(tail);
  assert.equal(root.firstChild, original);
});

test("random markdown token streams preserve parser behavior", () => {
  const tokens = ["a", " ", "\n", "\n\n", "-", "- item", "1. item", "  nested", "# head", "| x | y |", "|---|---|", "```", "~~~", "> quote", "**b**", "`x`", "---"];
  let seed = 42;
  for (let sample = 0; sample < 150; sample++) {
    let source = "";
    for (let i = 0; i < 35; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      source += tokens[seed % tokens.length];
    }
    checkStream(source, 5);
  }
});

test("unsafe model URLs remain rejected", () => {
  for (const url of ["javascript:alert(1)", "data:text/html,x", "file:///C:/secret", "chrome://extensions"]) assert.equal(safeUrl(url), null);
  assert.equal(safeUrl("https://example.com"), "https://example.com/");
});

test("stream checkpoints preserve PDF citations in all markdown block types", () => {
  const ctx = { docUrl: "file:///C:/reading/paper.pdf#zoom=100" };
  const source = "# Heading [p. 1]\n\nParagraph [pp. 2-3].\n\n- Item [p. 4]\n- Next [p. 5]\n\n> Quote [p. 6]\n\n| Source | Page |\n|---|---|\n| A | [p. 7] |\n\nEnd [p. 8]\n\nLast.";
  const { target } = checkStream(source, 3, ctx);
  const output = serialize(target);
  for (const page of [1, 2, 4, 5, 6, 7, 8]) assert.ok(output.includes(`file:///C:/reading/paper.pdf#page=${page}`));
});

test("escaped and price dollars stay text, real math renders, and TeX that fails shows its source", () => {
  const html = src => serialize(renderMarkdown(src));
  // A saved Gemini answer that used to read "...the normal \ParseError: Unexpected character: '\'".
  assert.equal(html(String.raw`If the rule forces rent down to \$700 instead of the normal \$900, flats get scarce.`),
    "<p>If the rule forces rent down to $700 instead of the normal $900, flats get scarce.</p>");
  assert.equal(html("Tickets cost $5-$10, or US$6 at the door."), "<p>Tickets cost $5-$10, or US$6 at the door.</p>");
  assert.equal(html(String.raw`\*not emphasis\*, a\_b, \`tick\` and C:\Users\me`), String.raw`<p>*not emphasis*, a_b, ` + "`tick`" + String.raw` and C:\Users\me</p>`);
  assert.match(html(String.raw`Area is $\pi r^2$ and $$\frac{a}{b}$$.`), /^<p>Area is <math[^]*<\/math> and <math[^]*display="block"[^]*<\/math>\.<\/p>$/);
  assert.equal(html(String.raw`Here $\undefinedmacro{x}$ fails.`), String.raw`<p>Here <code class=math-source>\undefinedmacro{x}</code> fails.</p>`);
  assert.doesNotMatch(html(String.raw`$x^{2$ and \(\frac{1}{\)`), /ParseError/);
});
