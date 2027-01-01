import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { apiModel } from "../src/api-models.js";

// The comparison adapter against a local fake chat-completions server: streaming, thoughts, images, history, errors, resume.
test("openai-acp streams answers and thoughts, sends images and history, reports HTTP errors, and resumes after a restart", async t => {
  const bodies: any[] = [];
  const server = createServer((req, res) => {
    if (req.method === "GET") { res.writeHead(404); res.end(); return; } // no model list: the default model alone
    let raw = ""; req.on("data", c => (raw += c)); req.on("end", () => {
      const body = JSON.parse(raw); bodies.push({ body, auth: req.headers.authorization });
      if (body.messages.at(-1).content[0]?.text === "fail") { res.writeHead(429); res.end("rate limited"); return; }
      if (body.messages.at(-1).content[0]?.text === "expired") { res.writeHead(401); res.end('{"error":{"message":"API key expired."}}'); return; }
      if (body.messages.at(-1).content[0]?.text === "silence") return; // accepts the question and never answers
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (body.messages.at(-1).content[0]?.text === "hard sum") { // reasoning uses up max_tokens before any answer
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "step 1" } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "length" }] })}\n\n`);
        res.end("data: [DONE]\n\n"); return;
      }
      for (const delta of [{ reasoning_content: "hmm" }, { content: "Hel" }, { content: "lo" }]) res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/chat/completions`;
  const dir = mkdtempSync(join(tmpdir(), "nim-sessions-"));
  const agents: ChildProcess[] = [], lines: any[] = [];
  t.after(() => { for (const a of agents) a.kill(); server.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  let id = 0, call: (method: string, params: unknown) => Promise<any> = async () => undefined;
  const start = () => {
    const agent = spawn(process.execPath, [fileURLToPath(new URL("../src/openai-acp.js", import.meta.url)), url, "m", "TEST_KEY"], { env: { ...process.env, TEST_KEY: "k123", AISP_NIM_DIR: dir, AISP_API_SILENCE_MS: "2000" } });
    agents.push(agent);
    const mine: any[] = [], waiters: (() => void)[] = [];
    createInterface({ input: agent.stdout! }).on("line", l => { const m = JSON.parse(l); mine.push(m); lines.push(m); waiters.splice(0).forEach(w => w()); });
    call = async (method, params) => {
      const my = ++id; agent.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: my, method, params }) + "\n");
      for (;;) { const r = mine.find(l => l.id === my); if (r) return r; await new Promise<void>(w => waiters.push(w)); }
    };
  };
  start();
  const init = (await call("initialize", { protocolVersion: 1 })).result.agentCapabilities;
  assert.equal(init.promptCapabilities.image, true);
  assert.ok(init.sessionCapabilities.systemPrompt);
  const system = { mode: "append", content: [{ type: "text", text: "Be brief." }] };
  assert.equal((await call("session/new", { cwd: ".", mcpServers: [], systemPrompt: { ...system, mode: "override" } })).error.code, -32602); // append only
  const { sessionId } = (await call("session/new", { cwd: ".", mcpServers: [], systemPrompt: system })).result;
  const first = await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "hi" }, { type: "image", mimeType: "image/png", data: "AAA" }] });
  assert.equal(first.result.stopReason, "end_turn");
  const updates = lines.filter(l => l.method === "session/update").map(l => [l.params.update.sessionUpdate, l.params.update.content.text]);
  assert.deepEqual(updates, [["agent_thought_chunk", "hmm"], ["agent_message_chunk", "Hel"], ["agent_message_chunk", "lo"]]);
  assert.equal(bodies[0].auth, "Bearer k123");
  assert.equal(bodies[0].body.max_tokens, 32768); // room for reasoning before the answer
  assert.deepEqual(bodies[0].body.messages[0], { role: "system", content: "Be brief." });
  assert.deepEqual(bodies[0].body.messages[1].content[1], { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } });
  await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "again" }] });
  assert.deepEqual(bodies[1].body.messages.map((m: any) => m.role), ["system", "user", "assistant", "user"]); // history carried
  assert.equal(bodies[1].body.messages[2].content, "Hello");
  // Out of output tokens while reasoning: the user is told why there is no answer, and history skips the empty turn.
  const cut = lines.length, hard = await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "hard sum" }] });
  assert.equal(hard.result.stopReason, "max_tokens");
  assert.match(lines.slice(cut).find(l => l.params?.update?.sessionUpdate === "agent_message_chunk").params.update.content.text, /output budget/);
  const failed = await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "fail" }] });
  assert.match(failed.error.message, /HTTP 429 rate limited/);
  assert.match((await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "expired" }] })).error.message, /did not accept your key.*Settings/);
  assert.match((await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "silence" }] })).error.message, /did not answer within 2 seconds/);
  assert.doesNotMatch(failed.error.message, /k123/); // the key never appears in errors

  // A reopened chat in a fresh adapter process (panel reopened, helper restarted) resumes with its earlier turns.
  start();
  assert.ok((await call("initialize", { protocolVersion: 1 })).result.agentCapabilities.sessionCapabilities.resume);
  assert.deepEqual((await call("session/resume", { sessionId, cwd: ".", mcpServers: [], systemPrompt: system })).result._meta, undefined);
  await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "after reopen" }] });
  assert.deepEqual(bodies.at(-1).body.messages.map((m: any) => m.role), ["system", "user", "assistant", "user", "assistant", "user"]); // re-sent on resume, not saved
  // A chat untouched for over 30 days is deleted at the next start, and resume says so.
  const old = new Date(Date.now() - 31 * 86_400_000);
  utimesSync(join(dir, `${sessionId}.json`), old, old);
  start();
  assert.deepEqual((await call("session/resume", { sessionId, cwd: ".", mcpServers: [] })).result._meta, { historyLost: true, reason: "missing" });
  // An unknown id (history pruned) stays usable and signals the gap instead of silently resuming as empty.
  assert.deepEqual((await call("session/resume", { sessionId: "gone", cwd: ".", mcpServers: [] })).result._meta, { historyLost: true, reason: "missing" });
});

test("openai-acp keeps coherent turn pairs across stream errors, delayed cancel/close/reopen, max_tokens, and missing/corrupt/empty resume", async t => {
  const bodies: any[] = [];
  const timers: NodeJS.Timeout[] = [];
  let streamStartedResolve: (() => void) | undefined;
  const server = createServer((req, res) => {
    if (req.method === "GET") { res.writeHead(404); res.end(); return; } // no model list: the default model alone
    let raw = ""; req.on("data", c => (raw += c)); req.on("end", () => {
      const body = JSON.parse(raw); bodies.push(body);
      const last = body.messages.at(-1).content[0]?.text ?? "";
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (last === "stream-fail") {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "partial" } }] })}\n\n`);
        res.write("data: {broken json\n\n");
        res.end();
        return;
      }
      if (last.startsWith("stream-cancel")) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `halfway:${last}` } }] })}\n\n`);
        streamStartedResolve?.();
        const timer = setTimeout(() => { if (!res.writableEnded) res.end(); }, 1500);
        timers.push(timer);
        res.once("close", () => {
          const closeTimer = setTimeout(() => { clearTimeout(timer); if (!res.writableEnded) res.end(); }, 120);
          timers.push(closeTimer);
        });
        return;
      }
      if (last === "split-character") { // a two-byte character across chunks, and a last line without its newline
        const bytes = Buffer.from(`data: ${JSON.stringify({ choices: [{ delta: { content: "café" } }] })}`), at = bytes.indexOf("é") + 1;
        res.write(bytes.subarray(0, at));
        timers.push(setTimeout(() => res.end(bytes.subarray(at)), 50));
        return;
      }
      if (last === "error-event") {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "partial" } }] })}\n\n`);
        res.end(`data: ${JSON.stringify({ error: { code: 502, message: "Provider disconnected" }, choices: [{ delta: { content: "" }, finish_reason: "error" }] })}\n\n`);
        return;
      }
      if (last === "length-with-answer") {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "cut answer" } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "length" }] })}\n\n`);
        res.end("data: [DONE]\n\n");
        return;
      }
      if (last === "length-empty") {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "thinking" } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "length" }] })}\n\n`);
        res.end("data: [DONE]\n\n");
        return;
      }
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `ok:${last}` } }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/chat/completions`;
  const dir = mkdtempSync(join(tmpdir(), "nim-retry-"));
  const agents: ChildProcess[] = [], lines: any[] = [];
  t.after(() => { for (const timer of timers) clearTimeout(timer); for (const a of agents) a.kill(); server.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  let id = 0, call: (method: string, params: unknown) => Promise<any> = async () => undefined;
  const start = () => {
    const agent = spawn(process.execPath, [fileURLToPath(new URL("../src/openai-acp.js", import.meta.url)), url, "m", "TEST_KEY"], { env: { ...process.env, TEST_KEY: "k123", AISP_NIM_DIR: dir } });
    agents.push(agent);
    const mine: any[] = [], waiters: (() => void)[] = [];
    createInterface({ input: agent.stdout! }).on("line", l => { const m = JSON.parse(l); mine.push(m); lines.push(m); waiters.splice(0).forEach(w => w()); });
    call = async (method, params) => {
      const my = ++id; agent.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: my, method, params }) + "\n");
      for (;;) { const r = mine.find(l => l.id === my); if (r) return r; await new Promise<void>(w => waiters.push(w)); }
    };
  };
  const readSaved = (sid: string) => JSON.parse(readFileSync(join(dir, `${sid}.json`), "utf8"));
  const waitForChunk = async (text: string) => {
    for (let i = 0; i < 200; i++) {
      if (lines.some(l => l.method === "session/update" && l.params?.update?.content?.text === text)) return;
      await new Promise(r => setTimeout(r, 10));
    }
    assert.fail(`Timed out waiting for chunk ${text}`);
  };

  start();
  await call("initialize", { protocolVersion: 1 });

  // Truly new empty chat resumes cleanly with no history gap.
  const emptyId = (await call("session/new", { cwd: ".", mcpServers: [] })).result.sessionId;
  start();
  await call("initialize", { protocolVersion: 1 });
  assert.deepEqual((await call("session/resume", { sessionId: emptyId, cwd: ".", mcpServers: [] })).result._meta, undefined);

  // Corrupt JSON and incoherent turn-pair files stay usable and signal reason: "corrupt".
  writeFileSync(join(dir, "bad-json.json"), "{broken");
  assert.deepEqual((await call("session/resume", { sessionId: "bad-json", cwd: ".", mcpServers: [] })).result._meta, { historyLost: true, reason: "corrupt" });
  assert.equal((await call("session/prompt", { sessionId: "bad-json", prompt: [{ type: "text", text: "recover" }] })).result.stopReason, "end_turn");
  assert.deepEqual(readSaved("bad-json").map((m: any) => m.role), ["user", "assistant"]);
  const orphanRaw = JSON.stringify([{ role: "user", content: "only-user" }]);
  writeFileSync(join(dir, "orphan.json"), orphanRaw);
  assert.deepEqual((await call("session/resume", { sessionId: "orphan", cwd: ".", mcpServers: [] })).result._meta, { historyLost: true, reason: "corrupt" });
  assert.equal(readFileSync(join(dir, "orphan.json"), "utf8"), orphanRaw);
  writeFileSync(join(dir, "bad-pair.json"), JSON.stringify([{ role: "user", content: "u1" }, { role: "assistant", content: "a1" }, { role: "assistant", content: "orphan" }]));
  assert.deepEqual((await call("session/resume", { sessionId: "bad-pair", cwd: ".", mcpServers: [] })).result._meta, { historyLost: true, reason: "corrupt" });

  // Verified turn 1 saved; stream error after first chunk keeps partial display separate and saves neither user nor assistant.
  const { sessionId } = (await call("session/new", { cwd: ".", mcpServers: [] })).result;
  assert.equal((await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "first" }] })).result.stopReason, "end_turn");
  const failed = await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "stream-fail" }] });
  assert.ok(failed.error);
  await waitForChunk("partial");
  assert.deepEqual(readSaved(sessionId).map((m: any) => m.role), ["user", "assistant"]);
  assert.equal(readSaved(sessionId)[1].content, "ok:first");
  // An error the API reports mid-stream reaches the user, and the partial answer is not saved as a finished one.
  assert.match((await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "error-event" }] })).error.message, /Provider disconnected/);
  assert.equal(readSaved(sessionId).length, 2);

  const other = (await call("session/new", { cwd: ".", mcpServers: [] })).result.sessionId;
  await call("session/prompt", { sessionId: other, prompt: [{ type: "text", text: "split-character" }] });
  assert.equal(readSaved(other)[1].content, "café");

  // Delayed stream cancellation drops the aborted turn from confirmed history and keeps turn 1 intact.
  const startedCancel = new Promise<void>(r => { streamStartedResolve = r; });
  const cancelPrompt = call("session/prompt", { sessionId, prompt: [{ type: "text", text: "stream-cancel:1" }] });
  await startedCancel;
  await waitForChunk("halfway:stream-cancel:1");
  await call("session/cancel", { sessionId });
  assert.equal((await cancelPrompt).result.stopReason, "cancelled");
  assert.deepEqual(readSaved(sessionId).map((m: any) => m.role), ["user", "assistant"]);

  // Empty output at max_tokens drops the turn; partial answer at max_tokens commits a coherent pair without the cut-off note.
  assert.equal((await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "length-empty" }] })).result.stopReason, "max_tokens");
  assert.deepEqual(readSaved(sessionId).map((m: any) => m.role), ["user", "assistant"]);
  assert.equal((await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "length-with-answer" }] })).result.stopReason, "max_tokens");
  assert.deepEqual(readSaved(sessionId).map((m: any) => m.role), ["user", "assistant", "user", "assistant"]);
  assert.equal(readSaved(sessionId)[3].content, "cut answer");

  // Next outbound request has coherent pairs with no orphaned partial reply and no duplicate user turn.
  assert.equal((await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "after" }] })).result.stopReason, "end_turn");
  assert.deepEqual(bodies.at(-1).messages.map((m: any) => m.role), ["user", "assistant", "user", "assistant", "user"]);
  assert.equal(bodies.at(-1).messages[4].content[0].text, "after");

  // Delayed stream cancellation + immediate session/close + session/resume: late unwinding never overwrites verified history with [].
  const verifiedBeforeClose = readSaved(sessionId);
  const startedClose = new Promise<void>(r => { streamStartedResolve = r; });
  const closingPrompt = call("session/prompt", { sessionId, prompt: [{ type: "text", text: "stream-cancel:2" }] });
  await startedClose;
  await waitForChunk("halfway:stream-cancel:2");
  await call("session/close", { sessionId });
  assert.deepEqual((await call("session/resume", { sessionId, cwd: ".", mcpServers: [] })).result._meta, undefined);
  assert.equal((await closingPrompt).result.stopReason, "cancelled");
  await new Promise(r => setTimeout(r, 200));
  assert.deepEqual(readSaved(sessionId), verifiedBeforeClose);

  // Close without reopening also never overwrites verified history with [].
  const startedCloseOnly = new Promise<void>(r => { streamStartedResolve = r; });
  const closingOnlyPrompt = call("session/prompt", { sessionId, prompt: [{ type: "text", text: "stream-cancel:3" }] });
  await startedCloseOnly;
  await waitForChunk("halfway:stream-cancel:3");
  await call("session/close", { sessionId });
  assert.equal((await closingOnlyPrompt).result.stopReason, "cancelled");
  await new Promise(r => setTimeout(r, 200));
  assert.deepEqual(readSaved(sessionId), verifiedBeforeClose);
});

test("openai-acp with OpenRouter reasoning: requests reasoning, streams it as thoughts, hands reasoning_details back; text-only", async t => {
  const bodies: any[] = [];
  const server = createServer((req, res) => {
    if (req.method === "GET") { res.writeHead(404); res.end(); return; } // no model list: the default model alone
    let raw = ""; req.on("data", c => (raw += c)); req.on("end", () => {
      bodies.push(JSON.parse(raw));
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(": OPENROUTER PROCESSING\n\n"); // keep-alive comment lines are skipped
      for (const delta of [{ reasoning: "count r", reasoning_details: [{ type: "reasoning.text", text: "count r" }] }, { content: "3" }]) res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const dir = mkdtempSync(join(tmpdir(), "or-sessions-"));
  const agent = spawn(process.execPath, [fileURLToPath(new URL("../src/openai-acp.js", import.meta.url)), `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/chat/completions`, "openrouter/free", "OR_KEY", "reasoning"],
    { env: { ...process.env, OR_KEY: "k", AISP_NIM_DIR: dir, AISP_API_EXTRA: JSON.stringify({ provider: { only: ["relace"], allow_fallbacks: false } }) } });
  t.after(() => { agent.kill(); server.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  const lines: any[] = [], waiters: (() => void)[] = [];
  createInterface({ input: agent.stdout! }).on("line", l => { lines.push(JSON.parse(l)); waiters.splice(0).forEach(w => w()); });
  let id = 0;
  const call = async (method: string, params: unknown) => {
    const my = ++id; agent.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: my, method, params }) + "\n");
    for (;;) { const r = lines.find(l => l.id === my); if (r) return r; await new Promise<void>(w => waiters.push(w)); }
  };
  assert.equal((await call("initialize", { protocolVersion: 1 })).result.agentCapabilities.promptCapabilities.image, false);
  const { sessionId } = (await call("session/new", { cwd: ".", mcpServers: [] })).result;
  await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "How many r's in strawberry?" }] });
  assert.deepEqual(bodies[0].reasoning, { enabled: true, effort: "medium" });
  assert.deepEqual(bodies[0].provider, { only: ["relace"], allow_fallbacks: false }); // routing pinned, no fallbacks
  assert.deepEqual(lines.filter(l => l.method === "session/update").map(l => [l.params.update.sessionUpdate, l.params.update.content.text]), [["agent_thought_chunk", "count r"], ["agent_message_chunk", "3"]]);
  await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "Are you sure?" }] });
  assert.deepEqual(bodies[1].messages[1], { role: "assistant", content: "3", reasoning_details: [{ type: "reasoning.text", text: "count r" }] });
  // The Reasoning dial: offered as a select, default medium; a change reaches the next request.
  assert.equal(bodies[0].reasoning.effort, "medium");
  const set = await call("session/set_config_option", { sessionId, configId: "effort", value: "high" });
  assert.deepEqual(set.result.configOptions[1].options.map((o: any) => o.value), ["low", "medium", "high"]);
  assert.equal(set.result.configOptions[1].currentValue, "high");
  await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "Think harder" }] });
  assert.equal(bodies.at(-1).reasoning.effort, "high");
  assert.match((await call("session/set_config_option", { sessionId, configId: "effort", value: "max" })).error.message, /Unknown setting/);
});

test("openai-acp keeps auto-image tags local only, prunes only when opted in, and loads legacy/rejects corrupt tagged history", async t => {
  const bodies: string[] = [];
  const server = createServer((req, res) => {
    if (req.method === "GET") { res.writeHead(404); res.end(); return; } // no model list: the default model alone
    let raw = ""; req.on("data", c => (raw += c)); req.on("end", () => {
      bodies.push(raw);
      const parsed = JSON.parse(raw);
      const last = parsed.messages.at(-1).content[0]?.text ?? "";
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `ok:${last}` } }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/chat/completions`;
  const dir = mkdtempSync(join(tmpdir(), "nim-prune-"));
  const agents: ChildProcess[] = [];
  t.after(() => { for (const a of agents) a.kill(); server.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  const start = (pruneEvery?: string) => {
    const env: NodeJS.ProcessEnv = { ...process.env, TEST_KEY: "k123", AISP_NIM_DIR: dir };
    if (pruneEvery === undefined) delete env.AISP_PRUNE_AUTO_IMAGES_EVERY;
    else env.AISP_PRUNE_AUTO_IMAGES_EVERY = pruneEvery;
    const agent = spawn(process.execPath, [fileURLToPath(new URL("../src/openai-acp.js", import.meta.url)), url, "m", "TEST_KEY"], { env });
    agents.push(agent);
    const mine: any[] = [], waiters: (() => void)[] = [];
    let id = 0;
    createInterface({ input: agent.stdout! }).on("line", l => { mine.push(JSON.parse(l)); waiters.splice(0).forEach(w => w()); });
    return async (method: string, params: unknown) => {
      const my = ++id; agent.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: my, method, params }) + "\n");
      for (;;) { const r = mine.find(l => l.id === my); if (r) return r; await new Promise<void>(w => waiters.push(w)); }
    };
  };

  // Default (env unset): turn-1 auto image stays verbatim in turn-2 request and no _meta/aispAuto ever leaves the adapter.
  const callOff = start(undefined);
  await callOff("initialize", { protocolVersion: 1 });
  const sOff = (await callOff("session/new", { cwd: ".", mcpServers: [] })).result.sessionId;
  await callOff("session/prompt", { sessionId: sOff, prompt: [{ type: "text", text: "t1" }, { type: "image", mimeType: "image/png", data: "AUTO1", _meta: { aispAuto: "tab:1" } }] });
  await callOff("session/prompt", { sessionId: sOff, prompt: [{ type: "text", text: "t2" }, { type: "image", mimeType: "image/png", data: "AUTO2", _meta: { aispAuto: "tab:1" } }] });
  const offTurn2 = JSON.parse(bodies[1]);
  assert.deepEqual(offTurn2.messages[0].content[1], { type: "image_url", image_url: { url: "data:image/png;base64,AUTO1" } });
  for (const raw of bodies) {
    assert.equal(raw.includes("_meta"), false);
    assert.equal(raw.includes("aispAuto"), false);
    assert.equal(raw.includes("tab:1"), false);
  }

  // Opt-in pruning every 2 completed turns: after turn 2, saved history replaces the superseded auto image and keeps untagged + newest.
  const beforeOn = bodies.length;
  const callOn = start("2");
  await callOn("initialize", { protocolVersion: 1 });
  const sOn = (await callOn("session/new", { cwd: ".", mcpServers: [] })).result.sessionId;
  await callOn("session/prompt", { sessionId: sOn, prompt: [{ type: "text", text: "p1" }, { type: "image", mimeType: "image/png", data: "OLD_AUTO", _meta: { aispAuto: "tab:1" } }, { type: "image", mimeType: "image/png", data: "USER_UPLOAD" }] });
  const savedAfter1 = JSON.parse(readFileSync(join(dir, `${sOn}.json`), "utf8"));
  assert.deepEqual(savedAfter1.messages[0].content[1], { type: "image_url", image_url: { url: "data:image/png;base64,OLD_AUTO" } });
  await callOn("session/prompt", { sessionId: sOn, prompt: [{ type: "text", text: "p2" }, { type: "image", mimeType: "image/png", data: "NEW_AUTO", _meta: { aispAuto: "tab:1" } }] });
  const savedAfter2 = JSON.parse(readFileSync(join(dir, `${sOn}.json`), "utf8"));
  assert.equal(savedAfter2.messages[0].content[1].type, "text");
  assert.match(savedAfter2.messages[0].content[1].text, /earlier automatic screenshot/);
  assert.deepEqual(savedAfter2.messages[0].content[2], { type: "image_url", image_url: { url: "data:image/png;base64,USER_UPLOAD" } });
  assert.deepEqual(savedAfter2.messages[2].content[1], { type: "image_url", image_url: { url: "data:image/png;base64,NEW_AUTO" } });
  assert.deepEqual(savedAfter2.tags, [null, null, [null, { auto: "tab:1" }], null]);
  await callOn("session/prompt", { sessionId: sOn, prompt: [{ type: "text", text: "p3" }] });
  const onTurn3 = JSON.parse(bodies.at(-1)!);
  assert.equal(onTurn3.messages[0].content[1].type, "text");
  assert.deepEqual(onTurn3.messages[0].content[2], { type: "image_url", image_url: { url: "data:image/png;base64,USER_UPLOAD" } });
  for (const raw of bodies.slice(beforeOn)) {
    assert.equal(raw.includes("_meta"), false);
    assert.equal(raw.includes("aispAuto"), false);
    assert.equal(raw.includes("tab:1"), false);
  }

  // Legacy history file without tags resumes fine; corrupt history file with tags is rejected.
  writeFileSync(join(dir, "legacy.json"), JSON.stringify([
    { role: "user", content: [{ type: "text", text: "old" }, { type: "image_url", image_url: { url: "data:image/png;base64,LEGACY" } }] },
    { role: "assistant", content: "old reply" },
  ]));
  assert.deepEqual((await callOn("session/resume", { sessionId: "legacy", cwd: ".", mcpServers: [] })).result._meta, undefined);
  await callOn("session/prompt", { sessionId: "legacy", prompt: [{ type: "text", text: "after legacy" }] });
  assert.deepEqual(JSON.parse(bodies.at(-1)!).messages[0].content[1], { type: "image_url", image_url: { url: "data:image/png;base64,LEGACY" } });

  writeFileSync(join(dir, "bad-tags.json"), JSON.stringify({
    messages: [{ role: "user", content: [{ type: "text", text: "x" }] }, { role: "assistant", content: "y" }],
    tags: [[{ auto: 123 }], null],
  }));
  assert.deepEqual((await callOn("session/resume", { sessionId: "bad-tags", cwd: ".", mcpServers: [] })).result._meta, { historyLost: true, reason: "corrupt" });

  writeFileSync(join(dir, "bad-tags-len.json"), JSON.stringify({
    messages: [{ role: "user", content: [{ type: "text", text: "x" }] }, { role: "assistant", content: "y" }],
    tags: [null],
  }));
  assert.deepEqual((await callOn("session/resume", { sessionId: "bad-tags-len", cwd: ".", mcpServers: [] })).result._meta, { historyLost: true, reason: "corrupt" });

  writeFileSync(join(dir, "bad-tags-str.json"), JSON.stringify({
    messages: [{ role: "user", content: "plain" }, { role: "assistant", content: "y" }],
    tags: [[{ auto: "tab:1" }], null],
  }));
  assert.deepEqual((await callOn("session/resume", { sessionId: "bad-tags-str", cwd: ".", mcpServers: [] })).result._meta, { historyLost: true, reason: "corrupt" });
});

test("the service's list: only chat models, with what each one takes", () => {
  const nim = (id: string, more = {}) => apiModel({ id, object: "model", owned_by: id.split("/")[0], ...more });
  assert.deepEqual(nim("qwen/qwen4-35b-a3b", { context_window: 1048576, model_type: "vlm" }), { id: "qwen/qwen4-35b-a3b", name: "qwen: qwen4-35b-a3b", image: true, reasoning: false, maxTokens: 262144 });
  assert.equal(nim("z-ai/glm-5.3-flash")?.image, false); // unknown: no pictures, which never fails
  assert.equal(nim("nvidia/nemotron-3.5-super-vl-120b-a12b")?.image, true);
  for (const id of ["nvidia/nemotron-3.5-embed-8b", "nvidia/llama-3.1-nemotron-safety-guard-8b-v3", "nvidia/nvclip", "bigcode/starcoder2-15b"]) assert.equal(nim(id), undefined, id);
  assert.equal(nim("nvidia/nemotron-3.5-decision-8b", { supported_endpoints: ["/v1/decisions"] }), undefined);
  const or = (id: string, more = {}) => apiModel({ id, name: "A: B", context_length: 8192, architecture: { input_modalities: ["text"], output_modalities: ["text"] }, top_provider: { max_completion_tokens: 4096 }, endpoints: ["/api/v1/chat/completions"], ...more });
  assert.deepEqual(or("a/b"), { id: "a/b", name: "A: B", image: false, reasoning: false, maxTokens: 2048 });
  assert.deepEqual(or("a/b", { reasoning: { supported_efforts: ["max", "high", "none"], default_effort: "high" } })?.efforts, ["none", "high", "max"]);
  assert.equal(or("a/b:batch"), undefined);
  assert.equal(or("a/b", { architecture: { input_modalities: ["text"], output_modalities: ["image"] } }), undefined);
});

test("another model of the service: chosen from its list, asked its own way, and still there when the list can't be loaded", async t => {
  const bodies: any[] = []; let down = false;
  const entry = (id: string, input: string[], reasoning?: object) => ({ id, name: `Maker: ${id}`, context_length: 1_000_000, architecture: { input_modalities: input, output_modalities: ["text"] }, top_provider: { max_completion_tokens: 8000 }, reasoning });
  const server = createServer((req, res) => {
    if (req.method === "GET") {
      if (down) { res.writeHead(503); res.end(); return; }
      const second = req.url!.includes("offset=1");
      res.end(JSON.stringify(second ? { data: [entry("m/plain", ["text"])], links: { next: null } } : { data: [entry("m/sees", ["text", "image"], { supported_efforts: ["max", "low"], default_effort: "max" })], links: { next: "/v1/models?offset=1" } }));
      return;
    }
    let raw = ""; req.on("data", c => (raw += c)); req.on("end", () => {
      const body = JSON.parse(raw); bodies.push(body);
      if (body.model === "m/plain" && body.max_tokens > 4096) { res.writeHead(400); res.end("max_tokens must be at most 4096"); return; }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok", reasoning_details: [{ type: "x" }] } }] })}\n\n`);
    });
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const dir = mkdtempSync(join(tmpdir(), "models-")), agents: ChildProcess[] = [];
  t.after(() => { for (const a of agents) a.kill(); server.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  const start = () => {
    const agent = spawn(process.execPath, [fileURLToPath(new URL("../src/openai-acp.js", import.meta.url)), `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/chat/completions`, "d/default", "K", "reasoning"],
      { env: { ...process.env, K: "k", AISP_NIM_DIR: dir, AISP_API_EXTRA: JSON.stringify({ provider: { only: ["relace"] } }) } });
    agents.push(agent);
    const mine: any[] = [], waiters: (() => void)[] = []; let id = 0;
    createInterface({ input: agent.stdout! }).on("line", l => { mine.push(JSON.parse(l)); waiters.splice(0).forEach(w => w()); });
    return async (method: string, params: any) => {
      const my = ++id; agent.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: my, method, params }) + "\n");
      for (;;) { const r = mine.find(l => l.id === my); if (r) return r; await new Promise<void>(w => waiters.push(w)); }
    };
  };
  let call = start();
  const made = (await call("session/new", { cwd: ".", mcpServers: [] })).result, sessionId = made.sessionId;
  const [model, effort] = made.configOptions;
  assert.equal(model.currentValue, "d/default");
  assert.deepEqual(model.options.map((o: any) => o.value).sort(), ["d/default", "m/plain", "m/sees"]);
  assert.deepEqual([model._meta.image, effort.currentValue], [false, "medium"]);
  const ask = (prompt: object[]) => call("session/prompt", { sessionId, prompt });
  await ask([{ type: "text", text: "one" }]);
  assert.deepEqual(bodies[0].provider, { only: ["relace"] });
  const sees = (await call("session/set_config_option", { sessionId, configId: "model", value: "m/sees" })).result.configOptions;
  assert.deepEqual([sees[0].currentValue, sees[0]._meta.image, sees[1].currentValue, sees[1].options.map((o: any) => o.value)], ["m/sees", true, "max", ["low", "max"]]);
  await ask([{ type: "text", text: "two" }, { type: "image", mimeType: "image/png", data: "AAA" }]);
  assert.equal(bodies[1].model, "m/sees");
  assert.equal(bodies[1].provider, undefined); // the pinned endpoint is the default model's
  assert.equal(bodies[1].max_tokens, 8000);
  assert.deepEqual(bodies[1].reasoning, { enabled: true, effort: "max" });
  assert.equal(bodies[1].messages[1].reasoning_details, undefined); // another model's thoughts stay behind
  assert.equal((await call("session/set_config_option", { sessionId, configId: "model", value: "m/plain" })).result.configOptions.length, 1); // no reasoning levels
  assert.equal((await ask([{ type: "text", text: "three" }])).result.stopReason, "end_turn");
  assert.deepEqual([bodies.at(-2).max_tokens, bodies.at(-1).max_tokens, bodies.at(-1).reasoning], [8000, 4096, undefined]);
  assert.doesNotMatch(JSON.stringify(bodies.at(-1)), /image_url/); // the earlier picture is not sent to a model that takes none
  assert.match((await call("session/set_config_option", { sessionId, configId: "model", value: "m/none" })).error.message, /Unknown setting/);
  down = true; call = start();
  const again = (await call("session/new", { cwd: ".", mcpServers: [] })).result.configOptions[0].options;
  assert.equal(again.length, 3);
});
