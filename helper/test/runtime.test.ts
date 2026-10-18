import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { Helper } from "../src/helper.js";
import type { Adapter } from "../src/acp.js";
import type { ProviderId } from "../../shared/protocol.js";
import type { HelperToPanel } from "../../shared/protocol.js";

test("helper shutdown awaits adapters removed during abort", async t => {
  const helper = new Helper(() => {});
  const runtime = helper as unknown as {
    adapters: Map<ProviderId, Promise<Adapter>>;
    lifetime: AbortController;
  };
  let finishStopped!: () => void;
  const stopped = new Promise<void>(resolve => { finishStopped = resolve; });
  t.after(finishStopped);
  const adapter = { close() {}, stopped } as unknown as Adapter;
  runtime.adapters.set("codex", Promise.resolve(adapter));
  runtime.lifetime.signal.addEventListener("abort", () => runtime.adapters.delete("codex"), { once: true });
  let closed = false;
  const closing = helper.close().then(() => { closed = true; });
  await setImmediate();
  assert.equal(closed, false, "shutdown must wait for the removed adapter's process-tree cleanup");
  finishStopped();
  await closing;
  assert.equal(closed, true);
});

test("no-op session operations always complete with the request's correlation fields", async () => {
  const messages: HelperToPanel[] = [];
  const helper = new Helper(message => messages.push(message));
  try {
    await helper.handle({ type: "prewarm", sessionId: "gone" });
    await helper.handle({ type: "close_session", sessionId: "gone" });
    assert.deepEqual(messages, [
      { type: "operation_done", operation: "prewarm", sessionId: "gone" },
      { type: "operation_done", operation: "close_session", sessionId: "gone" },
    ]);
  } finally { await helper.close(); }
});
