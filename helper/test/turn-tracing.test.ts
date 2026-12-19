import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Helper } from "../src/helper.js";
import { formatTurnTrace, isValidTraceId } from "../src/timing.js";
import type { HelperToPanel } from "../../shared/protocol.js";

const tempLocalAppData = await mkdtemp(join(tmpdir(), "aisp-turn-trace-test-"));
process.env.LOCALAPPDATA = tempLocalAppData;
const logPath = join(tempLocalAppData, "ai-side-panel", "timing.log");
await mkdir(join(tempLocalAppData, "ai-side-panel"), { recursive: true });

after(async () => {
  await rm(tempLocalAppData, { recursive: true, force: true }).catch(() => {});
});

async function waitForLog(predicate: (content: string) => boolean): Promise<string> {
  const deadline = Date.now() + 1000;
  while (Date.now() < deadline) {
    const content = await readFile(logPath, "utf8").catch(() => "");
    if (predicate(content)) return content;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  return readFile(logPath, "utf8").catch(() => "");
}

function linesForTrace(content: string, traceId: string): string[] {
  return content.split(/\r?\n/).filter(line => line.includes(`trace=${traceId}`));
}

async function createHarness(
  requestImpl: (method: string, params: Record<string, unknown>) => Promise<{ stopReason: string }>,
) {
  const sent: HelperToPanel[] = [];
  const promptCalls: Record<string, unknown>[] = [];
  const helper = new Helper(msg => sent.push(msg));
  const sessionId = "local-session-secret";
  const remoteId = "remote-session-secret";
  const cwd = await mkdtemp(join(tempLocalAppData, "session-"));
  const abort = new AbortController();

  const fakeAdapter = {
    provider: "claude" as const,
    capabilities: { sessionCapabilities: {} },
    promptCapabilities: { image: false, audio: false, embeddedContext: false },
    idleMs: 0,
    authenticating: false,
    connection: {
      signal: abort.signal,
      agent: {
        request: async (method: string, params: Record<string, unknown>) => {
          if (method === "session/prompt") promptCalls.push(params);
          return requestImpl(method, params);
        },
        notify: async () => {},
      },
    },
    stopped: Promise.resolve(),
    close: () => abort.abort(),
  };

  const fakeBridge = {
    mode: "guide",
    attachTabs() {}, beginTurn() {},
    cancelSession() {},
    close: async () => {},
  };

  const internal = helper as unknown as {
    bridge: typeof fakeBridge;
    bridgeReady: Promise<typeof fakeBridge>;
    adapters: Map<string, Promise<typeof fakeAdapter>>;
    sessions: Map<string, Record<string, unknown>>;
    update: (provider: string, params: Record<string, unknown>) => void;
  };
  internal.bridge = fakeBridge;
  internal.bridgeReady = Promise.resolve(fakeBridge);
  internal.adapters.set("claude", Promise.resolve(fakeAdapter));
  internal.sessions.set(sessionId, {
    adapter: fakeAdapter,
    remoteId,
    cwd,
    busy: false,
    cancelled: false,
    suspended: false,
    titles: new Map<string, string>(),
    options: [],
    pcAccess: false,
    guide: "off",
  });

  const emitUpdate = (update: Record<string, unknown>) => {
    internal.update("claude", { sessionId: remoteId, update });
  };

  return { helper, sent, promptCalls, sessionId, remoteId, emitUpdate };
}

test("isValidTraceId and formatTurnTrace enforce bounded opaque tokens", () => {
  assert.equal(isValidTraceId("550e8400-e29b-41d4-a716-446655440000"), true);
  assert.equal(isValidTraceId("A".repeat(64)), true);
  assert.equal(isValidTraceId("trace_01-abc"), true);

  for (const bad of ["", "a".repeat(65), "bad id", "bad\nid", "https://example.com", "a:b", "a/b", 123, null, undefined]) {
    assert.equal(isValidTraceId(bad), false);
  }

  const line = formatTurnTrace("trace_01-abc", "done", { provider: "claude", dtMs: 42.6, stopReason: "end_turn" });
  assert.equal(line, "[turn_trace] trace=trace_01-abc clock=helper phase=done provider=claude dt_ms=43 stop=end_turn");
  assert.equal(formatTurnTrace("bad\nline", "receive"), undefined);
  assert.equal(
    formatTurnTrace("safe_id", "done", { provider: "bad provider", dtMs: -5, stopReason: "bad\nstop" }),
    "[turn_trace] trace=safe_id clock=helper phase=done provider=unknown",
  );
});

test("default path without traceId preserves wire shape and emits no turn_trace lines", async () => {
  const before = (await readFile(logPath, "utf8").catch(() => "")).length;
  const h = await createHarness(async () => ({ stopReason: "end_turn" }));
  try {
    await h.helper.handle({ type: "prompt", sessionId: h.sessionId, text: "plain question" });
    const turnDone = h.sent.find(m => m.type === "turn_done");
    assert.deepEqual(turnDone, { type: "turn_done", sessionId: h.sessionId, stopReason: "end_turn" });
    assert.equal("traceId" in turnDone!, false);

    const content = await waitForLog(text => text.slice(before).includes("claude turn done"));
    assert.equal(content.slice(before).includes("[turn_trace]"), false);
  } finally {
    await h.helper.close();
  }
});

test("invalid traceId on prompt is rejected without logging or forwarding", async () => {
  const h = await createHarness(async () => ({ stopReason: "end_turn" }));
  try {
    await h.helper.handle({ type: "prompt", sessionId: h.sessionId, text: "hello", traceId: "bad\ninjected" });
    assert.equal(h.promptCalls.length, 0);
    const error = h.sent.find((m): m is Extract<HelperToPanel, { type: "error" }> => m.type === "error");
    assert.ok(error);
    assert.match(error.message, /Invalid traceId/);
    assert.equal(h.sent.some(m => m.type === "turn_done"), false);

    const content = await readFile(logPath, "utf8").catch(() => "");
    assert.equal(content.includes("injected"), false);
  } finally {
    await h.helper.close();
  }
});

test("valid traceId correlates full turn, excludes thinking/tools/whitespace, and leaks no secrets", async () => {
  const traceId = "trace-full-0001";
  const secretPrompt = "super-secret-prompt-text-xyz";
  let emitDuringPrompt!: () => void;
  const h = await createHarness(async () => {
    emitDuringPrompt();
    return { stopReason: "end_turn" };
  });
  emitDuringPrompt = () => {
    h.emitUpdate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "secret thinking" } });
    h.emitUpdate({ sessionUpdate: "tool_call", toolCallId: "tc1", title: "https://private.example/page", status: "in_progress" });
    h.emitUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "  \n\t  " } });
    h.emitUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Real answer" } });
    h.emitUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: " continued" } });
  };
  try {
    await h.helper.handle({ type: "prompt", sessionId: h.sessionId, text: secretPrompt, traceId });
    assert.equal(h.promptCalls.length, 1);
    assert.equal("traceId" in h.promptCalls[0], false);

    const turnDone = h.sent.find(m => m.type === "turn_done");
    assert.deepEqual(turnDone, { type: "turn_done", sessionId: h.sessionId, stopReason: "end_turn", traceId });

    const content = await waitForLog(text => linesForTrace(text, traceId).length >= 5);
    const lines = linesForTrace(content, traceId);
    assert.equal(lines.length, 5);
    assert.match(lines[0], /clock=helper phase=receive provider=claude dt_ms=0/);
    assert.match(lines[1], /clock=helper phase=context_prepared provider=claude dt_ms=\d+/);
    assert.match(lines[2], /clock=helper phase=provider_request provider=claude dt_ms=\d+/);
    assert.match(lines[3], /clock=helper phase=first_words provider=claude dt_ms=\d+/);
    assert.match(lines[4], /clock=helper phase=done provider=claude dt_ms=\d+ stop=end_turn/);

    for (const forbidden of [secretPrompt, h.sessionId, h.remoteId, "secret thinking", "private.example"]) {
      assert.equal(lines.some(line => line.includes(forbidden)), false);
    }
  } finally {
    await h.helper.close();
  }
});

test("no-answer, cancelled, and adapter error turns finish cleanly without first_words", async () => {
  const noAnswerTrace = "trace-no-answer-1";
  const hNoAnswer = await createHarness(async () => ({ stopReason: "end_turn" }));
  try {
    await hNoAnswer.helper.handle({ type: "prompt", sessionId: hNoAnswer.sessionId, text: "q", traceId: noAnswerTrace });
    assert.deepEqual(hNoAnswer.sent.find(m => m.type === "turn_done"), {
      type: "turn_done",
      sessionId: hNoAnswer.sessionId,
      stopReason: "end_turn",
      traceId: noAnswerTrace,
    });
    const content = await waitForLog(text => linesForTrace(text, noAnswerTrace).length >= 4);
    const lines = linesForTrace(content, noAnswerTrace);
    assert.equal(lines.some(l => l.includes("phase=first_words")), false);
    assert.match(lines.at(-1)!, /phase=done .*stop=end_turn/);
  } finally {
    await hNoAnswer.helper.close();
  }

  const cancelledTrace = "trace-cancelled-1";
  const hCancelled = await createHarness(async () => ({ stopReason: "cancelled" }));
  try {
    await hCancelled.helper.handle({ type: "prompt", sessionId: hCancelled.sessionId, text: "q", traceId: cancelledTrace });
    assert.deepEqual(hCancelled.sent.find(m => m.type === "turn_done"), {
      type: "turn_done",
      sessionId: hCancelled.sessionId,
      stopReason: "cancelled",
      traceId: cancelledTrace,
    });
    const content = await waitForLog(text => linesForTrace(text, cancelledTrace).length >= 4);
    assert.match(linesForTrace(content, cancelledTrace).at(-1)!, /phase=done .*stop=cancelled/);
  } finally {
    await hCancelled.helper.close();
  }

  const errorTrace = "trace-error-1";
  const hError = await createHarness(async () => {
    throw new Error("adapter blew up");
  });
  try {
    await hError.helper.handle({ type: "prompt", sessionId: hError.sessionId, text: "q", traceId: errorTrace });
    assert.deepEqual(hError.sent.find(m => m.type === "turn_done"), {
      type: "turn_done",
      sessionId: hError.sessionId,
      stopReason: "error",
      traceId: errorTrace,
    });
    const content = await waitForLog(text => linesForTrace(text, errorTrace).length >= 4);
    assert.match(linesForTrace(content, errorTrace).at(-1)!, /phase=done .*stop=error/);
  } finally {
    await hError.helper.close();
  }
});

test("busy session rejection and missing session do not misattribute active trace", async () => {
  const traceA = "trace-active-A";
  const traceB = "trace-busy-B";
  const traceMissing = "trace-missing-C";
  let resolvePrompt!: (value: { stopReason: string }) => void;
  let markStarted!: () => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });

  const h = await createHarness(async () => {
    markStarted();
    return new Promise(resolve => { resolvePrompt = resolve; });
  });
  try {
    const turnA = h.helper.handle({ type: "prompt", sessionId: h.sessionId, text: "first", traceId: traceA });
    await started;

    await h.helper.handle({ type: "prompt", sessionId: h.sessionId, text: "second", traceId: traceB });
    assert.equal(h.sent.some(m => m.type === "turn_done" && m.traceId === traceB), false);

    h.emitUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Answer A" } });
    resolvePrompt({ stopReason: "end_turn" });
    await turnA;

    assert.deepEqual(h.sent.find(m => m.type === "turn_done"), {
      type: "turn_done",
      sessionId: h.sessionId,
      stopReason: "end_turn",
      traceId: traceA,
    });

    await h.helper.handle({ type: "prompt", sessionId: "no-such-session", text: "orphan", traceId: traceMissing });
    assert.deepEqual(h.sent.filter(m => m.type === "turn_done").at(-1), {
      type: "turn_done",
      sessionId: "no-such-session",
      stopReason: "error",
      traceId: traceMissing,
    });

    const content = await waitForLog(
      text => linesForTrace(text, traceA).length >= 5 && linesForTrace(text, traceB).length >= 2 && linesForTrace(text, traceMissing).length >= 2,
    );
    const linesA = linesForTrace(content, traceA);
    const linesB = linesForTrace(content, traceB);
    const linesM = linesForTrace(content, traceMissing);
    assert.equal(linesA.length, 5);
    assert.match(linesA[3], /phase=first_words/);
    assert.match(linesA[4], /phase=done .*stop=end_turn/);
    assert.equal(linesB.length, 2);
    assert.match(linesB[1], /phase=done .*stop=busy/);
    assert.equal(linesM.length, 2);
    assert.match(linesM[1], /phase=done .*stop=error/);
  } finally {
    await h.helper.close();
  }
});
