// History's Import brings back a file of chats; reopening one gives the model its messages once.
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "../fixtures";

const prompt = (ext: any) => ext.prompts().at(-1)!.blocks.map((b: any) => b.text ?? "").join("\n") as string;

test("Import adds the file's chats to History, skips what isn't a chat, and a reopened chat keeps its context", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  const t = Date.now();
  const chat = { id: `chat_${t}_abc123`, provider: "claude", remoteSessionId: null, title: "restored chat", createdAt: t, updatedAt: t, docUrl: null,
    messages: [{ role: "user", text: "a restored question", attachments: [], time: t }, { role: "assistant", text: "a restored answer", time: t }] };
  const file = join(tmpdir(), `aisp-import-${process.pid}.json`);
  writeFileSync(file, JSON.stringify([chat, { id: "not a chat" }]));

  await panel.press(panel.page.locator("#history-btn"));
  await panel.page.locator("#history-file").setInputFiles(file);
  await expect(panel.page.locator("#history-note")).toHaveText("Imported 1 of 2 chats.");
  await panel.press(panel.page.locator("#history-list .history-item", { hasText: "restored chat" }).locator(".history-item-main"));
  await expect(panel.assistant).toContainText("a restored answer");
  await panel.ready();

  await panel.askTimed("a follow-up");
  const sent = prompt(ext);
  expect(sent).toContain("<earlier-conversation>");
  expect(sent).toContain("User: a restored question");
  await panel.askTimed("another follow-up");
  expect(prompt(ext)).not.toContain("<earlier-conversation>"); // once only: the new session has it now
  expect(panel.errors).toEqual([]);
});
