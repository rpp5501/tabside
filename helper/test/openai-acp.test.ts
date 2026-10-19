import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The comparison adapter against a local fake chat-completions server: streaming, thoughts, images, history, errors, resume.
test("openai-acp streams answers and thoughts, sends images and history, reports HTTP errors, and resumes after a restart", async t => {
  const bodies: any[] = [];
  const server = createServer((req, res) => {
    let raw = ""; req.on("data", c => (raw += c)); req.on("end", () => {
      const body = JSON.parse(raw); bodies.push({ body, auth: req.headers.authorization });
      if (body.messages.at(-1).content[0]?.text === "fail") { res.writeHead(429); res.end("rate limited"); return; }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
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
    const agent = spawn(process.execPath, [fileURLToPath(new URL("../src/openai-acp.js", import.meta.url)), url, "m", "TEST_KEY"], { env: { ...process.env, TEST_KEY: "k123", AISP_NIM_DIR: dir } });
    agents.push(agent);
    const mine: any[] = [], waiters: (() => void)[] = [];
    createInterface({ input: agent.stdout! }).on("line", l => { const m = JSON.parse(l); mine.push(m); lines.push(m); waiters.splice(0).forEach(w => w()); });
    call = async (method, params) => {
      const my = ++id; agent.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: my, method, params }) + "\n");
      for (;;) { const r = mine.find(l => l.id === my); if (r) return r; await new Promise<void>(w => waiters.push(w)); }
    };
  };
  start();
  assert.equal((await call("initialize", { protocolVersion: 1 })).result.agentCapabilities.promptCapabilities.image, true);
  const { sessionId } = (await call("session/new", { cwd: ".", mcpServers: [] })).result;
  const first = await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "hi" }, { type: "image", mimeType: "image/png", data: "AAA" }] });
  assert.equal(first.result.stopReason, "end_turn");
  const updates = lines.filter(l => l.method === "session/update").map(l => [l.params.update.sessionUpdate, l.params.update.content.text]);
  assert.deepEqual(updates, [["agent_thought_chunk", "hmm"], ["agent_message_chunk", "Hel"], ["agent_message_chunk", "lo"]]);
  assert.equal(bodies[0].auth, "Bearer k123");
  assert.deepEqual(bodies[0].body.messages[0].content[1], { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } });
  await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "again" }] });
  assert.deepEqual(bodies[1].body.messages.map((m: any) => m.role), ["user", "assistant", "user"]); // history carried
  assert.equal(bodies[1].body.messages[1].content, "Hello");
  const failed = await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "fail" }] });
  assert.match(failed.error.message, /HTTP 429 rate limited/);
  assert.doesNotMatch(failed.error.message, /k123/); // the key never appears in errors

  // A reopened chat in a fresh adapter process (panel reopened, helper restarted) resumes with its earlier turns.
  start();
  assert.ok((await call("initialize", { protocolVersion: 1 })).result.agentCapabilities.sessionCapabilities.resume);
  assert.deepEqual((await call("session/resume", { sessionId, cwd: ".", mcpServers: [] })).result, {});
  await call("session/prompt", { sessionId, prompt: [{ type: "text", text: "after reopen" }] });
  assert.deepEqual(bodies.at(-1).body.messages.map((m: any) => m.role), ["user", "assistant", "user", "assistant", "user"]);
  // An unknown id (history pruned) still resumes, just without earlier turns, instead of locking the chat.
  assert.deepEqual((await call("session/resume", { sessionId: "gone", cwd: ".", mcpServers: [] })).result, {});
});
