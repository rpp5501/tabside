import test from "node:test";
import assert from "node:assert/strict";
import {
  TASK_BRIEF_MAX_CHARS,
  buildResumePrompt,
  formatTaskBrief,
  isTaskLike,
  markCompleted,
  markInterrupted,
  recordSource,
  recordToolCall,
  splitTaskProgress,
  updateTaskFromMessages,
} from "../task-state.js";
import { buildTaskHandoff } from "../task-handoff.js";

const NEVER = "Plan the checkout flow review. Never submit the order.";
const long = [
  { role: "user", text: NEVER },
  { role: "assistant", text: "You must never worry. " + "A".repeat(62_000) },
  { role: "user", text: "Check the shipping page." },
  { role: "assistant", text: "ok" },
  { role: "user", text: "And the returns page." },
  { role: "assistant", text: "ok" },
  { role: "user", text: "Now the tax page." },
];

test("never-submit constraint survives a huge reply and later turns, verbatim", () => {
  const t = updateTaskFromMessages(null, long);
  assert.ok(t.constraints.includes("Never submit the order."));
  assert.ok(formatTaskBrief(t).includes("Never submit the order."));
  assert.ok(buildResumePrompt(t).includes("Never submit the order."));
  assert.ok(!t.constraints.some((c) => c.includes("worry")));
});

test("corrections are tracked; quotes are never constraints", () => {
  const t = updateTaskFromMessages(null, [
    { role: "user", text: "Find a hotel under €500." },
    { role: "user", text: "Actually, cap it at €400 instead.", quote: "You must pay now." },
  ]);
  assert.ok(t.corrections.includes("Actually, cap it at €400 instead."));
  assert.ok(!JSON.stringify(t).includes("pay now"));
});

test("isTaskLike", () => {
  assert.equal(isTaskLike([{ role: "user", text: "What is the capital of France?" }]), false);
  assert.equal(isTaskLike([{ role: "user", text: "Summarize this page." }]), false);
  assert.equal(
    isTaskLike([{ role: "user", text: "Compare these three hotels including taxes and cancellation terms, never book anything" }]),
    true,
  );
  assert.equal(isTaskLike([{ role: "user", text: "hi" }], { toolCalls: ["click"] }), true);
  assert.equal(isTaskLike([{ role: "user", text: "hi" }], { toolCalls: ["get_page_text", "find_in_page"] }), false);
  assert.equal(isTaskLike([{ role: "user", text: "hi" }], { toolCalls: ["a", "b", "c"].map((tool) => ({ tool })) }), true);
  assert.equal(
    isTaskLike([
      { role: "user", text: "Tell me about this page." },
      { role: "user", text: "Never mention prices." },
    ]),
    true,
  );
});

test("started click then cancel is uncertain; secrets and paths are not stored", () => {
  let t = recordToolCall(null, { tool: "click", args: { role: "button", name: "Pay" }, phase: "start", callId: "1" });
  t = recordToolCall(t, { tool: "type", args: { text: "hunter2-SECRET", role: "textbox" }, phase: "start", callId: "2" });
  t = markInterrupted(t, "cancelled");
  assert.equal(t.steps[0].status, "uncertain");
  const all = JSON.stringify(t) + formatTaskBrief(t) + buildResumePrompt(t);
  assert.ok(!all.includes("hunter2-SECRET"));
  assert.ok(/outcome unknown/.test(formatTaskBrief(t)));
  assert.ok(/never repeated automatically/.test(buildResumePrompt(t)));
  t = recordToolCall(t, { tool: "click", phase: "ok", callId: "1" });
  assert.equal(t.steps[0].status, "done");
});

test("an ok click the page could not confirm stays uncertain and gains its role/name", () => {
  let t = recordToolCall(null, { tool: "click", args: { tabId: 3, ref: 7 }, phase: "start", callId: "c" });
  t = recordToolCall(t, { tool: "click", args: { tabId: 3, ref: 7, role: "button", name: "Send" }, phase: "ok", callId: "c", uncertain: true });
  assert.equal(t.steps.length, 1);
  assert.equal(t.steps[0].status, "uncertain");
  assert.match(t.steps[0].target, /button "Send"/);
  t = recordToolCall(t, { tool: "get_accessibility_tree", args: { tabId: 3 }, phase: "ok", callId: "r", uncertain: true });
  assert.equal(t.steps[1].status, "done"); // only actions can be uncertain
});

test("navigate stores host only", () => {
  const t = recordToolCall(null, { tool: "navigate", args: { url: "https://example.com/private/path?token=abc" }, phase: "ok", callId: "n" });
  assert.equal(t.steps[0].target, "example.com");
  assert.ok(!JSON.stringify(t).includes("token"));
  const s = recordSource(null, { kind: "tab", id: 4, url: "https://a.test/x?y=1" });
  assert.equal(s.sources[0].host, "a.test");
  assert.equal(recordSource(s, { kind: "tab", id: 4 }).sources.length, 1);
});

test("splitTaskProgress", () => {
  const body = "Partly done.\n\n```js\nlet a = 1;\n```\n\n```task-progress\ndone: read A\ndone: read B\nopen: price of C\nnext: open C\n```\n";
  const r = splitTaskProgress(body);
  assert.deepEqual(r.progress, { done: ["read A", "read B"], open: ["price of C"], next: "open C" });
  assert.ok(r.text.includes("```js") && !r.text.includes("task-progress"));
  assert.equal(splitTaskProgress(`${body}\nMay I click Next?`).text, r.text + "\n\nMay I click Next?");
  assert.deepEqual(splitTaskProgress("plain"), { text: "plain", progress: null });
});

test("brief stays bounded and keeps constraints", () => {
  let t = updateTaskFromMessages(null, [
    { role: "user", text: Array.from({ length: 50 }, (_, i) => `Never touch item ${i}.`).join(" ") },
  ]);
  for (let i = 0; i < 200; i += 1) t = recordToolCall(t, { tool: "get_page_text", args: { tabId: i }, phase: "ok", callId: `c${i}` });
  const brief = formatTaskBrief(t);
  assert.ok(brief.length <= TASK_BRIEF_MAX_CHARS);
  assert.ok(brief.includes("Never touch item 49."));
  const big = { ...t, constraints: Array.from({ length: 12 }, (_, i) => `Never ${i} ` + "x".repeat(590)) };
  const b2 = formatTaskBrief(big);
  assert.ok(b2.length <= TASK_BRIEF_MAX_CHARS);
  assert.ok(/constraint\(s\) omitted/.test(b2));
});

test("interruption mapping, completion, round trip, edited brief", () => {
  const m = { cancelled: "stopped", max_tokens: "length", error: "error", disconnect: "disconnect", restart: "restart" };
  for (const [k, v] of Object.entries(m)) assert.equal(markInterrupted(null, k).interruption.reason, v);
  const t = markInterrupted(null, "error", "boom");
  assert.equal(markCompleted(t).interruption, null);
  assert.deepEqual(JSON.parse(JSON.stringify(t)), t);
  assert.ok(buildResumePrompt({ ...t, brief: "MY EDITED BRIEF" }).includes("MY EDITED BRIEF"));
});

test("buildTaskHandoff: unchanged without taskBrief, carries brief within maxChars", () => {
  const msgs = [{ role: "user", text: "Hi." }, { role: "assistant", text: "Hello." }];
  assert.equal(buildTaskHandoff(msgs), "User: Hi.\n\nAssistant: Hello.");
  assert.ok(buildTaskHandoff(msgs, { taskBrief: "BRIEF-X" }).includes("BRIEF-X"));
  const t = updateTaskFromMessages(null, long);
  const out = buildTaskHandoff(long, { maxChars: 8000, taskBrief: formatTaskBrief(t) });
  assert.ok(out.length <= 8000);
  assert.ok(out.includes("Task state") && out.includes("Never submit the order."));
});

test("a dry-run action leaves no step behind: nothing was performed", () => {
  let t = recordToolCall(null, { tool: "click", args: { role: "button", name: "Submit order" }, phase: "start", callId: "d1" });
  assert.equal(t.steps.length, 1);
  t = recordToolCall(t, { tool: "click", args: { role: "button", name: "Submit order" }, phase: "ok", callId: "d1", dry: true });
  assert.equal(t.steps.length, 0);
  assert.ok(!formatTaskBrief(t).includes("Submit order"));
});

test("an over-long brief keeps the uncertain actions after the constraints are cut", () => {
  let t = recordToolCall(null, { tool: "click", args: { role: "button", name: "Pay now" }, phase: "start", callId: "u1" });
  t = { ...t, constraints: Array.from({ length: 12 }, (_, i) => `Never ${i} ` + "x".repeat(590)) };
  const brief = formatTaskBrief(t);
  assert.ok(brief.length <= TASK_BRIEF_MAX_CHARS);
  assert.match(brief, /Uncertain actions[^\n]*\n- click button "Pay now"/);
});
