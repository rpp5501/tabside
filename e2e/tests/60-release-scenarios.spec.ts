// Wave 5 release scenarios that a stub can decide (Long-tasks.md, "Release test for the whole task"): the routing and
// persistence half of each same-chat sequence. Which hotel wins, conflicting PDFs and the study plan need live trials.
import { test, expect, type Ext, type Panel } from "../fixtures";

const savedChat = (panel: Panel) => panel.page.evaluate(async () => (await chrome.storage.local.get("chats")).chats[0]);
const lastResult = (ext: Ext, tool: string) => {
  const call = ext.nm("tool_call", "out").filter(r => r.msg.tool === tool).at(-1)!;
  return ext.nm("tool_result", "in").find(r => r.msg.callId === call.msg.callId)!.msg;
};
const clicks = (ext: Ext) => ext.nm("tool_call", "out").filter(r => r.msg.tool === "click").length;
const RESUME = "Resume the interrupted task from its saved state";

test("ordinary control: a one-line lookup gets no task state, no model tool call and no task or loop text", async ({ ext }) => {
  const page = await ext.openTab("/site/hotels.html");
  const panel = await ext.openPanel({ over: page });
  await panel.ready();
  const answer = await panel.askTimed("what is the Casa Lume total?");
  expect(answer.text).toContain("EUR 445.50");
  expect(ext.agent("mcp/tools")).toHaveLength(0); // the model never opened the browser tools
  expect(ext.prompts().at(-1)!.text).not.toMatch(/Resume the interrupted task|Loop guard|Task brief/);
  expect((await savedChat(panel)).task ?? null).toBeNull();
  await expect(panel.page.locator(".msg-resume")).toHaveCount(0);
});

test("revise a recommendation: after reopening, a changed rate at the same URL is sent fresh and the goal and constraint survive", async ({ ext }) => {
  const page = await ext.openTab("/site/hotels.html");
  const first = await ext.openPanel({ over: page });
  await first.ready();
  await first.askTimed("Compare the two hotels for three nights including tax. Never book anything. #progress");
  expect(ext.prompts().at(-1)!.text).toContain("EUR 128 per night");
  await first.page.close();

  await page.evaluate(() => { document.getElementById("harbour-rate")!.textContent = "EUR 110 per night"; });
  const second = await ext.openPanel({ over: page });
  await expect(second.user.first()).toContainText("Compare the two hotels");
  await second.ready();
  await second.askTimed("Harbour Rooms changed its rate; update the recommendation");
  const sent = ext.prompts().at(-1)!.text;
  expect(sent).toContain("EUR 110 per night");
  expect(sent).not.toContain("EUR 128 per night");
  const chat = await savedChat(second);
  expect(chat.task.objective).toMatch(/^Compare the two hotels/);
  expect(chat.task.constraints.join("\n")).toContain("Never book anything");
  expect(second.errors).toEqual([]);
});

test("recover from interruption: the same read three times in one turn gets a loop-guard hint; paging does not", async ({ ext }) => {
  const page = await ext.openTab("/site/hotels.html");
  const panel = await ext.openPanel({ over: page });
  await panel.ready();
  const repeated = await panel.askTimed(`#calls:get_page_text:${JSON.stringify([{}, {}, {}])}`);
  expect(repeated.text).toMatch(/loop-guard hints on calls: \d/);
  expect(repeated.text).not.toMatch(/hints on calls: 1\b/); // the first read is never a loop
  const paged = await panel.askTimed(`#calls:get_page_text:${JSON.stringify([{ offset: 0 }, { offset: 100 }, { offset: 200 }])}`);
  expect(paged.text).toContain("loop-guard hints on calls: none");
});

test.describe("recover from interruption (act mode)", () => {
  test.use({ setup: { flags: {}, config: {}, sync: { agentMode: "act" }, noHost: false, args: [] } });

  test("a booking click the page did not confirm in time stays uncertain and is not repeated on resume", async ({ ext }) => {
    const page = await ext.openTab("/site/hotels.html");
    const panel = await ext.openPanel({ over: page });
    await panel.ready();
    await panel.askTimed(`look #mcp:get_accessibility_tree:${JSON.stringify({ role: "button", name: "Book Harbour Rooms" })}`);
    const ref = (lastResult(ext, "get_accessibility_tree").result as { ref?: string }[]).find(e => e.ref !== undefined)!.ref;

    await panel.ask(`Book the cheaper hotel #act:click:${JSON.stringify({ ref })}`);
    await panel.press(panel.page.locator(".perm button:not([disabled])", { hasText: "Allow" }));
    expect(await panel.answer()).toContain("mcp-result:");
    expect((lastResult(ext, "click").result as { effect: { verified: boolean } }).effect.verified).toBe(false);
    await expect(page.locator("#book-count")).toHaveText("1", { timeout: 6_000 }); // the write landed after the check gave up

    await panel.input.fill("then confirm the booking #slow");
    await panel.input.press("Enter");
    await expect(panel.assistant.last()).toContainText("tick2", { timeout: 5_000 });
    await panel.press(panel.stop);
    await expect(panel.send).toBeVisible();
    await panel.press(panel.assistant.last().getByRole("button", { name: RESUME }));
    const brief = panel.page.getByRole("textbox", { name: "Task brief to send" });
    await expect(brief).toHaveValue(/Uncertain actions[^\n]*\n[^\n]*click/);

    const before = { clicks: clicks(ext), prompts: ext.prompts().length };
    await panel.press(panel.page.getByRole("group", { name: "Resume task" }).getByRole("button", { name: "Resume" }));
    await expect.poll(() => ext.prompts().length).toBe(before.prompts + 1);
    await expect(panel.send).toBeVisible();
    const sent = ext.prompts().at(-1)!.text;
    expect(sent).toMatch(/Uncertain actions[^\n]*\n[^\n]*click/);
    expect(sent).toContain("never repeated automatically");
    expect(clicks(ext)).toBe(before.clicks);
    await page.waitForTimeout(3_500); // a replayed click would land 3 s later
    await expect(page.locator("#book-count")).toHaveText("1");
    expect(panel.errors).toEqual([]);
  });
});
