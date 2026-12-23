import { test } from "node:test";
import assert from "node:assert/strict";
import { Helper } from "../src/helper.js";
import type { HelperToPanel } from "../../shared/protocol.js";

test("usage updates forward only valid token counts to the owning panel session", () => {
  const messages: HelperToPanel[] = [];
  const helper = new Helper(msg => messages.push(msg)) as unknown as {
    sessions: Map<string, unknown>;
    update(provider: string, params: Record<string, unknown>): void;
  };
  helper.sessions.set("panel", { remoteId: "remote", adapter: { provider: "claude" } });
  const update = (used: number, size: number, sessionId = "remote") =>
    helper.update("claude", { sessionId, update: { sessionUpdate: "usage_update", used, size, cost: { amount: 20, currency: "USD" } } });
  update(7, 10, "elsewhere");
  update(-1, 10);
  update(2, 0);
  update(NaN, 10);
  update(1, Infinity);
  update(0, 10);
  update(11, 10);
  assert.deepEqual(messages, [
    { type: "context_usage", sessionId: "panel", used: 0, size: 10 },
    { type: "context_usage", sessionId: "panel", used: 11, size: 10 },
  ]);
});
