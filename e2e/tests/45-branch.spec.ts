// Edit a sent message, or fork a chat after an answer: both open a branch (a new chat with the earlier messages) and the
// model gets those messages once, as a transcript in the first prompt.
import { test, expect } from "../fixtures";

const prompt = (ext: any) => ext.prompts().at(-1)!.blocks.map((b: any) => b.text ?? "").join("\n") as string;

test("Edit opens a branch before the message with its text in the composer; the model gets the earlier turns once", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("first question");
  await panel.askTimed("second question");
  await panel.press(panel.user.nth(1).getByRole("button", { name: "Edit this message in a new branch" }));
  await expect(panel.input).toHaveValue("second question");
  await expect(panel.user).toHaveCount(1);
  await expect(panel.assistant).toHaveCount(1);
  await panel.ready();
  await panel.askTimed("second question, edited");
  const sent = prompt(ext);
  expect(sent).toContain("<earlier-conversation>");
  expect(sent).toContain("User: first question");
  expect(sent).not.toContain("User: second question");
  await expect(panel.user.last().locator(".msg-text")).toHaveText("second question, edited"); // the bubble shows only what was typed
  await panel.askTimed("third question");
  expect(prompt(ext)).not.toContain("<earlier-conversation>"); // once only: the new session has it now
  expect(await panel.history()).toEqual(expect.arrayContaining(["first question (branch)", "first question"]));
  expect(panel.errors).toEqual([]);
});

test("Fork continues from an answer in a new chat and leaves the original untouched", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("alpha");
  await panel.askTimed("beta");
  await panel.press(panel.assistant.first().getByRole("button", { name: "Continue from here in a new branch" }));
  await expect(panel.user).toHaveCount(1);
  await expect(panel.input).toHaveValue("");
  await panel.ready();
  await panel.askTimed("gamma");
  expect(prompt(ext)).toContain("User: alpha");
  expect(prompt(ext)).not.toContain("User: beta");
  const titles = await panel.history();
  expect(titles).toEqual(expect.arrayContaining(["alpha (branch)", "alpha"]));
  expect(panel.errors).toEqual([]);
});
