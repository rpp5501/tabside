// Session ownership, abandoned work and independent panels: races missing from the sequential feature tests.
import { test, expect } from "../fixtures";

test.describe("overlapping startup", () => {
  test.use({ setup: { flags: { claude: "delay-new=2500" }, config: {}, sync: {}, noHost: false, args: [] } });

  test("two panels opened before startup completes get separate conversations", async ({ ext }) => {
    const first = await ext.openPanel();
    await ext.until("first session/new received", () => ext.agent("session/new").length === 1);
    const second = await ext.openPanel({ over: first.over });
    await ext.until("both session/new calls received", () => ext.agent("session/new").length === 2);
    await Promise.all([first.ready(), second.ready()]);
    await ext.until("both sessions finished starting", () => ext.nm("session_started", "out").length === 2);

    expect((await first.askTimed("first panel private question")).text).toContain("first panel private question");
    expect((await second.askTimed("second panel private question")).text).toContain("second panel private question");
    const prompts = ext.agent("session/prompt");
    expect(prompts[0].params.sessionId).not.toBe(prompts[1].params.sessionId);
    await expect(first.user).toHaveCount(1);
    await expect(first.messages).not.toContainText("second panel private question");
    await expect(second.user).toHaveCount(1);
    await expect(second.messages).not.toContainText("first panel private question");
  });

  test("closing during startup and reopening cannot adopt the abandoned session", async ({ ext }) => {
    const first = await ext.openPanel();
    await ext.until("abandoned session/new received", () => ext.agent("session/new").length === 1);
    await first.page.close();
    const reopened = await ext.openPanel({ over: first.over });
    await reopened.ready();
    await ext.until("both startup operations settled", () => ext.nm("session_started", "out").length === 2);
    expect((await reopened.askTimed("only the reopened conversation")).text).toContain("only the reopened conversation");
    const started = ext.nm("session_started", "out");
    expect(ext.agent("session/prompt").at(-1)!.params.sessionId).toBe(started[1].msg.remoteSessionId);
    await expect.poll(() => ext.agent("session/close").map(record => record.params.sessionId)).toContain(started[0].msg.remoteSessionId);
    expect(ext.nm("helper_launch")).toHaveLength(1);
  });
});

// The other providers are locked during a reply (46-provider-switch.spec.ts): New chat is how a running chat is abandoned.
test("leaving a chat during a stream for another provider closes the old session and ignores its remaining output", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  const original = ext.nm("session_started", "out")[0].msg;
  await panel.ask("abandoned stream #slow");
  await expect(panel.assistant.last()).toContainText("tick2");
  await panel.press(panel.page.locator("#new-chat"));
  await panel.press(panel.provider("codex"));
  const answer = await panel.askTimed("replacement provider question");
  expect(answer.text).toContain("echo(codex codex-small low)");
  await expect(panel.messages).not.toContainText("tick");
  await expect(panel.user).toHaveCount(1);
  await expect(panel.assistant).toHaveCount(1);
  await expect(panel.stop).toBeHidden();
  expect(ext.agent("session/close").map(record => record.params.sessionId)).toContain(original.remoteSessionId);
  expect(ext.nm("turn_done", "out").some(record => record.msg.sessionId === original.sessionId && record.msg.stopReason === "cancelled")).toBe(true);
  expect(panel.errors).toEqual([]);
});

test("leaving a chat for another provider with a permission pending cancels only the abandoned permission", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.ask("#perm:navigate:aisp");
  await expect(panel.page.locator(".perm")).toBeVisible();
  const pending = ext.nm("permission_request", "out").at(-1)!.msg;
  await panel.press(panel.page.locator("#new-chat"));
  await panel.press(panel.provider("gemini"));
  await panel.ready();
  await expect(panel.page.locator(".perm")).toHaveCount(0);
  expect((await panel.askTimed("new provider has no old permission")).text).toContain("echo(gemini");
  expect(ext.nm("permission_response", "in").filter(record => record.msg.requestId === pending.requestId)).toHaveLength(0);
  expect(ext.nm("turn_done", "out").some(record => record.msg.sessionId === pending.sessionId && record.msg.stopReason === "cancelled")).toBe(true);
  await expect(panel.messages).not.toContainText("perm-outcome");
  expect(panel.errors).toEqual([]);
});

test("separate panels keep their live model choices, context dismissal and messages independent", async ({ ext }) => {
  const first = await ext.openPanel();
  await first.ready();
  const second = await ext.openPanel({ over: first.over });
  await second.ready();
  await expect(first.chips).toHaveCount(1);
  await expect(second.chips).toHaveCount(1);
  await first.page.locator("#config-opt-model").selectOption("claude-large");
  await expect(first.page.locator("#config-opt-model")).toBeEnabled();
  await expect(second.page.locator("#config-opt-model")).toHaveValue("claude-small");
  await first.press(first.chips.first().locator("button"));
  await expect(first.chips).toHaveCount(0);
  await expect(second.chips).toHaveCount(1);

  expect((await first.askTimed("first independent question")).text).toContain("echo(claude claude-large low)");
  expect((await second.askTimed("second independent question")).text).toContain("echo(claude claude-small low)");
  const frames = ext.nm("prompt", "in");
  expect(frames[0].msg.sessionId).not.toBe(frames[1].msg.sessionId);
  expect(frames[0].msg.contextTabIds).toBeUndefined();
  expect(frames[1].msg.contextTabIds).toEqual([await ext.tabId("alpha.html")]);
  await expect(first.messages).not.toContainText("second independent question");
  await expect(second.messages).not.toContainText("first independent question");
  await expect.poll(async () => {
    const chats = await ext.sw.evaluate(() => chrome.storage.local.get("chats").then(values => values.chats));
    return chats.filter((chat: any) => chat.messages.some((message: any) => message.role === "user")).map((chat: any) => chat.title).sort();
  }).toEqual(["first independent question", "second independent question"]);
});

test("two simultaneous permission cards are answered only by their owning panels", async ({ ext }) => {
  const first = await ext.openPanel();
  await first.ready();
  const second = await ext.openPanel({ over: first.over });
  await second.ready();
  await first.ask("#perm:navigate:aisp");
  await expect(first.page.locator(".perm strong")).toHaveText("mcp__aisp_browser__navigate");
  await second.ask("#perm:click:aisp");
  await expect(second.page.locator(".perm strong")).toHaveText("mcp__aisp_browser__click");
  await expect(first.page.locator(".perm")).toHaveCount(1);
  await expect(second.page.locator(".perm")).toHaveCount(1);
  await first.press(first.page.locator(".perm button", { hasText: "Allow" }));
  expect(await first.answer()).toContain("perm-outcome: allow");
  await expect(second.page.locator(".perm button", { hasText: "Deny" })).toBeEnabled();
  await second.press(second.page.locator(".perm button", { hasText: "Deny" }));
  expect(await second.answer()).toContain("perm-outcome: cancelled");
  await expect(first.page.locator(".perm .note")).toHaveText("Allowed");
  await expect(second.page.locator(".perm .note")).toHaveText("Denied");
  expect(ext.nm("permission_response", "in").map(record => record.msg.allow)).toEqual([true, false]);
});

test("closing one streaming panel preserves the other panel's session and warm helper", async ({ ext }) => {
  const first = await ext.openPanel();
  await first.ready();
  const second = await ext.openPanel({ over: first.over });
  await second.ready();
  const helper = ext.helperPid();
  const started = ext.nm("session_started", "out");
  await first.ask("close this busy panel #slow");
  await expect(first.assistant.last()).toContainText("tick2");
  await first.page.close();
  await expect.poll(() => ext.agent("session/close").map(record => record.params.sessionId)).toContain(started[0].msg.remoteSessionId);
  expect((await second.askTimed("surviving panel continues")).text).toContain("surviving panel continues");
  expect(ext.agent("session/prompt").at(-1)!.params.sessionId).toBe(started[1].msg.remoteSessionId);
  expect(ext.helperPid()).toBe(helper);
  expect(ext.nm("helper_launch")).toHaveLength(1);
  expect(ext.agent("initialize")).toHaveLength(1);
  await expect(second.banner).toBeHidden();
  await expect(second.messages).not.toContainText("tick");
});

test.describe("late account gate", () => {
  test.use({ setup: { flags: { gemini: "auth,delay-new=1200" }, config: {}, sync: {}, noHost: false, args: [] } });

  test("a provider requiring sign-in after switching away cannot gate the selected provider", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.press(panel.provider("gemini"));
    await ext.until("Gemini startup received", () => ext.agent("session/new").some(record => record.provider === "gemini"));
    await panel.press(panel.provider("codex"));
    await panel.ready();
    await ext.until("abandoned Gemini sign-in result", () => ext.nm("sign_in_required", "out").some(record => record.msg.provider === "gemini"));
    await expect(panel.page.locator("#signin")).toBeHidden();
    await expect(panel.provider("codex")).toHaveAttribute("aria-pressed", "true");
    expect((await panel.askTimed("signed-in provider still works")).text).toContain("echo(codex");
    expect(ext.agent("authenticate")).toHaveLength(0);
    expect(panel.errors).toEqual([]);
  });
});
