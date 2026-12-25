// First run: nothing is connected or read before the user agrees, then the page leads to the helper setup.
import { test, expect } from "../fixtures";

const setup = (noHost: boolean) => ({ setup: { flags: {}, config: {}, sync: {}, noHost, consent: false, args: [] } });

async function openWelcome(ext: import("../fixtures").Ext) {
  await ext.openTab("/site/alpha.html");
  const page = await ext.context.newPage(); // a panel in a tab: tell the page it is not one
  await page.addInitScript(() => { if ((globalThis as any).chrome?.tabs) (globalThis as any).chrome.tabs.getCurrent = async () => undefined; });
  await page.goto(ext.url("panel.html"));
  await page.waitForURL(/welcome\.html/);
  return page;
}

test.describe("with the helper installed", () => {
  test.use(setup(false));
  test("the panel opens and the helper starts only after Agree, and only the first time", async ({ ext }) => {
    const page = await openWelcome(ext);
    await expect(page.locator("#consent")).toBeVisible();
    await page.waitForTimeout(500);
    expect(ext.nm("helper_launch")).toHaveLength(0);
    await page.locator("#agree").click();
    await page.waitForURL(/panel\.html/);
    await expect(page.locator("#attach-btn")).toBeEnabled({ timeout: 15_000 });
    await page.reload();
    await expect(page.locator("#attach-btn")).toBeEnabled({ timeout: 15_000 });
    expect(page.url()).toContain("panel.html");
  });
});

test.describe("without the helper", () => {
  test.use(setup(true));
  test("the panel's setup steps wait for the helper and then open the panel, and the banner leads back to them", async ({ ext }) => {
    const page = await openWelcome(ext);
    await page.locator("#agree").click();
    await expect(page.locator("#setup")).toBeVisible();
    await expect(page.locator("#download")).toHaveAttribute("href", /releases\/latest\/download\/tabside-setup\.cmd$/);
    ext.installHost();
    await page.waitForURL(/panel\.html/);
    await expect(page.locator("#attach-btn")).toBeEnabled({ timeout: 15_000 });
  });
  test("the panel offers setup when the helper is missing", async ({ ext }) => {
    const page = await openWelcome(ext);
    await page.evaluate(() => { localStorage.setItem("dataConsent", "yes"); location.replace("panel.html"); });
    await page.locator("#banner-setup").click();
    await expect(page.locator("#setup")).toBeVisible();
  });
  test("a tab opens after the install and ends with the button that opens the panel", async ({ ext }) => {
    const welcome = () => ext.context.pages().find(p => p.url().endsWith("/welcome.html"));
    await expect.poll(() => Boolean(welcome())).toBe(true);
    const page = welcome()!;
    await page.locator("#agree").click();
    await expect(page.locator("#setup")).toBeVisible();
    ext.installHost();
    await expect(page.locator("#ready")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("#open")).toBeEnabled();
  });
});
