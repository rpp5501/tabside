// Wave 4: resumable task state (Resume task, not Continue, for an interrupted task), opt-in section focus for a narrow
// PDF question, an unchanged page view not sent twice, and the UI-help note with one look at the page.
import { test, expect, type Ext, type Panel, savedChats } from "../fixtures";

const images = (ext: Ext) => ext.prompts().at(-1)!.blocks.filter((b: any) => b.type === "image");
const resourceText = (ext: Ext) => ext.prompts().at(-1)!.blocks.filter((b: any) => b.type === "resource").map((b: any) => b.resource.text ?? "").join("\n");
const savedChat = async (panel: Panel) => (await savedChats(panel.page))[0];
const RESUME = "Resume the interrupted task from its saved state";

test("a stopped task offers Resume task instead of Continue; the user checks the brief and it is sent once", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  const first = await panel.askTimed("Compare the two plans step by step #progress");
  expect(first.text).toContain("Read plan A.");
  expect(first.text).not.toContain("task-progress"); // the note goes into the task state, not the answer
  expect((await savedChat(panel)).task.progress.next).toBe("read plan B pricing");

  await panel.input.fill("then check their prices #slow");
  await panel.input.press("Enter");
  await expect(panel.assistant.last()).toContainText("tick2", { timeout: 5_000 });
  await panel.press(panel.stop);
  await expect(panel.send).toBeVisible();
  await expect(panel.page.getByRole("button", { name: "Continue the answer where it stopped" })).toHaveCount(0);
  await panel.press(panel.assistant.last().getByRole("button", { name: RESUME }));

  const brief = panel.page.getByRole("textbox", { name: "Task brief to send" });
  await expect(brief).toHaveValue(/^Goal: Compare the two plans/);
  await expect(brief).toHaveValue(/Next step: read plan B pricing/);
  await expect(brief).toHaveValue(/Interrupted because: stopped/);
  await brief.fill(`${await brief.inputValue()}\nUser note: plan B is the annual one.`);
  const prompts = ext.prompts().length;
  await panel.press(panel.page.getByRole("group", { name: "Resume task" }).getByRole("button", { name: "Resume" }));
  await expect.poll(() => ext.prompts().length).toBe(prompts + 1);
  const sent = ext.prompts().at(-1)!.text;
  expect(sent).toContain("Resume the interrupted task below.");
  expect(sent).toContain("User note: plan B is the annual one.");
  expect(sent).toContain("never repeated automatically");
  await expect(panel.user.last()).toContainText("Resume the task from where it stopped.");
  await expect(panel.send).toBeVisible();
  await expect(panel.page.locator(".msg-resume")).toHaveCount(0);
  await expect(panel.page.locator(".resume-task")).toHaveCount(0);
  const chat = await savedChat(panel);
  expect(chat.task.interruption).toBeNull(); // the resumed turn finished
  expect(chat.task.brief).toBeNull(); // the edited brief went once and is not kept
  expect(chat.task.inFlight).toBeUndefined();
  expect(chat.messages.filter((m: any) => m.resume)).toHaveLength(1);
  expect(panel.errors).toEqual([]);
});

test("a task turn cut off by closing the panel is offered as Resume task after reopening", async ({ ext }) => {
  const first = await ext.openPanel();
  await first.ready();
  await first.input.fill("Research both plans, then compare them #slow");
  await first.input.press("Enter");
  await expect(first.assistant.last()).toContainText("tick2", { timeout: 5_000 });
  await first.page.close();

  const second = await ext.openPanel({ over: first.over });
  await expect(second.user.first()).toContainText("Research both plans");
  await expect(second.page.getByText("This task was interrupted.")).toBeVisible();
  await second.ready();
  await second.press(second.page.getByRole("button", { name: RESUME }));
  await expect(second.page.getByRole("textbox", { name: "Task brief to send" })).toHaveValue(/Interrupted because: restart/);
  await second.press(second.page.getByRole("group", { name: "Resume task" }).getByRole("button", { name: "Cancel" }));
  await expect(second.page.locator(".resume-task")).toHaveCount(0);
});

test("an unchanged page view is not sent twice in a chat; a changed view is", async ({ ext }) => {
  const media = await ext.openTab("/site/media.html");
  const panel = await ext.openPanel({ over: media });
  await panel.ready();
  await panel.askTimed("what is drawn on the slide?");
  expect(images(ext)).toHaveLength(1);
  await panel.askTimed("which way does the line go?");
  expect(images(ext)).toHaveLength(0);
  expect(ext.prompts().at(-1)!.text).toContain("is unchanged since the screenshot attached earlier in this chat");
  await media.evaluate(() => { document.querySelector("h1")!.textContent = "Lecture recording (slide 2)"; });
  await panel.askTimed("and now?");
  expect(images(ext)).toHaveLength(1);
  expect(ext.prompts().at(-1)!.text).not.toContain("is unchanged since the screenshot");
});

test("a question about the page's interface gets the UI-help note and one look at the page", async ({ ext }) => {
  const page = await ext.openTab("/site/alpha.html");
  const panel = await ext.openPanel({ over: page });
  await panel.ready();
  // convertToBlob waits for idle time in a page, seconds while the panel is hidden: the question must not wait for it.
  await panel.page.evaluate(() => { OffscreenCanvas.prototype.convertToBlob = () => new Promise(() => {}); });
  await panel.askTimed("where is the settings button on this page?");
  expect(ext.prompts().at(-1)!.text).toContain("Answer docs-first");
  expect(images(ext)).toHaveLength(1);
  await panel.askTimed("plain page question");
  expect(ext.prompts().at(-1)!.text).not.toContain("Answer docs-first");
  expect(images(ext)).toHaveLength(0); // an ordinary question on a text page sends no screenshot
});

test.describe("section focus (opt-in)", () => {
  test.use({ setup: { flags: {}, config: {}, sync: { focusSections: true }, noHost: false, args: [] } });

  test("a narrow question sends only that section and says so; Use whole document asks again with all of it", async ({ ext }) => {
    const pdf = await ext.openPdf(`${ext.site.url}/sample.pdf`);
    const panel = await ext.openPanel({ over: pdf });
    await panel.ready();
    await panel.askTimed("summarize 7.1");
    expect(resourceText(ext)).toContain("convex set");
    expect(resourceText(ext)).not.toContain("Support vector machines");
    const note = panel.page.locator(".msg.notice", { hasText: "Sent only" });
    await expect(note).toContainText("page 3");
    const prompts = ext.prompts().length;
    await panel.press(note.getByRole("button", { name: "Ask again with the whole document" }));
    await expect.poll(() => ext.prompts().length).toBe(prompts + 1);
    await expect(panel.send).toBeVisible();
    expect(ext.prompts().at(-1)!.text).toContain("summarize 7.1");
    expect(resourceText(ext)).toContain("Support vector machines");
  });
});
