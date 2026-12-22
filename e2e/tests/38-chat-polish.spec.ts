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

test("answer styles: /adhd stays on for the chat, is sent once to the AI, and can be turned off from its chip", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.input.fill("/adhd");
  const options = panel.page.locator("#mentions li[role=option]");
  await expect(options).toHaveText(["ADHD-friendly answers — stays on for this chat"]);
  await panel.input.press("Enter");
  await expect(panel.input).toHaveValue(""); // switched on, not typed into the message
  const chip = panel.page.locator("#styles li");
  await expect(chip).toHaveText(/ADHD-friendly answers/);
  const text = () => ext.prompts().at(-1)!.blocks.map((b: any) => b.text ?? "").join("\n");
  await panel.input.fill("first question #slow");
  await panel.input.press("Enter");
  await expect(panel.page.locator("#outgoing")).toContainText("your answer style");
  await panel.answer();
  expect(text()).toContain("<answer-style>");
  expect(text()).toContain("The reader has ADHD");
  await panel.askTimed("second question");
  expect(text(), "sent once per chat, not with every message").not.toContain("<answer-style>");
  await panel.press(chip.getByRole("button", { name: "Turn off ADHD-friendly answers" }));
  await expect(chip).toHaveCount(0);
  await panel.askTimed("third question");
  expect(text()).toContain("no longer apply");
  expect(panel.errors).toEqual([]);
});

test("collapsed controls: one slim row with the current AI, expands and remembers the choice", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  const toggle = panel.page.locator("#controls-toggle");
  await expect(toggle).toHaveAttribute("aria-expanded", "true"); // the harness starts expanded
  await panel.press(toggle);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(panel.page.locator("#providers")).toBeHidden();
  await expect(panel.page.locator("#controls-summary")).toHaveText(/^Claude/);
  expect(await panel.page.locator("header").evaluate(e => e.getBoundingClientRect().height)).toBeLessThan(44);
  const again = await ext.openPanel();
  await again.ready();
  await expect(again.page.locator("#controls-toggle")).toHaveAttribute("aria-expanded", "false"); // remembered
  await again.press(again.page.locator("#controls-toggle"));
  await expect(again.page.locator("#providers")).toBeVisible();
});

test("the message box is resized by its handle (drag or arrow keys), remembered, still grows with text, and double-click resets it", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  const height = (p = panel) => p.input.evaluate((e: HTMLElement) => e.offsetHeight);
  const handle = panel.page.locator("#composer-resize");
  const start = await height();
  expect(start).toBeLessThan(40); // one line
  const drag = async (dy: number) => {
    const b = (await handle.boundingBox())!, x = b.x + b.width / 2, y = b.y + b.height / 2;
    await panel.page.mouse.move(x, y); await panel.page.mouse.down(); await panel.page.mouse.move(x, y + dy, { steps: 4 }); await panel.page.mouse.up();
  };
  await drag(-100);
  expect(Math.abs(await height() - (start + 100))).toBeLessThanOrEqual(2);
  await handle.press("ArrowUp");
  const set = await height();
  expect(Math.abs(set - (start + 120))).toBeLessThanOrEqual(2);
  await expect(handle).toHaveAttribute("aria-valuenow", String(set));

  const again = await ext.openPanel();
  await again.ready();
  await expect.poll(() => height(again)).toBe(set); // remembered

  await drag(-5000); // never swallows the conversation
  expect(await height()).toBeLessThanOrEqual(Math.ceil(await panel.page.evaluate(() => innerHeight * 0.6)));
  await handle.dblclick();
  expect(await height()).toBe(start);
  await panel.input.fill("line\n".repeat(30));
  expect(await height()).toBe(140); // automatic growth stops here; the rest scrolls
});
