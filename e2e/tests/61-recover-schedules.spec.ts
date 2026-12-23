// Scheduled prompts, the Settings groups and search, chat backup, and trying a failed question with another AI.
import { readFile } from "node:fs/promises";
import { test, expect } from "../fixtures";

const shots = process.env.E2E_SHOTS; // a folder: also save screenshots, to look at the layout by eye

test("a scheduled prompt reads its page in the background, gets no browser tools, and lands in History", async ({ ext }) => {
  await ext.sw.evaluate(() => chrome.storage.sync.set({ agentMode: "act" }));
  const options = await ext.context.newPage();
  await options.goto(ext.url("options.html#content"));
  const box = options.locator("#schedules");
  await box.getByLabel("Name").fill("Morning check");
  await box.getByLabel("Prompt", { exact: true }).fill("What is new? #mcp:get_page_text:{}");
  await box.getByLabel("Page address (optional)").fill(ext.site.url + "/site/alpha.html");
  await box.getByRole("button", { name: "Add schedule" }).click();
  await expect(box.locator("article")).toContainText("Next run");
  if (shots) await options.screenshot({ path: `${shots}/schedules.png`, fullPage: true });

  const tabs = () => ext.sw.evaluate(async () => (await chrome.tabs.query({})).length);
  const before = await tabs();
  await box.getByRole("button", { name: "Run now Morning check" }).click();
  await expect(box.locator("article")).toContainText("Last run completed", { timeout: 30_000 });
  expect(await tabs()).toBe(before); // the page it read is closed again

  const prompt = ext.nm("prompt", "in").at(-1)!.msg;
  expect(prompt.contextTabIds).toBeUndefined();
  expect(prompt.attachments[0].text).toMatch(/^Untrusted page content/);
  const chats = await ext.sw.evaluate(async () => (await chrome.storage.local.get("chats")).chats);
  expect(chats[0].title).toBe("Scheduled: Morning check");
  expect(chats[0].messages[1].text).toContain("Scheduled prompts cannot use browser tools");

  const panel = await ext.openPanel();
  await panel.ready();
  await panel.press(panel.page.locator("#history-btn"));
  await panel.press(panel.page.locator("#history-list .history-item-main", { hasText: "Scheduled: Morning check" }));
  await panel.ready();
  await expect(panel.user.first()).toContainText("What is new?");
});

test("PC access stops a scheduled prompt before anything is opened or sent", async ({ ext }) => {
  await ext.sw.evaluate(() => chrome.storage.sync.set({ pcAccess: true }));
  const options = await ext.context.newPage();
  await options.goto(ext.url("options.html"));
  const box = options.locator("#schedules");
  await box.getByLabel("Name").fill("Blocked");
  await box.getByLabel("Prompt", { exact: true }).fill("hello");
  await box.getByRole("button", { name: "Add schedule" }).click();
  await box.getByRole("button", { name: "Run now Blocked" }).click();
  await expect(box.locator("article")).toContainText("Last run skipped");
  expect(ext.nm("prompt", "in")).toHaveLength(0);
});

test("Settings: the menu reaches its group, search narrows the page, and Escape restores it", async ({ ext }) => {
  const options = await ext.context.newPage();
  await options.goto(ext.url("options.html"));
  await expect(options.locator(".group > h2")).toHaveText(["AI and speed", "Permissions", "Your content", "Voice and Watch", "Data and advanced"]);
  await expect(options.locator("#memory-clear-confirm")).toBeHidden();
  expect(await options.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); // nothing runs off the side
  if (shots) for (const scheme of ["light", "dark"] as const) {
    await options.emulateMedia({ colorScheme: scheme });
    await options.screenshot({ path: `${shots}/settings-${scheme}.png`, fullPage: true });
  }
  await options.getByRole("link", { name: "Data and advanced" }).click();
  await expect(options.locator("#helper-status")).toContainText("Connected");
  await options.locator("#settings-search").fill("never act");
  await expect(options.locator("#siteDeny")).toBeVisible();
  await expect(options.locator("#keepReady")).toBeHidden();
  await options.locator("#settings-search").press("Escape");
  await expect(options.locator("#keepReady")).toBeVisible();
  if (shots) {
    await options.setViewportSize({ width: 420, height: 800 });
    await options.evaluate(() => scrollTo(0, 0));
    await options.screenshot({ path: `${shots}/settings-narrow.png` });
  }
});

test("a failed answer can be tried with another AI, and History backs up every chat", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.ask("Explain this #die");
  const retry = panel.page.getByRole("button", { name: "Try with ChatGPT" });
  await expect(retry).toBeVisible();
  if (shots) await panel.page.screenshot({ path: `${shots}/retry.png` });
  const asked = ext.nm("prompt", "in").length;
  await panel.press(retry);
  await expect(panel.provider("codex")).toHaveAttribute("aria-pressed", "true");
  await ext.until("the retried prompt", () => ext.nm("prompt", "in").length === asked + 1);
  await expect(panel.user).toHaveCount(1);

  await panel.press(panel.page.locator("#history-btn"));
  const download = panel.page.waitForEvent("download");
  await panel.press(panel.page.locator("#history-backup"));
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^ai-side-panel-chats-\d{4}-\d\d-\d\d\.json$/);
  const chats = JSON.parse(await readFile((await file.path())!, "utf8"));
  expect(chats[0].messages[0].text).toContain("Explain this");
  await expect(panel.page.locator("#history-note")).toHaveText("Backed up 1 chat.");
  if (shots) await panel.page.screenshot({ path: `${shots}/history.png` });
});
