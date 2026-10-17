import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { HelperToPanel, PanelToHelper, ProviderId } from "../../shared/protocol.js";
import { MAX_NATIVE_BYTES, splitMessage } from "../src/nm.js";

async function harness(t: TestContext, mode = "normal", windowsCommand = false) {
  const dir = await mkdtemp(join(tmpdir(), "helper-test-"));
  await mkdir(join(dir, "ai-side-panel"));
  const stub = fileURLToPath(new URL("./stub-agent.js", import.meta.url));
  const command = { command: process.execPath, args: [stub, mode] };
  if (windowsCommand) {
    const launcher = join(dir, "stub adapter.cmd");
    await writeFile(launcher, `@echo off\r\n"${process.execPath}" "${stub}" %*\r\n`);
    command.command = launcher; command.args = [mode];
  }
  await writeFile(join(dir, "ai-side-panel/config.json"), JSON.stringify({ providers: { claude: command, codex: command, gemini: command } }));
  const p = spawn(process.execPath, [fileURLToPath(new URL("../src/index.js", import.meta.url))], { env: { ...process.env, LOCALAPPDATA: dir, TEMP: dir, TMP: dir, OPENAI_API_KEY: "must-not-reach-adapter" } });
  const messages: HelperToPanel[] = [];
  const sizes: number[] = [];
  const waiters: (() => void)[] = [];
  let buffer = Buffer.alloc(0);
  let stderr = "";
  p.stderr.on("data", d => { stderr += d; });
  p.stdout.on("data", d => {
    buffer = Buffer.concat([buffer, d]);
    while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
      const size = buffer.readUInt32LE(0); sizes.push(size);
      messages.push(JSON.parse(buffer.subarray(4, 4 + size).toString()));
      buffer = buffer.subarray(4 + size);
    }
    for (const wake of waiters.splice(0)) wake();
  });
  const exited = new Promise<void>(resolve => p.once("exit", () => resolve()));
  t.after(async () => {
    p.stdin.end();
    const timer = setTimeout(() => p.kill(), 2000);
    await exited; clearTimeout(timer);
    await rm(dir, { recursive: true, force: true });
  });
  function send(msg: PanelToHelper | unknown): void {
    const body = Buffer.from(JSON.stringify(msg));
    const header = Buffer.alloc(4); header.writeUInt32LE(body.length);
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
    throw new Error(`Waiting for ${type}; queued ${JSON.stringify(messages)}; stderr ${stderr}`);
  }
  async function session(provider: ProviderId = "codex") {
    send({ type: "new_session", provider }); return (await next("session_started")).sessionId;
  }
  return { send, next, session, messages, sizes, dir, raw: (text: string) => {
    const body = Buffer.from(text); const header = Buffer.alloc(4); header.writeUInt32LE(body.length); p.stdin.write(Buffer.concat([header, body]));
  } };
}

test("new session, prompt context, streaming and provider status", { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "hello", contextTabIds: [42, 7] });
  assert.equal((await h.next("thought_delta")).text, "thinking");
  assert.equal((await h.next("tool_status")).status, "running");
  assert.deepEqual(await h.next("tool_status"), { type: "tool_status", sessionId, callId: "t1", title: "Read page", status: "done" });
  assert.equal((await h.next("text_delta")).text, "echo:The user attached browser tab ids: 42, 7. Read them with the get_page_text tool of the aisp_browser MCP server; these ids are tabs in the user's own browser, which no other browser tool can see.\n\nhello");
  assert.equal((await h.next("text_delta")).text, "!");
  assert.equal((await h.next("turn_done")).stopReason, "end_turn");
  h.send({ type: "list_providers" });
  assert.deepEqual((await h.next("providers")).providers.find(p => p.id === "codex"), { id: "codex", installed: true, signIn: "signed_in" });
});

test("auth required, vendor URL and sign-in round trip", { timeout: 20_000 }, async t => {
  const h = await harness(t, "auth");
  h.send({ type: "new_session", provider: "gemini" });
  assert.deepEqual(await h.next("sign_in_required"), { type: "sign_in_required", provider: "gemini" });
  h.send({ type: "sign_in", provider: "gemini" });
  assert.equal((await h.next("sign_in_required")).url, "https://accounts.google.com/o/oauth2/auth?test=1");
  assert.equal((await h.next("providers")).providers.find(p => p.id === "gemini")?.signIn, "signed_in");
  await h.session("gemini");
});

for (const [text, allow, expected] of [
  ["permission", true, { outcome: "selected", optionId: "once" }],
  ["permission", false, { outcome: "cancelled" }],
  ["permission-always", true, { outcome: "selected", optionId: "always" }],
] as const) test(`permission round trip ${text} allow=${allow}`, { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text });
  const request = await h.next("permission_request"); assert.equal(request.sessionId, sessionId);
  h.send({ type: "permission_response", requestId: request.requestId, allow });
  assert.deepEqual(JSON.parse((await h.next("text_delta")).text), expected);
  await h.next("turn_done");
});

for (const ok of [true, false]) test(`MCP process -> helper -> panel -> MCP result ok=${ok}`, { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "mcp" });
  const call = await h.next("tool_call");
  assert.equal(call.sessionId, sessionId); assert.equal(call.tool, "get_page_text"); assert.deepEqual(call.args, { tabId: 42 });
  h.send(ok ? { type: "tool_result", callId: call.callId, ok: true, result: { text: "Page contents" } } : { type: "tool_result", callId: call.callId, ok: false, error: "Tab was closed" });
  const reply = JSON.parse((await h.next("text_delta")).text);
  if (ok) assert.deepEqual(JSON.parse(reply.content[0].text), { text: "Page contents" });
  else { assert.equal(reply.isError, true); assert.match(reply.content[0].text, /Tab was closed/); }
  await h.next("turn_done");
});

test("Phase-2 MCP tools are rejected", { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "mcp-invalid" });
  const reply = JSON.parse((await h.next("text_delta")).text);
  assert.equal(reply.isError, true); assert.match(reply.content[0].text, /Unknown Phase-1/);
  await h.next("turn_done"); assert.equal(h.messages.some(m => m.type === "tool_call"), false);
});

test("oversized native text frames preserve Unicode and escaped text", { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "big" });
  await h.next("turn_done");
  const text = h.messages.filter((m): m is Extract<HelperToPanel, { type: "text_delta" }> => m.type === "text_delta");
  assert.ok(text.length > 2);
  assert.equal(text.map(m => m.text).join(""), '\"\\\n😀'.repeat(200_000) + "!");
  assert.ok(h.sizes.every(size => size <= MAX_NATIVE_BYTES));
});

test("oversized non-stream messages become bounded actionable errors", () => {
  assert.deepEqual(splitMessage({ type: "error", message: "x".repeat(1_000_000) }), [{ type: "error", message: "Adapter message exceeds the native messaging limit; request a smaller result." }]);
});

test("cancel releases pending permissions and sends ACP notification", { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "permission" }); await h.next("permission_request");
  h.send({ type: "cancel", sessionId });
  assert.deepEqual(JSON.parse((await h.next("text_delta")).text), { outcome: "cancelled" }); await h.next("turn_done");
  h.send({ type: "prompt", sessionId, text: "wait" }); await h.next("text_delta");
  h.send({ type: "cancel", sessionId }); assert.equal((await h.next("turn_done")).stopReason, "cancelled");
});

test("dead adapter and bad panel messages do not crash helper", { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "die" }); await h.next("error");
  assert.equal((await h.next("turn_done")).stopReason, "error");
  h.send({ type: "prompt", sessionId, text: "again" }); assert.match((await h.next("error")).message, /start a new session/i);
  h.send({ type: "new_session", provider: "bad" }); await h.next("error");
  h.raw("{broken JSON"); await h.next("error");
  h.send({ type: "hello", version: 1 }); await h.next("hello_ack");
  await h.session();
});

test("Windows .cmd adapter override works with spaces in command path", { skip: process.platform !== "win32", timeout: 20_000 }, async t => {
  const h = await harness(t, "normal", true); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "hello" });
  assert.equal((await h.next("text_delta")).text, "echo:hello"); await h.next("turn_done");
});

test("missing adapters give actionable errors and installed=false", { timeout: 20_000 }, async t => {
  const h = await harness(t);
  await writeFile(join(h.dir, "ai-side-panel/config.json"), JSON.stringify({ providers: { codex: { command: join(h.dir, "missing.exe"), args: [] } } }));
  h.send({ type: "new_session", provider: "codex" });
  assert.match((await h.next("error")).message, /Codex adapter not found: install Node 20\+/);
  h.send({ type: "list_providers" }); assert.equal((await h.next("providers")).providers.find(p => p.id === "codex")?.installed, false);
  h.send({ type: "hello", version: 1 }); await h.next("hello_ack");
});
