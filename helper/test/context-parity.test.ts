import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { PDFDocument } from "pdf-lib";
import { BrowserBridge, validateTool } from "../src/browser-mcp.js";
import { validateExternalTool } from "../src/external-mcp.js";
import { buildDocumentContext, parseDocumentReferences, resolveDocumentReference } from "../src/docs/context.js";
import type { LoadedDoc } from "../src/docs/engine.js";
import { Helper } from "../src/helper.js";
import { AGENT_MODES, EXTERNAL_TOOLS, browserToolsForMode, type HelperToPanel } from "../../shared/protocol.js";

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

test("HTTP validators are sent back for reuse and changed bytes replace the cached document", async t => {
  const h = await bridgeHarness(t), url = "https://fixture.invalid/book.pdf";
  const firstBytes = await h.pdf("FIRST-DOCUMENT-EVIDENCE");
  const first = h.bridge.tabDocId("chat", 8);
  h.reply(true, { url, data: firstBytes, validator: "v1" });
  const firstId = await first;
  const unchanged = h.bridge.tabDocId("chat", 8);
  const call = h.reply(true, { url, cached: true, validator: "v1" });
  assert.deepEqual(call.args, { tabId: 8, cachedUrls: [url], cachedValidators: { [url]: "v1" } });
  assert.equal(await unchanged, firstId);
  const nextBytes = await h.pdf("SECOND-DOCUMENT-EVIDENCE");
  const changed = h.bridge.tabDocId("chat", 8);
  h.reply(true, { url, data: nextBytes, validator: "v2" });
  const nextId = await changed;
  assert.notEqual(nextId, firstId);
  assert.match((await h.bridge.getDocEngine().get(nextId)).markdown, /SECOND-DOCUMENT-EVIDENCE/);
  const reused = h.bridge.tabDocId("other-chat", 8);
  const nextCall = h.reply(true, { url, cached: true, validator: "v2" });
  assert.deepEqual(nextCall.args, { tabId: 8, cachedUrls: [url], cachedValidators: { [url]: "v2" } });
  assert.equal(await reused, nextId);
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

test("an image-only PDF marks its page as scanned (image, no text layer) when that page is requested", async t => {
  const h = await bridgeHarness(t);
  const pdf = await PDFDocument.create();
  const image = await pdf.embedPng(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR4nGP8z8Dwn4EIwDiqEAA2YgIB8A9bvAAAAABJRU5ErkJggg==", "base64"));
  pdf.addPage([200, 200]).drawImage(image, { x: 20, y: 20, width: 160, height: 160 });
  const loaded = h.bridge.tabDocId("chat", 10);
  h.reply(true, { url: "https://fixture.invalid/scan.pdf", title: "Scanned page", data: Buffer.from(await pdf.save()).toString("base64") });
  const docId = await loaded;
  assert.match(await h.bridge.getDocEngine().read(docId, { fromPage: 1, toPage: 1 }), /Scanned page: image only, no text layer/);
  const doc = await h.bridge.getDocEngine().get(docId);
  assert.match(excerpts(buildDocumentContext(doc, "Read page 1")).join("\n"), /Scanned page: image only, no text layer/);
  assert.deepEqual(h.messages.filter(m => m.type === "document_ready").map(m => m.pages), [1]);
});

test("pageText requests one bounded extraction with metadata, ceiling clamping, and zero budget", async t => {
  const h = await bridgeHarness(t);
  const replyNext = async (index: number, ok: boolean, result: unknown) => {
    for (let i = 0; i < 20; i++) {
      const calls = h.messages.filter(m => m.type === "tool_call");
      if (calls.length > index) {
        const call = calls[index];
        assert.ok(call.type === "tool_call");
        h.bridge.result(call.callId, ok, result);
        return call;
      }
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.fail(`expected tool_call #${index + 1}`);
  };

  for (const zero of [0, -5, Number.NaN]) {
    assert.deepEqual(await h.bridge.pageText("chat", 11, undefined, zero), { text: "", truncated: false });
  }
  assert.equal(h.messages.filter(m => m.type === "tool_call").length, 0);

  const bounded = h.bridge.pageText("chat", 11, undefined, 400_000);
  const c0 = await replyNext(0, true, { title: "Large", url: "https://fixture.invalid/large", text: "x".repeat(400_000),
    truncated: true, totalChars: 1_050_000, nextOffset: 400_000 });
  assert.deepEqual(c0.args, { tabId: 11, maxChars: 400_000 });
  assert.deepEqual(await bounded, { title: "Large", url: "https://fixture.invalid/large", text: "x".repeat(400_000),
    truncated: true, totalChars: 1_050_000, nextOffset: 400_000 });

  const custom = h.bridge.pageText("chat", 11, undefined, 100_000);
  const c1 = await replyNext(1, true, { title: "Large", url: "https://fixture.invalid/large", text: "y".repeat(100_000),
    truncated: true, totalChars: 1_050_000, nextOffset: 100_000 });
  assert.deepEqual(c1.args, { tabId: 11, maxChars: 100_000 });
  assert.equal((await custom).nextOffset, 100_000);

  const clamped = h.bridge.pageText("chat", 11, undefined, 4_000_000);
  const c2 = await replyNext(2, true, { title: "Large", url: "https://fixture.invalid/large", text: "z".repeat(3_000_000),
    truncated: true, totalChars: 3_050_000, nextOffset: 3_000_000 });
  assert.deepEqual(c2.args, { tabId: 11, maxChars: 3_000_000 });
  assert.equal((await clamped).text?.length, 3_000_000);

  const defaultRead = h.bridge.pageText("chat", 11);
  const c3 = await replyNext(3, true, { title: "Small", url: "https://fixture.invalid/small", text: "ok", truncated: false, totalChars: 2 });
  assert.deepEqual(c3.args, { tabId: 11, maxChars: 3_000_000 });
  assert.deepEqual(await defaultRead, { title: "Small", url: "https://fixture.invalid/small", text: "ok", truncated: false, totalChars: 2 });
});

test("pageText pages older extensions only up to budget and stops on oversize, stuck offset, shrink, or navigation", async t => {
  const h = await bridgeHarness(t);
  let sent = 0;
  const replyNext = async (ok: boolean, result: unknown) => {
    const index = sent++;
    for (let i = 0; i < 20; i++) {
      const calls = h.messages.filter(m => m.type === "tool_call");
      if (calls.length > index) {
        const call = calls[index];
        assert.ok(call.type === "tool_call");
        h.bridge.result(call.callId, ok, result);
        return call;
      }
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.fail(`expected tool_call #${index + 1}`);
  };

  // Older extension ignores maxChars and returns 200k chunks: stops at 400k (2 calls).
  const paged = h.bridge.pageText("chat", 12, undefined, 400_000);
  assert.deepEqual((await replyNext(true, { title: "P", url: "https://a.test", text: "a".repeat(200_000),
    truncated: true, totalChars: 1_050_000, nextOffset: 200_000 })).args, { tabId: 12, maxChars: 400_000 });
  assert.deepEqual((await replyNext(true, { title: "P", url: "https://a.test", text: "b".repeat(200_000),
    truncated: true, totalChars: 1_050_000, nextOffset: 400_000 })).args, { tabId: 12, offset: 200_000, maxChars: 200_000 });
  assert.deepEqual(await paged, { title: "P", url: "https://a.test", text: "a".repeat(200_000) + "b".repeat(200_000),
    truncated: true, totalChars: 1_050_000, nextOffset: 400_000 });

  // Older extension returning 200k when budget is 100k is clipped in one call.
  const clipped = h.bridge.pageText("chat", 12, undefined, 100_000);
  await replyNext(true, { title: "P", url: "https://a.test", text: "q".repeat(200_000),
    truncated: true, totalChars: 1_050_000, nextOffset: 200_000 });
  assert.deepEqual(await clipped, { title: "P", url: "https://a.test", text: "q".repeat(100_000),
    truncated: true, totalChars: 1_050_000, nextOffset: 100_000 });

  // Missing progress (empty first chunk with nextOffset 0).
  const stuckFirst = h.bridge.pageText("chat", 12, undefined, 100);
  await replyNext(true, { title: "P", url: "https://a.test", text: "", truncated: true, nextOffset: 0 });
  assert.deepEqual(await stuckFirst, { title: "P", url: "https://a.test", text: "", truncated: true });

  // Missing progress (non-advancing nextOffset on second call).
  const stuckNext = h.bridge.pageText("chat", 12, undefined, 100);
  await replyNext(true, { title: "P", url: "https://a.test", text: "abc", truncated: true, nextOffset: 3 });
  await replyNext(true, { title: "P", url: "https://a.test", text: "def", truncated: true, nextOffset: 3 });
  assert.deepEqual(await stuckNext, { title: "P", url: "https://a.test", text: "abcdef", truncated: true });

  // Navigation between paginated calls stops without mixing text.
  const navigated = h.bridge.pageText("chat", 12, undefined, 100);
  await replyNext(true, { title: "A", url: "https://a.test", text: "abc", truncated: true, totalChars: 500, nextOffset: 3 });
  await replyNext(true, { title: "B", url: "https://b.test", text: "xyz", truncated: true, totalChars: 500, nextOffset: 6 });
  assert.deepEqual(await navigated, { title: "A", url: "https://a.test", text: "abc", truncated: true, totalChars: 500 });

  // Shrinking page between calls finishes cleanly.
  const shrunk = h.bridge.pageText("chat", 12, undefined, 100);
  await replyNext(true, { title: "A", url: "https://a.test", text: "abc", truncated: true, totalChars: 500, nextOffset: 3 });
  await replyNext(true, { title: "A", url: "https://a.test", text: "", truncated: false, totalChars: 3 });
  assert.deepEqual(await shrunk, { title: "A", url: "https://a.test", text: "abc", truncated: false, totalChars: 3 });
  assert.equal(h.messages.filter(m => m.type === "tool_call").length, sent);
});

test("agent-facing get_page_text validation rejects internal maxChars arguments", () => {
  assert.doesNotThrow(() => validateTool("get_page_text", { tabId: 1, offset: 200_000 }));
  assert.throws(() => validateTool("get_page_text", { tabId: 1, maxChars: 500 }), /Invalid tool argument: maxChars/);
  assert.throws(() => validateTool("get_page_text", { tabId: 1, offset: 0, maxChars: 500 }), /Invalid tool argument: maxChars/);
  assert.throws(() => validateExternalTool("get_page_text", { tabId: 1, maxChars: 500 }), /Invalid tool argument: maxChars/);
});

test("Helper reads the whole page and does not claim that a sent beginning covers the full tab", async t => {
  const dir = await mkdtemp(join(tmpdir(), "context-parity-helper-"));
  const cwd = join(dir, "cwd");
  const configDir = join(dir, "ai-side-panel");
  await mkdir(cwd, { recursive: true });
  await mkdir(configDir, { recursive: true });
  await writeFile(join(configDir, "config.json"), JSON.stringify({ contextChars: { claude: 600 } }));
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  const messages: HelperToPanel[] = [];
  const helper = new Helper(msg => messages.push(msg));
  t.after(async () => {
    await helper.close();
    if (previous === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
    await rm(dir, { recursive: true, force: true });
  });

  const pageTextCalls: { sessionId: string; tabId: number; hasSignal: boolean; maxChars: number | undefined }[] = [];
  const prompts: string[] = [];
  const bridge = {
    attachTabs: () => {}, beginTurn: () => {},
    cancelSession: () => {},
    close: async () => {},
    getDocEngine: () => ({ get: async () => { throw new Error("not a PDF"); } }),
    tabDocId: async () => { throw new Error("This tab is not a PDF"); },
    pageText: async (sessionId: string, tabId: number, signal?: AbortSignal, maxChars?: number) => {
      pageTextCalls.push({ sessionId, tabId, hasSignal: signal instanceof AbortSignal, maxChars });
      return {
        title: "Long page",
        url: "https://fixture.invalid/long",
        text: "a".repeat(600),
        truncated: true,
        totalChars: 1200,
        nextOffset: 600,
      };
    },
  };
  const internals = helper as unknown as {
    bridge: typeof bridge;
    bridgeReady: Promise<typeof bridge>;
    sessions: Map<string, unknown>;
  };
  internals.bridge = bridge;
  internals.bridgeReady = Promise.resolve(bridge);
  internals.sessions.set("s1", {
    adapter: {
      provider: "claude",
      capabilities: { sessionCapabilities: { systemPrompt: true } },
      promptCapabilities: { image: false, embeddedContext: false },
      connection: {
        signal: new AbortController().signal,
        agent: {
          request: async (_method: string, params: { prompt: { type: string; text?: string }[] }) => {
            prompts.push(params.prompt.map(block => block.text ?? "").join("\n"));
            return { stopReason: "end_turn" as const };
          },
        },
      },
      close: () => {},
      stopped: Promise.resolve(),
    },
    remoteId: "r1",
    cwd,
    busy: false,
    cancelled: false,
    suspended: false,
    titles: new Map<string, string>(),
    options: [],
    pcAccess: false,
    guide: "append",
  });

  await helper.handle({ type: "prompt", sessionId: "s1", text: "First question", contextTabIds: [7] });
  await helper.handle({ type: "prompt", sessionId: "s1", text: "Follow up", contextTabIds: [7] });

  assert.deepEqual(pageTextCalls, [
    { sessionId: "s1", tabId: 7, hasSignal: true, maxChars: undefined }, // the whole page: its end may hold what the question is about
    { sessionId: "s1", tabId: 7, hasSignal: true, maxChars: undefined },
  ]);
  assert.match(prompts[0], /Included the first 600 of 1200 characters; get_page_text has the rest\./);
  assert.ok(messages.some(m => m.type === "context_trimmed" && m.sessionId === "s1" && m.cut.includes("Long page")));
  assert.match(prompts[1], /Only the beginning of tab 7 \("Long page", https:\/\/fixture\.invalid\/long\) was sent earlier in this chat; that beginning has not changed, and the rest was not included \(get_page_text has the rest\)\./);
  assert.doesNotMatch(prompts[1], /The text of tab 7 .* has not changed\./);
});

test("a page that hasn't loaded all of its text is scrolled for a model without tools; one with tools decides itself", async t => {
  for (const [provider, reads] of [["nvidia", [false, true]], ["claude", [false]]] as const) {
    const cwd = await mkdtemp(join(tmpdir(), "context-parity-whole-"));
    const helper = new Helper(() => {});
    t.after(async () => { await helper.close(); await rm(cwd, { recursive: true, force: true }); });
    const wholes: boolean[] = [], prompts: string[] = [];
    const bridge = {
      attachTabs: () => {}, beginTurn: () => {}, cancelSession: () => {}, close: async () => {},
      getDocEngine: () => ({ get: async () => { throw new Error("not a PDF"); } }),
      tabDocId: async () => { throw new Error("This tab is not a PDF"); },
      pageText: async (_s: string, _t: number, _signal?: AbortSignal, _max?: number, whole = false) => {
        wholes.push(whole);
        return { title: "Playlist", url: "https://fixture.invalid/list", text: whole ? "ALL-SONGS" : "FIRST-SONGS", truncated: false, ...(!whole && { incomplete: true }) };
      },
    };
    const internals = helper as unknown as { bridge: typeof bridge; bridgeReady: Promise<typeof bridge>; sessions: Map<string, unknown> };
    internals.bridge = bridge;
    internals.bridgeReady = Promise.resolve(bridge);
    internals.sessions.set("s1", {
      adapter: {
        provider, capabilities: { sessionCapabilities: { systemPrompt: true } }, promptCapabilities: { image: false, embeddedContext: false },
        connection: { signal: new AbortController().signal, agent: { request: async (_m: string, params: { prompt: { text?: string }[] }) => {
          prompts.push(params.prompt.map(block => block.text ?? "").join("\n"));
          return { stopReason: "end_turn" as const };
        } } },
        close: () => {}, stopped: Promise.resolve(),
      },
      remoteId: "r1", cwd, busy: false, cancelled: false, suspended: false, titles: new Map<string, string>(), options: [], pcAccess: false, guide: "append",
    });
    await helper.handle({ type: "prompt", sessionId: "s1", text: "Which songs?", contextTabIds: [7] });
    assert.deepEqual(wholes, reads, provider);
    assert.match(prompts[0], provider === "nvidia" ? /ALL-SONGS/ : /FIRST-SONGS/);
  }
});

function postInternalCall(
  port: number,
  token: string,
  body: unknown,
): Promise<{ status: number; reply: { ok?: boolean; result?: unknown; error?: string } }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: "127.0.0.1",
        port,
        path: "/call",
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      },
      res => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", chunk => { raw += chunk; });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, reply: JSON.parse(raw) }));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

test("find_in_page is internal-only, requires an explicit attached tab, trims/caps args, and reports older extensions accurately", async t => {
  for (const mode of AGENT_MODES) {
    assert.ok(browserToolsForMode(mode).some(tool => tool.name === "find_in_page"));
  }
  assert.equal((EXTERNAL_TOOLS.map(tool => tool.name) as string[]).includes("find_in_page"), false);
  assert.throws(() => validateExternalTool("find_in_page", { tabId: 7, query: "needle" }), /Unknown or disallowed external browser tool/);
  const getPageTextExt = EXTERNAL_TOOLS.find(tool => tool.name === "get_page_text");
  assert.equal("query" in (getPageTextExt?.inputSchema.properties ?? {}), false);

  for (const badArgs of [
    {},
    { query: "needle" },
    { tabId: -1, query: "needle" },
    { tabId: 1.5, query: "needle" },
    { tabId: 7 },
    { tabId: 7, query: "   " },
    { tabId: 7, query: "a".repeat(513) },
    { tabId: 7, query: `${" ".repeat(512)}a` },
    { tabId: 7, query: "needle", caseSensitive: "true" },
    { tabId: 7, query: "needle", contextChars: -1 },
    { tabId: 7, query: "needle", maxMatches: 0 },
    { tabId: 7, query: "needle", maxScannedChars: -1 },
    { tabId: 7, query: "needle", expectedUrl: "https://example.test" },
  ]) {
    assert.throws(() => validateTool("find_in_page", badArgs));
  }

  const h = await bridgeHarness(t);
  await h.bridge.start();
  h.bridge.attachTabs("chat", [7]);
  const env = Object.fromEntries(h.bridge.env("chat").map(entry => [entry.name, entry.value]));
  const port = Number(env.AI_SIDE_PANEL_PORT);
  const token = env.AI_SIDE_PANEL_TOKEN;

  const replyNext = async (index: number, ok: boolean, result: unknown) => {
    for (let i = 0; i < 40; i++) {
      const calls = h.messages.filter(m => m.type === "tool_call");
      if (calls.length > index) {
        const call = calls[index];
        assert.ok(call.type === "tool_call");
        h.bridge.result(call.callId, ok, result);
        return call;
      }
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.fail(`expected tool_call #${index + 1}`);
  };

  // Unattached tab and missing tabId are rejected before sending any tool_call.
  const unattached = await postInternalCall(port, token, {
    sessionId: "chat",
    tool: "find_in_page",
    args: { tabId: 99, query: "needle" },
  });
  assert.equal(unattached.status, 200);
  assert.equal(unattached.reply.ok, false);
  assert.match(unattached.reply.error ?? "", /Tab 99 is not attached to this chat/);

  const noTab = await postInternalCall(port, token, {
    sessionId: "chat",
    tool: "find_in_page",
    args: { query: "needle" },
  });
  assert.equal(noTab.status, 400);
  assert.equal(noTab.reply.ok, false);
  assert.match(noTab.reply.error ?? "", /Missing tool argument: tabId/);
  assert.equal(h.messages.filter(m => m.type === "tool_call").length, 0);

  // Valid internal call trims query, caps numeric bounds, and preserves result payload.
  const expectedResult = {
    tabId: 7,
    title: "Guide",
    url: "https://fixture.invalid/guide",
    query: "needle",
    caseSensitive: true,
    matches: [{ frameId: 0, offset: 10, frameOffset: 10, length: 6, snippetOffset: 0, snippet: "find the needle here" }],
    frames: [{ frameId: 0, url: "https://fixture.invalid/guide", totalChars: 20, scannedChars: 20, matchCount: 1, truncated: false }],
    truncated: false,
    coverage: {
      status: "complete",
      complete: true,
      totalChars: 20,
      scannedChars: 20,
      totalFrames: 1,
      searchedFrames: 1,
      mergedSameOriginFrames: 0,
      unreadableFrames: 0,
      truncatedFrames: 0,
      reasons: [],
    },
  };
  const validReq = postInternalCall(port, token, {
    sessionId: "chat",
    tool: "find_in_page",
    args: { tabId: 7, query: "  needle  ", caseSensitive: true, contextChars: 999, maxMatches: 99, maxScannedChars: 99_999_999 },
  });
  const call0 = await replyNext(0, true, expectedResult);
  assert.equal(call0.tool, "find_in_page");
  assert.deepEqual(call0.args, {
    tabId: 7,
    query: "needle",
    caseSensitive: true,
    contextChars: 400,
    maxMatches: 25,
    maxScannedChars: 10_000_000,
  });
  const valid = await validReq;
  assert.equal(valid.status, 200);
  assert.deepEqual(valid.reply, { ok: true, result: expectedResult });

  // Older extension returning Unknown tool reports availability accurately.
  const oldExtErrReq = postInternalCall(port, token, {
    sessionId: "chat",
    tool: "find_in_page",
    args: { tabId: 7, query: "needle" },
  });
  await replyNext(1, false, 'Unknown tool: "find_in_page".');
  const oldExtErr = await oldExtErrReq;
  assert.equal(oldExtErr.status, 200);
  assert.equal(oldExtErr.reply.ok, false);
  assert.match(oldExtErr.reply.error ?? "", /find_in_page is not available in the loaded browser extension/);

  // Unexpected reply shape from an older extension also reports unavailability accurately.
  const oldExtShapeReq = postInternalCall(port, token, {
    sessionId: "chat",
    tool: "find_in_page",
    args: { tabId: 7, query: "needle" },
  });
  await replyNext(2, true, { title: "Guide", url: "https://fixture.invalid/guide", text: "plain text", truncated: false });
  const oldExtShape = await oldExtShapeReq;
  assert.equal(oldExtShape.status, 200);
  assert.equal(oldExtShape.reply.ok, false);
  assert.match(oldExtShape.reply.error ?? "", /find_in_page is not available in the loaded browser extension/);

  // Non-HTML/PDF errors pass through without being masked as unavailability.
  const notHtmlReq = postInternalCall(port, token, {
    sessionId: "chat",
    tool: "find_in_page",
    args: { tabId: 7, query: "needle" },
  });
  await replyNext(3, false, "Tab 7 is not an HTML document (application/json).");
  const notHtml = await notHtmlReq;
  assert.equal(notHtml.status, 200);
  assert.equal(notHtml.reply.ok, false);
  assert.match(notHtml.reply.error ?? "", /not an HTML document/);
});
