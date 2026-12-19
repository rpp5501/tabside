import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ContentBlock } from "@agentclientprotocol/sdk";
import {
  buildFocusedDocument,
  buildPageImageBlocks,
  buildWholeDocument,
  focusCoverageKey,
  selectFocusedRange,
} from "../src/docs/context.js";
import type { LoadedDoc } from "../src/docs/engine.js";

function syntheticBook(overrides?: Partial<LoadedDoc["metadata"]>): LoadedDoc {
  const pages = 100;
  const pageLabels = Array.from({ length: pages }, (_, i) => String(i + 1 - 20));
  const filler = "Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(44);
  let markdown = "";
  const pageOffsets: number[] = [];

  for (let p = 1; p <= pages; p++) {
    pageOffsets.push(markdown.length);
    const printed = pageLabels[p - 1];
    const heading =
      p === 1 ? "Chapter 1 Foundations\n" :
      p === 78 ? "Chapter 7 Methods\n" :
      p === 80 ? "7.1 Core Derivation\n" :
      p === 85 ? "7.2 Extensions\n" : "";
    const literal = p === 82 ? "Literal body marker [p. 3] and <!-- p. 3 --> stay inside page 82.\n" : "";
    markdown += `<!-- p. ${p} (printed ${printed}) -->\n${heading}UNIQUE_PAGE_${p}\n${literal}${filler}\n`;
  }

  return {
    markdown,
    metadata: {
      docId: "focused-doc-id",
      title: "Synthetic Book",
      pages,
      pageOffsets,
      pageLabels,
      outline: [
        { title: "Chapter 1 Foundations", id: "1", level: 1, page: 1, fromPage: 1, toPage: 60 },
        { title: "Chapter 7 Methods", id: "7", level: 1, page: 78, fromPage: 78, toPage: 90 },
        { title: "7.1 Core Derivation", id: "7.1", level: 2, page: 80, fromPage: 80, toPage: 84 },
        { title: "7.2 Extensions", id: "7.2", level: 2, page: 85, fromPage: 85, toPage: 90 },
      ],
      ...overrides,
    },
  };
}

function totalTextLength(blocks: ContentBlock[]): number {
  return blocks.reduce((sum, b) =>
    sum + (b.type === "text" ? b.text.length : b.type === "resource" && "text" in b.resource ? b.resource.text.length : 0), 0);
}

test("selectFocusedRange and buildFocusedDocument isolate section 7.1 cleanly", () => {
  const doc = syntheticBook();
  for (const question of ["summarize section 7.1", "summerize 7.1"]) {
    const range = selectFocusedRange(doc, question);
    assert.deepEqual(range, { fromPage: 80, toPage: 84, label: "section 7.1" });
    assert.ok(range);

    const blocks = buildFocusedDocument(doc, range, Infinity);
    assert.ok(blocks && blocks.length === 2);
    const [note, resource] = blocks;
    assert.ok(note.type === "text");
    assert.ok(resource.type === "resource" && "text" in resource.resource);

    assert.match(note.text, /Synthetic Book/);
    assert.match(note.text, /focused-doc-id/);
    assert.match(note.text, /100 pages/);
    assert.match(note.text, /ONLY physical pages 80–84/);
    assert.match(note.text, /section 7\.1/);
    assert.match(note.text, /printed pages 60–64/);
    assert.match(note.text, /7\.1 Core Derivation \(pp\. 80–84\)/);
    assert.match(note.text, /\[p\. N\]/);
    assert.match(note.text, /doc_read/);
    assert.match(note.text, /instead of guessing/);

    assert.equal(resource.resource.mimeType, "text/markdown");
    assert.match(decodeURIComponent(resource.resource.uri), /^file:\/\/\/documents\/focused-doc-id\/Synthetic Book — section 7\.1 \(pp\. 80–84\)\.md$/);

    for (let p = 80; p <= 84; p++) {
      assert.ok(resource.resource.text.includes(`UNIQUE_PAGE_${p}`), `missing page ${p}`);
      assert.ok(resource.resource.text.includes(`<!-- p. ${p} `), `missing marker ${p}`);
    }
    assert.ok(resource.resource.text.includes("Literal body marker [p. 3] and <!-- p. 3 -->"));
    assert.ok(!resource.resource.text.includes("UNIQUE_PAGE_79"));
    assert.ok(!resource.resource.text.includes("UNIQUE_PAGE_85"));

    const whole = buildWholeDocument(doc, Infinity);
    assert.ok(whole && whole.type === "resource" && "text" in whole.resource);
    const framedLen = totalTextLength(blocks);
    assert.ok(framedLen < whole.resource.text.length * 0.1, `expected <10%, got ${framedLen} / ${whole.resource.text.length}`);
  }
});

test("selectFocusedRange accepts common narrow intents", () => {
  const doc = syntheticBook();
  for (const question of [
    "explain 7.1",
    "what does 7.1 say about convergence?",
    "define the terms in 7.1",
    "derive the equation in 7.1",
    "solve problem 2 in 7.1",
    "quiz me on 7.1",
    "list key points in 7.1",
  ]) {
    assert.deepEqual(selectFocusedRange(doc, question), { fromPage: 80, toPage: 84, label: "section 7.1" }, question);
  }
});

test("selectFocusedRange returns undefined for broad, ambiguous, multi-ref, quantity, version, oversized or unknown queries", () => {
  const doc = syntheticBook();
  for (const question of [
    "compare 7.1 with the whole book",
    "summarize the paper",
    "what changed between version 7.1 and 7.2",
    "it weighs 7.1 kg",
    "summarize 7.1 kg",
    "summarize $7.1",
    "summarize 7.1%",
    "summarize 7.1 million",
    "explain 7.1 and 7.2",
    "explain 7.1 vs 7.2",
    "relate 7.1 to other chapters",
    "summarize 7.1 overall",
    "summarize all of 7.1",
    "summarize the entire 7.1",
    "summarize 7.1 throughout",
    "summarize 7.1 across chapters",
    "summarize chapter 1",
    "summarize 9.9",
    "7.1",
  ]) {
    assert.equal(selectFocusedRange(doc, question), undefined, question);
  }

  const ambiguous = syntheticBook({
    outline: [
      ...doc.metadata.outline,
      { title: "7.1 Duplicate", id: "7.1", level: 2, page: 91, fromPage: 91, toPage: 92 },
    ],
  });
  assert.equal(selectFocusedRange(ambiguous, "summarize 7.1"), undefined);
});

test("printed page request resolves to the physical page and notes the printed label", () => {
  const doc = syntheticBook();
  const range = selectFocusedRange(doc, "explain page 61");
  assert.deepEqual(range, { fromPage: 81, toPage: 81, label: "page 61" });
  assert.ok(range);

  const blocks = buildFocusedDocument(doc, range, Infinity);
  assert.ok(blocks && blocks.length === 2);
  const [note, resource] = blocks;
  assert.ok(note.type === "text");
  assert.match(note.text, /ONLY physical page 81 \(page 61, printed page 61\) is included/);
  assert.ok(resource.type === "resource" && "text" in resource.resource);
  assert.match(decodeURIComponent(resource.resource.uri), /Synthetic Book — page 61 \(pp\. 81–81\)\.md$/);
  assert.ok(resource.resource.text.includes("UNIQUE_PAGE_81"));
  assert.ok(!resource.resource.text.includes("UNIQUE_PAGE_80"));
  assert.ok(!resource.resource.text.includes("UNIQUE_PAGE_82"));
});

test("buildFocusedDocument respects maxChars and caps long outlines; omits printed note when absent", () => {
  const doc = syntheticBook({ pageLabels: undefined });
  const range = { fromPage: 80, toPage: 84, label: "section 7.1" };
  const blocks = buildFocusedDocument(doc, range, Infinity);
  assert.ok(blocks && blocks.length === 2);
  const [note] = blocks;
  assert.ok(note.type === "text");
  assert.ok(!note.text.includes("printed page"));

  const framedLen = totalTextLength(blocks);
  assert.equal(buildFocusedDocument(doc, range, framedLen - 1), undefined);
  assert.ok(buildFocusedDocument(doc, range, framedLen));

  const longOutlineDoc = syntheticBook({
    outline: Array.from({ length: 500 }, (_, i) => ({
      title: `Entry ${i} with a reasonably long heading name`,
      level: 2,
      page: 1,
      fromPage: 1,
      toPage: 1,
    })),
  });
  const longBlocks = buildFocusedDocument(longOutlineDoc, range, Infinity);
  assert.ok(longBlocks && longBlocks[0].type === "text");
  assert.ok(longBlocks[0].text.length < 4600);
  assert.match(longBlocks[0].text, /Truncated/);
});

test("focusCoverageKey differs from whole-document coverage key", () => {
  const range = { fromPage: 80, toPage: 84, label: "section 7.1" };
  const key = focusCoverageKey("focused-doc-id", range);
  assert.equal(key, "docpart:focused-doc-id:80-84");
  assert.notEqual(key, "doc:focused-doc-id");
});

test("buildPageImageBlocks prioritizes math page inside focused range for 'summerize 7.1'", async () => {
  const doc = syntheticBook({ mathPages: [12, 81] });
  const tmpRoot = await mkdtemp(join(tmpdir(), "focused-context-"));
  const cacheDir = join(tmpRoot, "ai-side-panel", "docs");
  const prevLocalAppData = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = tmpRoot;
  try {
    await mkdir(cacheDir, { recursive: true });
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    await writeFile(join(cacheDir, `${doc.metadata.docId}.p12.jpg`), fakeJpeg);
    await writeFile(join(cacheDir, `${doc.metadata.docId}.p81.jpg`), fakeJpeg);

    const blocks = await buildPageImageBlocks([{ doc }], "summerize 7.1", true, 1);
    const texts = blocks.flatMap(b => b.type === "text" ? [b.text] : []);
    assert.ok(texts.includes("[p. 81]"), `expected [p. 81] in ${JSON.stringify(texts)}`);
    assert.ok(!texts.includes("[p. 12]"), `did not expect [p. 12] in ${JSON.stringify(texts)}`);
    assert.ok(texts.some(t => /pages 81 \(equations/i.test(t) && /attached below as images/i.test(t)));
    assert.ok(texts.some(t => /Pages 12 /.test(t) && /were not attached/.test(t)));
    assert.equal(blocks.filter(b => b.type === "image").length, 1);
  } finally {
    if (prevLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = prevLocalAppData;
    await rm(tmpRoot, { recursive: true, force: true });
  }
});
