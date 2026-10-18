import { test, expect, metric } from "../fixtures";

test("20 KB in 64-byte chunks at 150 chunks/s stays close to the agent", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.input.fill("#stream-perf");
  await panel.arm();
  await panel.input.press("Enter");
  const marks = await panel.turnMarks(30_000);
  const end = ext.agent("stream-end").at(-1)!;
  const frames = ext.nm("text_delta", "out");
  metric("streaming", "20 KB / 64 B @150/s: text frames", frames.length, "frames");
  metric("streaming", "20 KB / 64 B @150/s: panel lag", marks.done - end.t);
  metric("streaming", "20 KB / 64 B @150/s: agent duration", (end as any).elapsed);
  expect(frames.map(r => r.msg.text).join("")).toBe("0123456789abcdef".repeat(1280));
  await expect(panel.assistant.last().locator(".md")).toHaveText("0123456789abcdef".repeat(1280));
  expect(frames.length).toBeLessThan(100);
  expect(marks.done - end.t).toBeLessThan(1500);
});
