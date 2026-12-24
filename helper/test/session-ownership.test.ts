import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Helper } from "../src/helper.js";
import type { Adapter } from "../src/acp.js";
import type { BrowserBridge } from "../src/browser-mcp.js";
import type { HelperToPanel, ProviderId } from "../../shared/protocol.js";

// Real Helper state/lifecycle with a controlled adapter boundary; no provider process or account is used.
async function harness(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "ownership-config-"));
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  const messages: HelperToPanel[] = [];
  const requests: { method: string; params: Record<string, unknown>; resolve: (reply: unknown) => void; reject: (error: unknown) => void }[] = [];
  const adapter = {
    provider: "codex", idleMs: 0, promptCapabilities: { image: true, audio: false, embeddedContext: true },
    capabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {}, close: {} } },
    connection: { signal: new AbortController().signal, agent: {
      request: (method: string, params: Record<string, unknown>) => method === "session/close" ? Promise.resolve({}) :
        new Promise((resolve, reject) => requests.push({ method, params, resolve, reject })),
      notify: async () => {},
    } }, close() {}, stopped: Promise.resolve(),
    authenticate: () => adapter.connection.agent.request("authenticate", { methodId: "chat-gpt" }),
  } as unknown as Adapter;
  const bridge = { http: () => ({ type: "http", name: "stub", url: "http://localhost/unused" }), close() {}, cancelSession() {} } as unknown as BrowserBridge;
  const helper = new Helper(message => messages.push(message));
  const runtime = helper as unknown as { adapters: Map<ProviderId, Promise<Adapter>>; bridge: BrowserBridge; bridgeReady: Promise<BrowserBridge> };
  runtime.adapters.set("codex", Promise.resolve(adapter));
  runtime.bridge = bridge; runtime.bridgeReady = Promise.resolve(bridge);
  t.after(async () => {
    await helper.close();
    if (previous === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = previous;
    await rm(dir, { recursive: true, force: true, maxRetries: 5 }); // Windows: just-written session files can be briefly held (ENOTEMPTY/EBUSY)
  });
  async function requested(count: number) {
    // The path awaits real fs I/O (mkdtemp, config), so yield on a deadline, not a fixed number of ticks.
    for (const end = Date.now() + 5000; Date.now() < end && requests.length < count;) await sleep(1);
    assert.equal(requests.length, count, "adapter request reached the controlled boundary");
  }
  return { helper, messages, requests, requested };
}

test("overlapping helper starts echo their exact IDs even when responses finish in reverse order", async t => {
  const h = await harness(t);
  const first = h.helper.handle({ type: "new_session", provider: "codex", requestId: "first" });
  await h.requested(1);
  const second = h.helper.handle({ type: "new_session", provider: "codex", requestId: "second" });
  await h.requested(2);
  h.requests[1].resolve({ sessionId: "remote-second" }); await second;
  h.requests[0].resolve({ sessionId: "remote-first" }); await first;
  const started = h.messages.filter(m => m.type === "session_started");
  assert.deepEqual(started.map(m => [m.requestId, m.remoteSessionId]), [["second", "remote-second"], ["first", "remote-first"]]);
  assert.notEqual(started[0].sessionId, started[1].sessionId);
  assert.deepEqual(h.messages.filter(m => m.type === "operation_done").map(m => m.requestId), ["second", "first"]);
});

test("background preparation stays paused until every overlapping foreground operation finishes", async t => {
  const h = await harness(t);
  const runtime = h.helper as unknown as { preparation: { pause(): void; resume(): void; close(): void } };
  runtime.preparation.close();
  const events: string[] = [];
  runtime.preparation = { pause: () => events.push("pause"), resume: () => events.push("resume"), close() {} };
  const first = h.helper.handle({ type: "new_session", provider: "codex" }); await h.requested(1);
  const second = h.helper.handle({ type: "new_session", provider: "codex" }); await h.requested(2);
  h.requests[0].resolve({ sessionId: "first" }); await first;
  assert.deepEqual(events, ["pause", "pause"]);
  await h.helper.handle({ type: "settings", pcAccess: false, autoAllowReadTools: true });
  assert.deepEqual(events, ["pause", "pause", "pause"]);
  h.requests[1].resolve({ sessionId: "second" }); await second;
  assert.equal(events.at(-1), "resume");
});

test("startup errors and account gates preserve request correlation and always finish the operation", async t => {
  const h = await harness(t);
  const failed = h.helper.handle({ type: "new_session", provider: "codex", requestId: "failed" });
  await h.requested(1); h.requests[0].reject(new Error("startup failed")); await failed;
  assert.deepEqual(h.messages.filter(m => m.type === "error"), [{ type: "error", requestId: "failed", message: "startup failed" }]);
  const auth = h.helper.handle({ type: "new_session", provider: "codex", requestId: "auth" });
  await h.requested(2); h.requests[1].reject(Object.assign(new Error("login"), { code: -32000 })); await auth;
  assert.deepEqual(h.messages.filter(m => m.type === "sign_in_required"), [{ type: "sign_in_required", requestId: "auth", provider: "codex" }]);
  assert.deepEqual(h.messages.filter(m => m.type === "operation_done").map(m => m.requestId), ["failed", "auth"]);
});

for (const [when, order] of [["after the sign-in finished", ["sign-in", "refusal"]], ["just before the sign-in finished", ["refusal", "sign-in"]]] as const) {
  test(`a new session refused ${when} does not undo it: the session starts`, async t => {
    const h = await harness(t);
    const signIn = h.helper.handle({ type: "sign_in", provider: "codex", requestId: "login" }); await h.requested(1);
    const started = h.helper.handle({ type: "new_session", provider: "codex", requestId: "new" }); await h.requested(2);
    for (const step of order) {
      if (step === "sign-in") h.requests[0].resolve({});
      else h.requests[1].reject(Object.assign(new Error("Authentication required"), { code: -32000 }));
    }
    await signIn;
    await h.requested(3);
    assert.equal(h.requests[2].method, "session/new");
    h.requests[2].resolve({ sessionId: "remote" }); await started;
    const statuses = h.messages.filter(m => m.type === "providers");
    assert.deepEqual(statuses.map(m => m.providers.find(p => p.id === "codex")?.signIn), ["signed_in"]);
    assert.deepEqual(h.messages.filter(m => m.type === "session_started").map(m => m.requestId), ["new"]);
    assert.deepEqual(h.messages.filter(m => m.type === "sign_in_required"), []);
  });
}

test("a new session refused while the sign-in is still open asks for sign-in, and one refused after it signs out again", async t => {
  const h = await harness(t);
  const signIn = h.helper.handle({ type: "sign_in", provider: "codex", requestId: "login" }); await h.requested(1);
  const refuse = async (requestId: string, count: number) => {
    const start = h.helper.handle({ type: "new_session", provider: "codex", requestId }); await h.requested(count);
    h.requests[count - 1].reject(Object.assign(new Error("Authentication required"), { code: -32000 })); await start;
  };
  const status = () => { const m = h.messages.filter(m => m.type === "providers").at(-1); return m?.providers.find(p => p.id === "codex")?.signIn; };
  await refuse("during", 2);
  h.requests[0].resolve({}); await signIn;
  assert.equal(status(), "signed_in");
  await refuse("after", 3);
  await h.helper.handle({ type: "list_providers" });
  assert.equal(status(), "signed_out");
  assert.deepEqual(h.messages.filter(m => m.type === "sign_in_required").map(m => m.requestId), ["during", "after"]);
});

test("cold resumes of one remote cannot overlap while unrelated resumes remain concurrent", async t => {
  const h = await harness(t);
  const first = h.helper.handle({ type: "resume_session", provider: "codex", remoteSessionId: "remote", requestId: "first" });
  await h.requested(1);
  await h.helper.handle({ type: "resume_session", provider: "codex", remoteSessionId: "remote", requestId: "conflict" });
  assert.equal(h.requests.length, 1, "conflict cannot issue a second provider resume");
  assert.ok(h.messages.some(m => m.type === "error" && m.requestId === "conflict" && /already/.test(m.message)));
  const other = h.helper.handle({ type: "resume_session", provider: "codex", remoteSessionId: "another", requestId: "other" });
  await h.requested(2);
  h.requests[1].resolve({}); await other;
  h.requests[0].resolve({}); await first;
  const started = h.messages.find(m => m.type === "session_started" && m.requestId === "first");
  assert.ok(started?.type === "session_started");
  await h.helper.handle({ type: "resume_session", provider: "codex", remoteSessionId: "remote", requestId: "reuse" });
  assert.equal(h.requests.length, 2, "sequential reuse does not issue a redundant provider resume");
  const reused = h.messages.find(m => m.type === "session_started" && m.requestId === "reuse");
  assert.ok(reused?.type === "session_started");
  assert.equal(reused.sessionId, started.sessionId);
  assert.equal(h.messages.filter(m => m.type === "operation_done").length, 4);
});

test("failed resume releases its claim and uncorrelated callers retain the original message shape", async t => {
  const h = await harness(t);
  const first = h.helper.handle({ type: "resume_session", provider: "codex", remoteSessionId: "remote", requestId: "failed" });
  await h.requested(1); h.requests[0].reject(new Error("resume unavailable")); await first;
  assert.ok(h.messages.some(m => m.type === "error" && m.requestId === "failed"));
  const retry = h.helper.handle({ type: "resume_session", provider: "codex", remoteSessionId: "remote" });
  await h.requested(2); h.requests[1].resolve({}); await retry;
  const started = h.messages.find(m => m.type === "session_started");
  assert.ok(started);
  assert.equal(Object.hasOwn(started, "requestId"), false);
  assert.deepEqual(h.messages.at(-1), { type: "operation_done", operation: "resume_session", provider: "codex" });
});
