// Reply: a message, or the part of it selected in the panel, goes with the next question as a quote.
import { test, expect } from "../fixtures";

const REPLY = "Quote this message in your next question";
const prompt = (ext: any) => ext.prompts().at(-1)!.blocks.map((b: any) => b.text ?? "").join("\n") as string;

test("Reply on an answer that just streamed quotes it once, as an earlier message, and can be dismissed", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("first question");
  const chip = panel.page.locator("#selection li");
  await panel.press(panel.assistant.last().getByRole("button", { name: REPLY }));
  await expect(chip).toContainText("Replying to: “echo(");
  await panel.askTimed("what do you mean?");
  const sent = prompt(ext);
  expect(sent).toContain('an earlier message in this chat:\n"""\necho(');
  expect(sent).toContain("what do you mean?");
  expect(sent).not.toContain("selected this text on the page");
  await expect(chip).toHaveCount(0); // used once
  await expect(panel.user.last().locator(".msg-text")).toHaveText("what do you mean?"); // the bubble shows what was typed
  await expect(panel.user.last().locator(".msg-quote")).toContainText("echo("); // and the quote it went with
  await panel.askTimed("and now?");
  expect(prompt(ext)).not.toContain('"""');

  await panel.press(panel.assistant.first().getByRole("button", { name: REPLY }));
  await panel.press(chip.getByRole("button", { name: "Don't include the quoted message" }));
  await expect(chip).toHaveCount(0);
  await panel.askTimed("without it");
  expect(prompt(ext)).not.toContain('"""');
  expect(panel.errors).toEqual([]);
});

test("on a chat reopened from history, Reply quotes just the text dragged over in that message, otherwise all of it", async ({ ext }) => {
  const whole = "alpha beta gamma delta epsilon zeta";
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed(whole);
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  await panel.press(panel.page.locator("#history-btn"));
  await panel.press(panel.page.locator("#history-list .history-item", { hasText: "alpha beta" }).locator(".history-item-main"));
  await panel.ready();
  await expect(panel.user).toHaveCount(1);
  await panel.page.bringToFront(); // the mouse goes to the tab in front
  const box = (await panel.user.first().locator(".msg-text").boundingBox())!;
  const y = box.y + box.height / 2;
  await panel.page.mouse.move(box.x + 1, y);
  await panel.page.mouse.down();
  await panel.page.mouse.move(box.x + box.width / 2, y, { steps: 4 });
  await panel.page.mouse.up();
  const part = await panel.page.evaluate(() => String(getSelection()).trim());
  expect(part.length).toBeGreaterThan(0);
  expect(part.length).toBeLessThan(whole.length);
  const chip = panel.page.locator("#selection li");
  await panel.user.first().getByRole("button", { name: REPLY }).click(); // a real click: the selection has to survive it
  await expect(chip).toContainText(`Replying to: “${part}”`);

  await panel.assistant.first().getByRole("button", { name: REPLY }).click(); // the selection is in another message
  await expect(chip).toContainText("Replying to: “echo(");

  // Selected right to the end of a message, the quote holds the message, not the labels of the buttons under it.
  await panel.page.evaluate(() => getSelection()!.selectAllChildren(document.querySelector("#messages .msg.assistant")!));
  await panel.assistant.first().getByRole("button", { name: REPLY }).click();
  await expect(chip).toContainText("Replying to: “echo(");
  await expect(chip).not.toContainText("Fork");
  expect(panel.errors).toEqual([]);
});

test("a quote has no tab: it outlives the tab leaving the chat and the page losing its selection, but not the chat", async ({ ext }) => {
  const alpha = await ext.openTab("/site/alpha.html");
  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();
  await panel.askTimed("hello");
  const chip = panel.page.locator("#selection li");
  await alpha.evaluate(() => getSelection()!.selectAllChildren(document.body));
  await expect(chip).toContainText("Selected:");
  await panel.press(panel.assistant.last().getByRole("button", { name: REPLY }));
  await expect(chip).toContainText("Replying to:");
  await alpha.evaluate(() => getSelection()!.removeAllRanges());
  await panel.page.waitForTimeout(800); // selection.js waits 250 ms, then tells the panel
  await expect(chip).toContainText("Replying to:");
  await panel.press(panel.chips.first().getByRole("button"));
  await expect(panel.chips).toHaveCount(0);
  await expect(chip).toContainText("Replying to:");
  await panel.press(panel.page.locator("#new-chat"));
  await expect(chip).toHaveCount(0);
  expect(panel.errors).toEqual([]);
});

test("text selected in an answer goes with the next question by itself, and only a click in the chat or × drops it", async ({ ext }) => {
  const alpha = await ext.openTab("/site/alpha.html");
  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();
  await panel.askTimed("alpha beta gamma delta epsilon zeta");
  await panel.page.bringToFront(); // the mouse goes to the tab in front
  const { mouse } = panel.page;
  const chip = panel.page.locator("#selection li");
  const answer = panel.assistant.first().locator("p").first();
  const drag = async (beyond = false) => {
    const box = (await answer.boundingBox())!;
    await mouse.move(box.x + 1, box.y + 8);
    await mouse.down();
    if (beyond) await mouse.move(box.x + 60, (await panel.page.locator("#composer").boundingBox())!.y + 20, { steps: 6 });
    else await mouse.move(box.x + 60, box.y + 8, { steps: 4 });
    await mouse.up();
    return panel.page.evaluate(() => String(getSelection()).trim());
  };

  const part = await drag();
  expect(part.length).toBeGreaterThan(0);
  await expect(chip).toContainText(`Selected: “${part}”`);
  await panel.page.locator("#input").click(); // ends the selection, but the text stays
  await alpha.evaluate(() => getSelection()!.removeAllRanges());
  await panel.page.waitForTimeout(600);
  await expect(chip).toContainText(`Selected: “${part}”`);
  await panel.askTimed("what does this mean?");
  expect(prompt(ext)).toContain(`an earlier message in this chat:\n"""\n${part}\n"""`);
  await expect(chip).toHaveCount(0); // used once
  await expect(panel.user.last().locator(".msg-quote")).toContainText(part);
  await panel.page.waitForTimeout(600);
  await expect(chip).toHaveCount(0);

  await panel.page.locator("#messages").evaluate((m) => { m.scrollTop = 0; });
  await drag();
  await expect(chip).toHaveCount(1);
  await answer.click(); // selecting nothing, as on a page
  await expect(chip).toHaveCount(0);

  await drag();
  await chip.getByRole("button", { name: "Don't include the selected text" }).click();
  await panel.page.waitForTimeout(600);
  await expect(chip).toHaveCount(0);

  // Dragged past the end of the chat, down to the message box. A drag that starts on selected text would move it instead.
  await panel.page.locator("#input").click();
  await drag(true);
  await expect(chip).toContainText("Selected: “echo(");
  const passage = await chip.locator("span").getAttribute("title");
  expect(passage).toContain("what does this mean?"); // the later messages it was dragged over
  expect(passage).not.toMatch(/Jump to latest|Fork/);

  // Selected to the end of the message: no button labels, and reading it does not set off more selection events.
  await panel.page.evaluate(() => {
    (window as any).changes = 0;
    document.addEventListener("selectionchange", () => { (window as any).changes++; });
    getSelection()!.selectAllChildren(document.querySelector("#messages .msg.assistant")!);
  });
  await expect(chip).toContainText("Selected: “Thinking");
  expect(await chip.locator("span").getAttribute("title")).not.toContain("Fork");
  await panel.page.waitForTimeout(1000);
  expect(await panel.page.evaluate(() => (window as any).changes)).toBeLessThan(4);
  expect(panel.errors).toEqual([]);
});
