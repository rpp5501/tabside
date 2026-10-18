import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { Helper } from "../src/helper.js";
import type { HelperToPanel } from "../../shared/protocol.js";

function harness(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const messages: HelperToPanel[] = [];
  const helper = new Helper(msg => messages.push(msg));
  const { send } = helper as unknown as { send: (msg: HelperToPanel) => void };
  const text = (sessionId: string, value: string) => send({ type: "text_delta", sessionId, text: value });
  return { helper, messages, send, text };
}

test("delta windows do not slide, keep sessions separate and lead each turn immediately", t => {
  const h = harness(t);
  h.text("a", "first"); h.text("a", "second"); h.text("b", "other"); h.text("b", "pending");
  assert.deepEqual(h.messages.map(m => "text" in m && m.text), ["first", "other"]);
  t.mock.timers.tick(29); h.text("a", "third");
  assert.equal(h.messages.length, 2);
  t.mock.timers.tick(1);
  assert.deepEqual(h.messages.map(m => "text" in m && m.text), ["first", "other", "secondthird", "pending"]);
  h.text("a", "fourth"); h.text("a", "fifth");
  assert.equal(h.messages.length, 4, "a timer flush does not start a second leading frame");
  h.send({ type: "turn_done", sessionId: "a", stopReason: "end_turn" });
  h.text("a", "next turn");
  assert.deepEqual(h.messages.slice(-3).map(m => m.type), ["text_delta", "turn_done", "text_delta"]);
  assert.equal((h.messages.at(-1) as { text: string }).text, "next turn");
});

test("delta type changes and session events flush in exact order", t => {
  const h = harness(t);
  const events: HelperToPanel[] = [
    { type: "thought_delta", sessionId: "a", text: "thinking" },
    { type: "tool_call", sessionId: "a", callId: "t", tool: "list_tabs", args: {} },
    { type: "tool_status", sessionId: "a", callId: "t", title: "Tool", status: "running" },
    { type: "permission_request", sessionId: "a", requestId: "p", title: "Allow?" },
    { type: "error", sessionId: "a", message: "failed" },
    { type: "error", message: "global failure" },
    { type: "turn_done", sessionId: "a", stopReason: "cancelled" },
  ];
  for (const event of events) {
    h.text("a", "x"); h.text("a", "y"); h.send(event);
    assert.deepEqual(h.messages.at(-2), { type: "text_delta", sessionId: "a", text: "y" });
    assert.deepEqual(h.messages.at(-1), event);
  }
  const count = h.messages.length;
  t.mock.timers.tick(100);
  assert.equal(h.messages.length, count, "no stale timer emits after a boundary");
});

test("16 KB of UTF-8 flushes immediately and helper close drains every session", async t => {
  const h = harness(t);
  h.text("a", "first"); h.text("a", "😀".repeat(4096));
  assert.equal(h.messages.length, 2);
  assert.equal(Buffer.byteLength((h.messages[1] as { text: string }).text), 16 * 1024);
  h.text("a", "tail"); h.text("b", "first"); h.text("b", "tail");
  await h.helper.close();
  assert.deepEqual(h.messages.slice(-2), [
    { type: "text_delta", sessionId: "a", text: "tail" }, { type: "text_delta", sessionId: "b", text: "tail" },
  ]);
  const count = h.messages.length;
  t.mock.timers.tick(100);
  assert.equal(h.messages.length, count);
});
