// Several passages picked from earlier answers, each with a comment, go with one message.
import { test, expect } from "../fixtures";

const prompt = (ext: any) => ext.prompts().at(-1)!.blocks.map((b: any) => b.text ?? "").join("\n") as string;
// Selects words by their text, as a drag over them would.
const pick = (panel: any, words: string, n = 0) => panel.page.evaluate(([words, n]: [string, number]) => {
  const walk = document.createTreeWalker(document.querySelectorAll("#messages .msg.assistant")[n], NodeFilter.SHOW_TEXT);
  for (let t = walk.nextNode(); t; t = walk.nextNode()) {
    const at = t.data.indexOf(words);
    if (at >= 0) return getSelection()!.setBaseAndExtent(t, at, t, at + words.length);
  }
  throw new Error(`no "${words}"`);
}, [words, n]);

test("passages with comments collect in one chip, can be edited and deleted, and go as context with the next message", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.page.setViewportSize({ width: 420, height: 720 });
  await panel.askTimed("alpha beta gamma delta");
  await panel.askTimed("epsilon zeta eta theta");
  await panel.page.bringToFront();
  const { page } = panel;
  const live = page.locator("#selection li"), chip = page.locator("#passages"), list = page.locator("#passages-list"), marks = page.locator(".passage-mark");
  const comment = live.getByRole("button", { name: "Comment" });

  await pick(panel, "beta gamma");
  await expect(live).toContainText("Selected: “beta gamma”");
  await comment.click();
  await expect(live).toHaveCount(0);
  await expect(list.locator("textarea")).toBeFocused();
  await page.keyboard.type("q1");
  await page.keyboard.press("Enter");
  await expect(list).toBeHidden();
  await expect(page.locator("#input")).toBeFocused();
  await expect(chip).toContainText("q1 “beta gamma”");

  await pick(panel, "zeta eta", 1);
  await comment.click();
  await page.keyboard.type("q2");
  await page.keyboard.press("Enter");
  await pick(panel, "delta");
  await comment.click();
  await page.keyboard.type("gone");
  await page.keyboard.press("Escape");
  await expect(chip).toContainText("+2");
  await expect(marks).toHaveText(["1", "3", "2"]); // in the order of the chat
  await expect(panel.assistant.nth(1).locator(".passage-mark")).toHaveText("2");
  await page.locator("#passages-open").click();
  await expect(list.locator("li")).toHaveCount(3);
  await list.getByRole("button", { name: "Delete 3" }).click();
  await expect(marks).toHaveText(["1", "2"]);
  await list.getByRole("button", { name: "Edit 2" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(", shorter");
  await page.locator("#input").click(); // clicking away keeps what was typed
  await expect(list).toBeHidden();
  await page.locator("#passages-open").click();
  await expect(list.locator(".passage-comment")).toHaveText(["q1", "q2, shorter"]);

  await page.keyboard.press("Escape"); // from the chip
  await expect(list).toBeHidden();

  // A marker stays at its passage when the panel gets narrower.
  const off = () => page.evaluate(() => {
    const mark = document.querySelectorAll(".passage-mark")[1].getBoundingClientRect();
    const range = [...(CSS as any).highlights.get("passages")][1] as Range;
    return Math.abs(mark.top + 16 - range.getClientRects()[0].top);
  });
  expect(await off()).toBeLessThan(2);
  await page.setViewportSize({ width: 320, height: 720 });
  await expect.poll(off).toBeLessThan(2);

  await pick(panel, "theta", 1); // no comment: still goes along
  await expect(live).toContainText("theta");
  await page.locator("#input").click();
  await expect(page.locator("#send")).toBeEnabled(); // comments alone are a message
  await panel.askTimed("thanks");
  const sent = prompt(ext);
  expect(sent).toContain('1. From an earlier message in this chat:\n"""\nbeta gamma\n"""');
  expect(sent).toContain('2. From an earlier message in this chat:\n"""\nzeta eta\n"""');
  expect(sent).toContain('3. From an earlier message in this chat:\n"""\ntheta\n"""');
  expect(sent).toContain("1. q1\n2. q2, shorter\n\nthanks");
  await expect(chip).toBeHidden(); // used once
  await expect(marks).toHaveCount(0);
  await expect(panel.user.last().locator(".msg-quote")).toHaveText(["“1. beta gamma”", "“2. zeta eta”", "“3. theta”"]);
  await expect(panel.user.last().locator(".msg-text")).toHaveText("1. q1\n2. q2, shorter\n\nthanks");
  await panel.askTimed("and now?");
  expect(prompt(ext)).not.toContain('"""');
  expect(panel.errors).toEqual([]);
});

test("comments alone can be sent, text from a page can be one of the passages, and a new chat starts without them", async ({ ext }) => {
  const alpha = await ext.openTab("/site/alpha.html");
  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();
  const { page } = panel;
  const live = page.locator("#selection li"), chip = page.locator("#passages");
  await expect(panel.chips).toHaveCount(1);
  await alpha.evaluate(() => getSelection()!.selectAllChildren(document.querySelector("h1")!));
  await expect(live).toContainText("Selected: “Alpha”");
  await panel.press(live.getByRole("button", { name: "Comment" }));
  await expect(page.locator("#send")).toBeDisabled();
  await page.locator("#passages-list textarea").fill("what is this?");
  await expect(page.locator("#send")).toBeEnabled();
  const turns = ext.prompts().length;
  await panel.press(page.locator("#send"));
  await expect.poll(() => ext.prompts().length).toBe(turns + 1);
  await expect.poll(() => prompt(ext)).toMatch(/this passage from the page "Alpha Page" \(tab \d+\):\n"""\nAlpha\n"""\n\nwhat is this\?/);
  await expect(panel.user.last().locator(".msg-text")).toHaveText("what is this?");
  await panel.ready();

  await panel.press(panel.assistant.last().getByRole("button", { name: "Quote this message in your next question" }));
  await panel.press(live.getByRole("button", { name: "Comment" }));
  await expect(chip).toBeVisible();
  await expect(page.locator(".passage-mark")).toHaveCount(1);
  await panel.press(page.locator("#new-chat"));
  await expect(chip).toBeHidden();
  await expect(page.locator("#passages-list")).toBeHidden();
  expect(panel.errors).toEqual([]);
});
