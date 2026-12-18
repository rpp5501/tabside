// Routines: steps the AI performed in Act mode, saved from the panel and replayed without the model.
import { test, expect, type Ext, type Panel } from "../fixtures";

test.use({ setup: { flags: {}, config: {}, sync: { agentMode: "act" }, noHost: false, args: [] } });

const counts = (page: import("@playwright/test").Page) => page.evaluate(() =>
  ["clicks", "inputs", "sent"].map(id => document.getElementById(id)!.textContent).concat((document.getElementById("subject") as HTMLInputElement).value));

/** One AI action (the stub asks first, like a real adapter), allowed, then its steps saved under `name`. */
async function actAndSave(ext: Ext, panel: Panel, tool: string, args: object, name: string) {
  await panel.ask(`#act:${tool}:${JSON.stringify(args)}`);
  await panel.press(panel.page.locator(".perm button:not([disabled])", { hasText: "Allow" }));
  expect(await panel.answer()).toContain("mcp-result:");
  await panel.press(panel.page.locator(".msg-action", { hasText: "Save these steps as a routine" }).last());
  const form = panel.page.locator(".routine-form");
  await form.getByLabel("Name").fill(name);
  await panel.press(form.getByRole("button", { name: "Save" }));
  await expect(panel.page.locator(".note", { hasText: `Saved "${name}". Type / to run it.` })).toHaveCount(1);
}
/** Picks a routine from the "/" picker and waits until the replay has ended. */
async function play(panel: Panel, query: string) {
  const runs = panel.page.locator(".routine-run");
  const before = await runs.count();
  await panel.input.fill(`/${query}`);
  await expect(panel.page.locator("#mentions li[role=option]")).toHaveCount(1);
  await panel.input.press("Enter");
  await expect(runs).toHaveCount(before + 1);
  return runs.last();
}

test("steps the AI took are saved as routines, replayed through the gate, and handed back to the AI when the page changed", async ({ ext }) => {
  const page = await ext.openTab("/site/act.html");
  const panel = await ext.openPanel({ over: page });
  await panel.ready();
  await panel.askTimed("look #mcp:get_accessibility_tree:{}");
  const call = ext.nm("tool_call", "out").filter(r => r.msg.tool === "get_accessibility_tree").at(-1)!;
  const tree = ext.nm("tool_result", "in").find(r => r.msg.callId === call.msg.callId)!.msg.result as { ref: string; name: string }[];
  const ref = (name: string) => tree.find(e => e.name === name)!.ref;

  await actAndSave(ext, panel, "type", { ref: ref("Subject"), text: "Hello" }, "Hello subject");
  await expect(panel.page.locator(".routine-form")).toHaveCount(0);
  await actAndSave(ext, panel, "click", { ref: ref("Send") }, "Send it");
  expect(await counts(page)).toEqual(["0", "1", "1", "Hello"]);
  await page.reload();
  expect(await counts(page)).toEqual(["0", "0", "0", ""]);

  // Both routines are in the picker under their own heading.
  await panel.input.fill("/");
  await expect(panel.page.locator("#mentions li.group")).toHaveText("Routines");
  await expect(panel.page.locator("#mentions li[role=option]", { hasText: "Routine · 1 step" })).toHaveCount(2);
  await panel.input.fill("");

  // A low-risk step just runs, without the model and without a card.
  const prompts = ext.agent("session/prompt").length;
  let run = await play(panel, "hello");
  await expect(run.locator(".note").last()).toHaveText("Done.");
  await expect(run.locator(".tool.done")).toHaveText(/Step 1 of 1: Type "Hello" into the textbox "Subject" on 127\.0\.0\.1:\d+\/site\/act\.html/);
  expect(await counts(page)).toEqual(["0", "1", "0", "Hello"]);
  await expect(run.locator(".perm")).toHaveCount(0);

  // Send can't be undone: the replay waits for a real click on Allow.
  run = await play(panel, "send");
  const allow = run.locator(".perm.irreversible").getByRole("button", { name: "Allow" });
  await expect(run.locator(".perm.irreversible")).toContainText('Click "Send" on 127.0.0.1');
  await allow.dispatchEvent("click"); // a script's click is not the user's
  await expect(run.locator(".perm .note")).toHaveText("");
  expect((await counts(page))[2]).toBe("0");
  await allow.click();
  await expect(run.locator(".note").last()).toHaveText("Done.");
  expect((await counts(page))[2]).toBe("1");
  expect(ext.agent("session/prompt").length).toBe(prompts); // no model call so far

  // The button was renamed: the routine stops and asks the AI to carry on from that step.
  await page.evaluate(() => { document.getElementById("send")!.textContent = "Post"; });
  run = await play(panel, "send");
  await expect(run.locator(".tool.failed")).toHaveCount(1);
  await expect(run.locator(".note").last()).toContainText('Step 1 could not be done: the button "Send" was not found.');
  await expect(panel.user.last()).toContainText(/Continue this routine from step 1 of 1 on http:\/\/127\.0\.0\.1:\d+\/site\/act\.html:\s*1\. Click the button "Send"/);
  expect(await panel.answer()).toContain("Continue this routine from step 1 of 1");
  expect((await counts(page))[2]).toBe("1");

  // Options lists routines next to skills; deleting one removes it from the picker.
  const options = await ext.context.newPage();
  await options.goto(ext.url("options.html"));
  const row = options.locator("#skills-list li", { hasText: "Send it" });
  await expect(row).toContainText("Routine · 1 step");
  await row.getByRole("button", { name: "Delete routine Send it" }).click();
  await expect(row).toHaveCount(0);
  await panel.input.fill("/send");
  await expect(panel.page.locator("#mentions li", { hasText: "No matching skills" })).toHaveCount(1);
  expect(panel.errors).toEqual([]);
});
