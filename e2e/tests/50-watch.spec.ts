// "Watch this tab": the panel checks a tab on a timer, but asks a model only when the page text really changed.
// The interval is shortened through chrome.storage.local.watchTestIntervalMs (Options bottoms out at 30 s).
import { test, expect, type Ext, type Panel } from "../fixtures";

const checks = (ext: Ext) => ext.prompts().filter(p => p.text.includes("[Watch check]"));
const settle = (ms: number) => new Promise(r => setTimeout(r, ms));
const badge = (panel: Panel) => panel.page.evaluate(() => chrome.action.getBadgeText({}));

async function start(ext: Ext, panel: Panel, page: any, condition: string) {
  await panel.page.evaluate(() => chrome.storage.local.set({ watchTestIntervalMs: 600 }));
  await panel.ask(`/watch ${condition}`);
  await expect(panel.page.locator("#watch-bar")).toBeVisible();
}

test("watch: no model call while the page is unchanged or only a clock ticks; one per real change; MET posts, badges and ends it", async ({ ext }) => {
  const page = await ext.openTab("/site/watch.html");
  const panel = await ext.openPanel({ over: page });
  await panel.ready();
  await start(ext, panel, page, "the grade posts");
  await expect(panel.page.locator("#watch-text")).toContainText("Watching “Gradebook”: the grade posts");
  await expect(panel.page.locator("#watch-text")).toContainText("only while this panel is open");
  expect(ext.nm("prompt", "out").length).toBe(0); // "/watch ..." is a command, not a question

  await expect.poll(() => checks(ext).length).toBe(1); // the first look: a condition that already holds is reported
  expect(checks(ext)[0].text).toContain("Condition: the grade posts");
  await expect(panel.messages).toContainText("Watch check: not met yet");
  expect(await panel.assistant.filter({ hasText: /^NOT MET/ }).count()).toBe(0); // the reply is read, not shown as a message

  await settle(2000); // several intervals, page unchanged
  expect(checks(ext).length).toBe(1);
  await page.evaluate(() => { document.getElementById("clock")!.textContent = "11:42:59 PM"; }); // noise
  await settle(2000);
  expect(checks(ext).length).toBe(1);

  await page.evaluate(() => { document.getElementById("grade")!.textContent = "Grade: being graded"; });
  await expect.poll(() => checks(ext).length).toBe(2);
  expect(checks(ext)[1].text).toContain("Grade: being graded");
  await settle(1500);
  expect(checks(ext).length).toBe(2);
  await expect(panel.page.locator("#watch-bar")).toBeVisible(); // NOT MET keeps watching
  expect(await badge(panel)).toBe("");

  await page.evaluate(() => { document.getElementById("grade")!.textContent = "Grade: 92"; });
  await expect(panel.messages).toContainText("Condition met: the grade is posted");
  await expect(panel.page.locator("#watch-bar")).toBeHidden();
  expect(await badge(panel)).toBe("✓");
  await expect(panel.messages.getByRole("button", { name: /Show “Gradebook”/ })).toBeVisible();
  await settle(1500);
  expect(checks(ext).length).toBe(3); // the watch ended
  expect(panel.errors).toEqual([]);
});

test("watch: Stop ends it; the chip comes back with a reopened panel; Chrome's on-device model is used when it is ready", async ({ ext }) => {
  const page = await ext.openTab("/site/watch.html");
  const panel = await ext.openPanel({ over: page });
  await panel.ready();
  await panel.input.fill("hello"); await panel.input.press("Enter"); await panel.answer(); // a saved chat, so a reopened panel restores it
  await start(ext, panel, page, "the grade posts");
  await expect.poll(() => checks(ext).length).toBe(1);

  await panel.page.reload();
  await expect(panel.page.locator("#watch-text")).toContainText("Watching “Gradebook”: the grade posts"); // from the saved chat
  await panel.ready();
  await settle(1500);
  expect(checks(ext).length).toBe(1); // resumed without a new check: nothing changed

  await page.evaluate(() => { document.getElementById("grade")!.textContent = "Grade: 71"; });
  await expect.poll(() => checks(ext).length).toBe(2);
  await expect(panel.messages).toContainText("Condition met"); // the stub reads the grade as posted

  // On-device Prompt API: no agent turn at all.
  await panel.page.evaluate(() => {
    (window as any).__asked = [];
    (window as any).LanguageModel = {
      availability: async () => "available",
      create: async () => ({ prompt: async (p: string) => { (window as any).__asked.push(p); return /Grade: 100/.test(p) ? "MET: it says 100" : "NOT MET"; }, destroy() {} }),
    };
  });
  await page.evaluate(() => { document.getElementById("grade")!.textContent = "Grade: pending"; });
  await panel.ask("/watch the grade is 100");
  await expect.poll(() => panel.page.evaluate(() => (window as any).__asked.length)).toBe(1);
  await page.evaluate(() => { document.getElementById("grade")!.textContent = "Grade: 100"; });
  await expect(panel.messages).toContainText("Condition met: it says 100");
  expect(checks(ext).length).toBe(2); // the on-device model did the work

  // Stop.
  await page.evaluate(() => { document.getElementById("grade")!.textContent = "Grade: pending"; });
  await panel.ask("/watch the grade posts again");
  await expect(panel.page.locator("#watch-bar")).toBeVisible();
  await panel.press(panel.page.locator("#watch-stop"));
  await expect(panel.page.locator("#watch-bar")).toBeHidden();
  await expect(panel.messages).toContainText("Stopped watching");
  const n = checks(ext).length, d = await panel.page.evaluate(() => (window as any).__asked.length);
  await page.evaluate(() => { document.getElementById("grade")!.textContent = "Grade: changed"; });
  await settle(1800);
  expect(checks(ext).length).toBe(n);
  expect(await panel.page.evaluate(() => (window as any).__asked.length)).toBe(d);
  expect(panel.errors).toEqual([]);
});
