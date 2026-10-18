import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { PDFDocument } from "pdf-lib";
import { Worker } from "node:worker_threads";
import { DocumentEngine } from "../src/docs/engine.js";
import { convertPdfToMarkdown } from "../src/docs/converter.js";

async function cache(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "docs-resources-"));
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const docs = join(dir, "ai-side-panel", "docs");
  await mkdir(docs, { recursive: true });
  return async (number: number, text = `<!-- p. 1 -->\nDocument ${number}`) => {
    const docId = number.toString(16).padStart(64, "0");
    await Promise.all([
      writeFile(join(docs, `${docId}.md`), text),
      writeFile(join(docs, `${docId}.json`), JSON.stringify({ docId, title: `Doc ${number}`, pages: 1, pageOffsets: [0], outline: [] })),
    ]);
    return docId;
  };
}

test("document cache retains recently used documents and reloads evicted ones without data loss", async t => {
  const store = await cache(t);
  const ids = await Promise.all([1, 2, 3, 4, 5].map(i => store(i)));
  const engine = new DocumentEngine();
  const first = await engine.get(ids[0]);
  const second = await engine.get(ids[1]);
  await engine.get(ids[2]);
  await engine.get(ids[3]);
  assert.equal(await engine.get(ids[0]), first);
  await engine.get(ids[4]);
  const reloaded = await engine.get(ids[1]);
  assert.notEqual(reloaded, second);
  assert.deepEqual(reloaded, second);
  assert.equal(await engine.get(ids[0]), first);
});

test("document cache limits retained text, including a single oversized document", async t => {
  const store = await cache(t);
  const ids = await Promise.all([1, 2, 3].map(i => store(i, "x".repeat(3_000_000))));
  const engine = new DocumentEngine();
  const first = await engine.get(ids[0]);
  await engine.get(ids[1]);
  await engine.get(ids[2]);
  assert.notEqual(await engine.get(ids[0]), first);
  const oversizedId = await store(4, "y".repeat(8_000_001));
  const oversized = await engine.get(oversizedId);
  const again = await engine.get(oversizedId);
  assert.notEqual(again, oversized);
  assert.equal(again.markdown, oversized.markdown);
});

test("concurrent disk loads share a document and failed loads allow a later retry", async t => {
  const store = await cache(t);
  const id = await store(1);
  const engine = new DocumentEngine();
  const concurrent = await Promise.all(Array.from({ length: 10 }, () => engine.get(id)));
  for (const doc of concurrent) assert.equal(doc, concurrent[0]);
  const missingId = "2".padStart(64, "0");
  const missing = await Promise.allSettled([engine.get(missingId), engine.get(missingId)]);
  assert.ok(missing.every(result => result.status === "rejected"));
  await store(2);
  assert.equal((await engine.get(missingId)).metadata.docId, missingId);
});

test("loading an already converted document preserves its search index", async t => {
  await cache(t);
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Convex document cache index", { x: 20, y: 200 });
  const bytes = await pdf.save();
  const engine = new DocumentEngine();
  const converted = await engine.getOrConvert(bytes, "Indexed document");
  await engine.search(converted.metadata.docId, "convex");
  const doc = await engine.get(converted.metadata.docId);
  assert.ok(doc.miniSearch);
  const index = doc.miniSearch;
  await engine.getOrConvert(bytes, "Indexed document");
  assert.equal(await engine.get(converted.metadata.docId), doc);
  assert.equal((await engine.get(converted.metadata.docId)).miniSearch, index);
  assert.equal((await engine.search(converted.metadata.docId, "convex"))[0].page, 1);
});

test("a malformed PDF releases its loading task and does not prevent subsequent conversions", async () => {
  await assert.rejects(convertPdfToMarkdown(new TextEncoder().encode("not a PDF")), /Invalid PDF/i);
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Conversion still works", { x: 20, y: 200 });
  const result = await convertPdfToMarkdown(await pdf.save(), "Recovered");
  assert.match(result.markdown, /Conversion still works/);
});

test("conversion settles after extraction workers release their resources, including errors", async t => {
  const activeWorkers = new Set<Worker>();
  const once = Worker.prototype.once;
  const emit = Worker.prototype.emit;
  t.mock.method(Worker.prototype, "once", function (this: Worker, ...args: Parameters<Worker["once"]>) {
    activeWorkers.add(this);
    return once.apply(this, args);
  });
  t.mock.method(Worker.prototype, "emit", function (this: Worker, ...args: Parameters<Worker["emit"]>) {
    if (args[0] === "exit") activeWorkers.delete(this);
    return emit.apply(this, args);
  });
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Worker cleanup", { x: 20, y: 200 });
  await convertPdfToMarkdown(await pdf.save());
  assert.equal(activeWorkers.size, 0, "successful conversion must wait for worker exit");
  await assert.rejects(convertPdfToMarkdown(new TextEncoder().encode("invalid PDF")), /Invalid PDF/i);
  assert.equal(activeWorkers.size, 0, "failed conversion must wait for every worker exit");
});
