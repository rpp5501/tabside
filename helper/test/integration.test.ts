import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { HelperToPanel, PanelToHelper, ProviderId } from "../../shared/protocol.js";
import { MAX_NATIVE_BYTES, splitMessage } from "../src/nm.js";
import { GUIDE } from "../src/guide.js";

async function harness(t: TestContext, mode = "normal", windowsCommand = false, idleSeconds = 0, pcAccess?: boolean, config: object = {}) {
  const dir = await mkdtemp(join(tmpdir(), "helper-test-"));
  await mkdir(join(dir, "ai-side-panel"));
  const stub = fileURLToPath(new URL("./stub-agent.js", import.meta.url));
  const log = join(dir, "agent.jsonl");
  const command = { command: process.execPath, args: [stub, mode, log] };
  if (windowsCommand) {
    const launcher = join(dir, "stub adapter.cmd");
    await writeFile(launcher, `@echo off\r\n"${process.execPath}" "${stub}" %*\r\n`);
    command.command = launcher; command.args = [mode, log];
  }
  await writeFile(join(dir, "ai-side-panel/config.json"), JSON.stringify({ idleSeconds, ...(pcAccess !== undefined ? { pcAccess } : {}), ...config, providers: { claude: command, codex: command, gemini: command, nvidia: command, openrouter: command } }));
  const p = spawn(process.execPath, [fileURLToPath(new URL("../src/index.js", import.meta.url))], { env: { ...process.env, LOCALAPPDATA: dir, TEMP: dir, TMP: dir, OPENAI_API_KEY: "must-not-reach-adapter" } });
  const messages: HelperToPanel[] = [];
  const received: HelperToPanel["type"][] = [];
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
      received.push(messages[messages.length - 1].type);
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
  return { send, next, session, messages, received, sizes, dir, exited, end: () => p.stdin.end(),
    records: async () => (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line)), raw: (text: string) => {
    const body = Buffer.from(text); const header = Buffer.alloc(4); header.writeUInt32LE(body.length); p.stdin.write(Buffer.concat([header, body]));
  } };
}

test("tiny ACP chunks coalesce without changing text, thought, tool or turn ordering", { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "coalesce-turn" });
  await h.next("turn_done");
  const events = h.messages.filter(m => m.type === "text_delta" || m.type === "thought_delta" || m.type === "tool_status");
  const tool = events.findIndex(m => m.type === "tool_status");
  const thought = events.findIndex(m => m.type === "thought_delta");
  const tail = events.findIndex((m, i) => i > thought && m.type === "text_delta");
  const text = (items: typeof events) => items.map(m => "text" in m ? m.text : "").join("");
  assert.equal(text(events.slice(0, tool)), Array.from({ length: 640 }, (_, i) => `${i}:😀\n`).join(""));
  assert.equal(text(events.slice(thought, tail)), Array.from({ length: 300 }, (_, i) => `think${i} `).join(""));
  assert.equal(text(events.slice(tail)), Array.from({ length: 640 }, (_, i) => `tail${i} `).join(""));
  assert.ok(tool > 0 && thought === tool + 1 && tail > thought);
  assert.ok(events.length < 50, `1580 chunks should coalesce, got ${events.length} frames`);
  assert.equal(h.received.at(-1), "turn_done");
});

for (const action of ["cancel", "close_session"] as const) test(`${action} retains every ACP chunk already received`, { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "coalesce-wait" });
  const first = await h.next("text_delta");
  assert.equal(first.text, "0:😀\n", "the first chunk is sent immediately");
  h.send({ type: action, sessionId });
  assert.equal((await h.next("turn_done")).stopReason, "cancelled");
  const rest = h.messages.filter(m => m.type === "text_delta").map(m => m.text).join("");
  assert.equal(first.text + rest, Array.from({ length: 640 }, (_, i) => `${i}:😀\n`).join(""));
  assert.ok(h.received.filter(type => type === "text_delta").length < 30);
});

test("session advertises prompt capabilities followed by only select config options", { timeout: 20_000 }, async t => {
  const h = await harness(t);
  h.send({ type: "new_session", provider: "codex" });
  const started = await h.next("session_started");
  assert.deepEqual(started.promptCapabilities, { image: true, audio: false, embeddedContext: true });
  assert.deepEqual(await h.next("session_config"), { type: "session_config", sessionId: started.sessionId, options: [
    { id: "model", name: "Model", category: "model", currentValue: "small", options: [
      { value: "small", name: "Small" }, { value: "large", name: "Large" }, { value: "unavailable", name: "Unavailable" },
    ] },
    { id: "effort", name: "Reasoning effort", currentValue: "low", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
  ] });
  assert.deepEqual(h.received.slice(0, 2), ["session_started", "session_config"]);
});

for (const mode of ["no-capabilities", "audio"]) test(`session defaults missing capabilities and config options: ${mode}`, { timeout: 20_000 }, async t => {
  const h = await harness(t, mode);
  h.send({ type: "new_session", provider: "gemini" });
  assert.deepEqual((await h.next("session_started")).promptCapabilities, mode === "audio" ?
    { image: true, audio: true, embeddedContext: true } : { image: false, audio: false, embeddedContext: false });
  const config = await h.next("session_config");
  if (mode === "no-capabilities") assert.deepEqual(config.options, []);
});

test("set_config uses remote session id and publishes the agent's full response", { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session(); await h.next("session_config");
  h.send({ type: "set_config", sessionId, optionId: "model", value: "large" });
  const config = await h.next("session_config");
  assert.equal(config.sessionId, sessionId);
  assert.deepEqual(config.options.map(o => o.currentValue), ["large", "high"]);
  h.send({ type: "set_config", sessionId, optionId: "effort", value: "low" });
  assert.deepEqual((await h.next("session_config")).options.map(o => o.currentValue), ["large", "low"]);
});

test("Gemini takes over changed settings before the next question, once for several changes", { timeout: 20_000 }, async t => {
  const h = await harness(t), sessionId = await h.session("gemini"); await h.next("session_config");
  h.send({ type: "set_config", sessionId, optionId: "model", value: "large" }); await h.next("session_config");
  h.send({ type: "set_config", sessionId, optionId: "effort", value: "low" });
  const methods = async () => (await h.records()).map(r => r.method).filter(m => /^session\/(new|set|resume|prompt)/.test(m));
  await until(async () => (await methods()).includes("session/resume"));
  h.send({ type: "prompt", sessionId, text: "hi" }); await h.next("turn_done");
  assert.deepEqual(await methods(), ["session/new", "session/set_config_option", "session/set_config_option", "session/resume", "session/prompt"]);
  assert.equal(JSON.parse(await readFile(join(h.dir, "ai-side-panel/cli-choice.json"), "utf8")).gemini.path, "large-low", "the next Gemini process opens its chats on this model");
});

for (const [optionId, value, error] of [
  ["model", "invented", /invalid|choose|available/i],
  ["unknown", "small", /unknown|available|found/i],
  ["model", "unavailable", /Model unavailable; choose another model/i],
] as const) test(`set_config failure restores current settings: ${optionId}=${value}`, { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session(); await h.next("session_config");
  h.send({ type: "set_config", sessionId, optionId: "model", value: "large" });
  const current = await h.next("session_config");
  h.send({ type: "set_config", sessionId, optionId, value });
  const failure = await h.next("error");
  assert.equal(failure.sessionId, sessionId); assert.match(failure.message, error);
  assert.deepEqual(await h.next("session_config"), current);
  h.send({ type: "prompt", sessionId, text: "still alive" });
  assert.equal((await h.next("text_delta")).text, "echo:still alive"); await h.next("turn_done");
});

test("set_config rejects missing sessions", { timeout: 20_000 }, async t => {
  const h = await harness(t);
  h.send({ type: "set_config", sessionId: "missing", optionId: "model", value: "small" });
  assert.match((await h.next("error")).message, /start a new session/i);
  h.send({ type: "hello", version: 1 }); await h.next("hello_ack");
});

test("agent config_option_update refreshes settings and validation", { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session(); await h.next("session_config");
  h.send({ type: "prompt", sessionId, text: "push-config" });
  const current = await h.next("session_config");
  assert.equal(current.sessionId, sessionId);
  assert.equal(current.options.find(o => o.id === "effort")?.currentValue, "high");
  await h.next("turn_done");
  h.send({ type: "set_config", sessionId, optionId: "effort", value: "invalid" });
  await h.next("error"); assert.deepEqual(await h.next("session_config"), current);
});

test("attachments become image, text resource and binary resource blocks after prompt text", { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "inspect-content", attachments: [
    { kind: "image", name: "photo.png", mimeType: "image/png", data: "AAEC" },
    { kind: "file", name: "../notes #1?.txt", mimeType: "text/plain", text: "Some notes: 你好" },
    { kind: "file", name: "C:\\file.bin", mimeType: "application/octet-stream", data: "AP8=" },
  ] });
  assert.deepEqual(JSON.parse((await h.next("text_delta")).text), [
    { type: "text", text: "inspect-content" },
    { type: "image", mimeType: "image/png", data: "AAEC" },
    { type: "resource", resource: { uri: "file:///attachments/..%2Fnotes%20%231%3F.txt", mimeType: "text/plain", text: "Some notes: 你好" } },
    { type: "resource", resource: { uri: "file:///attachments/C%3A%5Cfile.bin", mimeType: "application/octet-stream", blob: "AP8=" } },
  ]);
  assert.equal((await h.next("turn_done")).stopReason, "end_turn");
});

for (const [mode, attachment, message] of [
  ["no-image", { kind: "image", name: "pic.png", mimeType: "image/png", data: "AA==" }, /codex does not accept images/],
  ["no-context", { kind: "file", name: "note.txt", mimeType: "text/plain", text: "notes" }, /codex does not accept.*(files|embedded)/],
  ["no-context", { kind: "file", name: "data.bin", mimeType: "application/octet-stream", data: "AA==" }, /codex does not accept.*(files|embedded)/],
] as const) test(`unsupported attachment rejected: ${mode} ${attachment.name}`, { timeout: 20_000 }, async t => {
  const h = await harness(t, mode); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "inspect-content", attachments: [attachment] });
  const failure = await h.next("error");
  assert.match(failure.message, message);
  if (mode === "no-image") assert.equal(failure.message, "codex does not accept images");
  assert.equal((await h.next("turn_done")).stopReason, "error");
  assert.equal(h.messages.some(m => m.type === "text_delta"), false);
  h.send({ type: "prompt", sessionId, text: "hello" });
  assert.equal((await h.next("text_delta")).text, "echo:hello"); await h.next("turn_done");
});

test("attachment count rejects eleven and accepts ten", { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session();
  const file = { kind: "file" as const, name: "empty.txt", mimeType: "text/plain", text: "" };
  h.send({ type: "prompt", sessionId, text: "inspect-content", attachments: Array(11).fill(file) });
  assert.match((await h.next("error")).message, /10 attachments/);
  assert.equal((await h.next("turn_done")).stopReason, "error");
  h.send({ type: "prompt", sessionId, text: "inspect-content", attachments: Array(10).fill(file) });
  assert.equal(JSON.parse((await h.next("text_delta")).text).length, 11); await h.next("turn_done");
});

for (const kind of ["text", "binary", "image"] as const) test(`rejects attachment over 20 MB decoded: ${kind}`, { timeout: 30_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session();
  // UTF-8 bytes, not JS string length; base64 limit applies to decoded bytes.
  const attachment = kind === "text" ? { kind: "file", name: "large.txt", mimeType: "text/plain", text: "é".repeat(10 * 1024 * 1024 + 1) } :
    { kind: kind === "image" ? "image" : "file", name: "large.bin", mimeType: "application/octet-stream", data: Buffer.alloc(20 * 1024 * 1024 + 1).toString("base64") };
  h.send({ type: "prompt", sessionId, text: "inspect-content", attachments: [attachment] });
  assert.match((await h.next("error")).message, /20 MB/);
  assert.equal((await h.next("turn_done")).stopReason, "error");
  assert.equal(h.messages.some(m => m.type === "text_delta"), false);
});

test("accepts a binary attachment at exactly 20 MB decoded", { timeout: 30_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "attachment-size", attachments: [
    { kind: "file", name: "limit.bin", mimeType: "application/octet-stream", data: Buffer.alloc(20 * 1024 * 1024).toString("base64") },
  ] });
  assert.equal((await h.next("text_delta")).text, "20971520");
  assert.equal((await h.next("turn_done")).stopReason, "end_turn");
});

for (const [label, attachments] of [
  ["null", null], ["object", {}], ["null entry", [null]],
  ["missing data", [{ kind: "image", name: "x", mimeType: "image/png" }]],
  ["invalid text", [{ kind: "file", name: "x", mimeType: "text/plain", text: 42 }]],
  ["image with text and data", [{ kind: "image", name: "x", mimeType: "image/png", text: "bypass", data: "AA==" }]],
] as const) {
  test(`malformed attachment payload does not crash helper: ${label}`, { timeout: 20_000 }, async t => {
    const h = await harness(t); const sessionId = await h.session();
    h.send({ type: "prompt", sessionId, text: "inspect-content", attachments });
    await h.next("error");
    assert.equal(h.messages.some(m => m.type === "text_delta"), false);
    h.send({ type: "hello", version: 1 }); await h.next("hello_ack");
  });
}

test("new session, prompt context, streaming and provider status", { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "hello", contextTabIds: [42, 7] });
  for (let i = 0; i < 4; i++) { // per tab: PDF check + page text; unreadable pages fall back to the get_page_text hint
    const call = await h.next("tool_call");
    assert.ok(call.tool === "fetch_document" || call.tool === "get_page_text");
    h.send({ type: "tool_result", callId: call.callId, ok: false, error: call.tool === "fetch_document" ? "This tab is not a PDF" : "Cannot access page" });
  }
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

test("an approval that names only an announced tool call (codex-acp MCP) is judged by the announced name", { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "permission-announced:screenshot" }); // read-only: auto-allowed
  assert.deepEqual(JSON.parse((await h.next("text_delta")).text), { outcome: "selected", optionId: "allow" });
  await h.next("turn_done");
  h.send({ type: "prompt", sessionId, text: "permission-announced:screenshot:unannounced" }); // no name at all: still rejected
  assert.deepEqual(JSON.parse((await h.next("text_delta")).text), { outcome: "selected", optionId: "cancel" });
  await h.next("turn_done");
  h.send({ type: "prompt", sessionId, text: "permission-announced:navigate" }); // mutating: the user decides
  assert.equal((await h.next("permission_request")).title, "mcp.aisp_browser.navigate");
  assert.equal(h.messages.some(m => m.type === "permission_request"), false);
});

test("non-browser permission is auto-rejected when pcAccess is false (default)", { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "permission-non-browser" });
  assert.deepEqual(JSON.parse((await h.next("text_delta")).text), { outcome: "selected", optionId: "deny" });
  assert.equal(h.messages.some(m => m.type === "permission_request"), false);
  await h.next("turn_done");
});

test("non-browser permission is forwarded when pcAccess is true", { timeout: 20_000 }, async t => {
  const h = await harness(t, "normal", false, 0, true); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "permission-non-browser" });
  const request = await h.next("permission_request");
  assert.equal(request.sessionId, sessionId);
  h.send({ type: "permission_response", requestId: request.requestId, allow: true });
  assert.deepEqual(JSON.parse((await h.next("text_delta")).text), { outcome: "selected", optionId: "allow" });
  await h.next("turn_done");
});

for (const mode of ["normal", "stdio"]) for (const ok of [true, false]) test(`MCP ${mode} -> helper -> panel -> MCP result ok=${ok}`, { timeout: 20_000 }, async t => {
  const h = await harness(t, mode); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "hello", contextTabIds: [42] }); // the user attaches tab 42; only then may the agent read it
  for (let i = 0; i < 2; i++) { const pre = await h.next("tool_call"); h.send({ type: "tool_result", callId: pre.callId, ok: false, error: "skip" }); } // the helper's own up-front reads
  await h.next("text_delta"); await h.next("text_delta"); await h.next("turn_done");
  h.send({ type: "prompt", sessionId, text: "mcp" });
  const call = await h.next("tool_call");
  assert.equal(call.sessionId, sessionId); assert.equal(call.tool, "get_page_text"); assert.deepEqual(call.args, { tabId: 42 });
  h.send(ok ? { type: "tool_result", callId: call.callId, ok: true, result: { text: "Page contents" } } : { type: "tool_result", callId: call.callId, ok: false, error: "Tab was closed" });
  const reply = JSON.parse((await h.next("text_delta")).text);
  if (ok) assert.deepEqual(JSON.parse(reply.content[0].text), { text: "Page contents" });
  else { assert.equal(reply.isError, true); assert.match(reply.content[0].text, /Tab was closed/); }
  await h.next("turn_done");
});

const SHOT = { tabId: 42, url: "https://example.test/chart", width: 1280, height: 720, mimeType: "image/png", data: "iVBORw0KGgo=" };
for (const mode of ["normal", "stdio"]) test(`MCP ${mode}: screenshot reaches the agent as an image block plus one text line`, { timeout: 20_000 }, async t => {
  const h = await harness(t, mode); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "hello", contextTabIds: [42] });
  for (let i = 0; i < 2; i++) { const pre = await h.next("tool_call"); h.send({ type: "tool_result", callId: pre.callId, ok: false, error: "skip" }); }
  await h.next("text_delta"); await h.next("text_delta"); await h.next("turn_done");
  h.send({ type: "prompt", sessionId, text: "mcp-screenshot" });
  const call = await h.next("tool_call");
  assert.equal(call.tool, "screenshot"); assert.deepEqual(call.args, { tabId: 42 });
  h.send({ type: "tool_result", callId: call.callId, ok: true, result: SHOT });
  assert.deepEqual(JSON.parse((await h.next("text_delta")).text), { content: [
    { type: "text", text: "Screenshot of tab 42 (https://example.test/chart), viewport 1280x720." },
    { type: "image", data: SHOT.data, mimeType: "image/png" },
  ] });
  await h.next("turn_done");
});

test("MCP: Gemini gets its screenshot as a picture in a second message of the same turn", { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session("gemini");
  h.send({ type: "prompt", sessionId, text: "hello", contextTabIds: [42] });
  for (let i = 0; i < 2; i++) { const pre = await h.next("tool_call"); h.send({ type: "tool_result", callId: pre.callId, ok: false, error: "skip" }); }
  await h.next("text_delta"); await h.next("text_delta"); await h.next("turn_done");
  h.send({ type: "prompt", sessionId, text: "mcp-screenshot" });
  const call = await h.next("tool_call");
  h.send({ type: "tool_result", callId: call.callId, ok: true, result: SHOT });
  assert.equal((await h.next("text_delta")).text, "\n\n"); // what it says while the picture is on its way is not shown
  assert.match((await h.next("text_delta")).text, /This is the picture you just asked for/);
  await h.next("turn_done");
  const prompts = (await h.records()).filter(m => m.method === "session/prompt");
  assert.deepEqual(prompts.at(-1).params.prompt[0], { type: "image", data: SHOT.data, mimeType: "image/png" });
  assert.equal(h.messages.filter(m => m.type === "turn_done").length, 0);
});

test("MCP: page pictures reach the agent each with its number, and Gemini gets them together in one second message", { timeout: 20_000 }, async t => {
  const result = { tabId: 42, url: "https://example.test/shop", images: [{ number: 3, alt: "Red shoe", mimeType: "image/png", data: SHOT.data }, { number: 5, alt: "", mimeType: "image/jpeg", data: "/9j/" }, { number: 9, error: "it has no address" }] };
  const ask = async (provider?: "gemini") => {
    const h = await harness(t); const sessionId = await h.session(provider);
    h.send({ type: "prompt", sessionId, text: "hello", contextTabIds: [42] });
    for (let i = 0; i < 2; i++) { const pre = await h.next("tool_call"); h.send({ type: "tool_result", callId: pre.callId, ok: false, error: "skip" }); }
    await h.next("text_delta"); await h.next("text_delta"); await h.next("turn_done");
    h.send({ type: "prompt", sessionId, text: "mcp-pictures" });
    const call = await h.next("tool_call");
    assert.equal(call.tool, "get_page_images"); assert.deepEqual(call.args, { tabId: 42, images: [3, 5, 9] });
    h.send({ type: "tool_result", callId: call.callId, ok: true, result });
    return h;
  };
  const pictures = [{ type: "image", data: SHOT.data, mimeType: "image/png" }, { type: "image", data: "/9j/", mimeType: "image/jpeg" }];
  const h = await ask();
  assert.deepEqual(JSON.parse((await h.next("text_delta")).text).content, [
    { type: "text", text: "Pictures on https://example.test/shop" }, { type: "text", text: "Image 3: Red shoe" }, pictures[0],
    { type: "text", text: "Image 5" }, pictures[1], { type: "text", text: "Image 9: it has no address" }]);
  const g = await ask("gemini");
  assert.equal((await g.next("text_delta")).text, "\n\n");
  assert.match((await g.next("text_delta")).text, /These are the pictures you just asked for, in that order/);
  await g.next("turn_done");
  assert.deepEqual((await g.records()).filter(m => m.method === "session/prompt").at(-1).params.prompt.slice(0, 2), pictures);
});

test("MCP: a model without image input is not offered screenshot and cannot call it", { timeout: 20_000 }, async t => {
  const h = await harness(t, "no-image"); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "mcp-screenshot" }); // the stub asserts the listing has no screenshot
  const reply = JSON.parse((await h.next("text_delta")).text);
  assert.equal(reply.isError, true); assert.match(reply.content[0].text, /does not take images/);
  await h.next("turn_done"); assert.equal(h.messages.some(m => m.type === "tool_call"), false);
});

async function until(check: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) { if (await check()) return; await delay(20); }
  assert.fail("Timed out waiting for adapter lifecycle change");
}
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

for (const mode of ["normal", "stdio"]) test(`MCP transport follows adapter capabilities: ${mode}`, { timeout: 20_000 }, async t => {
  const h = await harness(t, mode); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "inspect-mcp" });
  const spec = JSON.parse((await h.next("text_delta")).text);
  assert.equal(spec.name, "aisp_browser");
  if (mode === "normal") {
    assert.equal(spec.type, "http");
    assert.match(spec.url, new RegExp(`^http://127\\.0\\.0\\.1:\\d+/mcp/${sessionId}/images$`)); // the stub takes images
    assert.match(spec.headers[0].value, /^Bearer [a-f0-9]{64}$/);
    assert.equal(spec.command, undefined);
    const response = await fetch(spec.url, { method: "POST", headers: { Authorization: "Bearer " + "x".repeat(64) } });
    assert.equal(response.status, 403);
  } else {
    assert.equal(spec.command, process.execPath); assert.ok(spec.args.includes("--mcp"));
  }
  await h.next("turn_done");
});

for (const mode of ["normal", "load", "resume-config"]) test(`idle shutdown and transparent ${mode} restore`, { timeout: 20_000 }, async t => {
  const h = await harness(t, mode, false, 0.15);
  const sessionId = await h.session(); await h.next("session_config");
  h.send({ type: "prompt", sessionId, text: "before idle" }); await h.next("turn_done"); // a chat with history, so it resumes
  h.messages.length = 0;
  const original = (await h.records()).find(r => r.method === "launch").pid;
  const created = (await h.records()).find(r => r.method === "session/new");
  await until(async () => !alive(original));
  assert.equal(h.messages.some(m => m.type === "error"), false);
  h.send({ type: "prompt", sessionId, text: "after idle" });
  if (mode === "resume-config") assert.equal((await h.next("session_config")).options[1].currentValue, "high");
  assert.equal((await h.next("text_delta")).text, "echo:after idle"); await h.next("turn_done");
  const records = await h.records();
  assert.equal(records.filter(r => r.method === "launch").length, 2);
  const restored = records.find(r => r.method === (mode === "load" ? "session/load" : "session/resume"));
  assert.equal(restored.params.cwd, created.params.cwd);
  assert.equal(restored.params.sessionId, records.find(r => r.method === "session/prompt").params.sessionId);
  assert.deepEqual(restored.params.mcpServers, created.params.mcpServers);
  assert.equal(records.filter(r => r.method === "session/new").length, 1);
});

test("an API provider that forgot its settings while suspended gets the user's choice again", { timeout: 20_000 }, async t => {
  const h = await harness(t, "resume-config", false, 0.15); // the agent comes back with effort "high"
  const sessionId = await h.session("openrouter"); await h.next("session_config");
  h.send({ type: "prompt", sessionId, text: "before idle" }); await h.next("turn_done");
  const original = (await h.records()).find(r => r.method === "launch").pid;
  await until(async () => !alive(original));
  h.messages.length = 0;
  h.send({ type: "prompt", sessionId, text: "after idle" }); await h.next("turn_done");
  assert.equal(h.messages.some(m => m.type === "session_config"), false); // so the panel does not save "high" as the choice
  const records = await h.records();
  assert.deepEqual(records.filter(r => r.method === "session/set_config_option").map(r => r.params.value), ["low"]);
  const methods = records.map(r => r.method);
  assert.ok(methods.indexOf("session/set_config_option") < methods.lastIndexOf("session/prompt"));
});

test("a page address with a stray % does not fail the prompt", { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session("nvidia");
  h.send({ type: "prompt", sessionId, text: "inspect-content", contextTabIds: [7], tabs: [{ id: 7, url: "https://x.test/100%.html" }] });
  for (let i = 0; i < 2; i++) { // neither its text nor a PDF can be read
    const call = await h.next("tool_call");
    h.send({ type: "tool_result", callId: call.callId, ok: false, error: "closed" });
  }
  const sent = (await h.next("text_delta")).text;
  assert.match(sent, /could not be read, so say so instead of guessing: 100%\.html/);
  assert.doesNotMatch(sent, /get_page_text/); // this provider has no tools
});

test("set_config resumes a suspended session and keeps its configuration", { timeout: 20_000 }, async t => {
  const h = await harness(t, "normal", false, 0.15);
  const sessionId = await h.session(); await h.next("session_config");
  h.send({ type: "prompt", sessionId, text: "first" }); await h.next("turn_done"); // a chat with history, so it resumes
  h.send({ type: "set_config", sessionId, optionId: "model", value: "large" });
  await h.next("session_config");
  const original = (await h.records()).find(r => r.method === "launch").pid;
  await until(async () => !alive(original));
  h.send({ type: "set_config", sessionId, optionId: "effort", value: "low" });
  assert.deepEqual((await h.next("session_config")).options.map(o => o.currentValue), ["large", "low"]);
  const methods = (await h.records()).map(r => r.method);
  assert.ok(methods.indexOf("session/resume") < methods.lastIndexOf("session/set_config_option"));
});

for (const text of ["wait", "permission"]) test(`idle timer protects active turn: ${text}`, { timeout: 20_000 }, async t => {
  const h = await harness(t, "normal", false, 0.15);
  const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text });
  if (text === "wait") await h.next("text_delta"); else await h.next("permission_request");
  const original = (await h.records()).find(r => r.method === "launch").pid;
  await delay(400); assert.ok(alive(original));
  h.send({ type: "cancel", sessionId }); await h.next("turn_done");
  await until(async () => !alive(original));
});

test("a chat with no finished turn whose resume fails restarts as a new agent session with its settings", { timeout: 20_000 }, async t => {
  const h = await harness(t, "resume-fail", false, 0.15); // like Codex: "no rollout found" for a chat never sent
  const sessionId = await h.session(); await h.next("session_config");
  h.send({ type: "set_config", sessionId, optionId: "model", value: "large" }); await h.next("session_config");
  const original = (await h.records()).find(r => r.method === "launch").pid;
  await until(async () => !alive(original));
  h.send({ type: "prompt", sessionId, text: "after idle" });
  const restarted = await h.next("session_started");
  assert.equal(restarted.sessionId, sessionId);
  assert.equal((await h.next("text_delta")).text, "echo:after idle"); await h.next("turn_done");
  assert.equal(h.messages.some(m => m.type === "error"), false);
  assert.equal((await h.records()).some(r => r.method === "session/resume"), false); // nothing was ever sent, so none is tried
  const records = await h.records(), fresh = records.filter(r => r.method === "session/new").at(-1);
  assert.equal(records.filter(r => r.method === "session/new").length, 2);
  assert.equal(restarted.remoteSessionId, records.find(r => r.method === "session/prompt").params.sessionId);
  assert.equal(fresh.params.cwd, records.find(r => r.method === "session/new").params.cwd);
  assert.deepEqual(records.filter(r => r.method === "session/set_config_option").at(-1).params, { sessionId: restarted.remoteSessionId, configId: "model", value: "large" });
});

test("a chat whose first turn was stopped still tries to resume before starting over", { timeout: 20_000 }, async t => {
  const h = await harness(t, "resume-fail", false, 0.15);
  const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "wait" }); await h.next("text_delta");
  h.send({ type: "cancel", sessionId }); await h.next("turn_done");
  const original = (await h.records()).find(r => r.method === "launch").pid;
  await until(async () => !alive(original));
  h.send({ type: "prompt", sessionId, text: "again" });
  await h.next("turn_done");
  const methods = (await h.records()).map(r => r.method);
  assert.equal(methods.filter(m => m === "session/resume").length, 1);
  assert.ok(methods.indexOf("session/resume") < methods.lastIndexOf("session/new"));
});

test("config idleSeconds still stops an adapter when keep ready is always", { timeout: 20_000 }, async t => {
  const h = await harness(t, "normal", false, 0.15);
  h.send({ type: "settings", pcAccess: false, autoAllowReadTools: true, keepReady: "always" });
  await h.session();
  const original = (await h.records()).find(r => r.method === "launch").pid;
  await until(async () => !alive(original));
});

test("failed resume of a stored chat tells the panel to start a new chat", { timeout: 20_000 }, async t => {
  const h = await harness(t, "resume-fail", false, 0.15);
  const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "first" }); await h.next("turn_done"); // stored by the agent
  const original = (await h.records()).find(r => r.method === "launch").pid;
  await until(async () => !alive(original));
  h.send({ type: "prompt", sessionId, text: "after idle" });
  assert.match((await h.next("error")).message, /start a new (chat|session)/i);
  assert.equal((await h.next("turn_done")).stopReason, "error");
  assert.equal((await h.records()).filter(r => r.method === "session/prompt").length, 1);
  h.send({ type: "prompt", sessionId, text: "retry" });
  assert.match((await h.next("error")).message, /start a new (chat|session)/i);
  await h.next("turn_done");
});

test("cancel during resume stops the queued prompt", { timeout: 20_000 }, async t => {
  const h = await harness(t, "slow-resume", false, 0.15);
  const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "first" }); await h.next("turn_done");
  const original = (await h.records()).find(r => r.method === "launch").pid;
  await until(async () => !alive(original));
  h.send({ type: "prompt", sessionId, text: "cancel this" });
  await until(async () => (await h.records()).some(r => r.method === "session/resume"));
  h.send({ type: "cancel", sessionId });
  assert.equal((await h.next("turn_done")).stopReason, "cancelled");
  assert.equal((await h.records()).filter(r => r.method === "session/prompt").length, 1);
});

test("one active session protects its provider's other sessions and they resume independently", { timeout: 20_000 }, async t => {
  const h = await harness(t, "normal", false, 0.15);
  const first = await h.session(); const second = await h.session();
  h.send({ type: "prompt", sessionId: first, text: "earlier" }); await h.next("turn_done"); // history, so both resume
  h.messages.length = 0;
  h.send({ type: "prompt", sessionId: second, text: "wait" }); await h.next("text_delta");
  const original = (await h.records()).find(r => r.method === "launch").pid;
  await delay(400); assert.ok(alive(original));
  h.send({ type: "cancel", sessionId: second }); await h.next("turn_done");
  await until(async () => !alive(original));
  h.send({ type: "prompt", sessionId: first, text: "first" });
  h.send({ type: "prompt", sessionId: second, text: "second" });
  await h.next("turn_done"); await h.next("turn_done");
  const records = await h.records();
  assert.equal(records.filter(r => r.method === "launch").length, 2);
  const restored = records.filter(r => r.method === "session/resume");
  assert.equal(new Set(restored.map(r => r.params.sessionId)).size, 2);
  assert.equal(h.messages.some(m => m.type === "error"), false);
});

test("close_session closes the agent session and forgets it", { timeout: 20_000 }, async t => {
  const h = await harness(t);
  const sessionId = await h.session();
  const remote = (await h.records()).find(r => r.method === "session/new");
  h.send({ type: "close_session", sessionId });
  await until(async () => (await h.records()).some(r => r.method === "session/close"));
  h.send({ type: "prompt", sessionId, text: "gone" });
  assert.match((await h.next("error")).message, /Session not found/);
  assert.ok(remote);
});

test("prewarm launches a provider and wakes a suspended session without prompting", { timeout: 20_000 }, async t => {
  const h = await harness(t, "normal", false, 0.15);
  const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "first" }); await h.next("turn_done");
  const original = (await h.records()).find(r => r.method === "launch").pid;
  await until(async () => !alive(original));
  h.send({ type: "prewarm", sessionId });
  await until(async () => (await h.records()).some(r => r.method === "session/resume"));
  h.send({ type: "prewarm", provider: "claude" });
  await until(async () => (await h.records()).filter(r => r.method === "initialize").length === 3);
  h.send({ type: "prompt", sessionId, text: "after prewarm" });
  assert.equal((await h.next("turn_done")).stopReason, "end_turn");
  const methods = (await h.records()).map(r => r.method);
  assert.ok(methods.indexOf("session/resume") < methods.lastIndexOf("session/prompt")); // woken before the prompt arrived
  assert.equal(h.messages.some(m => m.type === "error"), false);
});

test("panel session messages reset the idle deadline", { timeout: 20_000 }, async t => {
  const h = await harness(t, "normal", false, 0.6);
  const sessionId = await h.session();
  const original = (await h.records()).find(r => r.method === "launch").pid;
  for (let i = 0; i < 4; i++) { await delay(200); h.send({ type: "cancel", sessionId }); }
  assert.ok(alive(original));
  await until(async () => !alive(original));
});

test("idleSeconds zero disables shutdown and stdin end still stops the adapter", { timeout: 20_000 }, async t => {
  const h = await harness(t); await h.session();
  const original = (await h.records()).find(r => r.method === "launch").pid;
  await delay(400); assert.ok(alive(original));
  h.end(); await h.exited;
  assert.equal(alive(original), false);
});

test("Claude sign-in reports completion even when sign-in status remains unknown", { timeout: 20_000 }, async t => {
  const h = await harness(t);
  h.send({ type: "sign_in", provider: "claude" });
  const providers = await h.next("providers");
  assert.equal(providers.providers.find(provider => provider.id === "claude")?.signIn, "unknown");
  assert.deepEqual(await h.next("operation_done"), { type: "operation_done", provider: "claude", operation: "sign_in" });
});

test("authentication-required session startup reports completion", { timeout: 20_000 }, async t => {
  const h = await harness(t, "auth");
  h.send({ type: "new_session", provider: "codex" }); await h.next("sign_in_required");
  assert.deepEqual(await h.next("operation_done"), { type: "operation_done", provider: "codex", operation: "new_session" });
});

test("disconnect during lazy session startup stops all pending work", { timeout: 20_000 }, async t => {
  const h = await harness(t);
  h.send({ type: "new_session", provider: "codex" });
  h.end(); await h.exited;
  assert.equal(h.received.includes("session_started"), false);
  const records = await h.records().catch(error => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  });
  for (const record of records.filter(r => r.method === "launch")) assert.equal(alive(record.pid), false);
});

test("Phase-2 MCP tools are rejected", { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "mcp-invalid" });
  const reply = JSON.parse((await h.next("text_delta")).text);
  assert.equal(reply.isError, true); assert.match(reply.content[0].text, /not available/);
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
  assert.equal((await h.next("turn_done")).stopReason, "error");
  h.send({ type: "new_session", provider: "bad" }); await h.next("error");
  h.raw("{broken JSON"); await h.next("error");
  h.send({ type: "hello", version: 1 }); await h.next("hello_ack");
  await h.session();
});

test("a duplicate prompt cannot finish the active turn", { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "wait" }); await h.next("text_delta");
  h.send({ type: "prompt", sessionId, text: "duplicate" });
  assert.match((await h.next("error")).message, /turn is already running/i);
  assert.equal(h.messages.some(message => message.type === "turn_done"), false);
  h.send({ type: "cancel", sessionId });
  assert.equal((await h.next("turn_done")).stopReason, "cancelled");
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
  assert.match((await h.next("error")).message, /Codex adapter not found: install Node 22\+/);
  h.send({ type: "list_providers" }); assert.equal((await h.next("providers")).providers.find(p => p.id === "codex")?.installed, false);
  h.send({ type: "hello", version: 1 }); await h.next("hello_ack");
});

test("settings message overrides pcAccess for new Claude sessions only", { timeout: 20_000 }, async t => {
  const h = await harness(t);
  const s1 = await h.session("claude");
  h.send({ type: "settings", pcAccess: true, autoAllowReadTools: false });
  const s2 = await h.session("claude");

  h.send({ type: "prompt", sessionId: s1, text: "permission-non-browser" });
  assert.deepEqual(JSON.parse((await h.next("text_delta")).text), { outcome: "selected", optionId: "deny" });
  assert.equal(h.messages.some(m => m.type === "permission_request"), false);
  await h.next("turn_done");

  h.send({ type: "prompt", sessionId: s2, text: "permission-non-browser" });
  const req = await h.next("permission_request");
  assert.equal(req.sessionId, s2);
  h.send({ type: "permission_response", requestId: req.requestId, allow: true });
  assert.deepEqual(JSON.parse((await h.next("text_delta")).text), { outcome: "selected", optionId: "allow" });
  await h.next("turn_done");
});

// Codex takes its sandbox from the environment its adapter starts with, so the switch has to reach the launch.
const locked = (launch: any) => launch.agentMode === "read-only" && JSON.parse(launch.codexConfig).features?.shell_tool === false;
const launches = async (h: { records: () => Promise<any[]> }) => (await h.records()).filter(r => r.method === "launch");
const pcSwitch = (pcAccess: boolean) => ({ type: "settings", pcAccess, autoAllowReadTools: true });

for (const on of [true, false]) test(`the PC access switch (${on ? "on" : "off"}) wins over config.json when Codex starts`, { timeout: 20_000 }, async t => {
  const h = await harness(t, "normal", false, 0, !on);
  h.send(pcSwitch(on)); await h.session();
  assert.deepEqual((await launches(h)).map(locked), [!on]);
});

test("Codex starts locked down when nothing sets PC access", { timeout: 20_000 }, async t => {
  const h = await harness(t); await h.session();
  assert.deepEqual((await launches(h)).map(locked), [true]);
});

for (const on of [true, false]) test(`turning PC access ${on ? "on" : "off"} relaunches a running Codex and keeps its open chat`, { timeout: 20_000 }, async t => {
  const h = await harness(t);
  h.send(pcSwitch(!on)); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "first" }); await h.next("turn_done");
  h.messages.length = 0;
  h.send(pcSwitch(on));
  h.send({ type: "prompt", sessionId, text: "permission-non-browser" }); // same tick: must not reach the old process
  if (on) h.send({ type: "permission_response", requestId: (await h.next("permission_request")).requestId, allow: true });
  assert.equal(JSON.parse((await h.next("text_delta")).text).optionId, on ? "allow" : "deny");
  await h.next("turn_done");
  const started = await launches(h), records = await h.records();
  assert.deepEqual(started.map(locked), [on, !on]);
  assert.deepEqual(records.filter(r => r.method === "session/prompt").map(r => r.pid), started.map(l => l.pid));
  assert.equal(records.filter(r => r.method === "session/new").length, 1);
  await until(async () => !alive(started[0].pid));
  assert.equal(h.messages.some(m => m.type === "error"), false);
});

test("turning PC access off lets a running Codex answer finish without commands, and new chats start locked", { timeout: 20_000 }, async t => {
  const h = await harness(t);
  h.send(pcSwitch(true)); const running = await h.session();
  h.send({ type: "prompt", sessionId: running, text: "late-permission-non-browser" });
  assert.equal((await h.next("text_delta")).text, "working");
  h.send(pcSwitch(false));
  await h.session();
  assert.equal(JSON.parse((await h.next("text_delta")).text).optionId, "deny");
  assert.equal((await h.next("turn_done")).stopReason, "end_turn");
  const [old, fresh] = await launches(h);
  assert.deepEqual([old, fresh].map(locked), [false, true]);
  assert.equal((await h.records()).filter(r => r.method === "session/new").at(-1).pid, fresh.pid);
  await until(async () => !alive(old.pid));
  assert.ok(alive(fresh.pid));
  assert.equal(h.messages.some(m => m.type === "error" || m.type === "permission_request"), false);
});

test("a settings message that leaves PC access as it is does not relaunch Codex", { timeout: 20_000 }, async t => {
  const h = await harness(t);
  h.send(pcSwitch(false)); const sessionId = await h.session();
  h.send(pcSwitch(false));
  h.send({ type: "prompt", sessionId, text: "hi" }); await h.next("turn_done");
  assert.equal((await launches(h)).length, 1);
});

test("a Codex chat restarted after PC access is turned off does not get its old sandbox mode back", { timeout: 20_000 }, async t => {
  const h = await harness(t, "codex-mode");
  h.send(pcSwitch(true)); const sessionId = await h.session();
  assert.equal((await h.next("session_config")).options.find(o => o.id === "mode")?.currentValue, "agent");
  h.send({ type: "set_config", sessionId, optionId: "effort", value: "high" }); await h.next("session_config");
  h.send(pcSwitch(false));
  h.send({ type: "prompt", sessionId, text: "hi" }); await h.next("turn_done"); // nothing sent yet, so it restarts
  const options = (await h.next("session_config")).options;
  assert.equal(options.find(o => o.id === "effort")?.currentValue, "high");
  assert.deepEqual((await h.records()).filter(r => r.params?.configId === "mode"), []);
});

test("a locked Codex offers no sandbox mode, so a saved one cannot lift the lockdown", { timeout: 20_000 }, async t => {
  const h = await harness(t, "codex-mode");
  h.send(pcSwitch(false)); const sessionId = await h.session();
  assert.deepEqual((await h.next("session_config")).options.map(o => o.id), ["model", "effort"]);
  h.send({ type: "set_config", sessionId, optionId: "mode", value: "agent" });
  assert.match((await h.next("error")).message, /Setting not found/);
  assert.deepEqual((await h.records()).filter(r => r.method === "session/set_config_option"), []);
});

test("settings autoAllowReadTools auto-allows read tools without forwarding to panel", { timeout: 20_000 }, async t => {
  const h = await harness(t);
  h.send({ type: "settings", pcAccess: false, autoAllowReadTools: true });
  const sessionId = await h.session();

  h.send({ type: "prompt", sessionId, text: "permission-read-tool:doc_search" });
  assert.deepEqual(JSON.parse((await h.next("text_delta")).text), { outcome: "selected", optionId: "once" });
  assert.equal(h.messages.some(m => m.type === "permission_request"), false);
  await h.next("turn_done");

  h.send({ type: "prompt", sessionId, text: "permission-mutating-tool:navigate" });
  const req = await h.next("permission_request");
  assert.equal(req.sessionId, sessionId);
  h.send({ type: "permission_response", requestId: req.requestId, allow: true });
  assert.deepEqual(JSON.parse((await h.next("text_delta")).text), { outcome: "selected", optionId: "allow" });
  await h.next("turn_done");
});

test("helper defaults to autoAllowReadTools=true before settings message arrives", { timeout: 20_000 }, async t => {
  const h = await harness(t);
  // Start session WITHOUT sending any settings message
  const sessionId = await h.session();

  h.send({ type: "prompt", sessionId, text: "permission-read-tool:doc_read" });
  assert.deepEqual(JSON.parse((await h.next("text_delta")).text), { outcome: "selected", optionId: "once" });
  assert.equal(h.messages.some(m => m.type === "permission_request"), false);
  await h.next("turn_done");
});

for (const provider of ["claude", "codex", "gemini"] as const) test(`${provider} nonresumable sessions stay warm while the panel is connected`, { timeout: 20_000 }, async t => {
  const h = await harness(t, "no-resume", false, 0.15);
  const sessionId = await h.session(provider);
  const original = (await h.records()).find(r => r.method === "launch").pid;
  await delay(400);
  assert.ok(alive(original));
  h.send({ type: "prompt", sessionId, text: "still warm" });
  assert.equal((await h.next("text_delta")).text, "echo:still warm"); await h.next("turn_done");
});

test("resumable Gemini releases its process after idle", { timeout: 20_000 }, async t => {
  const h = await harness(t, "normal", false, 0.15);
  const sessionId = await h.session("gemini");
  const original = (await h.records()).find(r => r.method === "launch").pid;
  await until(async () => !alive(original));
  h.send({ type: "prompt", sessionId, text: "restored Gemini" });
  assert.equal((await h.next("text_delta")).text, "echo:restored Gemini"); await h.next("turn_done");
});

for (const suspended of [false, true]) test(`reopening a ${suspended ? "suspended" : "warm"} chat reuses its local session and directory`, { timeout: 20_000 }, async t => {
  const h = await harness(t, "normal", false, suspended ? 0.15 : 0);
  h.send({ type: "new_session", provider: "codex" });
  const started = await h.next("session_started"); await h.next("session_config");
  assert.deepEqual(await h.next("operation_done"), { type: "operation_done", provider: "codex", operation: "new_session" });
  const original = (await h.records()).find(r => r.method === "launch").pid;
  if (suspended) await until(async () => !alive(original));
  h.send({ type: "resume_session", provider: "codex", remoteSessionId: started.remoteSessionId });
  assert.deepEqual(await h.next("session_started"), started); await h.next("session_config");
  assert.deepEqual(await h.next("operation_done"), { type: "operation_done", provider: "codex", operation: "resume_session" });
  const records = await h.records();
  const resumed = records.filter(r => r.method === "session/resume");
  assert.equal(resumed.length, suspended ? 1 : 0);
  if (suspended) assert.equal(resumed[0].params.cwd, records.find(r => r.method === "session/new").params.cwd);
  h.send({ type: "prompt", sessionId: started.sessionId, text: "same chat" });
  assert.equal((await h.next("text_delta")).text, "echo:same chat"); await h.next("turn_done");
});

test("process-tree cleanup kills adapter child and descendants on helper exit", { skip: process.platform !== "win32", timeout: 20_000 }, async t => {
  const h = await harness(t, "process-tree", true);
  await h.session();
  const pids = (await h.records()).filter(r => r.method === "launch" || r.method === "descendant").map(r => r.pid);
  t.after(() => { for (const pid of pids) if (alive(pid)) process.kill(pid); });
  assert.equal(pids.length, 2);
  for (const pid of pids) assert.ok(alive(pid));
  h.end();
  await h.exited;
  await until(async () => pids.every(pid => !alive(pid)));
});


test("the panel guide goes to an adapter that takes a system prompt on session/new, never into the turn", { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session("claude"); await h.next("session_config");
  h.send({ type: "prompt", sessionId, text: "inspect-content" });
  assert.deepEqual(JSON.parse((await h.next("text_delta")).text), [{ type: "text", text: "inspect-content" }]); await h.next("turn_done");
  const created = (await h.records()).find(r => r.method === "session/new");
  assert.deepEqual(created.params.systemPrompt, { mode: "append", content: [{ type: "text", text: GUIDE }] });
});

test("without a system prompt the guide leads the first turn only; Codex has it in its config instead", { timeout: 20_000 }, async t => {
  const h = await harness(t, "no-resume");
  for (const provider of ["gemini", "codex"] as const) {
    const sessionId = await h.session(provider); await h.next("session_config");
    for (const turn of [1, 2]) {
      h.send({ type: "prompt", sessionId, text: "inspect-content" });
      const blocks = JSON.parse((await h.next("text_delta")).text); await h.next("turn_done");
      const expected = provider === "gemini" && turn === 1 ? [{ type: "text", text: `<panel-guide>\n${GUIDE}\n</panel-guide>` }] : [];
      assert.deepEqual(blocks, [...expected, { type: "text", text: "inspect-content" }], `${provider} turn ${turn}`);
    }
  }
});

test("a second reply message in one turn starts a new paragraph instead of running on", { timeout: 20_000 }, async t => {
  const h = await harness(t); const sessionId = await h.session();
  h.send({ type: "prompt", sessionId, text: "two-messages" });
  await h.next("turn_done");
  assert.equal(h.messages.filter(m => m.type === "text_delta").map(m => (m as { text: string }).text).join(""), "Checking the page. Done.\n\nThe answer is 4.");
});

test("assistantPrompt \"off\" (the bench's A/B baseline) sends the guide nowhere; \"replace\" overrides Claude's prompt only without PC access", { timeout: 30_000 }, async t => {
  const off = await harness(t, "guide-off", false, 0, undefined, { assistantPrompt: "off" });
  for (const provider of ["claude", "gemini"] as const) {
    const sessionId = await off.session(provider); await off.next("session_config");
    off.send({ type: "prompt", sessionId, text: "inspect-content" });
    assert.deepEqual(JSON.parse((await off.next("text_delta")).text), [{ type: "text", text: "inspect-content" }], provider); await off.next("turn_done");
  }
  assert.equal((await off.records()).filter(r => r.method === "session/new").some(r => r.params.systemPrompt), false);
  const replace = await harness(t, "guide-replace", false, 0, false, { assistantPrompt: "replace" });
  await replace.session("claude"); await replace.next("session_config"); // the stub asserts mode "override"
  const withAccess = await harness(t, "normal", false, 0, true, { assistantPrompt: "replace" });
  await withAccess.session("claude"); await withAccess.next("session_config"); // with PC access: still "append"
});

test("fallback panel guide is re-sent after cancellation and omitted after confirmed delivery", { timeout: 20_000 }, async t => {
  const h = await harness(t, "no-resume");
  const sessionId = await h.session("gemini"); await h.next("session_config");
  h.send({ type: "prompt", sessionId, text: "inspect-cancel: first" });
  const first = JSON.parse((await h.next("text_delta")).text);
  h.send({ type: "cancel", sessionId });
  assert.equal((await h.next("turn_done")).stopReason, "cancelled");
  assert.equal(first[0].text, `<panel-guide>\n${GUIDE}\n</panel-guide>`);

  h.send({ type: "prompt", sessionId, text: "inspect-content: retry" });
  const retry = JSON.parse((await h.next("text_delta")).text);
  assert.equal((await h.next("turn_done")).stopReason, "end_turn");
  assert.equal(retry[0].text, `<panel-guide>\n${GUIDE}\n</panel-guide>`);

  h.send({ type: "prompt", sessionId, text: "inspect-content: next" });
  const next = JSON.parse((await h.next("text_delta")).text);
  assert.equal((await h.next("turn_done")).stopReason, "end_turn");
  assert.deepEqual(next, [{ type: "text", text: "inspect-content: next" }]);
});

for (const mode of ["resume-missing", "resume-corrupt"] as const) {
  test(`${mode}: a reopened chat fails to reopen, so the panel sends its saved messages to a new session`, { timeout: 20_000 }, async t => {
    const h = await harness(t, mode);
    for (const attempt of [1, 2]) { // the agent must not remember the empty session it made for the first attempt
      h.send({ type: "resume_session", provider: "openrouter", remoteSessionId: `lost-${mode}` });
      assert.match((await h.next("error")).message, /^could not reopen this chat/, `attempt ${attempt}`); // the wording panel.js matches
    }
    assert.equal(h.received.includes("session_started"), false);
    assert.equal((await h.records()).filter(r => r.method === "session/close").length, 2);
    await h.session("openrouter"); // the provider still works
  });

  test(`${mode} after an idle stop keeps an open chat usable, signals gap, invalidates context and sends one-time handoff`, { timeout: 20_000 }, async t => {
    const h = await harness(t, mode, false, 0.15);
    h.send({ type: "new_session", provider: "openrouter" });
    const started = await h.next("session_started");
    await h.next("session_config");
    h.send({ type: "prompt", sessionId: started.sessionId, text: "inspect-content", instructions: "Style A" });
    await h.next("text_delta"); await h.next("turn_done");
    const { pid } = (await launches(h))[0];
    await until(async () => !alive(pid));

    h.send({ type: "prompt", sessionId: started.sessionId, text: "inspect-cancel: first", instructions: "Style A" });
    const warning = await h.next("error");
    assert.equal(warning.sessionId, started.sessionId);
    assert.match(warning.message, mode === "resume-corrupt" ? /could not be read/i : /could not be found/i);
    const cancelled = JSON.parse((await h.next("text_delta")).text);
    h.send({ type: "cancel", sessionId: started.sessionId });
    assert.equal((await h.next("turn_done")).stopReason, "cancelled");
    assert.match(cancelled[0].text, mode === "resume-corrupt" ? /history was unreadable/i : /history was missing/i);
    assert.match(cancelled[0].text, /<answer-style>[\s\S]*Style A/);

    h.send({ type: "prompt", sessionId: started.sessionId, text: "inspect-content: retry", instructions: "Style A" });
    const retried = JSON.parse((await h.next("text_delta")).text);
    assert.equal((await h.next("turn_done")).stopReason, "end_turn");
    assert.match(retried[0].text, mode === "resume-corrupt" ? /history was unreadable/i : /history was missing/i);
    assert.match(retried[0].text, /<answer-style>[\s\S]*Style A/);

    h.send({ type: "prompt", sessionId: started.sessionId, text: "inspect-content: follow-up", instructions: "Style A" });
    const followUp = JSON.parse((await h.next("text_delta")).text);
    assert.equal((await h.next("turn_done")).stopReason, "end_turn");
    assert.doesNotMatch(followUp[0].text, /Earlier messages from this chat could not be restored/);
    assert.doesNotMatch(followUp[0].text, /<answer-style>/);
  });
}

test("a new API key restarts that provider's adapter and keeps its open chat", { timeout: 20_000 }, async t => {
  const h = await harness(t);
  const key = (openrouterKey: string) => ({ type: "settings", pcAccess: false, autoAllowReadTools: true, openrouterKey });
  h.send(key("old")); const sessionId = await h.session("openrouter");
  h.send(key("old"));
  h.send({ type: "prompt", sessionId, text: "one" }); await h.next("turn_done");
  assert.equal((await launches(h)).length, 1);
  h.send(key("new"));
  h.send({ type: "prompt", sessionId, text: "two" }); await h.next("turn_done");
  const pids = (await launches(h)).map(l => l.pid);
  assert.equal(pids.length, 2);
  assert.deepEqual((await h.records()).filter(r => r.method === "session/prompt").map(r => r.pid), pids);
  assert.equal(h.messages.some(m => m.type === "error"), false);
});
