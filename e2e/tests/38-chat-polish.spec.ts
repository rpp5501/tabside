// Chat polish: speaker roles, copy-whole-answer, Escape (Stop / close History), jump-to-latest.
import { test, expect, sleep } from "../fixtures";

test("speaker labels: You / Assistant containers are role=article, live and re-rendered from history", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("hello #md");
  await expect(panel.user.first()).toHaveAttribute("role", "article");
  await expect(panel.user.first()).toHaveAttribute("aria-label", "You");
  await expect(panel.assistant.last()).toHaveAttribute("role", "article");
  await expect(panel.assistant.last()).toHaveAttribute("aria-label", "Assistant");
  // openChat() re-renders the transcript from History: the labels must survive the round trip.
  await panel.press(panel.page.locator("#history-btn"));
  await panel.press(panel.page.locator("#history-list .history-item-main").first());
  await panel.ready();
  await expect(panel.user.first()).toHaveAttribute("role", "article");
  await expect(panel.assistant.last()).toHaveAttribute("role", "article");
});

test("copy answer: copies the raw markdown and shows Copied for ~1.5s (also from history)", async ({ ext }) => {
  const panel = await ext.openPanel();
  await ext.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(ext.url("")).origin }).catch(() => {});
  await panel.ready();
  await panel.askTimed("x #md");
  const btn = panel.assistant.last().locator("button.msg-copy");
  await expect(btn).toHaveAttribute("aria-label", "Copy answer");
  await panel.page.bringToFront();
  await btn.click();
  await expect(btn).toHaveText("Copied");
  const clip = await Promise.race([panel.page.evaluate(() => navigator.clipboard.readText()).catch(e => "ERR " + e), sleep(3000).then(() => "TIMEOUT (headless clipboard)")]);
  console.log("[clipboard answer]", clip);
  // Headless Chromium often has no readable clipboard: fall back to asserting the button feedback only.
  if (!/^(ERR|TIMEOUT)/.test(clip)) { expect(clip).toContain("# Heading One"); expect(clip).toContain("const answer = 42;"); }
  else console.log("[clipboard answer] read failed headless - asserted the Copied->Copy state change instead");
  await expect(btn).toHaveText("Copy", { timeout: 3000 });
  // A message re-rendered from History also gets the button.
  await panel.press(panel.page.locator("#history-btn"));
  await panel.press(panel.page.locator("#history-list .history-item-main").first());
  await expect(panel.assistant.last().locator("button.msg-copy")).toBeVisible();
});

test("Escape: stops a running turn in the composer, and closes History from anywhere in it", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.input.fill("count #slow");
  await panel.input.press("Enter");
  await expect(panel.stop).toBeVisible();
  await panel.input.press("Escape");
  await expect(panel.send).toBeVisible();
  await expect(panel.assistant.last()).toContainText("Stopped.");
  expect(ext.agent("session/cancel").length).toBeGreaterThan(0);
  // History: Escape closes it even when focus sits on a control inside the view.
  await panel.askTimed("greeting");
  await panel.press(panel.page.locator("#history-btn"));
  await expect(panel.page.locator("#history-view")).toBeVisible();
  await panel.page.locator("#history-search").press("Escape");
  await expect(panel.page.locator("#history-view")).toBeHidden();
});

test("jump to latest: appears when scrolled up, returns to the bottom and hides", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.page.setViewportSize({ width: 400, height: 420 });
  await panel.ready();
  await panel.askTimed(Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n\n"));
  const m = panel.messages;
  await expect.poll(() => m.evaluate(e => e.scrollHeight - e.clientHeight)).toBeGreaterThan(300);
  const jump = panel.page.locator("#jump-latest");
  await expect(jump).toBeHidden(); // at the bottom: auto-follow, no affordance
  await m.evaluate(e => { e.scrollTop = 0; e.dispatchEvent(new Event("scroll")); });
  await expect(jump).toBeVisible();
  await expect(jump).toHaveAttribute("aria-label", "Jump to latest");
  await panel.press(jump);
  await expect(jump).toBeHidden();
  await expect.poll(() => m.evaluate(e => e.scrollHeight - e.scrollTop - e.clientHeight)).toBeLessThan(40);
});
