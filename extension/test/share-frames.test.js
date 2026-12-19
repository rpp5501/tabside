import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { frameDiff, FRAME_DIFF_THRESHOLD } from "../frame-gate.js";

const panelSource = await readFile(new URL("../panel.js", import.meta.url), "utf8");
const startMarker = "// ---- screen-frame delivery gate ----";
const endMarker = "// ---- end screen-frame delivery gate ----";
const startIdx = panelSource.indexOf(startMarker);
const endIdx = panelSource.indexOf(endMarker);
assert.ok(startIdx >= 0 && endIdx > startIdx, "frame gate markers must exist in panel.js");
const gateSource = panelSource.slice(startIdx, endIdx + endMarker.length);

function thumb(fill) {
  return new Uint8ClampedArray(32 * 18).fill(fill);
}

function createGateHarness() {
  const state = {
    currentChat: { id: "chat-1" },
    sessionId: "sess-1",
    watchTurn: null,
    disconnected: false,
  };
  const sandbox = {
    state,
    isSharingScreen: true,
  };
  const api = vm.runInNewContext(
    `${gateSource}\n({
      clearPendingFrame,
      resetFrameGate,
      stagePendingFrame,
      markPendingFrameDispatched,
      settlePendingFrame,
      getLastFrameThumb: () => lastFrameThumb,
      getPendingFrame: () => pendingFrame,
      getGen: () => frameGateGen,
      setSharing: (v) => { isSharingScreen = v; },
    });`,
    sandbox,
  );
  const shouldSend = (candidate) => {
    const last = api.getLastFrameThumb();
    const diff = last && candidate ? frameDiff(candidate, last) : Infinity;
    return diff >= FRAME_DIFF_THRESHOLD;
  };
  return { api, state, shouldSend };
}

test("Stop/cancel does not commit first frame; retrying same frame sends it, and unchanged skips after end_turn", () => {
  const h = createGateHarness();
  const frameA = thumb(40);
  assert.equal(h.shouldSend(frameA), true);

  const q1 = { type: "prompt" };
  assert.equal(h.api.stagePendingFrame({ gen: h.api.getGen(), chat: h.state.currentChat, traceId: null, thumb: frameA, queuedMsg: q1 }), true);
  h.api.markPendingFrameDispatched(q1, "sess-1", false);
  // Stop clears staged frame before confirmation.
  h.api.clearPendingFrame();
  assert.equal(h.api.settlePendingFrame({ stopReason: "end_turn" }), false);
  assert.equal(h.api.getLastFrameThumb(), null);
  assert.equal(h.shouldSend(frameA), true, "same frame must resend after Stop/cancel");

  // Retry succeeds with confirmed end_turn.
  const q2 = { type: "prompt" };
  assert.equal(h.api.stagePendingFrame({ gen: h.api.getGen(), chat: h.state.currentChat, traceId: null, thumb: frameA, queuedMsg: q2 }), true);
  h.api.markPendingFrameDispatched(q2, "sess-1", false);
  assert.equal(h.api.settlePendingFrame({ stopReason: "cancelled" }), false);
  assert.equal(h.shouldSend(frameA), true, "same frame must resend after cancelled turn_done");

  const q3 = { type: "prompt" };
  assert.equal(h.api.stagePendingFrame({ gen: h.api.getGen(), chat: h.state.currentChat, traceId: null, thumb: frameA, queuedMsg: q3 }), true);
  h.api.markPendingFrameDispatched(q3, "sess-1", false);
  assert.equal(h.api.settlePendingFrame({ stopReason: "end_turn" }), true);
  assert.equal(h.api.getLastFrameThumb(), frameA);
  assert.equal(h.shouldSend(thumb(40)), false, "unchanged frame must be gated after confirmed end_turn");
  assert.equal(h.shouldSend(thumb(180)), true, "changed frame must send after confirmed end_turn");
});

test("earlier committed thumbnail is preserved on error, max_tokens, disconnect, stripped images, and dropped queue", () => {
  const h = createGateHarness();
  const frameA = thumb(30);
  const frameB = thumb(200);

  const qA = { type: "prompt" };
  h.api.stagePendingFrame({ gen: h.api.getGen(), chat: h.state.currentChat, traceId: null, thumb: frameA, queuedMsg: qA });
  h.api.markPendingFrameDispatched(qA, "sess-1", false);
  assert.equal(h.api.settlePendingFrame({ stopReason: "end_turn" }), true);

  for (const outcome of ["error", "max_tokens", "cancelled"]) {
    const q = { type: "prompt" };
    h.api.stagePendingFrame({ gen: h.api.getGen(), chat: h.state.currentChat, traceId: null, thumb: frameB, queuedMsg: q });
    h.api.markPendingFrameDispatched(q, "sess-1", false);
    assert.equal(h.api.settlePendingFrame({ stopReason: outcome }), false);
    assert.equal(h.api.getLastFrameThumb(), frameA);
    assert.equal(h.shouldSend(frameB), true);
  }

  // Stripped image on dispatch does not advance thumbnail.
  const qStrip = { type: "prompt" };
  h.api.stagePendingFrame({ gen: h.api.getGen(), chat: h.state.currentChat, traceId: null, thumb: frameB, queuedMsg: qStrip });
  h.api.markPendingFrameDispatched(qStrip, "sess-1", true);
  assert.equal(h.api.getPendingFrame(), null);
  assert.equal(h.api.getLastFrameThumb(), frameA);

  // Dropped queued send does not advance thumbnail.
  const qDrop = { type: "prompt" };
  h.api.stagePendingFrame({ gen: h.api.getGen(), chat: h.state.currentChat, traceId: null, thumb: frameB, queuedMsg: qDrop });
  h.api.clearPendingFrame();
  assert.equal(h.api.getLastFrameThumb(), frameA);

  // Disconnected or watchTurn never commits.
  const qDisc = { type: "prompt" };
  h.api.stagePendingFrame({ gen: h.api.getGen(), chat: h.state.currentChat, traceId: null, thumb: frameB, queuedMsg: qDisc });
  h.api.markPendingFrameDispatched(qDisc, "sess-1", false);
  h.state.disconnected = true;
  assert.equal(h.api.settlePendingFrame({ stopReason: "end_turn" }), false);
  assert.equal(h.api.getLastFrameThumb(), frameA);

  h.state.disconnected = false;
  const qWatch = { type: "prompt" };
  h.api.stagePendingFrame({ gen: h.api.getGen(), chat: h.state.currentChat, traceId: null, thumb: frameB, queuedMsg: qWatch });
  h.api.markPendingFrameDispatched(qWatch, "sess-1", false);
  h.state.watchTurn = () => {};
  assert.equal(h.api.settlePendingFrame({ stopReason: "end_turn" }), false);
  assert.equal(h.api.getLastFrameThumb(), frameA);
});

test("late results, mismatched trace/session, and generation resets never misattribute or commit", () => {
  const h = createGateHarness();
  const frameA = thumb(25);
  const q = { type: "prompt" };
  const gen = h.api.getGen();
  h.api.stagePendingFrame({ gen, chat: h.state.currentChat, traceId: "trace-2", thumb: frameA, queuedMsg: q });
  h.api.markPendingFrameDispatched(q, "sess-1", false);

  assert.equal(h.api.settlePendingFrame({ stopReason: "end_turn", sessionId: "sess-old", traceId: "trace-2" }), false);
  assert.equal(h.api.settlePendingFrame({ stopReason: "end_turn", sessionId: "sess-1", traceId: "trace-1" }), false);
  assert.equal(h.api.settlePendingFrame({ stopReason: "end_turn", sessionId: "sess-1" }), false);
  assert.equal(h.api.settlePendingFrame({ stopReason: "error", sessionId: "sess-1", traceId: "trace-1" }), false);
  assert.ok(h.api.getPendingFrame(), "mismatched late events must not drop active candidate");

  // Synthetic local error (no traceId) still clears pendingFrame.
  assert.equal(h.api.settlePendingFrame({ stopReason: "error" }), false);
  assert.equal(h.api.getPendingFrame(), null);
  assert.equal(h.api.getLastFrameThumb(), null);

  // Generation reset invalidates stale staged candidate.
  const qStale = { type: "prompt" };
  h.api.stagePendingFrame({ gen: h.api.getGen(), chat: h.state.currentChat, traceId: null, thumb: frameA, queuedMsg: qStale });
  h.api.resetFrameGate();
  h.api.markPendingFrameDispatched(qStale, "sess-1", false);
  assert.equal(h.api.settlePendingFrame({ stopReason: "end_turn" }), false);
  assert.equal(h.api.getLastFrameThumb(), null);
  assert.equal(h.api.stagePendingFrame({ gen, chat: h.state.currentChat, traceId: null, thumb: frameA, queuedMsg: qStale }), false);
});

test("panel.js wires frame staging, stop/disconnect invalidation, and stale share-start guards", () => {
  assert.match(panelSource, /const captureGen = frameGateGen;\s*const captureChat = state\.currentChat;/);
  assert.match(panelSource, /stagedFrame = \{ gen: captureGen, chat: captureChat, thumb: frame\.thumb \?\? null \};/);
  assert.match(panelSource, /if \(stagedFrame\) stagePendingFrame\(\{ \.\.\.stagedFrame, traceId: msg\.traceId \?\? null, queuedMsg: msg \}\);/);
  assert.match(panelSource, /markPendingFrameDispatched\(queued, state\.sessionId, strippedImages\);/);
  assert.match(panelSource, /if \(pendingFrame\?\.queuedMsg === dropped\) clearPendingFrame\(\);/);
  assert.match(panelSource, /function stopTurn\(\) \{[\s\S]*?clearPendingFrame\(\);/);
  assert.match(panelSource, /port\.onDisconnect\.addListener\(async \(\) => \{[\s\S]*?clearPendingFrame\(\);/);
  assert.match(panelSource, /settlePendingFrame\(m\);/);
  assert.match(panelSource, /if \(startGen !== shareStartGen\) \{\s*stream\.getTracks\(\)\.forEach/);
  assert.match(panelSource, /if \(localScreenStream === stream\) stopScreenShare\(\);/);
  assert.match(panelSource, /if \(activeShareTabId === shareTab\.id\)/);
  assert.equal(panelSource.includes("lastFrameThumb = frame.thumb ?? null;"), false);
});
