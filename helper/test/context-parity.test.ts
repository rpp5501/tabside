import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { PDFDocument } from "pdf-lib";
import { BrowserBridge } from "../src/browser-mcp.js";
import { buildDocumentContext, parseDocumentReferences, resolveDocumentReference } from "../src/docs/context.js";
import type { LoadedDoc } from "../src/docs/engine.js";
import type { HelperToPanel } from "../../shared/protocol.js";

function document(pages: string[]): LoadedDoc {
  let markdown = "";
  const pageOffsets = pages.map((text, i) => {
    const offset = markdown.length;
    markdown += `<!-- p. ${i + 1} (printed ${100 + i}) -->\n${text}\n`;
    return offset;
  });
  return { markdown, metadata: { docId: "context-parity", title: "東京 — notes", pages: pages.length, pageOffsets, outline: [] } };
}

function excerpts(blocks: ReturnType<typeof buildDocumentContext>): string[] {
  return blocks.flatMap(b => b.type === "resource" && "text" in b.resource ? [b.resource.text] : []);
}

test("generic scanned-PDF questions explicitly disclose the missing text layer and unsupported OCR", () => {
  const doc = document([""]);
  // This is the converter's exact result for a PDF containing only raster images.
  doc.markdown = "no text layer (scanned PDF); OCR not supported yet";
  const context = buildDocumentContext(doc, "Summarize this document");
  const text = context.filter(b => b.type === "text").map(b => b.text).join("\n");
  assert.match(text, /no text layer \(scanned PDF\)/);
  assert.match(text, /OCR not supported/);
  assert.equal(excerpts(context).length, 0, "an image-only PDF must not invent an extracted passage");
});

test("repeated equivalent page references inject evidence once and preserve distinct requests", () => {
  assert.deepEqual(parseDocumentReferences("page 2, pages 2-2, page 2; then page 3", true), [
    { kind: "pages", fromPage: 2, toPage: 2 }, { kind: "pages", fromPage: 3, toPage: 3 },
  ]);
  const blocks = buildDocumentContext(document(["FIRST", "SECOND", "THIRD"]), "page 2, pages 2-2, page 2; then page 3");
  assert.equal(excerpts(blocks).length, 2);
  assert.equal(excerpts(blocks).join("").match(/SECOND/g)?.length, 1);
  assert.equal(excerpts(blocks).join("").match(/THIRD/g)?.length, 1);
  assert.ok(!excerpts(blocks).join("").includes("FIRST"));
});

test("explicit page ranges use physical pages, clamp at the document end and preserve Unicode", () => {
  const unicode = "東京 café العربية 👩🏽‍💻 e\u0301";
  const doc = document(["EXCLUDE-FIRST", unicode, "LAST-PAGE"]);
  assert.deepEqual(resolveDocumentReference(doc, { kind: "pages", fromPage: 2, toPage: 99 }), { fromPage: 2, toPage: 3 });
  const blocks = buildDocumentContext(doc, "Read pages 2–99");
  assert.deepEqual(excerpts(blocks), [doc.markdown.slice(doc.metadata.pageOffsets[1])]);
  assert.match(excerpts(blocks)[0], /p\. 2 \(printed 101\)/);
  assert.ok(excerpts(blocks)[0].includes(unicode));
  assert.ok(!excerpts(blocks)[0].includes("EXCLUDE-FIRST"));
  const resource = blocks.find(b => b.type === "resource");
  assert.ok(resource?.type === "resource");
  assert.ok(decodeURIComponent(resource.resource.uri).includes("東京 — notes"));
  assert.equal(resolveDocumentReference(doc, { kind: "pages", fromPage: 100, toPage: 101 }), undefined);
  assert.match(JSON.stringify(buildDocumentContext(doc, "page 100")), /not resolved.*doc_read/);
});

test("multiple requested ranges share the excerpt budget and explicitly expose missing evidence", () => {
  const doc = document(["FIRST " + "a".repeat(220), "SECOND " + "b".repeat(500), "THIRD"]);
  const blocks = buildDocumentContext(doc, "page 1, page 2, page 3", 400);
  const text = excerpts(blocks);
  assert.equal(text.length, 2);
  assert.equal(text.reduce((sum, part) => sum + part.length, 0), 400);
  assert.match(text[0], /FIRST/);
  assert.match(text[1], /SECOND/);
  assert.match(text[1], /Truncated; use doc_read/);
  assert.ok(!text.join("").includes("THIRD"));
  assert.match(JSON.stringify(blocks), /Some references were not resolved/);
});

async function bridgeHarness(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "context-parity-"));
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  const messages: HelperToPanel[] = [];
  const bridge = new BrowserBridge(msg => messages.push(msg), () => true);
  t.after(async () => {
    bridge.close();
    if (previous === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const reply = (ok: boolean, result: unknown) => {
    const call = messages.filter(m => m.type === "tool_call").at(-1)!;
    assert.ok(call.type === "tool_call");
    bridge.result(call.callId, ok, result);
    return call;
  };
  const pdf = async (text: string) => {
    const doc = await PDFDocument.create();
    doc.addPage().drawText(text, { x: 30, y: 300 });
    return Buffer.from(await doc.save()).toString("base64");
  };
  return { bridge, messages, reply, pdf };
}

test("a previously converted tab resolves its new PDF URL, then rejects a non-PDF without returning stale content", async t => {
  const h = await bridgeHarness(t);
  const firstBytes = await h.pdf("FIRST-DOCUMENT-EVIDENCE");
  const first = h.bridge.tabDocId("chat", 8);
  h.reply(true, { url: "https://fixture.invalid/first.pdf", title: "First", data: firstBytes });
  const firstId = await first;
  const secondBytes = await h.pdf("SECOND-DOCUMENT-EVIDENCE");
  const second = h.bridge.tabDocId("chat", 8);
  const call = h.reply(true, { url: "https://fixture.invalid/second.pdf", title: "Second", data: secondBytes });
  assert.deepEqual(call.args, { tabId: 8, cachedUrls: ["https://fixture.invalid/first.pdf"] });
  const secondId = await second;
  assert.notEqual(secondId, firstId);
  const text = (await h.bridge.getDocEngine().get(secondId)).markdown;
  assert.match(text, /SECOND-DOCUMENT-EVIDENCE/);
  assert.doesNotMatch(text, /FIRST-DOCUMENT-EVIDENCE/);
  const html = h.bridge.tabDocId("chat", 8);
  h.reply(false, "This tab is not a PDF");
  await assert.rejects(html, /not a PDF/);
  assert.deepEqual(h.messages.filter(m => m.type === "document_ready").map(m => m.source), ["https://fixture.invalid/first.pdf", "https://fixture.invalid/second.pdf"]);
});

test("a failed document fetch or conversion can be retried for the same tab without a false ready event", async t => {
  const h = await bridgeHarness(t);
  const closed = h.bridge.tabDocId("chat", 9);
  h.reply(false, "Tab 9 not found");
  await assert.rejects(closed, /not found/);
  const malformed = h.bridge.tabDocId("chat", 9);
  h.reply(true, { url: "https://fixture.invalid/broken.pdf", data: Buffer.from("not a PDF").toString("base64") });
  await assert.rejects(malformed, /Invalid PDF/i);
  assert.equal(h.messages.filter(m => m.type === "document_ready").length, 0);
  const validBytes = await h.pdf("RECOVERED-DOCUMENT-EVIDENCE");
  const recovered = h.bridge.tabDocId("chat", 9);
  const call = h.reply(true, { url: "https://fixture.invalid/recovered.pdf", data: validBytes });
  assert.deepEqual(call.args, { tabId: 9 });
  assert.match((await h.bridge.getDocEngine().get(await recovered)).markdown, /RECOVERED-DOCUMENT-EVIDENCE/);
  assert.equal(h.messages.filter(m => m.type === "document_ready").length, 1);
});

test("an image-only PDF exposes the OCR limitation when its physical page is requested", async t => {
  const h = await bridgeHarness(t);
  const pdf = await PDFDocument.create();
  const image = await pdf.embedPng(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR4nGP8z8Dwn4EIwDiqEAA2YgIB8A9bvAAAAABJRU5ErkJggg==", "base64"));
  pdf.addPage([200, 200]).drawImage(image, { x: 20, y: 20, width: 160, height: 160 });
  const loaded = h.bridge.tabDocId("chat", 10);
  h.reply(true, { url: "https://fixture.invalid/scan.pdf", title: "Scanned page", data: Buffer.from(await pdf.save()).toString("base64") });
  const docId = await loaded;
  assert.match(await h.bridge.getDocEngine().read(docId, { fromPage: 1, toPage: 1 }), /no text layer.*OCR not supported/);
  const doc = await h.bridge.getDocEngine().get(docId);
  assert.deepEqual(excerpts(buildDocumentContext(doc, "Read page 1")), ["no text layer (scanned PDF); OCR not supported yet"]);
  assert.match(JSON.stringify(buildDocumentContext(doc, "Summarize this document")), /no text layer \(scanned PDF\); OCR not supported/);
  assert.deepEqual(h.messages.filter(m => m.type === "document_ready").map(m => m.pages), [1]);
});
