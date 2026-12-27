// Feature 11: Options page toggles are saved and reach the helper.
import { test, expect } from "../fixtures";

test("toggles on the Options page are stored, shown again after reload, and sent to the running helper", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  expect(ext.nm("settings", "in").at(-1)!.msg).toMatchObject({ pcAccess: false, autoAllowReadTools: true, agentMode: "guide" }); // defaults on connect

  const options = await ext.context.newPage();
  await options.goto(ext.url("options.html"));
  await expect(options.locator("#pcAccess")).not.toBeChecked();
  await expect(options.locator("#autoAllowReadTools")).toBeChecked();
  await expect(options.locator("#keepReady")).toHaveValue("1m");

  await options.locator("#pcAccess").check();
  await expect(options.locator("#status")).toHaveText("Saved");
  await ext.until("pcAccess frame", () => ext.nm("settings", "in").at(-1)!.msg.pcAccess === true);
  await options.locator("#autoAllowReadTools").uncheck();
  await ext.until("autoAllow frame", () => ext.nm("settings", "in").at(-1)!.msg.autoAllowReadTools === false);
  expect(ext.nm("settings", "in").at(-1)!.msg).toEqual({ type: "settings", pcAccess: true, autoAllowReadTools: false, externalMcp: false, agentMode: "guide", keepReady: "1m" });
  await options.locator("#keepReady").selectOption("always");
  expect(await ext.sw.evaluate(() => chrome.storage.sync.get(null))).toMatchObject({ pcAccess: true, autoAllowReadTools: false, keepReady: "always" });

  await options.reload();
  await expect(options.locator("#pcAccess")).toBeChecked();
  await expect(options.locator("#autoAllowReadTools")).not.toBeChecked();
  await expect(options.locator("#keepReady")).toHaveValue("always");
});

test("with the panel closed, saved settings are sent when the helper next connects", async ({ ext }) => {
  await ext.sw.evaluate(() => chrome.storage.sync.set({ pcAccess: true, autoAllowReadTools: false }));
  const panel = await ext.openPanel();
  await panel.ready();
  expect(ext.nm("settings", "in")[0].msg).toEqual({ type: "settings", pcAccess: true, autoAllowReadTools: false, externalMcp: false, agentMode: "guide", keepReady: "1m" });
});

test("keepReady 'always' keeps the helper after the panel closes", async ({ ext }) => {
  await ext.sw.evaluate(() => chrome.storage.sync.set({ keepReady: "always" }));
  const panel = await ext.openPanel();
  await panel.ready();
  const pid = ext.helperPid();
  await panel.page.close();
  await new Promise(r => setTimeout(r, 1500));
  expect(ext.helperPid()).toBe(pid);
});

test("a color theme changes the open panel and Settings at once, and is there from the first draw after reload", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  const html = panel.page.locator("html");
  await expect(html).not.toHaveAttribute("data-theme");
  const options = await ext.context.newPage();
  await options.goto(ext.url("options.html"));
  const color = (page: typeof options) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const before = [await color(panel.page), await color(options)];

  await options.locator("#theme").selectOption("nord");
  await expect(html).toHaveAttribute("data-theme", "nord");
  await expect.poll(() => color(panel.page)).toBe("rgb(46, 52, 64)");
  await expect.poll(() => color(options)).toBe("rgb(46, 52, 64)");

  // Read as the document finishes parsing, before chrome.storage can have answered.
  await options.addInitScript(() => { new MutationObserver((_, o) => { if (document.body) { (window as any).firstTheme = document.documentElement.dataset.theme; o.disconnect(); } }).observe(document, { childList: true, subtree: true }); });
  await options.reload();
  expect(await options.evaluate(() => (window as any).firstTheme)).toBe("nord");
  await expect(options.locator("#theme")).toHaveValue("nord");

  await options.locator("#theme").selectOption("default");
  await expect(html).not.toHaveAttribute("data-theme");
  await expect.poll(async () => [await color(panel.page), await color(options)]).toEqual(before);
});
