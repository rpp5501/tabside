// Feature 51: per-site notes (sync) and capped local memory (off by default).
import { test, expect } from "../fixtures";

test("site notes: Options validation, panel editor, chip, prompt injection, and Don't include", async ({ ext }) => {
  const options = await ext.context.newPage();
  await options.goto(ext.url("options.html"));

  // Host validation rejects schemes and paths in plain words.
  await options.locator("#site-note-host").fill("https://example.com");
  await options.locator("#site-note-text").fill("some note");
  await options.locator("#site-note-save").click();
  await expect(options.locator("#site-note-error")).toContainText("without http:// or https://");

  await options.locator("#site-note-host").fill("example.com/courses");
  await options.locator("#site-note-save").click();
  await expect(options.locator("#site-note-error")).toContainText("without a path");

  // Save a note for a second host, edit it, and delete it.
  await options.locator("#site-note-host").fill("example.com");
  await options.locator("#site-note-text").fill("initial note");
  await options.locator("#site-note-save").click();
  await expect(options.locator("#site-notes-list")).toContainText("example.com");
  await options.getByRole("button", { name: "Edit note for example.com" }).click();
  await options.locator("#site-note-text").fill("edited note");
  await options.locator("#site-note-save").click();
  await expect(options.locator("#site-notes-list")).toContainText("edited note");
  await options.getByRole("button", { name: "Delete note for example.com" }).click();
  await expect(options.locator("#site-notes-list")).not.toContainText("example.com");

  // Add a note for the fixture host (127.0.0.1).
  await options.locator("#site-note-host").fill("127.0.0.1");
  await options.locator("#site-note-text").fill("list due dates first");
  await options.locator("#site-note-save").click();
  await expect(options.locator("#site-notes-list")).toContainText("127.0.0.1");
  await options.close();

  const alpha = await ext.openTab("/site/alpha.html");
  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();

  const chip = panel.page.locator("#site-notes li");
  await expect(chip).toContainText("Site note: 127.0.0.1");

  await panel.askTimed("summarize alpha");
  const firstPrompt = ext.prompts().at(-1)!.text;
  expect(firstPrompt).toContain("Notes from the user for 127.0.0.1:\nlist due dates first");
  expect(firstPrompt).toContain("summarize alpha");
  await expect(panel.user.last().locator(".msg-text")).toHaveText("summarize alpha");

  // Edit the note directly from the panel via "Note for this site".
  await panel.press(panel.page.locator("#site-note-btn"));
  await expect(panel.page.locator("#site-note-editor")).toBeVisible();
  await expect(panel.page.locator("#site-note-editor-label")).toContainText("127.0.0.1");
  await panel.page.locator("#site-note-editor-input").fill("highlight deadlines");
  await panel.press(panel.page.locator("#site-note-editor-save"));
  await expect(panel.page.locator("#site-note-editor")).toBeHidden();

  await panel.askTimed("check updated note");
  expect(ext.prompts().at(-1)!.text).toContain("Notes from the user for 127.0.0.1:\nhighlight deadlines");

  // "Don't include" leaves the note out for this message only.
  await panel.press(chip.getByRole("button", { name: /Don't include/i }));
  await expect(chip).toHaveCount(0);
  await panel.askTimed("without site note");
  const skippedPrompt = ext.prompts().at(-1)!.text;
  expect(skippedPrompt).not.toContain("Notes from the user for 127.0.0.1:");
  expect(skippedPrompt).toContain("without site note");
  await expect(chip).toContainText("Site note: 127.0.0.1");

  expect(panel.errors).toEqual([]);
});

test("memory on: first prompt of new chat carries memory block, second prompt does not, Remember action and Clear all work", async ({ ext }) => {
  const options = await ext.context.newPage();
  await options.goto(ext.url("options.html"));
  await expect(options.locator("#memoryEnabled")).not.toBeChecked();

  await options.locator("#memoryEnabled").check();
  await expect(options.locator("#status")).toContainText("Saved");
  await options.locator("#memory-pref-input").fill("Keep answers brief");
  await options.locator("#memory-pref-add").click();
  await expect(options.locator("#memory-prefs-list")).toContainText("Keep answers brief");

  const alpha = await ext.openTab("/site/alpha.html");
  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();

  await panel.askTimed("First chat task");
  const p1 = ext.prompts().at(-1)!.text;
  expect(p1).toContain("What the user asked me to remember:\n- Keep answers brief");
  expect(p1).toContain("First chat task");
  await expect(panel.user.last().locator(".msg-text")).toHaveText("First chat task");

  // Second prompt in the same chat must not resend the memory block.
  await panel.askTimed("Second turn same chat");
  const p2 = ext.prompts().at(-1)!.text;
  expect(p2).not.toContain("What the user asked me to remember:");
  expect(p2).not.toContain("Recent tasks:");
  expect(p2).toContain("Second turn same chat");

  // Save a preference from a user message via "Remember…".
  await panel.press(panel.user.first().getByRole("button", { name: /Remember/i }));
  await panel.page.locator(".remember-input").fill("Prefer numbered steps");
  await panel.press(panel.page.locator(".remember-save"));
  await expect(panel.page.locator(".remember-form")).toHaveCount(0);

  // Start a new chat: its first prompt includes both preferences and the first chat's task.
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  await panel.askTimed("New chat question");
  const p3 = ext.prompts().at(-1)!.text;
  expect(p3).toContain("What the user asked me to remember:\n- Keep answers brief\n- Prefer numbered steps");
  expect(p3).toContain("Recent tasks:\n- First chat task");

  // Options view lists entries and Clear all requires a confirm step.
  await options.bringToFront();
  await expect(options.locator("#memory-prefs-list")).toContainText("Prefer numbered steps");
  await expect(options.locator("#memory-recent-list")).toContainText("First chat task");
  await options.locator("#memory-clear").click();
  await expect(options.locator("#memory-clear-confirm")).toBeVisible();
  await options.locator("#memory-clear-confirm-btn").click();
  await expect(options.locator("#memory-prefs-list")).toContainText("No preferences saved yet.");
  await expect(options.locator("#memory-recent-list")).toContainText("No recent tasks saved yet.");

  const stored = await ext.sw.evaluate(() => chrome.storage.local.get("memory"));
  expect(stored.memory).toEqual({ preferences: [], recent: [] });
  expect(panel.errors).toEqual([]);
});

test("memory off: nothing is stored or sent across chats", async ({ ext }) => {
  const alpha = await ext.openTab("/site/alpha.html");
  const panel = await ext.openPanel({ over: alpha });
  await panel.ready();

  await expect(panel.user).toHaveCount(0);
  await panel.askTimed("Chat one question");
  expect(ext.prompts().at(-1)!.text).not.toContain("What the user asked me to remember:");
  expect(ext.prompts().at(-1)!.text).not.toContain("Recent tasks:");
  await expect(panel.user.first().locator(".msg-remember")).toBeHidden();

  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  await panel.askTimed("Chat two question");
  const p2 = ext.prompts().at(-1)!.text;
  expect(p2).not.toContain("What the user asked me to remember:");
  expect(p2).not.toContain("Recent tasks:");

  const stored = await ext.sw.evaluate(() => chrome.storage.local.get("memory"));
  expect(stored.memory).toBeUndefined();
  expect(panel.errors).toEqual([]);
});
