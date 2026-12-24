import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { scheduleStore } from "../schedules.js";
import { runSchedule, RUN_LIMIT_MS } from "../schedule-runner.js";
import { chatIds } from "../chat-store.js";

const source = (await readFile(new URL("../background.js", import.meta.url), "utf8"))
  .replace(/^import .*$/gm, "")
  .replace(/\bexport /g, "");
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
function event() {
  const listeners = [];
  return {
    addListener: fn => listeners.push(fn),
    removeListener: fn => { const index = listeners.indexOf(fn); if (index >= 0) listeners.splice(index, 1); },
    emit: (...args) => listeners.slice().forEach(fn => fn(...args)),
  };
}
function port(name) {
  const result = { name, messages: [], disconnected: false, onMessage: event(), onDisconnect: event() };
  result.postMessage = msg => result.messages.push(msg);
  result.disconnect = () => { result.disconnected = true; result.onDisconnect.emit(); };
  return result;
}
function harness({ settings = {}, getSettings, executeTool = async () => ({ text: "result" }), data = {} } = {}) {
  const timers = new Map(), natives = [], onConnect = event(), onChanged = event();
  let timerId = 0;
  const alarms = new Map(), badges = [];
  const local = {
    get: async () => structuredClone(data),
    set: async values => { Object.assign(data, structuredClone(values)); },
  };
  const chrome = {
    action: { setBadgeText: async ({ text }) => badges.push(text) },
    alarms: { onAlarm: event(), create: async (name, info) => alarms.set(name, info), clear: async name => alarms.delete(name) },
    sidePanel: { setPanelBehavior: () => Promise.resolve() },
    storage: { local, sync: { get: getSettings || (async defaults => ({ ...defaults, ...settings })) }, onChanged },
    runtime: { id: "test", getURL: () => "chrome-extension://test/", onStartup: event(), onInstalled: event(), onConnect, onMessage: event(), connectNative: () => { const p = port("native"); natives.push(p); return p; } },
    contextMenus: { create() {}, onClicked: event() },
  };
  vm.runInNewContext(source, {
    chrome, console,
    executeTool, getPageText: executeTool, runSchedule, RUN_LIMIT_MS, chatIds,
    scheduleStore: storage => scheduleStore(storage, { request: (_, fn) => fn() }),
    setTimeout: (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; },
    clearTimeout: id => timers.delete(id),
  });
  const connect = () => { const p = port("panel"); onConnect.emit(p); return p; };
  const expire = () => { const pending = [...timers.values()]; timers.clear(); for (const t of pending) t.fn(); };
  const requests = (type) => natives.at(-1).messages.filter(m => m.type === type);
  const complete = async (request) => {
    natives.at(-1).onMessage.emit({ type: "operation_done", operation: request.type, requestId: request.requestId });
    await flush();
  };
  const start = async (panel, sessionId = "chat", provider = "claude", remoteSessionId = `remote-${sessionId}`) => {
    panel.onMessage.emit({ type: "new_session", provider }); await flush();
    const request = requests("new_session").at(-1);
    natives.at(-1).onMessage.emit({ type: "session_started", requestId: request.requestId, provider, sessionId, remoteSessionId });
    await complete(request);
    return request;
  };
  return { connect, natives, timers, expire, settings, onChanged, requests, complete, start, chrome, alarms, badges };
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

test("closing during an answer closes the owned session before helper idle shutdown", async () => {
  const h = harness(); const panel = h.connect(); await flush();
  await h.start(panel);
  panel.onMessage.emit({ type: "prompt", sessionId: "chat", text: "hello" }); await flush();
  panel.disconnect(); await flush();
  h.natives[0].onMessage.emit({ type: "permission_request", sessionId: "chat", requestId: "r" }); await flush();
  assert.equal(h.timers.size, 0); h.expire();
  assert.equal(h.natives[0].disconnected, false);
  h.natives[0].onMessage.emit({ type: "turn_done", sessionId: "chat" }); await flush();
  assert.equal(h.timers.size, 0, "session close is still pending after the turn finishes");
  await h.complete(h.requests("close_session").at(-1));
  assert.equal(h.timers.size, 1); h.expire();
  assert.equal(h.natives[0].disconnected, true);
});

test("startup and sign-in stay alive after panel close", async () => {
  for (const type of ["new_session", "resume_session", "sign_in"]) {
    const h = harness(); const panel = h.connect(); await flush();
    panel.onMessage.emit({ type, provider: "gemini", remoteSessionId: "remote" }); await flush();
    const request = h.requests(type).at(-1);
    panel.disconnect(); await flush();
    h.natives[0].onMessage.emit({ type: "sign_in_required", requestId: request.requestId, provider: "gemini", url: "https://example.com/login" }); await flush();
    assert.equal(h.timers.size, 0, type);
    h.natives[0].onMessage.emit(type === "sign_in"
      ? { type: "providers", providers: [{ id: "gemini", signIn: "unknown" }] }
      : { type: "session_started", requestId: request.requestId, provider: "gemini", sessionId: "chat" });
    await flush(); assert.equal(h.timers.size, 0, type);
    await h.complete(request);
    if (type !== "sign_in") await h.complete(h.requests("close_session").at(-1));
    await flush(); assert.equal(h.timers.size, 1, type);
  }
});

test("Claude unknown sign-in completion permits idle shutdown without interrupting active turns", async () => {
  const h = harness(); const panel = h.connect(); await flush();
  await h.start(panel);
  panel.onMessage.emit({ type: "sign_in", provider: "claude" });
  panel.onMessage.emit({ type: "prompt", sessionId: "chat", text: "work" }); await flush();
  panel.disconnect(); await flush();
  h.natives[0].onMessage.emit({ type: "providers", providers: [{ id: "claude", signIn: "unknown" }] });
  await h.complete(h.requests("sign_in").at(-1));
  assert.equal(h.timers.size, 0);
  h.natives[0].onMessage.emit({ type: "turn_done", sessionId: "chat" }); await flush();
  await h.complete(h.requests("close_session").at(-1));
  assert.equal(h.timers.size, 1); h.expire();
  assert.equal(h.natives[0].disconnected, true);
  assert.equal(panel.messages.some(m => m.type === "operation_done"), false);
});

test("concurrent startup requests are counted independently, including errors", async () => {
  const h = harness(); const panel = h.connect(); await flush();
  for (let i = 0; i < 2; i++) { panel.onMessage.emit({ type: "new_session", provider: "claude" }); await flush(); }
  panel.onMessage.emit({ type: "sign_in", provider: "gemini" }); await flush();
  panel.disconnect(); await flush();
  const [first, second] = h.requests("new_session");
  h.natives[0].onMessage.emit({ type: "error", requestId: first.requestId, message: "One startup failed" });
  await h.complete(first);
  assert.equal(h.timers.size, 0);
  await h.complete(h.requests("sign_in").at(-1));
  assert.equal(h.timers.size, 0);
  await h.complete(first); // duplicate completion cannot consume the second request
  assert.equal(h.timers.size, 0);
  await h.complete(second);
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

test("the keep ready choice goes to the helper at startup and on change", async () => {
  const h = harness({ settings: { keepReady: "15m" } });
  h.connect(); await flush();
  assert.deepEqual(h.requests("settings").map(m => m.keepReady), ["15m"]);
  h.settings.keepReady = "always";
  h.onChanged.emit({ keepReady: { newValue: "always" } }, "sync"); await flush();
  assert.equal(h.requests("settings").at(-1).keepReady, "always");
  h.settings.keepReady = "bogus"; // the helper would refuse the whole message
  h.onChanged.emit({ keepReady: { newValue: "bogus" } }, "sync"); await flush();
  assert.equal(h.requests("settings").at(-1).keepReady, "1m");
});

test("a replaced agent session reaches the panel that owns the chat", async () => {
  const h = harness(); const panel = h.connect(); await flush();
  await h.start(panel);
  h.natives[0].onMessage.emit({ type: "session_started", sessionId: "chat", provider: "claude", remoteSessionId: "replaced" }); await flush();
  assert.equal(panel.messages.filter(m => m.type === "session_started").at(-1).remoteSessionId, "replaced");
  assert.equal(panel.messages.filter(m => m.type === "session_started").at(-1).replaced, true);
  assert.equal(h.requests("close_session").length, 0);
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
  await h.start(panel);
  panel.onMessage.emit({ type: "prewarm", provider: "claude" });
  panel.onMessage.emit({ type: "prewarm", sessionId: "chat" });
  panel.onMessage.emit({ type: "close_session", sessionId: "chat" }); await flush();
  panel.disconnect(); await flush();
  for (const request of h.requests("prewarm")) {
    await h.complete(request);
    assert.equal(h.timers.size, 0);
  }
  await h.complete(h.requests("close_session").at(-1));
  assert.equal(h.timers.size, 1);
});

test("oversized native tool results return a small error without disconnecting helper", async () => {
  const h = harness(); const panel = h.connect(); await flush(); await h.start(panel);
  const native = h.natives[0];
  const postMessage = native.postMessage;
  native.postMessage = msg => {
    if (msg.type === "tool_result" && msg.ok) throw new Error("Message length exceeded maximum allowed length");
    postMessage(msg);
  };
  native.onMessage.emit({ type: "tool_call", sessionId: "chat", callId: "big", tool: "fetch_document", args: {} }); await flush();
  assert.equal(native.disconnected, false);
  const reply = native.messages.find(m => m.type === "tool_result");
  assert.equal(reply.ok, false);
  assert.match(reply.error, /too large/);
});

test("tool_event marks an action done only when the page confirmed it", async () => {
  const cases = [
    ["click", { effect: { verified: false, navigating: true } }, true],
    ["click", { effect: { verified: false, uncertain: true } }, true],
    ["click", { effect: { verified: false } }, true],
    ["click", { effect: { verified: true } }, false],
    ["navigate", { tabId: 1, status: "loading" }, true],
    ["navigate", { tabId: 1, status: "complete" }, false],
    ["get_page_text", { text: "x" }, false],
  ];
  for (const [tool, result, uncertain] of cases) {
    const h = harness({ executeTool: async () => result }); const panel = h.connect(); await flush();
    await h.start(panel);
    h.natives[0].onMessage.emit({ type: "tool_call", sessionId: "chat", callId: "c", tool, args: {} }); await flush();
    assert.equal(panel.messages.find(m => m.type === "tool_event" && m.phase === "ok").uncertain, uncertain, `${tool} ${JSON.stringify(result)}`);
  }
});

test("reverse-order overlapping starts and session traffic go only to the requesting panel", async () => {
  const h = harness(); const first = h.connect(); const second = h.connect(); await flush();
  first.onMessage.emit({ type: "new_session", provider: "claude" });
  second.onMessage.emit({ type: "new_session", provider: "claude" }); await flush();
  const [a, b] = h.requests("new_session");
  assert.notEqual(a.requestId, b.requestId);
  const native = h.natives[0];
  for (const [request, sessionId] of [[b, "second"], [a, "first"]]) {
    native.onMessage.emit({ type: "session_started", requestId: request.requestId, provider: "claude", sessionId, remoteSessionId: `remote-${sessionId}` });
    await h.complete(request);
  }
  for (const sessionId of ["first", "second"]) for (const type of ["session_config", "text_delta", "thought_delta", "tool_status", "permission_request", "document_ready", "error", "turn_done"]) {
    native.onMessage.emit({ type, sessionId, requestId: type === "permission_request" ? `permission-${sessionId}` : undefined });
  }
  await flush();
  assert.ok(first.messages.some(m => m.type === "session_started" && m.sessionId === "first"));
  assert.ok(second.messages.some(m => m.type === "session_started" && m.sessionId === "second"));
  assert.equal(first.messages.some(m => m.sessionId === "second"), false);
  assert.equal(second.messages.some(m => m.sessionId === "first"), false);
  first.onMessage.emit({ type: "prompt", sessionId: "first", text: "private first" });
  second.onMessage.emit({ type: "prompt", sessionId: "second", text: "private second" }); await flush();
  assert.deepEqual(h.requests("prompt").map(m => m.sessionId), ["first", "second"]);
});

test("an abandoned start is closed and cannot be adopted by a reopened panel", async () => {
  const h = harness(); const first = h.connect(); await flush();
  first.onMessage.emit({ type: "new_session", provider: "claude" }); await flush();
  const abandoned = h.requests("new_session")[0]; first.disconnect();
  const reopened = h.connect(); await h.start(reopened, "replacement");
  const native = h.natives[0];
  native.onMessage.emit({ type: "session_started", requestId: abandoned.requestId, provider: "claude", sessionId: "abandoned", remoteSessionId: "old-remote" });
  native.onMessage.emit({ type: "session_config", sessionId: "abandoned", options: [] });
  await h.complete(abandoned);
  assert.equal(reopened.messages.some(m => m.sessionId === "abandoned"), false);
  assert.equal(h.requests("close_session").filter(m => m.sessionId === "abandoned").length, 1);
  // Duplicate success must neither reassign the session nor issue a second close.
  native.onMessage.emit({ type: "session_started", requestId: abandoned.requestId, provider: "claude", sessionId: "abandoned" }); await flush();
  assert.equal(h.requests("close_session").filter(m => m.sessionId === "abandoned").length, 1);
  reopened.onMessage.emit({ type: "prompt", sessionId: "replacement", text: "still mine" }); await flush();
  assert.equal(h.requests("prompt").at(-1).sessionId, "replacement");
  assert.equal(h.natives.length, 1);
});

test("same-panel replacement rejects stale startup, errors and account gates", async () => {
  const h = harness(); const panel = h.connect(); await flush();
  panel.onMessage.emit({ type: "new_session", provider: "claude" }); await flush();
  const stale = h.requests("new_session")[0];
  await h.start(panel, "selected");
  for (const message of [
    { type: "error", message: "STALE" },
    { type: "sign_in_required", provider: "claude", url: "https://example.test/stale" },
    { type: "session_started", provider: "claude", sessionId: "stale", remoteSessionId: "remote-stale" },
  ]) h.natives[0].onMessage.emit({ ...message, requestId: stale.requestId });
  await flush();
  assert.equal(panel.messages.some(m => m.message === "STALE" || m.type === "sign_in_required" || m.sessionId === "stale"), false);
  assert.equal(h.requests("close_session").at(-1).sessionId, "stale");
});

test("disconnect before initialization prevents stale acquisitions from being posted", async () => {
  let resolve;
  const h = harness({ getSettings: () => new Promise(r => { resolve = r; }) });
  const first = h.connect();
  first.onMessage.emit({ type: "new_session", provider: "claude" }); first.disconnect();
  const reopened = h.connect(); reopened.onMessage.emit({ type: "new_session", provider: "claude" });
  resolve({ keepReady: "1m" }); await flush();
  assert.equal(h.requests("new_session").length, 1);
  const request = h.requests("new_session")[0];
  h.natives[0].onMessage.emit({ type: "session_started", requestId: request.requestId, provider: "claude", sessionId: "fresh", remoteSessionId: "fresh-remote" });
  await h.complete(request);
  assert.equal(reopened.messages.filter(m => m.type === "session_started").length, 1);
});

test("session and permission responses require the owning port", async () => {
  const h = harness(); const first = h.connect(); const second = h.connect(); await flush();
  await h.start(first, "first"); await h.start(second, "second");
  const native = h.natives[0];
  native.onMessage.emit({ type: "permission_request", sessionId: "first", requestId: "permission" }); await flush();
  for (const type of ["prompt", "set_config", "cancel", "prewarm", "close_session"]) second.onMessage.emit({ type, sessionId: "first", text: "forged" });
  second.onMessage.emit({ type: "permission_response", requestId: "permission", allow: true }); await flush();
  assert.equal(h.requests("prompt").length, 0);
  assert.equal(h.requests("close_session").length, 0);
  assert.equal(h.requests("permission_response").length, 0);
  first.onMessage.emit({ type: "permission_response", requestId: "permission", allow: false }); await flush();
  assert.equal(h.requests("permission_response").length, 1);
  assert.equal(h.requests("permission_response")[0].allow, false);
  first.disconnect(); await flush();
  assert.equal(h.requests("close_session").at(-1).sessionId, "first");
  native.onMessage.emit({ type: "tool_call", sessionId: "first", callId: "abandoned", tool: "list_tabs", args: {} }); await flush();
  assert.match(h.requests("tool_result").at(-1).error, /cancelled/);
  second.onMessage.emit({ type: "prompt", sessionId: "second", text: "survives" }); await flush();
  assert.equal(h.requests("prompt").at(-1).sessionId, "second");
});

test("conflicting remote resumes reject a claimant without closing an existing owner", async () => {
  const h = harness(); const first = h.connect(); const second = h.connect(); await flush();
  first.onMessage.emit({ type: "resume_session", provider: "claude", remoteSessionId: "shared-remote" }); await flush();
  second.onMessage.emit({ type: "resume_session", provider: "claude", remoteSessionId: "shared-remote" }); await flush();
  assert.equal(h.requests("resume_session").length, 1);
  const request = h.requests("resume_session")[0];
  h.natives[0].onMessage.emit({ type: "session_started", requestId: request.requestId, provider: "claude", sessionId: "owned", remoteSessionId: "shared-remote" });
  await h.complete(request);
  second.onMessage.emit({ type: "resume_session", provider: "claude", remoteSessionId: "shared-remote" }); await flush();
  assert.equal(h.requests("resume_session").length, 1);
  // Defensive check: a helper returning an already-owned local ID must not transfer or close it.
  second.onMessage.emit({ type: "new_session", provider: "claude" }); await flush();
  const unexpected = h.requests("new_session").at(-1);
  h.natives[0].onMessage.emit({ type: "session_started", requestId: unexpected.requestId, provider: "claude", sessionId: "owned", remoteSessionId: "shared-remote" }); await flush();
  assert.equal(h.requests("close_session").length, 0);
  assert.equal(second.messages.some(m => m.type === "session_started"), false);
  first.onMessage.emit({ type: "prompt", sessionId: "owned", text: "original owner" }); await flush();
  assert.equal(h.requests("prompt").at(-1).text, "original owner");
});

test("native failure clears ownership and pending requests before reconnect", async () => {
  const h = harness(); const panel = h.connect(); await flush(); await h.start(panel, "old");
  panel.onMessage.emit({ type: "new_session", provider: "claude" }); await flush();
  const old = h.natives[0]; const oldRequest = h.requests("new_session").at(-1);
  old.disconnect(); await flush();
  panel.onMessage.emit({ type: "prompt", sessionId: "old", text: "stale" }); await flush();
  assert.equal(old.messages.some(m => m.text === "stale"), false);
  await h.start(panel, "replacement");
  old.onMessage.emit({ type: "session_started", requestId: oldRequest.requestId, provider: "claude", sessionId: "old-reply" }); await flush();
  assert.equal(panel.messages.some(m => m.sessionId === "old-reply"), false);
  panel.disconnect(); await flush();
  await h.complete(h.requests("close_session").at(-1));
  assert.equal(h.timers.size, 1, "no pending request from the dead helper blocks idle shutdown");
});

test("a panel's close_session still reaches the helper when the panel disconnects in the same tick (pagehide)", async () => {
  const h = harness(); const panel = h.connect(); await flush();
  await h.start(panel);
  panel.onMessage.emit({ type: "close_session", sessionId: "chat" });
  panel.disconnect(); await flush();
  assert.deepEqual(h.requests("close_session").map(m => m.sessionId), ["chat"], "closed exactly once, not dropped by both paths");
});

test("external tool_call requires externalMcp enabled, and external_read broadcasts to panels", async () => {
  const h = harness({ settings: { externalMcp: false } });
  const panel = h.connect(); await flush();
  const native = h.natives[0];
  assert.equal(native.messages[1].externalMcp, false);

  native.onMessage.emit({ type: "tool_call", callId: "ext1", tool: "list_tabs", args: {} });
  await flush();
  const denied = h.requests("tool_result").at(-1);
  assert.equal(denied.callId, "ext1");
  assert.equal(denied.ok, false);
  assert.match(denied.error, /External MCP access is disabled/);

  h.settings.externalMcp = true;
  h.onChanged.emit({ externalMcp: { newValue: true } }, "sync");
  await flush();
  assert.equal(h.requests("settings").at(-1).externalMcp, true);

  native.onMessage.emit({ type: "tool_call", callId: "ext2", tool: "list_tabs", args: {} });
  await flush();
  const allowed = h.requests("tool_result").at(-1);
  assert.equal(allowed.callId, "ext2");
  assert.equal(allowed.ok, true);

  native.onMessage.emit({ type: "external_read", tool: "get_page_text", phase: "start" });
  await flush();
  assert.deepEqual(panel.messages.at(-1), { type: "external_read", tool: "get_page_text", phase: "start" });
});

test("external tool_call is refused once no panel is connected, though the helper is kept ready", async () => {
  const ran = [];
  const h = harness({ settings: { externalMcp: true, keepReady: "always" }, executeTool: async tool => { ran.push(tool); return {}; } });
  const panel = h.connect(); await flush();
  const native = h.natives[0];
  const external = async callId => {
    native.onMessage.emit({ type: "tool_call", callId, tool: "get_page_text", args: {} }); await flush();
    return h.requests("tool_result").at(-1);
  };
  assert.equal((await external("open")).ok, true);

  panel.disconnect(); await flush();
  assert.equal(native.disconnected, false);
  const refused = await external("closed");
  assert.equal(refused.callId, "closed");
  assert.equal(refused.ok, false);
  assert.match(refused.error, /open the side panel/i);
  assert.deepEqual(ran, ["get_page_text"]);

  h.connect(); await flush();
  assert.equal((await external("reopened")).ok, true);
});

test("external tool_call is refused when the panel closes while the setting is being read", async () => {
  let release, slow = false;
  const settings = { externalMcp: true, keepReady: "always" };
  const h = harness({ getSettings: async d => { if (slow) await new Promise(r => { release = r; }); return { ...d, ...settings }; } });
  const panel = h.connect(); await flush();
  slow = true;
  h.natives[0].onMessage.emit({ type: "tool_call", callId: "race", tool: "get_page_text", args: {} }); await flush();
  const releaseCall = release; slow = false;
  panel.disconnect(); releaseCall(); await flush();
  assert.equal(h.requests("tool_result").at(-1).ok, false);
});

const settle = () => new Promise(resolve => setImmediate(resolve));
function scheduled(id, nextRun = Date.now() - 1000) {
  return { id, name: "News", provider: "claude", prompt: id, url: "", enabled: true,
    when: { type: "hourly", hours: 1 }, nextRun, runs: [] };
}
async function startScheduled(h, sessionId) {
  const native = h.natives.at(-1);
  const request = h.requests("new_session").at(-1);
  native.onMessage.emit({ type: "session_started", sessionId, provider: "claude", requestId: request.requestId, remoteSessionId: "saved-" + sessionId, unattended: true });
  native.onMessage.emit({ type: "session_config", sessionId, options: [] });
  await h.complete(request);
  await settle();
}

test("duplicate alarms run once, scheduled traffic is private, all tools and approvals are denied, idle waits for close", async () => {
  const data = { schedules: [scheduled("daily", Date.now() + 600_000)] };
  let tools = 0;
  const h = harness({ data, settings: { agentMode: "act", externalMcp: true }, executeTool: async () => { tools++; } });
  await settle();
  const [name] = h.alarms.keys();
  assert.equal(h.alarms.get(name).when, data.schedules[0].nextRun);
  h.alarms.clear();
  h.chrome.runtime.onStartup.emit();
  await settle();
  assert.equal(h.alarms.get(name).when, data.schedules[0].nextRun);
  data.schedules[0].nextRun = Date.now() - 1;
  h.chrome.alarms.onAlarm.emit({ name });
  h.chrome.alarms.onAlarm.emit({ name });
  await settle();
  assert.equal(data.schedules[0].runs[0].status, "running");
  assert.ok(h.alarms.get(name).when > Date.now() + 9 * 60_000);
  const panel = h.connect(), native = h.natives[0], sessionId = "scheduled";
  await startScheduled(h, sessionId);
  assert.equal(h.requests("prompt").length, 1);
  native.onMessage.emit({ type: "tool_call", sessionId, tool: "get_page_text", callId: "read" });
  native.onMessage.emit({ type: "tool_call", sessionId, tool: "click", callId: "click" });
  native.onMessage.emit({ type: "permission_request", sessionId, requestId: "approval" });
  native.onMessage.emit({ type: "text_delta", sessionId, text: "Private" });
  for (const type of ["prompt", "cancel", "set_config", "close_session"]) panel.onMessage.emit({ type, sessionId });
  panel.onMessage.emit({ type: "permission_response", requestId: "approval", allow: true });
  await settle();
  assert.equal(tools, 0);
  assert.deepEqual(h.requests("tool_result").map(m => m.ok), [false, false]);
  assert.deepEqual(h.requests("permission_response").map(m => m.allow), [false]);
  assert.equal(h.requests("prompt").length, 1);
  assert.equal(h.requests("close_session").length, 0);
  assert.equal(h.requests("cancel").length, 0);
  assert.equal(panel.messages.some(m => m.sessionId === sessionId), false);
  panel.disconnect();
  await settle();
  assert.equal(h.timers.size, 0);
  assert.equal(native.disconnected, false);
  native.onMessage.emit({ type: "turn_done", sessionId, stopReason: "end_turn" });
  await settle();
  assert.equal(h.requests("new_session").length, 1);
  assert.equal(data.schedules[0].runs.length, 1);
  assert.equal(h.alarms.get(name).when, data.schedules[0].nextRun);
  assert.equal(data.schedules[0].runs[0].chatId, data.chatIndex.chats[0].id);
  assert.deepEqual(h.badges, ["1"]);
  assert.deepEqual(data.scheduleNotice, { name: "News", chatId: data.chatIndex.chats[0].id, ok: true, error: "", more: 0 });
  assert.equal(h.timers.size, 0);
  await h.complete(h.requests("close_session")[0]);
  assert.equal(h.timers.size, 1);
  h.expire();
  assert.equal(native.disconnected, true);
});

test("missed schedules wait for one another, a PC access change cancels and skips the rest", async () => {
  const data = { schedules: [scheduled("first"), scheduled("second")] };
  const h = harness({ data });
  await settle();
  await startScheduled(h, "busy");
  assert.equal(h.requests("new_session").length, 1);
  assert.equal(data.schedules[1].runs.length, 0);
  h.settings.pcAccess = true;
  h.onChanged.emit({ pcAccess: { newValue: true } }, "sync");
  await settle();
  assert.equal(h.requests("cancel")[0].sessionId, "busy");
  assert.equal(h.requests("close_session")[0].sessionId, "busy");
  assert.equal(h.requests("new_session").length, 1);
  assert.deepEqual(data.schedules.map(s => s.runs[0].status), ["skipped", "skipped"]);
});

test("restart recovers an interrupted attempt and run now accepts only this extension's pages", async () => {
  const item = scheduled("paused", Date.now() + 600_000);
  item.runs.push({ time: Date.now(), status: "running" });
  item.enabled = false;
  const data = { schedules: [item] };
  const h = harness({ data });
  await settle();
  assert.equal(data.schedules[0].runs[0].status, "failed");
  assert.deepEqual(h.badges, ["!"]);
  const replies = [];
  const request = (id, url) => h.chrome.runtime.onMessage.emit({ type: "run_schedule", id: item.id }, { id, url }, reply => replies.push(reply));
  request("test", "https://example.org/");
  request("test", "chrome-extension://test.example/options.html");
  request("other", "chrome-extension://test/options.html");
  await settle();
  assert.equal(h.natives.length, 0);
  request("test", "chrome-extension://test/options.html");
  await settle();
  const native = h.natives[0];
  const start = h.requests("new_session")[0];
  native.onMessage.emit({ type: "sign_in_required", provider: "claude", requestId: start.requestId, url: "https://login.example/" });
  await h.complete(start);
  await settle();
  assert.equal(replies[0].ok, true);
  assert.equal(h.requests("sign_in").length, 0);
  assert.equal(data.schedules[0].runs.length, 2);
  assert.equal(data.schedules[0].runs[0].status, "failed");
  assert.match(data.schedules[0].runs[0].error, /Sign in to Claude/);
});

test("a scheduled startup cancelled before session_started closes the late session without prompting", async () => {
  const data = { schedules: [scheduled("late")] };
  const h = harness({ data });
  await settle();
  const native = h.natives[0];
  const request = h.requests("new_session")[0];
  h.settings.pcAccess = true;
  h.onChanged.emit({ pcAccess: { newValue: true } }, "sync");
  await settle();
  native.onMessage.emit({ type: "session_started", requestId: request.requestId, sessionId: "late", provider: "claude" });
  native.onMessage.emit({ type: "session_config", sessionId: "late", options: [] });
  await h.complete(request);
  await settle();
  assert.equal(data.schedules[0].runs[0].status, "skipped");
  assert.equal(h.requests("prompt").length, 0);
  assert.equal(h.requests("close_session")[0].sessionId, "late");
  await h.complete(h.requests("close_session")[0]);
  h.expire();
  assert.equal(native.disconnected, true);
});

test("a disconnected helper fails the scheduled run without retry", async () => {
  const data = { schedules: [scheduled("disconnect")], scheduleNotice: { name: "Older", more: 1 } };
  const h = harness({ data });
  await settle();
  await startScheduled(h, "interrupted");
  h.natives[0].disconnect();
  await settle();
  h.chrome.runtime.onStartup.emit();
  await settle();
  assert.equal(h.natives.length, 1);
  assert.equal(data.schedules[0].runs.length, 1);
  assert.equal(data.schedules[0].runs[0].status, "failed");
  assert.match(data.schedules[0].runs[0].error, /disconnected/);
  const run = data.schedules[0].runs[0];
  assert.deepEqual(data.scheduleNotice, { name: "News", chatId: run.chatId, ok: false, error: run.error, more: 2 });
});

test("an answer saved just before the browser stopped counts as a finished run", async () => {
  const item = scheduled("saved", Date.now() + 600_000);
  item.runs.push({ time: 1, status: "running", chatId: "chat_1" });
  const data = { schedules: [item], chats: [{ id: "chat_1", messages: [] }] };
  harness({ data });
  await settle();
  assert.equal(data.schedules[0].runs[0].status, "completed");
  assert.equal(data.schedules[0].runs[0].error, undefined);
});

test("Run now does nothing when the schedule ran since the button was shown", async () => {
  const item = scheduled("twice", Date.now() + 600_000);
  item.runs.push({ time: 5, status: "completed" });
  const h = harness({ data: { schedules: [item] } });
  await settle();
  const replies = [];
  h.chrome.runtime.onMessage.emit({ type: "run_schedule", id: item.id, lastRun: 0 }, { id: "test", url: "chrome-extension://test/options.html" }, reply => replies.push(reply));
  await settle();
  assert.match(replies[0].error, /just run/);
  assert.equal(h.natives.length, 0);
});

test("saved keys reach the helper before Options is told how each AI is doing", async () => {
  const h = harness({ data: { openrouterKey: "sk-1", nvidiaKey: "" } });
  const ask = (url) => { let reply; h.chrome.runtime.onMessage.emit({ type: "get_providers" }, { id: "test", url }, r => { reply = r; }); return () => reply; };
  ask("https://example.test/");
  await flush();
  assert.equal(h.natives.length, 0, "a web page's content script gets no answer");
  const reply = ask("chrome-extension://test/options.html");
  await flush(); await flush(); await flush();
  const sent = h.natives[0].messages;
  assert.equal(sent.at(-1).type, "list_providers");
  assert.equal(sent.at(-2).openrouterKey, "sk-1");
  assert.equal("nvidiaKey" in sent.at(-2), false);
  assert.equal(reply(), undefined);
  h.natives[0].onMessage.emit({ type: "providers", providers: [] });
  await flush();
  assert.equal(JSON.stringify(reply()), '{"providers":[]}');
  const second = ask("chrome-extension://test/options.html");
  await flush();
  h.natives[0].disconnect();
  assert.equal(JSON.stringify(second()), "{}");
});
