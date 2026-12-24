// The AI providers group in Settings, and the tabs that depend on it.
import { test, expect } from "../fixtures";

const config = { providers: { gemini: undefined } }; // no stub, so the location from Settings decides
test.use({ setup: { flags: {}, config, sync: {}, noHost: false, args: [] } });

test("a saved key shows DeepSeek's tab in an open panel, and removing it hides the tab", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await expect(panel.provider("openrouter")).toHaveCount(0);
  await expect(panel.provider("nvidia")).toHaveCount(0);
  await expect(panel.provider("gemini")).toBeDisabled();

  const [options] = await Promise.all([ext.context.waitForEvent("page"), panel.press(panel.page.locator("#settings-btn"))]);
  await options.waitForURL(/options\.html/);
  const row = options.locator(".provider", { hasText: "DeepSeek" }).first();
  const key = row.locator("input");
  await expect(row).toContainText("No key");
  await expect(options.locator(".provider", { hasText: "Claude" }).first()).toContainText("Ready"); // the panel has a chat with it
  await expect(row.getByRole("button", { name: "Save key" })).toBeDisabled();
  await key.fill("bad key");
  await key.press("Enter");
  await expect(row.getByRole("alert")).toContainText("no spaces");
  await key.fill(" sk-test-1 ");
  await key.press("Enter");
  await expect(row).toContainText("Key saved");
  await expect(key).toHaveValue("");
  await expect(panel.provider("openrouter")).toBeEnabled();
  expect(ext.nm("settings", "in").at(-1)!.msg.openrouterKey).toBe("sk-test-1");

  await options.reload();
  await expect(row).toContainText("Key saved");
  expect(await options.content()).not.toContain("sk-test-1");
  expect(JSON.stringify(await ext.sw.evaluate(() => chrome.storage.sync.get(null)))).not.toContain("sk-test-1");
  await options.locator("#settings-search").fill("deepseek");
  await expect(row).toBeVisible();
  await expect(options.locator("#permissions")).toBeHidden();
  await options.locator("#settings-search").fill("");

  await panel.press(panel.provider("openrouter"));
  await panel.ask("hello");
  expect(await panel.answer()).toContain("hello");
  await row.getByRole("button", { name: "Remove key" }).click();
  await expect(row.getByRole("button", { name: "Keep key" })).toBeFocused();
  await options.keyboard.press("Escape");
  await expect(row.getByRole("button", { name: "Remove key" })).toBeFocused();
  await options.keyboard.press("Enter");
  await row.getByRole("button", { name: "Confirm" }).click();
  await expect(row).toContainText("No key");
  await expect(panel.provider("openrouter")).toHaveCount(0);
  await expect(panel.page.locator("#signin-text")).toHaveText("DeepSeek V4.1 Flash needs an API key.");
  await panel.input.fill("still there?");
  await expect(panel.send).toBeDisabled();
  await key.fill("sk-test-2");
  await key.press("Enter");
  await expect(panel.page.locator("#signin")).toBeHidden();
  await panel.ask("again");
  await expect(panel.messages).toContainText(/echo\([^)]*\)[\s\S]*again/);
  expect(panel.errors).toEqual([]);
});

test("the Gemini location is checked before it replaces the old one", async ({ ext }) => {
  const options = await ext.context.newPage();
  await options.goto(ext.url("options.html"));
  const row = options.locator(".provider", { hasText: "Gemini" }).first();
  const path = row.locator("input");
  await expect(row).toContainText("Not found");
  await path.fill(`"${process.execPath}"`);
  await path.press("Enter");
  await expect(row).toContainText("Installed");
  await expect(path).toHaveValue(process.execPath);
  await path.fill("/nowhere/agy.exe");
  await path.press("Enter");
  await expect(row.getByRole("alert")).toHaveText("No program at that location. Check the path and save again.");
  await expect(row).toContainText("Installed");
  expect((await ext.sw.evaluate(() => chrome.storage.local.get("geminiPath"))).geminiPath).toBe(process.execPath);
});

test("the header and the settings page fit narrow windows", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.page.setViewportSize({ width: 280, height: 600 });
  const tops = await panel.page.locator("header :is(#controls-toggle, .icon-btn)").evaluateAll(all => all.map(b => Math.round(b.getBoundingClientRect().top)));
  expect(tops).toHaveLength(5);
  expect(new Set(tops).size).toBe(1);
  const options = await ext.context.newPage();
  await options.setViewportSize({ width: 400, height: 800 });
  await options.goto(ext.url("options.html"));
  await expect(options.locator(".provider")).not.toHaveCount(0);
  expect(await options.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(400);
});
