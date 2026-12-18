// Feature 16: Skills (saved prompts) - "/" picker in the composer, managed on the Options page.
import { test, expect } from "../fixtures";

test("typing / opens the skills picker, filters, and inserts the prompt (keyboard and mouse)", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  const list = panel.page.locator("#mentions");
  const options = list.locator("li[role=option]");

  await panel.input.fill("/");
  await expect(list).toBeVisible();
  await expect(list).toHaveAttribute("aria-label", "Skills");
  await expect(options).toHaveText(["Summarize this page", "Key points", "Explain simply", "Translate to English", "Compare open tabs", "Find dates and deadlines", "Flashcards from this page", "Extract a table", "Digest this paper", "Study guide from this lecture", "Exam prep from graded work", "Quick refresher", "Practice on new problems", "Quiz me on this page", "Make it sound human", "Review this draft", "ADHD-friendly answers — stays on for this chat", "Study mode — stays on for this chat"]);

  // filter; Enter picks and replaces the "/query"
  await panel.input.fill("");
  await panel.input.pressSequentially("/key");
  await expect(options).toHaveText(["Key points"]);
  await panel.input.press("Enter");
  await expect(list).toBeHidden();
  await expect(panel.input).toHaveValue("List the key points of this page as concise bullets.");
  await expect(panel.user).toHaveCount(0); // inserted, not sent

  // arrow keys wrap and move aria-activedescendant; Escape closes without changing the text
  await panel.input.fill("/");
  await expect(options).toHaveCount(18);
  await panel.input.press("ArrowDown");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(panel.input).toHaveAttribute("aria-activedescendant", "mention-1");
  await panel.input.press("ArrowUp");
  await panel.input.press("ArrowUp");
  await expect(options.last()).toHaveAttribute("aria-selected", "true");
  await panel.input.press("Escape");
  await expect(list).toBeHidden();
  await expect(panel.input).toHaveValue("/");

  // Tab picks; {selection} is filled from the text before the slash
  await panel.input.fill("quantum tunnelling /explain");
  await expect(options).toHaveText(["Explain simply"]);
  await panel.input.press("Tab");
  await expect(panel.input).toHaveValue("Explain quantum tunnelling in simple terms, as if to someone new to the topic.");

  // placeholder with nothing before the slash is removed; a slash inside a word does not open the picker
  await panel.input.fill("/explain");
  await expect(options).toHaveText(["Explain simply"]);
  await panel.input.press("Enter");
  await expect(panel.input).toHaveValue("Explain  in simple terms, as if to someone new to the topic.");
  await panel.input.fill("a/b");
  await expect(list).toBeHidden();

  // a draft typed before the slash is what Review this draft reviews
  await panel.input.fill("Our results is good. /review");
  await expect(options).toHaveText(["Review this draft"]);
  await panel.input.press("Enter");
  await expect(panel.input).toHaveValue(/candid expert editor[\s\S]*\n\nOur results is good\.$/);

  // mouse
  await panel.input.fill("/compare");
  await expect(options).toHaveText(["Compare open tabs"]);
  await options.first().click();
  await expect(panel.input).toHaveValue(/^Compare the open tabs/);
  await expect(panel.send).toBeEnabled();
  expect(panel.errors).toEqual([]);
});

test("a custom skill added on the Options page appears in the panel; hiding, editing and deleting update it", async ({ ext }) => {
  const options = await ext.context.newPage();
  await options.goto(ext.url("options.html"));
  await options.locator("#skill-name").fill("Haiku <b>it</b>");
  await options.locator("#skill-prompt").fill("Write a haiku about {selection}");
  await options.locator("#skill-save").click();
  await expect(options.locator("#skills-list li", { hasText: "Haiku <b>it</b>" })).toBeVisible(); // shown as text, not markup
  await expect(options.locator("#skills-list b")).toHaveCount(0);

  // hide a built-in (built-ins have no Delete button)
  const builtin = options.locator("#skills-list li", { hasText: "Key points" });
  await expect(builtin.getByRole("button", { name: /Delete/ })).toHaveCount(0);
  await builtin.getByRole("button", { name: "Hide Key points" }).click();

  const panel = await ext.openPanel();
  await panel.ready();
  await panel.input.fill("/");
  const items = panel.page.locator("#mentions li[role=option]");
  await expect(items).toHaveCount(18); // 17 remaining built-ins + custom
  await expect(items.last()).toHaveText("Haiku <b>it</b>");
  await expect(items.filter({ hasText: "Key points" })).toHaveCount(0);
  await panel.input.fill("cats /haiku");
  await expect(items).toHaveText(["Haiku <b>it</b>"]);
  await panel.input.press("Enter");
  await expect(panel.input).toHaveValue("Write a haiku about cats");

  // edit, then delete, then un-hide
  await options.locator("#skills-list li", { hasText: "Haiku" }).getByRole("button", { name: /^Edit/ }).click();
  await options.locator("#skill-name").fill("Poem");
  await options.locator("#skill-save").click();
  await expect(options.locator("#skills-list li", { hasText: "Poem" })).toBeVisible();
  await options.locator("#skills-list li", { hasText: "Poem" }).getByRole("button", { name: "Delete Poem" }).click();
  await expect(options.locator("#skills-list li", { hasText: "Poem" })).toHaveCount(0);
  await options.locator("#skills-list li", { hasText: "Key points" }).getByRole("button", { name: "Show Key points" }).click();

  await panel.input.fill("");
  await panel.input.fill("/");
  await expect(items).toHaveCount(18);
  await expect(items.filter({ hasText: "Poem" })).toHaveCount(0);
  await expect(items.filter({ hasText: "Key points" })).toHaveCount(1);
});

test("a storage failure on the Options page is shown, not swallowed", async ({ ext }) => {
  const options = await ext.context.newPage();
  await options.goto(ext.url("options.html"));
  await options.evaluate(() => { chrome.storage.sync.set = async () => { throw new Error("QUOTA_BYTES_PER_ITEM quota exceeded"); }; });
  await options.locator("#skill-name").fill("Big");
  await options.locator("#skill-prompt").fill("x");
  await options.locator("#skill-save").click();
  await expect(options.locator("#skill-error")).toContainText("sync storage is full");
});
