import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { PDFDocument, PDFName, PDFString, StandardFonts, type PDFFont, type PDFPage } from "pdf-lib";
import type { HelperToPanel, PanelToHelper } from "../../shared/protocol.js";
import { convertPdfToMarkdown } from "../src/docs/converter.js";
import { getDocsCacheDir, getOrConvertDocument, loadCachedDocument } from "../src/docs/cache.js";
import { DocumentEngine } from "../src/docs/engine.js";
import { buildDocumentContext, buildPageImageBlocks, parseDocumentReferences, resolveDocumentReference } from "../src/docs/context.js";
import { renderDocumentPages } from "../src/docs/render.js";
import { isMathDense } from "../src/docs/page-quality.js";

test("page references use printed Arabic and Roman labels, with physical fallback only for unlabelled PDFs", async () => {
  const pdf = await PDFDocument.create();
  for (let p = 1; p <= 7; p++) pdf.addPage().drawText(`Unique content of physical page ${p}`, { x: 40, y: 500 });
  pdf.catalog.set(PDFName.of("PageLabels"), pdf.context.obj({ Nums: [
    0, pdf.context.obj({ S: PDFName.of("r") }), 4, pdf.context.obj({ S: PDFName.of("D") }),
  ] }));
  const doc = await convertPdfToMarkdown(await pdf.save(), "Labelled book");
  for (const [text, fromPage, toPage] of [
    ["page 1", 5, 5], ["pages 1-3", 5, 7], ["page ii", 2, 2], ["p. iv", 4, 4], ["pp. II-IV", 2, 4],
  ] as const) {
    const refs = parseDocumentReferences(text, true);
    assert.equal(refs.length, 1, text);
    assert.deepEqual(resolveDocumentReference(doc, refs[0]), { fromPage, toPage }, text);
    const blocks = buildDocumentContext(doc, text);
    const resource = blocks.find(b => b.type === "resource");
    assert.ok(resource?.type === "resource" && "text" in resource.resource);
    assert.match(resource.resource.text, new RegExp(`^<!-- p\\. ${fromPage} \\(printed `));
    assert.match(resource.resource.text, new RegExp(`physical page ${toPage}`));
  }
  assert.equal(resolveDocumentReference(doc, parseDocumentReferences("page 7", true)[0]), undefined);
  delete doc.metadata.pageLabels;
  assert.deepEqual(resolveDocumentReference(doc, parseDocumentReferences("page 1", true)[0]), { fromPage: 1, toPage: 1 });
  assert.deepEqual(resolveDocumentReference(doc, parseDocumentReferences("pages 6-99", true)[0]), { fromPage: 6, toPage: 7 });
  assert.equal(resolveDocumentReference(doc, parseDocumentReferences("page ii", true)[0]), undefined);
  assert.deepEqual(parseDocumentReferences("page index, page invalid, p. is missing", true), []);
});

async function createSamplePdf(withOutline = true, withPageLabels = false): Promise<Uint8Array> {
  const doc = await PDFDocument.create();

  // Page 1: Introduction
  const p1 = doc.addPage([800, 600]);
  p1.drawText("Introduction to machine learning and pattern classification.", { x: 50, y: 550, size: 12 });

  // Page 2: Chapter 7
  const p2 = doc.addPage([800, 600]);
  p2.drawText("7 Linear classifiers", { x: 50, y: 550, size: 14 });
  p2.drawText("Linear models for classification separate classes with hyperplanes.", { x: 50, y: 500, size: 12 });

  // Page 3: Section 7.1
  const p3 = doc.addPage([800, 600]);
  p3.drawText("7.1 Convex sets", { x: 50, y: 550, size: 14 });
  p3.drawText("A convex set contains the line segment connecting any two points in the set.", { x: 50, y: 500, size: 12 });

  // Page 4: Section 7.2
  const p4 = doc.addPage([800, 600]);
  p4.drawText("7.2 SVM", { x: 50, y: 550, size: 14 });
  p4.drawText("Support vector machines find the maximum margin separating hyperplane.", { x: 50, y: 500, size: 12 });

  if (withOutline) {
    const context = doc.context;
    const outlinesDictRef = context.nextRef();
    const item7Ref = context.nextRef();
    const item71Ref = context.nextRef();
    const item72Ref = context.nextRef();

    context.assign(item7Ref, context.obj({
      Title: PDFString.of("7 Linear classifiers"),
      Parent: outlinesDictRef,
      Dest: context.obj([p2.ref, PDFName.of("Fit")]),
      First: item71Ref,
      Last: item72Ref,
      Count: 2,
    }));

    context.assign(item71Ref, context.obj({
      Title: PDFString.of("7.1 Convex sets"),
      Parent: item7Ref,
      Dest: context.obj([p3.ref, PDFName.of("Fit")]),
      Next: item72Ref,
    }));

    context.assign(item72Ref, context.obj({
      Title: PDFString.of("7.2 SVM"),
      Parent: item7Ref,
      Dest: context.obj([p4.ref, PDFName.of("Fit")]),
      Prev: item71Ref,
    }));

    context.assign(outlinesDictRef, context.obj({
      Type: PDFName.of("Outlines"),
      First: item7Ref,
      Last: item7Ref,
      Count: 3,
    }));

    doc.catalog.set(PDFName.of("Outlines"), outlinesDictRef);
  }

  if (withPageLabels) {
    const context = doc.context;
    const pageLabelsDict = context.obj({
      Nums: [
        0, context.obj({ S: PDFName.of("r") }),
        2, context.obj({ S: PDFName.of("D"), St: 130 }),
      ],
    });
    doc.catalog.set(PDFName.of("PageLabels"), pageLabelsDict);
  }

  return await doc.save();
}

async function createLargePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 1; i <= 50; i++) {
    const p = doc.addPage([800, 800]);
    for (let line = 0; line < 30; line++) {
      p.drawText(`Page ${i} line ${line}: This is a detailed paragraph with abundant text designed to test length capping. Extensive content repeated here to guarantee capping.`, { x: 50, y: 750 - line * 24, size: 10 });
    }
  }
  return await doc.save();
}

async function createScannedPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([600, 400]); // Blank page with no text
  return await doc.save();
}

test("PDF converter extracts reading order, page markers, outline headings and handles de-hyphenation", async () => {
  const pdfBytes = await createSamplePdf(true);
  const { markdown, metadata } = await convertPdfToMarkdown(pdfBytes, "ML Textbook");

  assert.equal(metadata.pages, 4);
  assert.equal(metadata.outline.length, 3);

  // Check outline
  assert.deepEqual(metadata.outline[0], { id: "7", title: "7 Linear classifiers", level: 1, page: 2, fromPage: 2, toPage: 4 });
  assert.deepEqual(metadata.outline[1], { id: "7.1", title: "7.1 Convex sets", level: 2, page: 3, fromPage: 3, toPage: 3 });
  assert.deepEqual(metadata.outline[2], { id: "7.2", title: "7.2 SVM", level: 2, page: 4, fromPage: 4, toPage: 4 });

  // Check page markers
  assert.ok(markdown.includes("<!-- p. 1 -->"));
  assert.ok(markdown.includes("<!-- p. 2 -->"));
  assert.ok(markdown.includes("<!-- p. 3 -->"));
  assert.ok(markdown.includes("<!-- p. 4 -->"));

  // Check headings
  assert.ok(markdown.includes("# 7 Linear classifiers"));
  assert.ok(markdown.includes("## 7.1 Convex sets"));
  assert.ok(markdown.includes("## 7.2 SVM"));
});

test("PDF converter fallback when there is no outline", async () => {
  const pdfBytes = await createSamplePdf(false);
  const { markdown, metadata } = await convertPdfToMarkdown(pdfBytes, "No Outline Doc");

  assert.equal(metadata.pages, 4);
  assert.ok(metadata.outline.length > 0);
  assert.ok(markdown.includes("<!-- p. 1 -->"));
  assert.ok(markdown.includes("7.1 Convex sets"));
});

test("PDF converter detects scanned PDF with no text layer", async () => {
  const pdfBytes = await createScannedPdf();
  const { markdown, metadata } = await convertPdfToMarkdown(pdfBytes);
  assert.deepEqual(metadata.scannedPages, [1]);
  assert.match(markdown, /\[Scanned page: image only, no text layer/);
});

test("PDF converter merges page ranges from every extraction worker in order and rejects invalid PDFs", async () => {
  const doc = await PDFDocument.create();
  const pages = 37; // more than any worker count, and not a multiple of it
  for (let p = 1; p <= pages; p++) doc.addPage([600, 400]).drawText(`Token${p}end content of page ${p}`, { x: 50, y: 300, size: 12 });
  const { markdown, metadata } = await convertPdfToMarkdown(await doc.save(), "Long", "custom-sha");

  assert.equal(metadata.docId, "custom-sha");
  assert.equal(metadata.pages, pages);
  assert.equal(metadata.pageOffsets.length, pages);
  for (let p = 1; p <= pages; p++) {
    const start = metadata.pageOffsets[p - 1];
    const end = p < pages ? metadata.pageOffsets[p] : markdown.length;
    assert.ok(markdown.slice(start, end).startsWith(`<!-- p. ${p} -->\n`), `marker for page ${p} at its offset`);
    assert.ok(markdown.slice(start, end).includes(`Token${p}end `), `page ${p} text sits in page ${p}`);
  }

  await assert.rejects(convertPdfToMarkdown(Buffer.from("not a pdf"), "x"), (error: Error) => error instanceof Error && error.name === "InvalidPDFException");
});

test("Cache stores SHA-256 .json and .md files and returns instant cache hit", async (t) => {
  const tempDir = await mkdtemp(join(tmpdir(), "docs-cache-test-"));
  const origLocal = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = tempDir;
  t.after(async () => {
    if (origLocal === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = origLocal;
    await rm(tempDir, { recursive: true, force: true });
  });

  const pdfBytes = await createSamplePdf(true);
  const first = await getOrConvertDocument(pdfBytes, "Sample");
  assert.equal(first.cacheHit, false);

  const second = await getOrConvertDocument(pdfBytes, "Sample");
  assert.equal(second.cacheHit, true);
  assert.equal(second.metadata.docId, first.metadata.docId);
  assert.equal(second.markdown, first.markdown);

  const loaded = await loadCachedDocument(first.metadata.docId);
  assert.ok(loaded);
  assert.equal(loaded.metadata.title, first.metadata.title);
});

test("pre-conversion and foreground conversion share the same in-flight document", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "docs-preconvert-test-"));
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = previous;
    await rm(dir, { recursive: true, force: true });
  });
  const bytes = await createSamplePdf();
  const first = getOrConvertDocument(bytes, "Pre-converted");
  const second = getOrConvertDocument(bytes, "Foreground");
  assert.equal(first, second);
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a, b);
  assert.equal(a.cacheHit, false);
  assert.equal((await getOrConvertDocument(bytes)).cacheHit, true);
});

test("DocumentEngine handles doc_outline, doc_search and doc_read including section 7.1", async (t) => {
  const tempDir = await mkdtemp(join(tmpdir(), "docs-engine-test-"));
  const origLocal = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = tempDir;
  t.after(async () => {
    if (origLocal === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = origLocal;
    await rm(tempDir, { recursive: true, force: true });
  });

  const pdfBytes = await createSamplePdf(true);
  const engine = new DocumentEngine();
  const { metadata } = await engine.getOrConvert(pdfBytes, "ML Book");

  // Test doc_outline
  const outline = await engine.outline(metadata.docId);
  assert.equal(outline.length, 3);
  assert.equal(outline[1].id, "7.1");
  assert.equal(outline[1].fromPage, 3);

  // Test doc_search
  const hits = await engine.search(metadata.docId, "hyperplane", 10);
  assert.ok(hits.length >= 1);
  assert.ok(hits.some(h => h.page === 2 || h.page === 4));
  assert.ok(hits[0].snippet.includes("hyperplane") || hits[0].snippet.includes("hyperplanes"));

  const convexHits = await engine.search(metadata.docId, "convex", 10);
  assert.ok(convexHits.length >= 1);
  assert.equal(convexHits[0].page, 3);
  assert.equal(convexHits[0].section, "7.1 Convex sets");

  // Test doc_read with section "7.1"
  const sectionContent = await engine.read(metadata.docId, { section: "7.1" });
  assert.ok(sectionContent.includes("<!-- p. 3 -->"));
  assert.ok(sectionContent.includes("7.1 Convex sets"));

  // Test doc_read with page range
  const rangeContent = await engine.read(metadata.docId, { fromPage: 2, toPage: 3 });
  assert.ok(rangeContent.includes("<!-- p. 2 -->"));
  assert.ok(rangeContent.includes("<!-- p. 3 -->"));
  assert.ok(!rangeContent.includes("<!-- p. 4 -->"));

  // Test doc_read capping at 60k chars
  const largeBytes = await createLargePdf();
  const { metadata: largeMeta } = await engine.getOrConvert(largeBytes, "Large Book");
  const readLarge = await engine.read(largeMeta.docId, { fromPage: 1, toPage: 35 });
  assert.ok(readLarge.length <= 65_000);
  assert.match(readLarge, /Truncated at ~60,000 characters\. To continue reading, call doc_read with fromPage=/);
});

// Full helper integration test harness
async function docHarness(t: TestContext, mode = "normal", extraConfig: object = {}) {
  const dir = await mkdtemp(join(tmpdir(), "doc-helper-test-"));
  await mkdir(join(dir, "ai-side-panel"));
  const stub = fileURLToPath(new URL("./stub-agent.js", import.meta.url));
  const log = join(dir, "agent.jsonl");
  const command = { command: process.execPath, args: [stub, mode, log] };
  await writeFile(
    join(dir, "ai-side-panel/config.json"),
    JSON.stringify({ idleSeconds: 0, ...extraConfig, providers: { claude: command, codex: command, gemini: command, nvidia: command, openrouter: command } }),
  );
  const p = spawn(process.execPath, [fileURLToPath(new URL("../src/index.js", import.meta.url))], {
    env: { ...process.env, LOCALAPPDATA: dir, TEMP: dir, TMP: dir },
  });
  const messages: HelperToPanel[] = [];
  const waiters: (() => void)[] = [];
  let buffer = Buffer.alloc(0);
  let stderr = "";
  p.stderr.on("data", d => { stderr += d; });
  p.stdout.on("data", d => {
    buffer = Buffer.concat([buffer, d]);
    while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
      const size = buffer.readUInt32LE(0);
      messages.push(JSON.parse(buffer.subarray(4, 4 + size).toString()));
      buffer = buffer.subarray(4 + size);
    }
    for (const wake of waiters.splice(0)) wake();
  });
  const exited = new Promise<void>(resolve => p.once("exit", () => resolve()));
  t.after(async () => {
    p.stdin.end();
    const timer = setTimeout(() => p.kill(), 2000);
    await exited;
    clearTimeout(timer);
    await rm(dir, { recursive: true, force: true });
  });

  function send(msg: PanelToHelper | unknown): void {
    const body = Buffer.from(JSON.stringify(msg));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length);
    p.stdin.write(Buffer.concat([header, body]));
  }

  async function next<T extends HelperToPanel["type"]>(type: T): Promise<Extract<HelperToPanel, { type: T }>> {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const index = messages.findIndex(m => m.type === type);
      if (index >= 0) return messages.splice(index, 1)[0] as Extract<HelperToPanel, { type: T }>;
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 100);
        waiters.push(() => { clearTimeout(timer); resolve(); });
      });
    }
    const agentErrors = (await readFile(log, "utf8").catch(() => "")).trim().split("\n").filter(Boolean)
      .map(line => JSON.parse(line)).filter(entry => entry.method === "stub-error");
    throw new Error(`Waiting for ${type}; queued ${JSON.stringify(messages)}; stderr ${stderr}; agent errors ${JSON.stringify(agentErrors)}`);
  }

  async function session(provider: "claude" | "codex" | "gemini" | "nvidia" = "codex") {
    send({ type: "new_session", provider });
    const started = await next("session_started");
    await next("session_config");
    return started;
  }

  return { send, next, session, messages, dir, log };
}

test("PDF attachment too big for the budget is converted, cached, emits document_ready and adds a bounded outline with citation instruction", { timeout: 20_000 }, async (t) => {
  const h = await docHarness(t, "normal", { contextChars: { codex: 400 } });
  const started = await h.session();
  const pdfBytes = await createSamplePdf(true);
  const base64Data = Buffer.from(pdfBytes).toString("base64");

  h.send({
    type: "prompt",
    sessionId: started.sessionId,
    text: "inspect-content",
    attachments: [{ kind: "file", name: "ml-book.pdf", mimeType: "application/pdf", data: base64Data }],
  });

  const docReady = await h.next("document_ready");
  assert.equal(docReady.sessionId, started.sessionId);
  assert.equal(docReady.title, "ml-book.pdf");
  assert.equal(docReady.pages, 4);

  // Inspect the content prompt received by stub-agent
  const delta = await h.next("text_delta");
  const promptBlocks = JSON.parse(delta.text);
  assert.equal(promptBlocks.length, 3); // context note, outline, then the question last
  assert.equal(promptBlocks[2].text, "inspect-content");

  // First block contains citation instruction
  assert.match(promptBlocks[0].text, /Cite as \[p\. N\] using the physical page number N from the markers/);

  // The document is available by ID, with bounded outline context rather than a full PDF blob.
  assert.equal(promptBlocks[1].type, "text");
  assert.ok(promptBlocks[1].text.includes(`Document "ml-book.pdf" (docId=${docReady.docId}, 4 pages).`));
  assert.match(promptBlocks[1].text, /Read the needed range with doc_read; cite \[p\. N\]/);
  assert.match(promptBlocks[1].text, /7\.1 Convex sets \(pp\. 3–3\)/);
  assert.ok(promptBlocks[1].text.length <= 6000);

  await h.next("turn_done");
});

test("a model without tools gets the start of a PDF that is over budget, once, not an outline and a tool to call", { timeout: 20_000 }, async t => {
  const h = await docHarness(t, "normal", { contextChars: { nvidia: 600 } });
  const { sessionId } = await h.session("nvidia");
  const attachments = [{ kind: "file" as const, name: "ml-book.pdf", mimeType: "application/pdf", data: Buffer.from(await createSamplePdf(true)).toString("base64") }];
  const ask = async () => { h.send({ type: "prompt", sessionId, text: "inspect-content", attachments }); const text = (await h.next("text_delta")).text; await h.next("turn_done"); return text; };
  const first = await ask();
  assert.ok(JSON.parse(first).some((b: any) => b.type === "resource" && b.resource.text.includes("<!-- p. 1")), first);
  assert.match(first, /only the first part of this document is included/);
  const second = await ask();
  assert.match(second, /The first part of .* was sent earlier/);
  assert.ok(!JSON.parse(second).some((b: any) => b.type === "resource"));
  assert.doesNotMatch(first + second, /doc_/);
});

test("explicit PDF reference embeds the section before the agent can request tools", { timeout: 20_000 }, async t => {
  const h = await docHarness(t, "normal", { contextChars: { codex: 600 } });
  const started = await h.session();
  h.send({ type: "prompt", sessionId: started.sessionId, text: "inspect-content: summarize §7.1", attachments: [
    { kind: "file", name: "book.pdf", mimeType: "application/pdf", data: Buffer.from(await createSamplePdf(true, true)).toString("base64") },
  ] });
  await h.next("document_ready");
  const blocks = JSON.parse((await h.next("text_delta")).text);
  const excerpt = blocks.find((b: any) => b.type === "resource");
  assert.ok(excerpt);
  assert.match(decodeURIComponent(excerpt.resource.uri), /section 7\.1 \(pp\. 3–3\)\.md/);
  assert.match(excerpt.resource.text, /<!-- p\. 3 \(printed 130\) -->/);
  assert.ok(!excerpt.resource.text.includes("<!-- p. 4"));
  assert.ok(h.messages.every(m => m.type !== "tool_call"));
  await h.next("turn_done");
});

test("prompt pre-converts PDF tabs and embeds context before contacting the agent", { timeout: 20_000 }, async t => {
  const h = await docHarness(t);
  const started = await h.session();
  h.send({ type: "prompt", sessionId: started.sessionId, text: "inspect-content: summarize section 7.1", contextTabIds: [42] });
  const pageText = await h.next("tool_call");
  assert.equal(pageText.tool, "get_page_text");
  h.send({ type: "tool_result", callId: pageText.callId, ok: false, error: "This tab is a PDF document." });
  const fetch = await h.next("tool_call");
  assert.equal(fetch.tool, "fetch_document");
  assert.deepEqual(fetch.args, { tabId: 42 });
  h.send({ type: "tool_result", callId: fetch.callId, ok: true, result: { title: "Tab Book", contentType: "application/pdf", data: Buffer.from(await createSamplePdf()).toString("base64") } });
  await h.next("document_ready");
  const blocks = JSON.parse((await h.next("text_delta")).text);
  assert.match(JSON.stringify(blocks), /7\.1 Convex sets/);
  assert.ok(blocks.some((b: any) => b.type === "resource"));
  assert.ok(!blocks[0].text.includes("Read them with the get_page_text"));
  await h.next("turn_done");
});

for (const readable of [true, false]) test(`ordinary context tabs: page text ${readable ? "inlined" : "unreadable -> get_page_text hint"}, no document references`, { timeout: 20_000 }, async t => {
  const h = await docHarness(t);
  const started = await h.session();
  h.send({ type: "prompt", sessionId: started.sessionId, text: "inspect-content: version 6.5", contextTabIds: [43] });
  for (let i = 0; i < 2; i++) {
    const call = await h.next("tool_call");
    // The unreadable case also covers a tab that closed: the prompt must still go out.
    if (call.tool === "fetch_document") h.send({ type: "tool_result", callId: call.callId, ok: false, error: readable ? "This tab is not a PDF" : "Tab 43 not found: No tab with id: 43." });
    else if (readable) h.send({ type: "tool_result", callId: call.callId, ok: true, result: { title: "Release notes", url: "https://example.com/notes", text: "Version 6.5 adds speed." } });
    else h.send({ type: "tool_result", callId: call.callId, ok: false, error: "Cannot access a chrome:// URL" });
  }
  const blocks = JSON.parse((await h.next("text_delta")).text);
  if (readable) {
    assert.equal(blocks.length, 3); // note, page, question last
    assert.equal(blocks[2].text, "inspect-content: version 6.5");
    assert.match(blocks[0].text, /\(id 43\) is included below/);
    assert.doesNotMatch(blocks[0].text, /Read them with the get_page_text/);
    assert.match(blocks[1].text, /^<page tabId="43" title="Release notes" url="https:\/\/example.com\/notes">\nVersion 6\.5 adds speed\.\n<\/page>$/);
  } else {
    assert.equal(blocks.length, 1);
    assert.match(blocks[0].text, /get_page_text/);
  }
  await h.next("turn_done");
});

test("fetch_document flow via fake extension: filePath variant", { timeout: 20_000 }, async (t) => {
  const h = await docHarness(t);
  const started = await h.session();

  const pdfBytes = await createSamplePdf(true);
  const filePath = join(h.dir, "test-doc.pdf");
  await writeFile(filePath, pdfBytes);

  h.send({ type: "prompt", sessionId: started.sessionId, text: "hello", contextTabIds: [42] }); // attach tab 42 so the agent may read it
  for (let i = 0; i < 2; i++) { const pre = await h.next("tool_call"); h.send({ type: "tool_result", callId: pre.callId, ok: false, error: "skip" }); }
  await h.next("text_delta"); await h.next("text_delta"); await h.next("turn_done");

  // Simulate prompt triggering doc tool via mcp
  // We can call the bridge directly or simulate an MCP client call
  h.send({
    type: "prompt",
    sessionId: started.sessionId,
    text: "mcp", // stub agent calls get_page_text, but we can test tool_call handling
  });

  const toolCall = await h.next("tool_call");
  assert.equal(toolCall.tool, "get_page_text");

  // Panel responds with tool_result
  h.send({
    type: "tool_result",
    callId: toolCall.callId,
    ok: true,
    result: "some page text",
  });

  await h.next("text_delta");
  await h.next("turn_done");
});

test("resume_session reuses a warm chat and remoteSessionId without replaying history", { timeout: 20_000 }, async (t) => {
  const h = await docHarness(t);
  const started = await h.session();
  const remoteId = started.remoteSessionId;
  assert.ok(remoteId && remoteId.length > 0);

  // Send resume_session
  h.send({
    type: "resume_session",
    provider: "codex",
    remoteSessionId: remoteId,
  });

  const resumed = await h.next("session_started");
  assert.equal(resumed.sessionId, started.sessionId); // reuse the warm local session and its working directory
  assert.equal(resumed.remoteSessionId, remoteId); // same remoteSessionId
  assert.equal(resumed.provider, "codex");

  const config = await h.next("session_config");
  assert.ok(config.options.length > 0);

  // Verify that replayed history was NOT streamed as text_delta
  assert.equal(h.messages.filter(m => m.type === "text_delta").length, 0);
  const calls = (await readFile(h.log, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.equal(calls.filter(call => call.method === "session/new").length, 1);
  assert.equal(calls.filter(call => call.method === "session/resume" || call.method === "session/load").length, 0);
});

test("fetch_document flow via fake extension: filePath and base64 variants in BrowserBridge", async (t) => {
  const tempDir = await mkdtemp(join(tmpdir(), "bridge-fetch-doc-"));
  const origLocal = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = tempDir;
  t.after(async () => {
    if (origLocal === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = origLocal;
    await rm(tempDir, { recursive: true, force: true });
  });

  const messages: HelperToPanel[] = [];
  const bridge = new (await import("../src/browser-mcp.js")).BrowserBridge(msg => messages.push(msg), () => true);
  await bridge.start();
  t.after(() => bridge.close());

  const pdfBytes = await createSamplePdf(true);
  const sampleFilePath = join(tempDir, "sample.pdf");
  await writeFile(sampleFilePath, pdfBytes);

  // 1. Test filePath variant
  const outlinePromise = (bridge as any).handleDocTool("session-1", "doc_outline", { tabId: 10 });
  const toolCall1 = messages.find(m => m.type === "tool_call" && (m as any).tool === "fetch_document");
  assert.ok(toolCall1 && toolCall1.type === "tool_call");
  assert.deepEqual(toolCall1.args, { tabId: 10 });

  bridge.result(toolCall1.callId, true, { filePath: sampleFilePath, title: "Sample Book" });
  const outlineResult = await outlinePromise;
  assert.equal(outlineResult.length, 3);
  assert.equal(outlineResult[1].id, "7.1");

  const ready1 = messages.find(m => m.type === "document_ready");
  assert.ok(ready1 && ready1.type === "document_ready");
  assert.equal(ready1.title, "Sample Book");
  assert.equal(ready1.pages, 4);

  // 2. Test base64 variant
  messages.length = 0;
  const searchPromise = (bridge as any).handleDocTool("session-1", "doc_search", { tabId: 20, query: "convex" });
  const toolCall2 = messages.find(m => m.type === "tool_call" && (m as any).tool === "fetch_document");
  assert.ok(toolCall2 && toolCall2.type === "tool_call");
  assert.deepEqual(toolCall2.args, { tabId: 20 });

  const doc2 = await PDFDocument.create();
  const page2 = doc2.addPage([800, 600]);
  page2.drawText("7.1 Convex sets", { x: 50, y: 550, size: 14 });
  page2.drawText("Convex optimization notes for base64.", { x: 50, y: 500, size: 12 });
  const pdfBytes2 = await doc2.save();
  const base64Data = Buffer.from(pdfBytes2).toString("base64");
  bridge.result(toolCall2.callId, true, { data: base64Data, title: "Base64 Book" });
  const searchResult = await searchPromise;
  assert.ok(Array.isArray(searchResult) && searchResult.length >= 1);
  assert.equal(searchResult[0].page, 1);
  assert.equal(searchResult[0].section, "7.1 Convex sets");

  const ready2 = messages.find(m => m.type === "document_ready");
  assert.ok(ready2 && ready2.type === "document_ready");
  assert.equal(ready2.title, "Base64 Book");

  // 3. The site sent it too slowly in the browser, and does so to the helper too: it gives up and says so.
  messages.length = 0;
  const late = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", () => late(50));
  t.mock.method(globalThis, "fetch", async (_url: string, { signal }: { signal: AbortSignal }) =>
    new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(9)); signal.addEventListener("abort", () => c.error(signal.reason)); } })));
  const slow = (bridge as any).handleDocTool("session-1", "doc_outline", { tabId: 30 });
  const toolCall3 = messages.find(m => m.type === "tool_call") as any;
  bridge.result(toolCall3.callId, true, { url: "https://example.com/slow.pdf", tooLarge: true, slow: true });
  await assert.rejects(slow, /sending this PDF too slowly/);
});

test("resume_session via session/load ignores replayed history notifications", { timeout: 20_000 }, async (t) => {
  const h = await docHarness(t, "load");
  const started = await h.session();
  const remoteId = started.remoteSessionId;

  h.send({
    type: "resume_session",
    provider: "codex",
    remoteSessionId: remoteId,
  });

  const resumed = await h.next("session_started");
  assert.equal(resumed.remoteSessionId, remoteId);
  await h.next("session_config");

  // Verify that the replayed history "old history" from session/load was NOT streamed as text_delta
  assert.equal(h.messages.filter(m => m.type === "text_delta").length, 0);
});

test("resume_session failure returns actionable error message", { timeout: 20_000 }, async (t) => {
  const h = await docHarness(t, "resume-fail");
  h.send({
    type: "resume_session",
    provider: "codex",
    remoteSessionId: "non-existent-session-id",
  });

  const err = await h.next("error");
  assert.equal(err.message, "could not reopen this chat; start a new one");
});

test("PDF with printed page labels produces <!-- p. N (printed L) --> and reports page and label in outline and search", async (t) => {
  const pdfBytes = await createSamplePdf(true, true);
  const { markdown, metadata } = await convertPdfToMarkdown(pdfBytes, "Labeled ML Book");

  assert.equal(metadata.pages, 4);
  assert.ok(markdown.includes("<!-- p. 1 (printed i) -->"));
  assert.ok(markdown.includes("<!-- p. 2 (printed ii) -->"));
  assert.ok(markdown.includes("<!-- p. 3 (printed 130) -->"));
  assert.ok(markdown.includes("<!-- p. 4 (printed 131) -->"));

  // Check outline items report both physical page and printed label
  assert.equal(metadata.outline[0].page, 2);
  assert.equal(metadata.outline[0].label, "ii");
  assert.equal(metadata.outline[1].page, 3);
  assert.equal(metadata.outline[1].label, "130");
  assert.equal(metadata.outline[2].page, 4);
  assert.equal(metadata.outline[2].label, "131");

  const engine = new DocumentEngine();
  const loaded = await engine.getOrConvert(pdfBytes, "Labeled ML Book");
  const outline = await engine.outline(loaded.metadata.docId);
  assert.equal(outline[2].page, 4);
  assert.equal(outline[2].label, "131");

  const hits = await engine.search(loaded.metadata.docId, "hyperplane", 10);
  assert.ok(hits.length >= 1);
  const hit4 = hits.find(h => h.page === 4);
  assert.ok(hit4);
  assert.equal(hit4.label, "131");

  const readSec = await engine.read(loaded.metadata.docId, { section: "7.2" });
  assert.ok(readSec.includes("<!-- p. 4 (printed 131) -->"));
});

test("first call to doc_read/doc_search with only a tabId, conversion not cached yet, section id", async (t) => {
  const tempDir = await mkdtemp(join(tmpdir(), "first-call-test-"));
  const origLocal = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = tempDir;
  t.after(async () => {
    if (origLocal === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = origLocal;
    await rm(tempDir, { recursive: true, force: true });
  });

  const messages: HelperToPanel[] = [];
  const bridge = new (await import("../src/browser-mcp.js")).BrowserBridge(msg => messages.push(msg), () => true);
  await bridge.start();
  t.after(() => bridge.close());

  const pdfBytes = await createSamplePdf(true);
  const sampleFilePath = join(tempDir, "first-call.pdf");
  await writeFile(sampleFilePath, pdfBytes);

  // First call to doc_read with tabId and section "7.1"
  const readPromise = (bridge as any).handleDocTool("session-1", "doc_read", { tabId: 101, section: "7.1" });
  const toolCall1 = messages.find(m => m.type === "tool_call" && (m as any).tool === "fetch_document");
  assert.ok(toolCall1 && toolCall1.type === "tool_call");
  assert.deepEqual(toolCall1.args, { tabId: 101 });

  bridge.result(toolCall1.callId, true, { filePath: sampleFilePath, title: "First Call Doc" });
  const readResult = await readPromise;
  assert.ok(typeof readResult === "string");
  assert.ok(readResult.includes("<!-- p. 3"));
  assert.ok(readResult.includes("7.1 Convex sets"));

  // Subsequent call to doc_search with tabId: the tab is asked again (it may have navigated), the conversion is reused.
  const searchPromise = (bridge as any).handleDocTool("session-1", "doc_search", { tabId: 101, query: "hyperplane" });
  const toolCall2 = messages.filter(m => m.type === "tool_call").at(-1);
  assert.ok(toolCall2 && toolCall2.type === "tool_call" && toolCall2.callId !== toolCall1.callId);
  bridge.result(toolCall2.callId, true, { filePath: sampleFilePath, title: "First Call Doc" });
  const searchResult = await searchPromise;
  assert.ok(Array.isArray(searchResult));
  assert.ok(searchResult.some((h: any) => h.page === 2 || h.page === 4));
  assert.equal(messages.filter(m => m.type === "document_ready").length, 1);
});

test("an http PDF already converted is not downloaded again in a new chat", async (t) => {
  const tempDir = await mkdtemp(join(tmpdir(), "url-cache-test-"));
  const origLocal = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = tempDir;
  t.after(async () => {
    if (origLocal === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = origLocal;
    await rm(tempDir, { recursive: true, force: true });
  });
  const messages: HelperToPanel[] = [];
  const bridge = new (await import("../src/browser-mcp.js")).BrowserBridge(msg => messages.push(msg), () => true);
  await bridge.start();
  t.after(() => bridge.close());
  const url = "https://example.com/book.pdf";
  const first = bridge.tabDocId("chat-1", 5);
  const call1 = messages.filter(m => m.type === "tool_call").at(-1)!;
  assert.ok(call1.type === "tool_call" && !("cachedUrls" in call1.args));
  bridge.result(call1.callId, true, { url, title: "Book", data: Buffer.from(await createSamplePdf(true)).toString("base64") });
  const docId = await first;
  const second = bridge.tabDocId("chat-2", 5);
  const call2 = messages.filter(m => m.type === "tool_call").at(-1)!;
  assert.ok(call2.type === "tool_call");
  assert.deepEqual(call2.args, { tabId: 5, cachedUrls: [url] });
  bridge.result(call2.callId, true, { url, title: "Book", contentType: "application/pdf", cached: true });
  assert.equal(await second, docId);
  assert.deepEqual(messages.filter(m => m.type === "document_ready").map(m => m.sessionId), ["chat-1", "chat-2"]);
});

test("concurrent first calls for the same document share one conversion", async (t) => {
  const tempDir = await mkdtemp(join(tmpdir(), "concurrent-calls-test-"));
  const origLocal = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = tempDir;
  t.after(async () => {
    if (origLocal === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = origLocal;
    await rm(tempDir, { recursive: true, force: true });
  });

  const messages: HelperToPanel[] = [];
  const bridge = new (await import("../src/browser-mcp.js")).BrowserBridge(msg => messages.push(msg), () => true);
  await bridge.start();
  t.after(() => bridge.close());

  const pdfBytes = await createSamplePdf(true);
  const sampleFilePath = join(tempDir, "concurrent.pdf");
  await writeFile(sampleFilePath, pdfBytes);

  // Launch two concurrent calls with tabId: 102 (uncached)
  const readPromise = (bridge as any).handleDocTool("session-1", "doc_read", { tabId: 102, section: "7.1" });
  const outlinePromise = (bridge as any).handleDocTool("session-1", "doc_outline", { tabId: 102 });

  // Only one fetch_document tool call should be dispatched
  const fetchCalls = messages.filter(m => m.type === "tool_call" && (m as any).tool === "fetch_document");
  assert.equal(fetchCalls.length, 1);

  bridge.result((fetchCalls[0] as any).callId, true, { filePath: sampleFilePath, title: "Concurrent Doc" });

  const [readRes, outlineRes] = await Promise.all([readPromise, outlinePromise]);
  assert.ok(typeof readRes === "string" && readRes.includes("7.1 Convex sets"));
  assert.ok(Array.isArray(outlineRes) && outlineRes.length === 3);
  assert.equal(outlineRes[1].id, "7.1");
  assert.equal(outlineRes[1].page, 3);
});

// Scanned (image-only) PDFs: every page is a PNG of rendered text embedded with pdf-lib, no text layer.
async function createImageOnlyPdf(pages: number): Promise<Uint8Array> {
  const { createCanvas } = await import("@napi-rs/canvas");
  const doc = await PDFDocument.create();
  for (let i = 1; i <= pages; i++) {
    const canvas = createCanvas(600, 800);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, 600, 800);
    ctx.fillStyle = "#000"; ctx.font = "48px sans-serif"; ctx.fillText(`Scan page ${i}`, 50, 100);
    ctx.fillRect(50, 150, 100 * i, 40);
    const image = await doc.embedPng(canvas.toBuffer("image/png"));
    doc.addPage([300, 400]).drawImage(image, { x: 0, y: 0, width: 300, height: 400 });
  }
  return await doc.save();
}

async function inTempCache<T>(fn: () => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "scan-cache-"));
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  try { return await fn(); } finally {
    if (previous === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

test("scanned detection is per page: text pages stay text, image-only pages are flagged and noted", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([600, 400]).drawText("A real text layer with enough characters.", { x: 50, y: 300, size: 12 });
  const scanned = await PDFDocument.load(await createImageOnlyPdf(1));
  doc.addPage((await doc.copyPages(scanned, [0]))[0]);
  const { markdown, metadata } = await convertPdfToMarkdown(await doc.save());
  assert.deepEqual(metadata.scannedPages, [2]);
  assert.match(markdown, /<!-- p\. 2 -->\n\[Scanned page: image only/);
  assert.ok(!markdown.split("<!-- p. 2")[0].includes("Scanned page"));
});

test("scanned pages are sent as JPEGs (cached on disk) to image-capable providers, capped, with a note", async () => {
  await inTempCache(async () => {
    const engine = new DocumentEngine();
    const { metadata } = await engine.getOrConvert(await createImageOnlyPdf(8), "Scan");
    assert.deepEqual(metadata.scannedPages, [1, 2, 3, 4, 5, 6, 7, 8]);
    const doc = await engine.get(metadata.docId);
    const texts = (blocks: any[]) => blocks.filter(b => b.type === "text").map(b => b.text);

    const first = await buildPageImageBlocks([{ doc }], "summarize this", true);
    const images = first.filter(b => b.type === "image");
    assert.equal(images.length, 6);
    assert.equal((images[0] as any).mimeType, "image/jpeg");
    assert.equal(Buffer.from((images[0] as any).data, "base64").subarray(0, 2).toString("hex"), "ffd8");
    assert.match((first[0] as any).text, /^Scanned pages 1, 2, 3, 4, 5, 6 \(no text layer\) of "Scan" are attached .* Scanned pages 7, 8 of "Scan" were not attached/);
    assert.match((first[1] as any).text, /At most 6 page images/);

    const t0 = performance.now();
    const second = await buildPageImageBlocks([{ doc }], "summarize this", true); // from the disk cache
    assert.equal(second.filter(b => b.type === "image").length, 6);
    assert.ok(performance.now() - t0 < 1000);

    const ref = await buildPageImageBlocks([{ doc }], "what is on page 7?", true);
    assert.deepEqual(texts(ref).slice(1), ["[p. 7]"]);
    assert.equal(ref.filter(b => b.type === "image").length, 1);
    assert.ok(!texts(ref).some(t => /At most/.test(t)));

    const bytes = await buildPageImageBlocks([{ doc }], "pages 1-8", true, 6, 1); // byte budget keeps at least one image
    assert.equal(bytes.filter(b => b.type === "image").length, 1);
    assert.match(texts(bytes)[1], /At most/);

    assert.match(texts(await buildPageImageBlocks([{ doc }], "page 2", false))[0], /^Pages 1, 2, 3, 4, 5, 6, 7, 8 of "Scan" are scanned images without a text layer, and this provider cannot read images/);
  });
});

// TeX-like math with pdf-lib: italic letters, upright digits and operators, Symbol-font signs, and ^c / _c as a small raised or
// lowered glyph. Every glyph is its own text run, as TeX output reaches pdfjs.
type MathFonts = Record<"i" | "r" | "s", PDFFont>;
function drawEquation(page: PDFPage, fonts: MathFonts, tex: string, x: number, y: number, size = 12): void {
  for (let i = 0; i < tex.length; i++) {
    let c = tex[i], rise = 0, s = size;
    if (c === " ") { x += size / 4; continue; }
    if (c === "^" || c === "_") { rise = c === "^" ? size * 0.4 : -size * 0.25; s = size * 0.7; c = tex[++i]; }
    const font = /[a-zA-Z]/.test(c) ? fonts.i : /[0-9()+=,./]/.test(c) ? fonts.r : fonts.s;
    page.drawText(c, { x, y: y + rise, size: s, font });
    x += font.widthOfTextAtSize(c, s);
  }
}

// A problem set: 1 prose, 2 equations, 3 a code listing (one-letter tokens in monospace), 4 equations.
async function createMathPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const fonts: MathFonts = { i: await doc.embedFont(StandardFonts.TimesRomanItalic), r: await doc.embedFont(StandardFonts.TimesRoman), s: await doc.embedFont(StandardFonts.Symbol) };
  const [courier, courierBold] = [await doc.embedFont(StandardFonts.Courier), await doc.embedFont(StandardFonts.CourierBold)];
  const pages = Array.from({ length: 4 }, () => doc.addPage([612, 792]));
  ["1 Warm-up", "2 Derivatives", "3 Code", "4 Integrals"].forEach((title, i) => pages[i].drawText(title, { x: 72, y: 720, size: 16, font: fonts.r }));
  for (let line = 0; line < 12; line++) pages[0].drawText("Read the chapter on limits before class and bring questions about continuity.", { x: 72, y: 680 - line * 18, size: 12, font: fonts.r });
  pages[1].drawText("Differentiate each function and simplify.", { x: 72, y: 690, size: 12, font: fonts.r });
  ["f(x) = x^3 − 2x + 1", "g(t) = t^2 sin t", "h(x) = √x + 1/x^2", "y = αx^2 + βx + γ"].forEach((tex, i) => drawEquation(pages[1], fonts, tex, 90, 650 - i * 40));
  for (let line = 0; line < 12; line++) ["x", "=", "a", "+", "b"].forEach((token, i) => pages[2].drawText(token, { x: 72 + i * 15, y: 680 - line * 18, size: 12, font: i % 2 ? courierBold : courier }));
  pages[3].drawText("Evaluate the integrals and the sum.", { x: 72, y: 690, size: 12, font: fonts.r });
  ["∫_0^1 x^2 dx = 1/3", "∫_0^π sin x dx = 2", "∑_k k^2 = n(n + 1)(2n + 1)/6"].forEach((tex, i) => drawEquation(pages[3], fonts, tex, 90, 650 - i * 40));
  return await doc.save();
}

test("isMathDense: isolated glyphs, sub/superscripts and math symbols mark a page; prose and a lone formula do not", () => {
  let x = 0;
  const run = (str: string, y = 0, fontSize = 12) => { const item = { str, x, y, width: str.length * 6, fontSize }; x += item.width; return item; };
  const prose = Array.from({ length: 40 }, () => run("words of an ordinary sentence"));
  assert.equal(isMathDense(prose), false);
  const formula = () => [run("f"), run("("), run("x"), run(")"), run("="), run("x"), run("2", 5, 8), run("+"), run("α")];
  assert.equal(isMathDense([...prose.slice(0, 10), ...formula()]), false); // one formula: too few tokens
  assert.equal(isMathDense([...prose.slice(0, 10), ...Array.from({ length: 4 }, formula).flat()]), true);
  assert.equal(isMathDense([...prose, ...prose, ...prose, ...prose, ...prose, ...Array.from({ length: 3 }, formula).flat()]), false); // too sparse
});

test("equation pages are detected from the text layer and keep their text; prose and monospace code are not", async () => {
  const { markdown, metadata } = await convertPdfToMarkdown(await createMathPdf(), "Problem set");
  assert.deepEqual(metadata.mathPages, [2, 4]);
  assert.equal(metadata.scannedPages, undefined);
  assert.match(markdown, /Differentiate each function/);
  assert.match(markdown, /∫/);
  const { metadata: plain } = await convertPdfToMarkdown(await createSamplePdf(), "Plain");
  assert.deepEqual(plain.mathPages, []);
});

test("equation page images: named pages and sections first, then the page in view, one budget across documents", async () => {
  await inTempCache(async () => {
    const engine = new DocumentEngine();
    const math = await engine.get((await engine.getOrConvert(await createMathPdf(), "Problem set")).metadata.docId);
    const scan = await engine.get((await engine.getOrConvert(await createImageOnlyPdf(3), "Scan")).metadata.docId);
    const pages = (blocks: any[]) => blocks.filter(b => b.type === "text" && /^\[p\. \d+\]$/.test(b.text)).map(b => Number(b.text.slice(4, -1)));
    const notes = (blocks: any[]) => blocks.filter(b => b.type === "text" && !/^\[p\./.test(b.text)).map(b => b.text).join("\n");

    const named = await buildPageImageBlocks([{ doc: math }], "how do I start page 4?", true);
    assert.deepEqual(pages(named), [4]);
    // The fixture's fonts are the non-embedded standard ones: their glyphs must show up in the image, not a blank page.
    const { createCanvas, loadImage } = await import("@napi-rs/canvas");
    const jpeg = await loadImage(Buffer.from((named.find(b => b.type === "image") as any).data, "base64"));
    const ctx = createCanvas(jpeg.width, jpeg.height).getContext("2d");
    ctx.drawImage(jpeg, 0, 0);
    const pixels = ctx.getImageData(0, 0, jpeg.width, jpeg.height).data;
    let dark = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] < 128) dark++;
    assert.ok(dark > 2000, `rendered page has ${dark} dark pixels`);
    assert.match(notes(named), /^Pages 4 \(equations, which the extracted text garbles\) of "Problem set" are attached below as images; read them directly, taking formulas from the images, and cite \[p\. N\]\. Pages 2 of "Problem set" have equations that the extracted text may garble; their images were not attached\. To see one, ask the user to name the page/);
    assert.deepEqual(pages(await buildPageImageBlocks([{ doc: math }], "explain section 2", true)), [2]);
    assert.deepEqual(pages(await buildPageImageBlocks([{ doc: math }], "explain page 1", true)), []); // named, but not an equation page
    assert.deepEqual(pages(await buildPageImageBlocks([{ doc: math }], "solve all of these", true)), [2, 4]); // nothing named: the first ones

    // The page in view comes first; without named pages its neighbours follow, within the budget.
    const viewed = await buildPageImageBlocks([{ doc: math, page: 4 }], "what does this mean?", true, 1);
    assert.deepEqual(pages(viewed), [4]);
    assert.match(notes(viewed), /Pages 2 of "Problem set" have equations .* not attached[\s\S]*At most 1 page images/);
    assert.deepEqual(pages(await buildPageImageBlocks([{ doc: math, page: 4 }], "compare with page 2", true)), [2, 4]);

    // One budget for the prompt: documents take turns, scanned and equation pages alike, each with its own note.
    const both = await buildPageImageBlocks([{ doc: math }, { doc: scan }], "summarize", true, 3);
    assert.equal(both.filter(b => b.type === "image").length, 3);
    assert.match(notes(both), /Pages 2, 4 \(equations[^\n]*"Problem set" are attached/);
    assert.match(notes(both), /Scanned pages 1 \(no text layer\) of "Scan" are attached[^\n]*Scanned pages 2, 3 of "Scan" were not attached/);
    assert.match(notes(both), /At most 3 page images/);
    const none = await buildPageImageBlocks([{ doc: math }], "solve", true, 0); // attachments used up the budget
    assert.deepEqual(pages(none), []);
    assert.match(notes(none), /Pages 2, 4 of "Problem set" have equations/);

    // Text-only providers are unchanged: equation pages add nothing.
    assert.deepEqual(await buildPageImageBlocks([{ doc: math }], "page 2", false), []);
  });
});

test("drawing the pages of a damaged PDF fails instead of holding up the question", async () => {
  await inTempCache(async () => {
    await mkdir(getDocsCacheDir(), { recursive: true });
    await writeFile(join(getDocsCacheDir(), "broken.pdf"), "not a PDF");
    await assert.rejects(renderDocumentPages("broken", [1]), /PDF render process ended with code 1/);
  });
});

test("equation PDF prompt: image-capable provider gets page images and a note, no-image provider gets neither", { timeout: 40_000 }, async t => {
  for (const [mode, expectImages] of [["normal", true], ["no-image", false]] as const) {
    const h = await docHarness(t, mode);
    const started = await h.session();
    h.send({ type: "prompt", sessionId: started.sessionId, text: "inspect-content: solve problem 1", attachments: [
      { kind: "file", name: "problems.pdf", mimeType: "application/pdf", data: Buffer.from(await createMathPdf()).toString("base64") },
    ] });
    await h.next("document_ready");
    const blocks = JSON.parse((await h.next("text_delta")).text);
    const text = JSON.stringify(blocks);
    assert.match(text, /Differentiate each function/); // the text goes out either way
    assert.equal(blocks.filter((b: any) => b.type === "image").length, expectImages ? 2 : 0);
    assert.equal(/extracted text garbles/.test(text), expectImages);
    await h.next("turn_done");
  }
});

test("scanned PDF prompt: image-capable provider gets images, no-image provider gets a text note", { timeout: 40_000 }, async t => {
  for (const [mode, expectImages] of [["normal", true], ["no-image", false]] as const) {
    const h = await docHarness(t, mode);
    const started = await h.session();
    h.send({ type: "prompt", sessionId: started.sessionId, text: "inspect-content: read page 2", attachments: [
      { kind: "file", name: "scan.pdf", mimeType: "application/pdf", data: Buffer.from(await createImageOnlyPdf(3)).toString("base64") },
    ] });
    await h.next("document_ready");
    const blocks = JSON.parse((await h.next("text_delta")).text);
    const images = blocks.filter((b: any) => b.type === "image");
    const text = JSON.stringify(blocks);
    if (expectImages) {
      assert.equal(images.length, 1);
      assert.match(text, /Scanned pages 2 \(no text layer\) of .*? are attached below as images/);
    } else {
      assert.equal(images.length, 0);
      assert.match(text, /scanned images without a text layer, and this provider cannot read images/);
    }
    await h.next("turn_done");
  }
});

test("doc_read on a scanned page says it is an image instead of returning empty text", async () => {
  await inTempCache(async () => {
    const engine = new DocumentEngine();
    const { metadata } = await engine.getOrConvert(await createImageOnlyPdf(2), "Scan");
    assert.match(await engine.read(metadata.docId, { fromPage: 2 }), /\[Scanned page: image only, no text layer\. Its image is attached/);
  });
});


// Large-context behaviour: shared per-provider budget, whole content when it fits, send once per chat.
type Harness = Awaited<ReturnType<typeof docHarness>>;
const pageOf = (text: string, tabId = 42) => ({ title: "Big page", url: "https://example.com/big", text });
async function ask(h: Harness, sessionId: string, tabId: number, page: { title: string; url: string; text: string }, question = "inspect-content: q") {
  h.send({ type: "prompt", sessionId, text: question, contextTabIds: [tabId] });
  for (let i = 0; i < 2; i++) {
    const call = await h.next("tool_call");
    if (call.tool === "fetch_document") h.send({ type: "tool_result", callId: call.callId, ok: false, error: "This tab is not a PDF" });
    else h.send({ type: "tool_result", callId: call.callId, ok: true, result: page });
  }
  const blocks = JSON.parse((await h.next("text_delta")).text);
  await h.next("turn_done");
  return blocks as any[];
}
const sentChars = (blocks: any[]) => blocks.reduce((n, b) => n + (b.text?.length ?? b.resource?.text?.length ?? 0), 0);

test("a 300k-char page is sent whole to Claude, question last; Codex cuts it at its smaller budget and says so", { timeout: 30_000 }, async t => {
  const h = await docHarness(t, "normal", { contextChars: { codex: 100_000 } });
  const text = "word ".repeat(60_000);
  const claude = await h.session("claude");
  const whole = await ask(h, claude.sessionId, 42, pageOf(text));
  assert.equal(whole.length, 3);
  assert.ok(whole[1].text.includes(text) && !whole[1].text.includes("get_page_text has the rest"));
  assert.equal(whole[2].text, "inspect-content: q");
  const codex = await h.session("codex");
  const cut = await ask(h, codex.sessionId, 42, pageOf(text));
  assert.ok(cut[1].text.length < 100_500);
  assert.match(cut[1].text, /\[Included the first 100000 of 300000 characters; get_page_text has the rest\.\]/);
});

test("a page bigger than the budget goes out as its beginning plus the passages the question is about", { timeout: 30_000 }, async t => {
  const h = await docHarness(t, "normal", { contextChars: { claude: 20_000 } });
  const filler = Array.from({ length: 4_000 }, (_, i) => `Line ${i} about messages, fields and servers.`);
  filler[3_000] = "10.2.3. Retry-After: a server sends a date or a number of seconds.";
  const text = filler.join("\n");
  const { sessionId } = await h.session("claude");
  const found = (await ask(h, sessionId, 42, pageOf(text), "inspect-content: which section defines Retry-After?"))[1].text;
  assert.match(found, /\[Included the first \d+ of \d+ characters; get_page_text has the rest\.\]\n\[Characters \d+ to \d+ of the page, found for this question:\]/);
  assert.ok(found.includes(filler[3_000]) && found.length < 20_500);
  const [, from, to] = found.match(/\[Characters (\d+) to (\d+)/)!;
  assert.ok(found.includes(text.slice(Number(from), Number(to))), "the offsets are where get_page_text can go on reading");
  // Its beginning is in the chat now: a second question brings only what it is about, not the beginning again.
  const next = await ask(h, sessionId, 42, pageOf(text), "inspect-content: and what is on Line 3500 about messages?");
  const passage = next.find(b => b.text?.startsWith("<page"))!.text;
  assert.ok(passage.includes(filler[3_500]) && !passage.includes("Line 10 ") && passage.length < 5_500, passage.slice(0, 300));
  const other = await h.session("claude"); // words that are on every screen of the page point nowhere: the plain cut
  assert.match((await ask(h, other.sessionId, 42, pageOf(text), "inspect-content: summarize the messages and servers"))[1].text, /has the rest\.\]\n<\/page>$/);
});

test("a PDF bigger than the budget comes with the passages the question is about, for Gemini after its beginning", { timeout: 30_000 }, async t => {
  const h = await docHarness(t, "normal", { contextChars: { claude: 20_000, gemini: 20_000 } });
  const doc = await PDFDocument.create();
  for (let p = 0; p < 40; p++) {
    const page = doc.addPage([612, 792]);
    for (let l = 0; l < 40; l++) page.drawText(p === 30 && l === 5 ? "Training took 3.14E23 flops in total." : `Page ${p} line ${l} about models and data.`, { x: 20, y: 755 - l * 12, size: 8 });
  }
  const attachments = [{ kind: "file" as const, name: "paper.pdf", mimeType: "application/pdf", data: Buffer.from(await doc.save()).toString("base64") }];
  for (const provider of ["claude", "gemini"] as const) {
    const { sessionId } = await h.session(provider);
    const texts = async (text: string) => { h.send({ type: "prompt", sessionId, text, attachments }); const blocks = JSON.parse((await h.next("text_delta")).text); await h.next("turn_done"); return blocks.filter((b: any) => b.type === "resource").map((b: any) => b.resource.text).join("\n") as string; };
    const first = await texts("inspect-content: how many flops did training take?");
    assert.match(first, /\[From page 3[01], found for this question:\][\s\S]*3\.14E23 flops/);
    assert.equal(first.includes("Page 0 line 0 "), provider === "gemini");
    assert.ok(first.length <= 20_000, `${first.length}`);
    const second = await texts("inspect-content: what else is said about flops?");
    assert.ok(second.includes("3.14E23") && !second.includes("Page 0 line 0 ") && second.length < 6_000, "a second question doesn't bring the beginning again");
  }
});

test("a book bigger than the budget falls back to question-relevant sections plus outline", { timeout: 120_000 }, async t => {
  const h = await docHarness(t);
  const started = await h.session("claude");
  const doc = await PDFDocument.create();
  const outlineRefs: any[] = [], line = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau";
  const pages = Array.from({ length: 420 }, (_, p) => {
    const page = doc.addPage([612, 792]);
    if (p % 140 === 0) page.drawText(`${p / 140 + 1}.1 Part ${p / 140 + 1}`, { x: 20, y: 770, size: 8 });
    for (let l = 0; l < 62; l++) page.drawText(`${line} ${p}.${l}`, { x: 20, y: 755 - l * 12, size: 5 });
    return page;
  });
  const ctx = doc.context, root = ctx.nextRef();
  for (const p of [0, 140, 280]) { const ref = ctx.nextRef(); outlineRefs.push(ref); ctx.assign(ref, ctx.obj({ Title: PDFString.of(`${p / 140 + 1}.1 Part ${p / 140 + 1}`), Parent: root, Dest: ctx.obj([pages[p].ref, PDFName.of("Fit")]) })); }
  outlineRefs.forEach((r, i) => { const d = ctx.lookup(r) as any; if (i) d.set(PDFName.of("Prev"), outlineRefs[i - 1]); if (i < 2) d.set(PDFName.of("Next"), outlineRefs[i + 1]); });
  ctx.assign(root, ctx.obj({ Type: "Outlines", First: outlineRefs[0], Last: outlineRefs[2], Count: 3 }));
  doc.catalog.set(PDFName.of("Outlines"), root);
  const data = Buffer.from(await doc.save()).toString("base64");
  h.send({ type: "prompt", sessionId: started.sessionId, text: "inspect-content: summarize section 2.1", attachments: [{ kind: "file", name: "big.pdf", mimeType: "application/pdf", data }] });
  const ready = await h.next("document_ready");
  const blocks = JSON.parse((await h.next("text_delta")).text);
  await h.next("turn_done");
  const sections = blocks.filter((b: any) => b.type === "resource");
  assert.equal(sections.length, 1);
  assert.match(decodeURIComponent(sections[0].resource.uri), /section 2\.1 \(pp\. 141–280\)/);
  assert.ok(sentChars(blocks) < 410_000, `fallback stays within the budget, got ${sentChars(blocks)}`); // the 2 MB+ book is never sent whole
  assert.match(sections[0].resource.text, /use doc_read for the remaining content/); assert.ok(ready.docId);
  assert.equal(blocks.at(-1).text, "inspect-content: summarize section 2.1");
});

for (const scanned of [false, true]) test(`the same ${scanned ? "scanned" : "text"} PDF attached as a file and two tabs uses context once`, { timeout: 40_000 }, async t => {
  const h = await docHarness(t);
  const { sessionId } = await h.session("claude");
  const data = Buffer.from(scanned ? await createImageOnlyPdf(1) : await createSamplePdf(true)).toString("base64");
  h.send({ type: "prompt", sessionId, text: "inspect-content: summarize this document", contextTabIds: [42, 43], attachments: [
    { kind: "file", name: "book.pdf", mimeType: "application/pdf", data },
  ] });
  for (let n = 0; n < 4; n++) {
    const call = await h.next("tool_call");
    if (call.tool === "fetch_document") h.send({ type: "tool_result", callId: call.callId, ok: true, result: { title: "book.pdf", data } });
    else h.send({ type: "tool_result", callId: call.callId, ok: false, error: "This tab is a PDF document." });
  }
  const blocks = JSON.parse((await h.next("text_delta")).text);
  await h.next("turn_done");
  assert.equal(blocks.filter((b: any) => b.type === "resource").length, 1, "one copy of document text/outline");
  assert.equal(blocks.filter((b: any) => b.type === "image").length, scanned ? 1 : 0, "one copy of each scanned page");
});

test("PDF context deduplicates bytes, not filenames, and preserves both sources", { timeout: 40_000 }, async t => {
  const h = await docHarness(t);
  const { sessionId } = await h.session("claude");
  const first = Buffer.from(await createSamplePdf(true)).toString("base64");
  const secondPdf = await PDFDocument.create();
  secondPdf.addPage().drawText("Distinct source: amber granite inventory contains 23 items.", { x: 40, y: 500, size: 12 });
  const second = Buffer.from(await secondPdf.save()).toString("base64");
  h.send({ type: "prompt", sessionId, text: "inspect-content: compare the sources", attachments:
    [first, second, first].map(data => ({ kind: "file", name: "book.pdf", mimeType: "application/pdf", data })),
  });
  const blocks = JSON.parse((await h.next("text_delta")).text);
  await h.next("turn_done");
  const sources = blocks.filter((b: any) => b.type === "resource");
  assert.equal(sources.length, 2);
  assert.match(sources[0].resource.text, /Introduction to machine learning/);
  assert.match(sources[1].resource.text, /amber granite inventory contains 23 items/);
  assert.notEqual(sources[0].resource.uri, sources[1].resource.uri);
});

test("a document that fits is sent whole with its outline first, then only noted as unchanged", { timeout: 30_000 }, async t => {
  const h = await docHarness(t);
  const started = await h.session("claude");
  const attachments = [{ kind: "file", name: "book.pdf", mimeType: "application/pdf", data: Buffer.from(await createSamplePdf(true)).toString("base64") }];
  h.send({ type: "prompt", sessionId: started.sessionId, text: "inspect-content: first", attachments });
  await h.next("document_ready");
  const first = JSON.parse((await h.next("text_delta")).text);
  await h.next("turn_done");
  const whole = first.find((b: any) => b.type === "resource").resource.text as string;
  assert.ok(whole.indexOf("Outline:") < whole.indexOf("<!-- p. 1"));
  assert.match(whole, /<!-- p\. 4/);
  assert.match(first[0].text, /Cite as \[p\. N\]/);
  h.send({ type: "prompt", sessionId: started.sessionId, text: "inspect-content: second", attachments });
  await h.next("document_ready");
  const second = JSON.parse((await h.next("text_delta")).text);
  await h.next("turn_done");
  assert.equal(second.length, 1);
  assert.match(second[0].text, /was sent earlier in this chat and has not changed\.\n\ninspect-content: second$/);
});

test("the second prompt in a chat sends an 'unchanged' note instead of the page text; a changed page is sent again", { timeout: 30_000 }, async t => {
  const h = await docHarness(t);
  const { sessionId } = await h.session("claude");
  const a = pageOf("first version of the page " + "x".repeat(1000));
  const one = await ask(h, sessionId, 42, a);
  assert.ok(one.some(b => b.text?.startsWith("<page tabId=\"42\"")));
  const two = await ask(h, sessionId, 42, a, "inspect-content: follow-up");
  assert.equal(two.length, 1);
  assert.equal(two[0].text, 'The text of tab 42 ("Big page", https://example.com/big) was sent earlier in this chat and has not changed.\n\ninspect-content: follow-up');
  const changed = await ask(h, sessionId, 42, { ...a, text: a.text + " edited" });
  assert.ok(changed.some(b => b.text?.startsWith("<page tabId=\"42\"") && b.text.includes("edited")));
  const other = await docHarness(t);
  const fresh = await other.session("claude"); // a new chat gets the text again
  assert.ok((await ask(other, fresh.sessionId, 42, a)).some(b => b.text?.startsWith("<page tabId=\"42\"")));
});

test("config contextChars overrides the default and is validated", { timeout: 30_000 }, async t => {
  const h = await docHarness(t, "normal", { contextChars: { claude: 2_000 } });
  const { sessionId } = await h.session("claude");
  const blocks = await ask(h, sessionId, 42, pageOf("y".repeat(10_000)));
  assert.match(blocks[1].text, /\[Included the first 2000 of 10000 characters; get_page_text has the rest\.\]/);
  const { loadConfig } = await import("../src/providers.js");
  const dir = await mkdtemp(join(tmpdir(), "ctx-config-")), previous = process.env.LOCALAPPDATA;
  t.after(async () => { process.env.LOCALAPPDATA = previous; await rm(dir, { recursive: true, force: true }); });
  await mkdir(join(dir, "ai-side-panel")); process.env.LOCALAPPDATA = dir;
  await writeFile(join(dir, "ai-side-panel/config.json"), JSON.stringify({ contextChars: { codex: -1 } }));
  await assert.rejects(loadConfig(), /contextChars\.codex must be a nonnegative integer/);
});

test("only a question that asks for facts counts as a lookup", async () => {
  const { isLookup } = await import("../src/helper.js");
  for (const yes of ["Who wrote this book, and how many copies are in stock?", "Which section defines the Retry-After field?", "Compare PEP 484 and PEP 604. For each, give the date it was created.",
    "How much higher is the score with 32 heads? Give both scores and the difference.", "what is the price"]) assert.ok(isLookup(yes), yes);
  for (const no of ["Why does the paper divide by the square root of d_k?", "How does the number of heads change the score?", "What are the key differences, and when would I use each?", "Which plan is best for me?",
    "Summarize this page", "Explain which version to pick", "List every date in this document", "Solve number 3", "What is attention?", "who ".repeat(200)]) assert.ok(!isLookup(no), no);
});

test("Gemini's page stops before its message limit, and the question comes first when the message is still too long", { timeout: 30_000 }, async t => {
  const h = await docHarness(t);
  const latin = await ask(h, (await h.session("gemini")).sessionId, 42, pageOf("y".repeat(400_000)));
  assert.ok(Buffer.byteLength(latin.map(b => b.text ?? "").join("")) < 175_000);
  assert.ok(!latin[0].text?.startsWith("The user's question"));
  const wide = await ask(h, (await h.session("gemini")).sessionId, 42, pageOf("語".repeat(400_000)), "inspect-content: who wrote this?");
  assert.ok(wide[0].text?.startsWith("The user's question"));
  assert.doesNotMatch(latin.at(-1)!.text!, /shown above/);
  const [question, note] = wide.at(-1)!.text!.split("\n\n(");
  assert.ok(wide[0].text?.includes(question));
  assert.match(note, /^If this only asks for facts shown above/); // Gemini alone gets it, with a lookup about a page or document
});

test("stopping turn 1 keeps PDF, citation, style and web page for retry; after success turn 2 sends short notes; different chat resends", { timeout: 30_000 }, async t => {
  const h = await docHarness(t);
  const { sessionId } = await h.session("claude");
  const pdf = [{ kind: "file" as const, name: "book.pdf", mimeType: "application/pdf", data: Buffer.from(await createSamplePdf(true)).toString("base64") }];
  const page = pageOf("page body for retry " + "z".repeat(800));
  const answerTab = async () => {
    for (let i = 0; i < 2; i++) {
      const call = await h.next("tool_call");
      if (call.tool === "fetch_document") h.send({ type: "tool_result", callId: call.callId, ok: false, error: "This tab is not a PDF" });
      else h.send({ type: "tool_result", callId: call.callId, ok: true, result: page });
    }
  };

  h.send({ type: "prompt", sessionId, text: "inspect-cancel: first", contextTabIds: [42], attachments: pdf, instructions: "Be terse." });
  await answerTab();
  const cancelledPayload = JSON.parse((await h.next("text_delta")).text) as any[];
  h.send({ type: "cancel", sessionId });
  assert.equal((await h.next("turn_done")).stopReason, "cancelled");
  assert.ok(cancelledPayload.some(b => b.type === "resource"));
  assert.match(cancelledPayload[0].text, /Cite as \[p\. N\]/);
  assert.match(cancelledPayload[0].text, /<answer-style>[\s\S]*Be terse\./);
  assert.ok(cancelledPayload.some(b => b.text?.startsWith("<page tabId=\"42\"")));

  // Retry after Stop: required evidence, citation guidance, style and page text must all appear again.
  h.send({ type: "prompt", sessionId, text: "inspect-content: retry", contextTabIds: [42], attachments: pdf, instructions: "Be terse." });
  await answerTab();
  const retriedPayload = JSON.parse((await h.next("text_delta")).text) as any[];
  assert.equal((await h.next("turn_done")).stopReason, "end_turn");
  assert.ok(retriedPayload.some(b => b.type === "resource"));
  assert.match(retriedPayload[0].text, /Cite as \[p\. N\]/);
  assert.match(retriedPayload[0].text, /<answer-style>[\s\S]*Be terse\./);
  assert.ok(retriedPayload.some(b => b.text?.startsWith("<page tabId=\"42\"")));
  assert.doesNotMatch(retriedPayload[0].text, /was sent earlier in this chat/);

  // Next unchanged turn after success uses short notes and omits repeated citation/style.
  h.send({ type: "prompt", sessionId, text: "inspect-content: second", contextTabIds: [42], attachments: pdf, instructions: "Be terse." });
  await answerTab();
  const secondPayload = JSON.parse((await h.next("text_delta")).text) as any[];
  assert.equal((await h.next("turn_done")).stopReason, "end_turn");
  assert.equal(secondPayload.length, 1);
  assert.match(secondPayload[0].text, /was sent earlier in this chat and has not changed/);
  assert.doesNotMatch(secondPayload[0].text, /Cite as \[p\. N\]/);
  assert.doesNotMatch(secondPayload[0].text, /<answer-style>/);

  // A different chat receives the full context again.
  const other = await h.session("claude");
  h.send({ type: "prompt", sessionId: other.sessionId, text: "inspect-content: other", contextTabIds: [42], attachments: pdf, instructions: "Be terse." });
  await answerTab();
  const otherPayload = JSON.parse((await h.next("text_delta")).text) as any[];
  assert.equal((await h.next("turn_done")).stopReason, "end_turn");
  assert.ok(otherPayload.some(b => b.type === "resource"));
  assert.match(otherPayload[0].text, /Cite as \[p\. N\]/);
  assert.match(otherPayload[0].text, /<answer-style>[\s\S]*Be terse\./);
  assert.ok(otherPayload.some(b => b.text?.startsWith("<page tabId=\"42\"")));
});

test("provider error and max_tokens preserve earlier committed context and resend uncommitted items", { timeout: 30_000 }, async t => {
  const h = await docHarness(t);
  const { sessionId } = await h.session("claude");
  const pdfA = { kind: "file" as const, name: "a.pdf", mimeType: "application/pdf", data: Buffer.from(await createSamplePdf(true)).toString("base64") };
  const docB = await PDFDocument.create();
  docB.addPage().drawText("Second document unique payload beta-99.", { x: 40, y: 500, size: 12 });
  const pdfB = { kind: "file" as const, name: "b.pdf", mimeType: "application/pdf", data: Buffer.from(await docB.save()).toString("base64") };

  // Turn 1 succeeds and commits pdfA + style S1 + citation.
  h.send({ type: "prompt", sessionId, text: "inspect-content: t1", attachments: [pdfA], instructions: "S1" });
  await h.next("text_delta");
  assert.equal((await h.next("turn_done")).stopReason, "end_turn");

  // Turn 2 throws after dispatch: pdfB + style S2 must not be committed.
  h.send({ type: "prompt", sessionId, text: "inspect-error: t2", attachments: [pdfA, pdfB], instructions: "S2" });
  await h.next("text_delta");
  await h.next("error");
  assert.equal((await h.next("turn_done")).stopReason, "error");

  // Turn 3 hits max_tokens: retention is uncertain, so pdfB + style S2 still must not be committed.
  h.send({ type: "prompt", sessionId, text: "inspect-max-tokens: t3", attachments: [pdfA, pdfB], instructions: "S2" });
  const maxPayload = JSON.parse((await h.next("text_delta")).text) as any[];
  assert.equal((await h.next("turn_done")).stopReason, "max_tokens");
  assert.ok(maxPayload.some(b => b.type === "resource" && b.resource.text.includes("beta-99")));
  assert.match(maxPayload[0].text, /<answer-style>[\s\S]*S2/);

  // Turn 4 succeeds: pdfA stays a short note while pdfB and S2 are sent in full.
  h.send({ type: "prompt", sessionId, text: "inspect-content: t4", attachments: [pdfA, pdfB], instructions: "S2" });
  const finalPayload = JSON.parse((await h.next("text_delta")).text) as any[];
  assert.equal((await h.next("turn_done")).stopReason, "end_turn");
  assert.match(finalPayload[0].text, /"a\.pdf".*was sent earlier in this chat and has not changed/);
  assert.equal(finalPayload.filter(b => b.type === "resource").length, 1);
  assert.match(finalPayload.find(b => b.type === "resource").resource.text, /beta-99/);
  assert.match(finalPayload[0].text, /<answer-style>[\s\S]*S2/);
});

test("expanded context budget resends a previously truncated web page, then reuses the short note", { timeout: 30_000 }, async t => {
  const h = await docHarness(t, "normal", { contextChars: { claude: 1_000 } });
  const { sessionId } = await h.session("claude");
  const fullText = "start " + "x".repeat(2_800) + " end-marker";
  const page = pageOf(fullText);

  const first = await ask(h, sessionId, 42, page);
  assert.match(first[1].text, /\[Included the first 1000 of \d+ characters; get_page_text has the rest\.\]/);
  const unchanged = await ask(h, sessionId, 42, page, "inspect-content: same budget");
  assert.equal(unchanged.length, 1);
  assert.match(unchanged[0].text, /^(?=[\s\S]*\bbeginning\b[\s\S]*\bsent earlier in this chat\b)(?=[\s\S]*\bhas not changed\b)(?=[\s\S]*\brest was not included\b)/i);

  const cfgPath = join(h.dir, "ai-side-panel/config.json");
  const cfg = JSON.parse(await readFile(cfgPath, "utf8"));
  cfg.contextChars.claude = 10_000;
  await writeFile(cfgPath, JSON.stringify(cfg));

  const expanded = await ask(h, sessionId, 42, page, "inspect-content: expanded");
  assert.ok(expanded.some(b => b.text?.includes("end-marker")));
  assert.ok(!expanded.some(b => b.text?.includes("get_page_text has the rest")));
  const afterExpand = await ask(h, sessionId, 42, page, "inspect-content: after expand");
  assert.equal(afterExpand.length, 1);
  assert.match(afterExpand[0].text, /was sent earlier in this chat and has not changed/);
});

test("cancelling one prompt wait during PDF conversion does not invalidate another caller's shared conversion", async (t) => {
  const tempDir = await mkdtemp(join(tmpdir(), "cancel-shared-conv-"));
  const origLocal = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = tempDir;
  const { Helper } = await import("../src/helper.js");
  const events: HelperToPanel[] = [];
  const helper = new Helper(msg => events.push(msg));
  t.after(async () => {
    await helper.close();
    if (origLocal === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = origLocal;
    await rm(tempDir, { recursive: true, force: true });
  });

  const pdfBytes = await createLargePdf();
  let resolvePrompt!: (value: unknown) => void;
  const session = {
    adapter: {
      provider: "claude",
      capabilities: { sessionCapabilities: { systemPrompt: {} } },
      promptCapabilities: { image: true, audio: false, embeddedContext: true },
      connection: { signal: new AbortController().signal, agent: { request: () => new Promise(r => { resolvePrompt = r; }), notify: async () => {} } },
    },
    remoteId: "remote-1",
    cwd: tempDir,
    busy: false,
    cancelled: false,
    suspended: false,
    titles: new Map(),
    options: [],
    pcAccess: false,
    guide: "append",
  };
  (helper as any).sessions.set("s1", session);

  const sharedCaller = helper.preconvertDocument(pdfBytes, "shared.pdf");
  const promptCall = helper.handle({
    type: "prompt",
    sessionId: "s1",
    text: "inspect-content",
    attachments: [{ kind: "file", name: "shared.pdf", mimeType: "application/pdf", data: Buffer.from(pdfBytes).toString("base64") }],
  });
  await helper.handle({ type: "cancel", sessionId: "s1" });
  await promptCall;

  assert.equal(session.busy, false);
  assert.ok(events.some(e => e.type === "turn_done" && e.stopReason === "cancelled"));
  const converted = await sharedCaller;
  assert.equal(converted.metadata.pages, 50);
  resolvePrompt?.({ stopReason: "end_turn" });
});

test("multi-PDF citation instruction lists aliases, titles and docIds, overrides bare cues, tracks delivery, and never downgrades", { timeout: 40_000 }, async (t) => {
  const h = await docHarness(t);
  const { sessionId } = await h.session("claude");
  const pdfA = { kind: "file" as const, name: "alpha.pdf", mimeType: "application/pdf", data: Buffer.from(await createSamplePdf(true)).toString("base64") };
  const docB = await PDFDocument.create();
  docB.addPage().drawText("Second document unique payload multi-cite-2.", { x: 40, y: 500, size: 12 });
  const pdfB = { kind: "file" as const, name: "beta.pdf", mimeType: "application/pdf", data: Buffer.from(await docB.save()).toString("base64") };

  // Turn 1: single doc keeps the legacy single-source instruction.
  h.send({ type: "prompt", sessionId, text: "inspect-content: single", attachments: [pdfA] });
  const readyA = await h.next("document_ready");
  const singlePayload = JSON.parse((await h.next("text_delta")).text) as any[];
  assert.equal((await h.next("turn_done")).stopReason, "end_turn");
  assert.match(singlePayload[0].text, /Cite as \[p\. N\] using the physical page number N from the markers/);

  // Turn 2: adding pdfB upgrades to qualified alias instructions; cancel keeps it uncommitted.
  h.send({ type: "prompt", sessionId, text: "inspect-cancel: multi", attachments: [pdfA, pdfB] });
  const r1 = await h.next("document_ready");
  const r2 = await h.next("document_ready");
  const readyB = r1.docId === readyA.docId ? r2 : r1;
  const aliasA = `d-${readyA.docId.slice(0, 12)}`;
  const aliasB = `d-${readyB.docId.slice(0, 12)}`;
  const cancelledMulti = JSON.parse((await h.next("text_delta")).text) as any[];
  h.send({ type: "cancel", sessionId });
  assert.equal((await h.next("turn_done")).stopReason, "cancelled");
  assert.match(cancelledMulti[0].text, /Do not use bare \[p\. N\] citations/);
  assert.match(cancelledMulti[0].text, /overrides any generic "\[p\. N\]" instruction/);
  assert.ok(cancelledMulti[0].text.includes(`${aliasA}: "alpha.pdf" (docId=${readyA.docId})`));
  assert.ok(cancelledMulti[0].text.includes(`${aliasB}: "beta.pdf" (docId=${readyB.docId})`));
  assert.ok(cancelledMulti[0].text.includes(`[p. 2 | ${aliasA}]`));

  // Turn 3: retry succeeds and commits the multi-PDF citation key.
  h.send({ type: "prompt", sessionId, text: "inspect-content: multi retry", attachments: [pdfA, pdfB] });
  const retriedMulti = JSON.parse((await h.next("text_delta")).text) as any[];
  assert.equal((await h.next("turn_done")).stopReason, "end_turn");
  assert.match(retriedMulti[0].text, /Do not use bare \[p\. N\] citations/);

  // Turn 4: unchanged pair does not repeat the multi-PDF citation instruction.
  h.send({ type: "prompt", sessionId, text: "inspect-content: multi unchanged", attachments: [pdfA, pdfB] });
  const unchangedMulti = JSON.parse((await h.next("text_delta")).text) as any[];
  assert.equal((await h.next("turn_done")).stopReason, "end_turn");
  assert.doesNotMatch(unchangedMulti[0].text, /Do not use bare \[p\. N\] citations/);
  assert.doesNotMatch(unchangedMulti[0].text, /Cite as \[p\. N\]/);

  // Turn 5: single doc after multi-PDF must not downgrade back to bare [p. N].
  h.send({ type: "prompt", sessionId, text: "inspect-content: back to single", attachments: [pdfA] });
  const backToSingle = JSON.parse((await h.next("text_delta")).text) as any[];
  assert.equal((await h.next("turn_done")).stopReason, "end_turn");
  assert.doesNotMatch(backToSingle[0].text, /Cite as \[p\. N\]/);
});
