import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { PDFDocument } from "pdf-lib";
import type { HelperToPanel, PanelToHelper } from "../../shared/protocol.js";
import { pdfReadAdvice } from "../src/helper.js";

test("pdfReadAdvice turns pdfjs lock/corruption errors into plain advice that names the tab", () => {
  const locked = "Book.pdf is password-protected, so its text can't be read here. Paste the part you need, or attach an unprotected copy.";
  const damaged = "Scan.pdf looks damaged or empty, so its text can't be read.";
  assert.equal(pdfReadAdvice("Book.pdf", Object.assign(new Error("No password given"), { name: "PasswordException" })), locked);
  assert.equal(pdfReadAdvice("Book.pdf", new Error("Incorrect Password")), locked);
  assert.equal(pdfReadAdvice("Scan.pdf", Object.assign(new Error("Invalid PDF structure."), { name: "InvalidPDFException" })), damaged);
  assert.equal(pdfReadAdvice("Scan.pdf", Object.assign(new Error("The PDF file is empty, i.e. its size is zero bytes."), { name: "InvalidPDFException" })), damaged);
  assert.equal(pdfReadAdvice("Notes", new Error("This tab is not a PDF")), undefined);
});

// Same spawn-a-helper harness as docs.test.ts: one request/response frame per line on stdout.
async function harness(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "pdf-usability-test-"));
  await mkdir(join(dir, "ai-side-panel"));
  const stub = fileURLToPath(new URL("./stub-agent.js", import.meta.url));
  const command = { command: process.execPath, args: [stub, "normal", join(dir, "agent.jsonl")] };
  await writeFile(join(dir, "ai-side-panel/config.json"), JSON.stringify({ idleSeconds: 0, providers: { claude: command, codex: command, gemini: command } }));
  const p = spawn(process.execPath, [fileURLToPath(new URL("../src/index.js", import.meta.url))], {
    env: { ...process.env, LOCALAPPDATA: dir, TEMP: dir, TMP: dir },
  });
  const messages: HelperToPanel[] = [], waiters: (() => void)[] = [];
  let buffer = Buffer.alloc(0);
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
  t.after(async () => { p.stdin.end(); const timer = setTimeout(() => p.kill(), 2000); await exited; clearTimeout(timer); await rm(dir, { recursive: true, force: true }); });

  function send(msg: PanelToHelper | unknown): void {
    const body = Buffer.from(JSON.stringify(msg)), header = Buffer.alloc(4);
    header.writeUInt32LE(body.length);
    p.stdin.write(Buffer.concat([header, body]));
  }
  async function next<T extends HelperToPanel["type"]>(type: T): Promise<Extract<HelperToPanel, { type: T }>> {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const index = messages.findIndex(m => m.type === type);
      if (index >= 0) return messages.splice(index, 1)[0] as Extract<HelperToPanel, { type: T }>;
      await new Promise<void>(resolve => { const timer = setTimeout(resolve, 100); waiters.push(() => { clearTimeout(timer); resolve(); }); });
    }
    throw new Error(`Waiting for ${type}; queued ${JSON.stringify(messages)}`);
  }
  async function session() {
    send({ type: "new_session", provider: "codex" });
    const started = await next("session_started");
    await next("session_config");
    return started;
  }
  return { send, next, session };
}

const samplePdf = async () => {
  const doc = await PDFDocument.create();
  doc.addPage([600, 400]).drawText("A readable page with a text layer.", { x: 40, y: 340, size: 12 });
  return await doc.save();
};

test("a damaged PDF tab is named by its title, gets plain advice, and keeps get_page_text out of the prompt", { timeout: 20_000 }, async t => {
  const h = await harness(t);
  const started = await h.session();
  h.send({ type: "prompt", sessionId: started.sessionId, text: "inspect-content: what does it say?", contextTabIds: [42], tabs: [{ id: 42, title: "Broken.pdf", url: "https://example.com/broken.pdf" }] });
  const pageText = await h.next("tool_call");
  assert.equal(pageText.tool, "get_page_text");
  h.send({ type: "tool_result", callId: pageText.callId, ok: false, error: "This tab is a PDF document." });
  const fetch = await h.next("tool_call");
  assert.equal(fetch.tool, "fetch_document");
  h.send({ type: "tool_result", callId: fetch.callId, ok: true, result: { title: "Broken.pdf", contentType: "application/pdf", data: Buffer.from("this is not a pdf at all").toString("base64") } });
  const error = await h.next("error");
  assert.equal(error.message, "Broken.pdf looks damaged or empty, so its text can't be read.");
  const blocks = JSON.parse((await h.next("text_delta")).text);
  assert.doesNotMatch(JSON.stringify(blocks), /get_page_text/);
  await h.next("turn_done");
});

test("the panel's current PDF page becomes a text hint for providers that see no image", { timeout: 20_000 }, async t => {
  const h = await harness(t);
  const started = await h.session();
  h.send({ type: "prompt", sessionId: started.sessionId, text: "inspect-content: what is on this page?", contextTabIds: [42], pdfPage: 7, tabs: [{ id: 42, title: "Book.pdf", url: "https://example.com/book.pdf#page=7" }] });
  const pageText = await h.next("tool_call");
  h.send({ type: "tool_result", callId: pageText.callId, ok: false, error: "This tab is a PDF document." });
  const fetch = await h.next("tool_call");
  h.send({ type: "tool_result", callId: fetch.callId, ok: true, result: { title: "Book.pdf", contentType: "application/pdf", data: Buffer.from(await samplePdf()).toString("base64") } });
  await h.next("document_ready");
  const blocks = JSON.parse((await h.next("text_delta")).text);
  assert.match(blocks[0].text, /The user is viewing page 7 of this PDF\./);
  await h.next("turn_done");
});
