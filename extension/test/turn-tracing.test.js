import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const panelSource = await readFile(new URL("../panel.js", import.meta.url), "utf8");
const startMarker = "// ---- opt-in per-turn tracing";
const endMarker = "// ---- end opt-in per-turn tracing ----";
const startIdx = panelSource.indexOf(startMarker);
const endIdx = panelSource.indexOf(endMarker);
assert.ok(startIdx >= 0 && endIdx > startIdx, "tracing block markers must exist in panel.js");
const tracingSource = panelSource.slice(startIdx, endIdx + endMarker.length);

function createTraceHarness({ flag = "1", storageFails = false } = {}) {
  let now = 100;
  let seq = 0;
  let rafSeq = 0;
  let timerSeq = 0;
  const marks = [];
  const measures = [];
  const clearedMarks = [];
  const clearedMeasures = [];
  const logs = [];
  const rafs = new Map();
  const timers = new Map();

  const storage = new Map(flag === null ? [] : [["aispTurnTrace", flag]]);
  const performance = {
    now: () => now,
    mark: (name, opts) => marks.push({ name, startTime: opts?.startTime, detail: opts?.detail }),
    measure: (name, opts) => measures.push({ name, start: opts?.start, end: opts?.end, detail: opts?.detail }),
    clearMarks: (name) => clearedMarks.push(name),
    clearMeasures: (name) => clearedMeasures.push(name),
  };
  const sandbox = {
    localStorage: { getItem: (key) => { if (storageFails) throw new Error("storage blocked"); return storage.get(key) ?? null; } },
    crypto: { randomUUID: () => `uuid-trace-${String(++seq).padStart(4, "0")}` },
    performance,
    requestAnimationFrame: (cb) => {
      const id = ++rafSeq;
      rafs.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id) => rafs.delete(id),
    setTimeout: (cb, ms) => {
      const id = ++timerSeq;
      timers.set(id, { cb, ms });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    console: { info: (...args) => logs.push(args) },
    Date,
    JSON,
    Math,
    Number,
    Array,
    Set,
    Uint8Array,
  };

  const api = vm.runInNewContext(
    `${tracingSource}\n({ startTurnTrace, markTurnQueued, markTurnDispatched, markTurnCancelRequested, scheduleTurnFirstVisible, finalizeTurnTrace, flushPendingTraceFrames, getActive: () => activeTurnTrace, getPendingCount: () => pendingFrameTraces.size, getTrackedIds: () => [...turnTraceIds] });`,
    sandbox,
  );

  const runNextRafFrame = () => {
    const batch = [...rafs.entries()];
    rafs.clear();
    for (const [, cb] of batch) cb();
  };
  const fireTimers = () => {
    const batch = [...timers.values()];
    timers.clear();
    for (const t of batch) t.cb();
  };
  const parsedLogs = () => logs.map(([, json]) => JSON.parse(json));

  return {
    api,
    marks,
    measures,
    clearedMarks,
    clearedMeasures,
    rafs,
    timers,
    storage,
    setNow: (v) => { now = v; },
    runNextRafFrame,
    fireTimers,
    parsedLogs,
  };
}

test("disabled tracing emits no traceId, marks, measures, frames, or logs", () => {
  for (const flag of ["0", "false"]) {
    const h = createTraceHarness({ flag });
    assert.equal(h.api.startTurnTrace("claude"), null);
    assert.equal(h.api.getActive(), null);
    assert.equal(h.marks.length, 0);
    assert.equal(h.measures.length, 0);
    assert.equal(h.rafs.size, 0);
    assert.equal(h.parsedLogs().length, 0);
  }
});

test("tracing is on by default, and prints to the console only when asked for", () => {
  for (const options of [{ flag: null }, { storageFails: true }, { flag: "1" }, { flag: "true" }]) {
    const h = createTraceHarness(options);
    const trace = h.api.startTurnTrace("claude");
    assert.ok(trace.traceId, JSON.stringify(options));
    h.api.finalizeTurnTrace("end_turn");
    assert.equal(h.parsedLogs().length, options.flag ? 1 : 0, JSON.stringify(options));
  }
});

test("queued turn records browser-only send, queue_wait, double-rAF first_visible_answer, and done", () => {
  const h = createTraceHarness();
  h.setNow(100);
  const trace = h.api.startTurnTrace("claude");
  assert.equal(trace.traceId, "uuid-trace-0001");

  h.setNow(105);
  h.api.markTurnQueued(trace);
  h.setNow(155);
  h.api.markTurnDispatched(trace.traceId);

  const answerEl = { isConnected: true, hidden: false };
  h.setNow(210);
  h.api.scheduleTurnFirstVisible(answerEl);
  assert.equal(h.marks.some(m => m.name.endsWith(":first_visible_answer")), false);

  h.setNow(226);
  h.runNextRafFrame();
  assert.equal(h.marks.some(m => m.name.endsWith(":first_visible_answer")), false);

  h.setNow(242);
  h.runNextRafFrame();
  h.setNow(300);
  h.api.finalizeTurnTrace("end_turn", { waitForFrame: true, expectedTraceId: trace.traceId });

  assert.deepEqual(
    h.marks.map(m => m.name),
    [
      "aisp:turn:uuid-trace-0001:send",
      "aisp:turn:uuid-trace-0001:queued",
      "aisp:turn:uuid-trace-0001:dispatched",
      "aisp:turn:uuid-trace-0001:first_visible_answer",
      "aisp:turn:uuid-trace-0001:done",
    ],
  );
  assert.deepEqual(
    h.measures.map(m => [m.name, m.end - m.start]),
    [
      ["aisp:turn:uuid-trace-0001:queue_wait", 50],
      ["aisp:turn:uuid-trace-0001:ttfa", 142],
      ["aisp:turn:uuid-trace-0001:total", 200],
    ],
  );
  assert.deepEqual(h.parsedLogs(), [{
    traceId: "uuid-trace-0001",
    clock: "browser",
    provider: "claude",
    outcome: "end_turn",
    queued: true,
    sawAnswer: true,
    queueWaitMs: 50,
    ttfaMs: 142,
    totalMs: 200,
    sendMs: 100,
    dispatchedMs: 155,
    firstVisibleMs: 242,
    doneMs: 300,
  }]);
  assert.equal(h.timers.size, 0);
  assert.equal(h.api.getPendingCount(), 0);
});

test("fast completion waiting for frame does not block or misattribute the next turn", () => {
  const h = createTraceHarness();
  h.setNow(10);
  const t1 = h.api.startTurnTrace("claude");
  h.api.markTurnDispatched(t1.traceId);
  h.api.scheduleTurnFirstVisible({ isConnected: true, hidden: false });
  h.setNow(20);
  h.api.finalizeTurnTrace("end_turn", { waitForFrame: true, expectedTraceId: t1.traceId });

  assert.equal(h.api.getActive(), null);
  assert.equal(h.api.getPendingCount(), 1);
  assert.equal(h.parsedLogs().length, 0);

  h.setNow(25);
  const t2 = h.api.startTurnTrace("gemini");
  h.api.markTurnDispatched(t2.traceId);
  // Mismatched traceId must not close t2.
  h.api.finalizeTurnTrace("error", { expectedTraceId: t1.traceId });
  assert.equal(h.api.getActive()?.traceId, t2.traceId);

  h.setNow(32);
  h.runNextRafFrame();
  h.setNow(48);
  h.runNextRafFrame();
  h.setNow(60);
  h.api.finalizeTurnTrace("end_turn", { waitForFrame: true, expectedTraceId: t2.traceId });

  const logs = h.parsedLogs();
  assert.equal(logs.length, 2);
  assert.equal(logs[0].traceId, t1.traceId);
  assert.equal(logs[0].sawAnswer, true);
  assert.equal(logs[0].firstVisibleMs, 48);
  assert.equal(logs[1].traceId, t2.traceId);
  assert.equal(logs[1].sawAnswer, false);
  assert.equal(logs[1].ttfaMs, null);
});

test("cancelled turn, frame timeout, and flushPendingTraceFrames never hang", () => {
  const h = createTraceHarness();

  const tCancel = h.api.startTurnTrace("claude");
  h.api.markTurnDispatched(tCancel.traceId);
  h.api.scheduleTurnFirstVisible({ isConnected: true, hidden: false });
  h.api.markTurnCancelRequested();
  h.setNow(140);
  h.api.finalizeTurnTrace("cancelled", { waitForFrame: false, expectedTraceId: tCancel.traceId });
  assert.equal(h.rafs.size, 0);
  assert.equal(h.timers.size, 0);
  assert.equal(h.parsedLogs()[0].cancelRequested, true);
  assert.equal(h.parsedLogs()[0].sawAnswer, false);

  const tTimeout = h.api.startTurnTrace("codex");
  h.api.markTurnDispatched(tTimeout.traceId);
  h.api.scheduleTurnFirstVisible({ isConnected: true, hidden: false });
  h.setNow(200);
  h.api.finalizeTurnTrace("end_turn", { waitForFrame: true, expectedTraceId: tTimeout.traceId });
  h.fireTimers();
  assert.equal(h.rafs.size, 0);
  assert.equal(h.api.getPendingCount(), 0);
  assert.equal(h.parsedLogs()[1].frameTimedOut, true);
  assert.equal(h.parsedLogs()[1].sawDomAnswer, true);
  assert.equal(h.parsedLogs()[1].sawAnswer, false);

  const tSwitch = h.api.startTurnTrace("claude");
  h.api.markTurnDispatched(tSwitch.traceId);
  h.api.scheduleTurnFirstVisible({ isConnected: true, hidden: false });
  h.setNow(250);
  h.api.finalizeTurnTrace("end_turn", { waitForFrame: true, expectedTraceId: tSwitch.traceId });
  h.api.flushPendingTraceFrames();
  assert.equal(h.api.getPendingCount(), 0);
  assert.equal(h.parsedLogs()[2].traceId, tSwitch.traceId);
  assert.equal(h.parsedLogs()[2].sawAnswer, false);
});

test("performance entries are bounded to 20 traced turns", () => {
  const h = createTraceHarness();
  for (let i = 0; i < 25; i++) {
    const t = h.api.startTurnTrace("claude");
    h.api.markTurnDispatched(t.traceId);
    h.api.finalizeTurnTrace("end_turn", { expectedTraceId: t.traceId });
  }
  assert.equal(h.api.getTrackedIds().length, 20);
  assert.equal(h.clearedMarks.includes("aisp:turn:uuid-trace-0001:send"), true);
  assert.equal(h.clearedMarks.includes("aisp:turn:uuid-trace-0005:send"), true);
  assert.equal(h.clearedMeasures.includes("aisp:turn:uuid-trace-0001:total"), true);
  assert.equal(h.clearedMarks.includes("aisp:turn:uuid-trace-0006:send"), false);
});

test("panel.js wires tracing hooks safely around send, queue, render, and teardown", () => {
  assert.match(panelSource, /if \(trace && activeTurnTrace === trace\) msg\.traceId = trace\.traceId;/);
  assert.match(panelSource, /if \(outgoingMsg\.traceId\) markTurnDispatched\(outgoingMsg\.traceId\);/);
  assert.match(panelSource, /if \(trace && state\.queued === msg\) markTurnQueued\(trace\);/);
  assert.match(panelSource, /activeTurnTrace &&\s*!activeTurnTrace\.answerFrameStarted &&\s*!sawVisibleText &&\s*!state\.watchTurn/);
  assert.match(panelSource, /if \(sawVisibleText\) scheduleTurnFirstVisible\(cur\.el\);/);
  assert.match(panelSource, /finalizeTurnTrace\("provider_switch"\);/);
  assert.match(panelSource, /finalizeTurnTrace\("chat_switched"\);/);
  assert.match(panelSource, /if \(!early\) finalizeTurnTrace\("chat_reset"\);/);
  assert.match(panelSource, /finalizeTurnTrace\("disconnected"\);/);
  assert.match(panelSource, /finalizeTurnTrace\("pagehide"\);/);
  assert.match(panelSource, /dropQueued\("cancelled"\)/);
});
