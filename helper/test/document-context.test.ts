import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDocumentContext, parseDocumentReferences, resolveDocumentReference } from "../src/docs/context.js";
import type { LoadedDoc } from "../src/docs/engine.js";

function book(numbered = true): LoadedDoc {
  const pages = ["Contents\n6.5 Q-learning . . . . 131", "Chapter 3 Control\nIntro", "6.5 Q-learning\nLearn actions", "More Q-learning", "6.6 Expected Sarsa\nNext"];
  let markdown = "";
  const pageOffsets = pages.map((text, i) => {
    const offset = markdown.length;
    markdown += `<!-- p. ${i + 1}${i === 2 ? " (printed 131)" : ""} -->\n${text}\n`;
    return offset;
  });
  return { markdown, metadata: { docId: "abc", title: "Book", pages: 5, pageOffsets, outline: [
    { title: "Chapter 3 Control", id: "3", level: 1, page: 2, fromPage: 2, toPage: 5 },
    { title: numbered ? "6.5 Q-learning" : "Q-learning", ...(numbered ? { id: "6.5" } : {}), level: 2, page: 3, fromPage: 3, toPage: 4 },
    { title: "6.6 Expected Sarsa", id: "6.6", level: 2, page: 5, fromPage: 5, toPage: 5 },
  ] } };
}

test("parses section, chapter and page references only with document context", () => {
  for (const text of ["section 6.5", "§6.5", "6.5"]) {
    assert.deepEqual(parseDocumentReferences(text, true), [{ kind: "section", number: "6.5" }]);
  }
  for (const text of ["chapter 3", "ch. 3"]) {
    assert.deepEqual(parseDocumentReferences(text, true), [{ kind: "chapter", number: "3" }]);
  }
  for (const text of ["pages 10-12", "pp. 10–12"]) {
    assert.deepEqual(parseDocumentReferences(text, true), [{ kind: "pages", fromPage: 10, toPage: 12 }]);
  }
  assert.deepEqual(parseDocumentReferences("page 12", true), [{ kind: "pages", fromPage: 12, toPage: 12 }]);
  for (const text of ["version 6.5", "section 6.5", "chapter 3", "pages 10-12"]) {
    assert.deepEqual(parseDocumentReferences(text, false), []);
  }
  for (const text of ["version 6.5", "v6.5", "6.5.0", "pages 12-10", "page 0"]) {
    assert.deepEqual(parseDocumentReferences(text, true), []);
  }
});

test("resolves exact section numbers through outline, and Markdown without numbered bookmarks", () => {
  for (const numbered of [true, false]) {
    assert.deepEqual(resolveDocumentReference(book(numbered), { kind: "section", number: "6.5" }), { fromPage: 3, toPage: 4 });
  }
  const doc = book(false);
  doc.metadata.outline = [];
  assert.deepEqual(resolveDocumentReference(doc, { kind: "section", number: "6.5" }), { fromPage: 3, toPage: 4 });
  assert.equal(resolveDocumentReference(doc, { kind: "section", number: "6.50" }), undefined);
  assert.deepEqual(resolveDocumentReference(doc, { kind: "chapter", number: "3" }), { fromPage: 2, toPage: 5 });
});

test("chapter resolution uses level 1 and supports unnumbered level 1 titles", () => {
  const doc = book();
  doc.metadata.outline = ["One", "Two", "Three"].map((title, i) => ({ title, level: 1, page: i + 1, fromPage: i + 1, toPage: i + 1 }));
  assert.deepEqual(resolveDocumentReference(doc, { kind: "chapter", number: "3" }), { fromPage: 3, toPage: 3 });
});

test("injects named Markdown with physical markers and citation instruction; caps content and outline", () => {
  const blocks = buildDocumentContext(book(false), "Summarize section 6.5");
  assert.equal(blocks.length, 2);
  assert.match(JSON.stringify(blocks), /The relevant section is included; answer from it and cite \[p\. N\]/);
  const resource = blocks.find(b => b.type === "resource");
  assert.ok(resource?.type === "resource" && "text" in resource.resource);
  assert.match(decodeURIComponent(resource.resource.uri), /Book — section 6.5 \(pp. 3–4\)\.md$/);
  assert.match(resource.resource.text, /<!-- p\. 3 \(printed 131\) -->/);
  assert.ok(!resource.resource.text.includes("Expected Sarsa"));

  const doc = book();
  doc.markdown = "<!-- p. 1 -->\n" + "x".repeat(90_000);
  doc.metadata.pages = 1; doc.metadata.pageOffsets = [0];
  const capped = buildDocumentContext(doc, "page 1");
  const excerpt = capped.find(b => b.type === "resource");
  assert.ok(excerpt?.type === "resource" && "text" in excerpt.resource);
  assert.ok(excerpt.resource.text.length <= 40_000);
  assert.match(excerpt.resource.text, /Truncated/);
  assert.match(JSON.stringify(buildDocumentContext(book(), "section 99.9")), /not resolved/);
  doc.metadata.outline = Array.from({ length: 1000 }, (_, i) => ({ title: `Title ${i}`, page: 1, level: 1, fromPage: 1, toPage: 1 }));
  const outline = buildDocumentContext(doc, "Summarize the book");
  assert.ok(JSON.stringify(outline).includes("Title 0"));
  assert.ok(outline[0].type === "text" && outline[0].text.length <= 6000);
  assert.deepEqual(buildDocumentContext(undefined, "version 6.5"), []);
});
