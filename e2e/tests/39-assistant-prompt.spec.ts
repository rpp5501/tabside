// The browser-assistant prompt reaches the provider at system level, and "assistantPrompt": "off" in config.json (the quality
// bench's A/B switch) leaves it out, so a broken switch can't silently make both bench arms the same.
import { test, expect } from "../fixtures";
import { ASSISTANT_PROMPT } from "../../helper/src/assistant-prompt";

test("the browser-assistant prompt is appended to Claude's system prompt by default", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("hello");
  expect(ext.agent("session/new").at(-1)!.params._meta.claudeCode.options.systemPrompt).toEqual({ type: "preset", preset: "claude_code", append: ASSISTANT_PROMPT });
  expect(ext.prompts().at(-1)!.text).not.toContain("browser side panel"); // system level only, not repeated in the user turn
});

test.describe("assistantPrompt off", () => {
  test.use({ setup: { flags: {}, config: { assistantPrompt: "off" }, sync: {}, noHost: false, args: [] } });
  test("sends no browser-assistant prompt", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.askTimed("hello");
    expect(ext.agent("session/new").at(-1)!.params._meta?.claudeCode?.options?.systemPrompt).toBeUndefined();
  });
});
