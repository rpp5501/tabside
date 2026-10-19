// Same saved transcript and stub adapter before/after; no live inference or artificial delays.
import { test, expect, metric } from "../fixtures";

for (let sample = 1; sample <= 3; sample++) test(`large history resumes with all evidence and saved settings / sample ${sample}`, async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("seed saved history");
  const remote = ext.nm("session_started", "out").at(-1)!.msg.remoteSessionId;
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  const messages = Array.from({ length: 18 }, (_, n) => [
    { role: "user", text: `Question ${n}: preserve 東京 😀 and all evidence.`, time: n * 2 },
    { role: "assistant", text: `## Evidence ${n}\n\n` + Array.from({ length: 120 }, (_, i) =>
      `- **Fact ${n}.${i}**: original evidence with a [source](https://example.test/${n}/${i}) and exact value ${n * 120 + i}.`).join("\n") +
      `\n\nRead [p. 2].\n\n\`\`\`js\nconst result = ${n};\n\`\`\`\n\nEND_EVIDENCE_${n}`, time: n * 2 + 1 },
  ]).flat();
  await ext.sw.evaluate(async ({ remote, messages }) => {
    const { chats } = await chrome.storage.local.get("chats");
    const saved = chats.find((c: any) => c.remoteSessionId === remote);
    saved.title = "large evidence history";
    saved.messages = messages;
    saved.docUrl = "file:///C:/synthetic-paper.pdf";
    await chrome.storage.local.set({ chats, "config:claude:model": "claude-large", "config:claude:effort": "high" });
  }, { remote, messages });
  await panel.press(panel.page.locator("#history-btn"));
  await expect(panel.page.locator("#history-view")).toBeVisible();
  await panel.page.evaluate(() => {
    const w = window as any;
    w.__historyOverlap = { start: 0, rendered: 0 };
    document.addEventListener("click", event => {
      if ((event.target as Element).closest(".history-item-main")) {
        w.__aisp.ready = 0;
        w.__historyOverlap.start = Date.now();
      }
    }, true);
    new MutationObserver(() => {
      if (w.__historyOverlap.start && !w.__historyOverlap.rendered && document.querySelectorAll("#messages .msg.assistant").length === 18)
        w.__historyOverlap.rendered = Date.now();
    }).observe(document.getElementById("messages")!, { subtree: true, childList: true });
  });
  const before = ext.nm().length;
  await panel.press(panel.page.locator("#history-list .history-item", { hasText: "large evidence history" }).locator(".history-item-main"));
  await panel.ready();
  const marks = await panel.page.evaluate(() => ({ ...(window as any).__historyOverlap, ready: (window as any).__aisp.ready }));
  const acquisition = ext.nm().slice(before).find(r => r.dir === "in" && r.msg.type === "resume_session")!;
  expect(acquisition.msg.remoteSessionId).toBe(remote);
  metric("history overlap", `click -> helper resume request / sample ${sample}`, acquisition.t - marks.start);
  metric("history overlap", `click -> transcript rendered / sample ${sample}`, marks.rendered - marks.start);
  metric("history overlap", `click -> usable / sample ${sample}`, marks.ready - marks.start);
  metric("history overlap", `transcript rendering overlapped after helper request / sample ${sample}`, Math.max(0, marks.rendered - acquisition.t));
  await expect(panel.user).toHaveCount(18);
  await expect(panel.assistant).toHaveCount(18);
  for (let n = 0; n < 18; n++) {
    await expect(panel.assistant.nth(n)).toContainText(`END_EVIDENCE_${n}`);
    await expect(panel.assistant.nth(n).locator('a[href="file:///C:/synthetic-paper.pdf#page=2"]')).toHaveCount(1);
  }
  await expect(panel.page.locator("#config-opt-model")).toHaveValue("claude-large");
  await expect(panel.page.locator("#config-opt-effort")).toHaveValue("high");
  await expect(panel.chips).toHaveCount(1);
  const answer = await panel.askTimed("Continue with all original evidence.");
  expect(answer.text).toContain("echo(claude claude-large high)");
  const prompt = ext.nm("prompt", "in").at(-1)!.msg;
  expect(prompt.text).toBe("Continue with all original evidence.");
  expect(prompt.contextTabIds).toHaveLength(1);
  expect(ext.agent("session/prompt").at(-1)!.params.sessionId).toBe(remote);
  const stored = await ext.sw.evaluate(async remote => (await chrome.storage.local.get("chats")).chats.find((c: any) => c.remoteSessionId === remote), remote);
  expect(stored.messages.slice(0, messages.length)).toEqual(messages);
  expect(panel.errors).toEqual([]);
});
