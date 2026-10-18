import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = (await readFile(new URL("../background.js", import.meta.url), "utf8"))
  .replace(/^import .*$/m, "")
  .replace(/\bexport /g, "");
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
function event() {
  const listeners = [];
  return { addListener: fn => listeners.push(fn), emit: (...args) => listeners.forEach(fn => fn(...args)) };
}
function port(name) {
  const result = { name, messages: [], disconnected: false, onMessage: event(), onDisconnect: event() };
  result.postMessage = msg => result.messages.push(msg);
  result.disconnect = () => { result.disconnected = true; result.onDisconnect.emit(); };
  return result;
}
function harness({ settings = {}, getSettings } = {}) {
  const timers = new Map(), natives = [], onConnect = event(), onChanged = event();
  let timerId = 0;
  const chrome = {
    sidePanel: { setPanelBehavior: () => Promise.resolve() },
    storage: { sync: { get: getSettings || (async defaults => ({ ...defaults, ...settings })) }, onChanged },
    runtime: { id: "test", onInstalled: event(), onConnect, connectNative: () => { const p = port("native"); natives.push(p); return p; } },
    contextMenus: { create() {}, onClicked: event() },
  };
  vm.runInNewContext(source, {
    chrome, console,
    executeTool: async () => ({ text: "result" }),
    setTimeout: (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; },
    clearTimeout: id => timers.delete(id),
  });
  const connect = () => { const p = port("panel"); onConnect.emit(p); return p; };
  const expire = () => { const pending = [...timers.values()]; timers.clear(); for (const t of pending) t.fn(); };
  return { connect, natives, timers, expire, settings, onChanged };
}

test("startup sends one hello, applies saved settings before session requests", async () => {
  let resolve;
  const h = harness({ getSettings: () => new Promise(r => { resolve = r; }) });
  const panel = h.connect();
  panel.onMessage.emit({ type: "list_providers" });
  panel.onMessage.emit({ type: "new_session", provider: "claude" });
  await flush();
  assert.deepEqual(h.natives[0].messages.map(m => m.type), ["hello"]);
  resolve({ pcAccess: true, autoAllowReadTools: false, keepReady: "1m" });
  await flush();
  assert.deepEqual(h.natives[0].messages.map(m => m.type), ["hello", "settings", "list_providers", "new_session"]);
  assert.equal(h.natives[0].messages[1].pcAccess, true);
  assert.equal(h.natives[0].messages[1].autoAllowReadTools, false);
});

test("closing the last panel releases helper after 60s and quick reopen cancels release", async () => {
  const h = harness();
  const first = h.connect(); await flush();
  first.disconnect(); await flush();
  assert.equal([...h.timers.values()][0].ms, 60_000);
  const second = h.connect(); await flush();
  assert.equal(h.timers.size, 0);
  h.expire();
  assert.equal(h.natives[0].disconnected, false);
  second.disconnect(); await flush(); h.expire();
  assert.equal(h.natives[0].disconnected, true);
  assert.equal(second.messages.filter(m => m.type === "error").length, 0);
});

test("closing during an answer preserves work and permissions until turn_done", async () => {
  const h = harness(); const panel = h.connect(); await flush();
  panel.onMessage.emit({ type: "prompt", sessionId: "chat", text: "hello" }); await flush();
  panel.disconnect(); await flush();
  h.natives[0].onMessage.emit({ type: "permission_request", sessionId: "chat", requestId: "r" }); await flush();
  assert.equal(h.timers.size, 0); h.expire();
  assert.equal(h.natives[0].disconnected, false);
  h.natives[0].onMessage.emit({ type: "turn_done", sessionId: "chat" }); await flush();
  assert.equal(h.timers.size, 1); h.expire();
  assert.equal(h.natives[0].disconnected, true);
});

test("startup and sign-in stay alive after panel close", async () => {
  for (const type of ["new_session", "resume_session", "sign_in"]) {
    const h = harness(); const panel = h.connect(); await flush();
    panel.onMessage.emit({ type, provider: "gemini", remoteSessionId: "remote" }); await flush();
    panel.disconnect(); await flush();
    h.natives[0].onMessage.emit({ type: "sign_in_required", provider: "gemini", url: "https://example.com/login" }); await flush();
    assert.equal(h.timers.size, 0, type);
    h.natives[0].onMessage.emit(type === "sign_in"
      ? { type: "providers", providers: [{ id: "gemini", signIn: "unknown" }] }
      : { type: "session_started", provider: "gemini", sessionId: "chat" });
    await flush(); assert.equal(h.timers.size, 0, type);
    h.natives[0].onMessage.emit({ type: "operation_done", provider: "gemini", operation: type });
    await flush(); assert.equal(h.timers.size, 1, type);
  }
});

test("Claude unknown sign-in completion permits idle shutdown without interrupting active turns", async () => {
  const h = harness(); const panel = h.connect(); await flush();
  panel.onMessage.emit({ type: "sign_in", provider: "claude" });
  panel.onMessage.emit({ type: "prompt", sessionId: "chat", text: "work" }); await flush();
  panel.disconnect(); await flush();
  h.natives[0].onMessage.emit({ type: "providers", providers: [{ id: "claude", signIn: "unknown" }] });
  h.natives[0].onMessage.emit({ type: "operation_done", provider: "claude", operation: "sign_in" }); await flush();
  assert.equal(h.timers.size, 0);
  h.natives[0].onMessage.emit({ type: "turn_done", sessionId: "chat" }); await flush();
  assert.equal(h.timers.size, 1); h.expire();
  assert.equal(h.natives[0].disconnected, true);
  assert.equal(panel.messages.some(m => m.type === "operation_done"), false);
});

test("concurrent startup requests are counted independently, including errors", async () => {
  const h = harness(); const panel = h.connect(); await flush();
  for (let i = 0; i < 2; i++) panel.onMessage.emit({ type: "new_session", provider: "claude" });
  panel.onMessage.emit({ type: "sign_in", provider: "gemini" }); await flush();
  panel.disconnect(); await flush();
  h.natives[0].onMessage.emit({ type: "error", message: "One startup failed" });
  h.natives[0].onMessage.emit({ type: "operation_done", provider: "claude", operation: "new_session" }); await flush();
  assert.equal(h.timers.size, 0);
  h.natives[0].onMessage.emit({ type: "operation_done", provider: "gemini", operation: "sign_in" }); await flush();
  assert.equal(h.timers.size, 0);
  h.natives[0].onMessage.emit({ type: "operation_done", provider: "claude", operation: "new_session" }); await flush();
  assert.equal(h.timers.size, 1);
});

test("idle preferences and changes retain 15m/always choices", async () => {
  const h = harness({ settings: { keepReady: "15m" } });
  const panel = h.connect(); await flush(); panel.disconnect(); await flush();
  assert.equal([...h.timers.values()][0].ms, 900_000);
  h.settings.keepReady = "always";
  h.onChanged.emit({ keepReady: { newValue: "always" } }, "sync"); await flush();
  assert.equal(h.timers.size, 0);
  h.settings.keepReady = "1m";
  h.onChanged.emit({ keepReady: { newValue: "1m" } }, "sync"); await flush();
  assert.equal([...h.timers.values()][0].ms, 60_000);
});

test("one remaining panel keeps helper ready and receives the existing handshake", async () => {
  const h = harness(); const first = h.connect(); await flush();
  h.natives[0].onMessage.emit({ type: "hello_ack", version: 1 }); await flush();
  const second = h.connect(); await flush();
  assert.equal(h.natives.length, 1);
  assert.equal(second.messages.filter(m => m.type === "hello_ack").length, 1);
  first.disconnect(); await flush();
  assert.equal(h.timers.size, 0);
  second.disconnect(); await flush();
  assert.equal(h.timers.size, 1);
});

test("idle setting read finishing after reopen cannot arm a stale shutdown", async () => {
  let resolve, delayRead = false;
  const h = harness({ getSettings: async defaults => delayRead ? new Promise(r => { resolve = r; }) : defaults });
  const panel = h.connect(); await flush();
  delayRead = true;
  panel.disconnect(); await flush();
  h.connect(); await flush();
  resolve({ pcAccess: false, autoAllowReadTools: true, keepReady: "1m" }); await flush();
  assert.equal(h.timers.size, 0);
  assert.equal(h.natives[0].disconnected, false);
});

test("stale native disconnect and tool responses cannot affect a new helper", async () => {
  const h = harness(); const panel = h.connect(); await flush();
  const old = h.natives[0]; old.disconnect(); await flush();
  panel.onMessage.emit({ type: "list_providers" }); await flush();
  assert.equal(h.natives.length, 2);
  old.onDisconnect.emit();
  panel.onMessage.emit({ type: "list_providers" }); await flush();
  assert.equal(h.natives.length, 2);
  old.onMessage.emit({ type: "tool_call", callId: "stale", tool: "list_tabs", args: {} }); await flush();
  assert.equal(h.natives[1].messages.some(m => m.callId === "stale"), false);
});

test("provider and session prewarm plus close_session protect helper until exact completion", async () => {
  const h = harness(); const panel = h.connect(); await flush();
  panel.onMessage.emit({ type: "prewarm", provider: "claude" });
  panel.onMessage.emit({ type: "prewarm", sessionId: "chat" });
  panel.onMessage.emit({ type: "close_session", sessionId: "chat" }); await flush();
  panel.disconnect(); await flush();
  for (const msg of [
    { type: "operation_done", operation: "prewarm", provider: "claude" },
    { type: "operation_done", operation: "prewarm", provider: "claude", sessionId: "chat" },
  ]) {
    h.natives[0].onMessage.emit(msg); await flush();
    assert.equal(h.timers.size, 0);
  }
  h.natives[0].onMessage.emit({ type: "operation_done", operation: "close_session", sessionId: "chat" }); await flush();
  assert.equal(h.timers.size, 1);
});

test("oversized native tool results return a small error without disconnecting helper", async () => {
  const h = harness(); h.connect(); await flush();
  const native = h.natives[0];
  const postMessage = native.postMessage;
  native.postMessage = msg => {
    if (msg.type === "tool_result" && msg.ok) throw new Error("Message length exceeded maximum allowed length");
    postMessage(msg);
  };
  native.onMessage.emit({ type: "tool_call", callId: "big", tool: "fetch_document", args: {} }); await flush();
  assert.equal(native.disconnected, false);
  const reply = native.messages.find(m => m.type === "tool_result");
  assert.equal(reply.ok, false);
  assert.match(reply.error, /too large/);
});
