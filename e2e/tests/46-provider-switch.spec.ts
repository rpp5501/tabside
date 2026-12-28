// Switching AI inside a chat: same messages on screen, same History entry; the next provider gets the conversation once,
// as a transcript in its first prompt. Real extension, real helper, stub agents.
import { rmSync } from "node:fs";
import { test, expect, type Ext, type Panel, type ProviderId, savedChats } from "../fixtures";

const setup = (flags: Partial<Record<ProviderId, string>>) => ({ setup: { flags, config: {}, sync: {}, noHost: false, args: [] } });
/** The text of every prompt that reached `provider`, oldest first. */
const prompts = (ext: Ext, provider: ProviderId) => ext.agent("session/prompt").filter(r => r.provider === provider).map(r => r.params.prompt.map((b: any) => b.text ?? "").join("\n") as string);
const stored = (ext: Ext) => savedChats(ext.sw);
const remotes = (ext: Ext, provider: ProviderId) => ext.nm("session_started", "out").filter(r => r.msg.provider === provider).map(r => r.msg.remoteSessionId as string);
const closed = (ext: Ext) => ext.agent("session/close").map(r => r.params.sessionId as string);
const item = (panel: Panel, text: string) => panel.page.locator("#history-list .history-item", { hasText: text });
const times = (haystack: string, needle: string) => haystack.split(needle).length - 1;
// 8x8 solid PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR4nGP8z8Dwn4EIwDiqEAA2YgIB8A9bvAAAAABJRU5ErkJggg==", "base64");

test("the chat stays on screen and in one History entry; the new provider's first prompt has the earlier messages, its second does not", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("my name is Ada");
  await panel.askTimed("what is two plus two");
  const [claudeRemote] = remotes(ext, "claude");
  await panel.input.fill("a draft in the composer");

  await panel.press(panel.provider("gemini"));
  await expect(panel.provider("gemini")).toHaveAttribute("aria-pressed", "true");
  await expect(panel.provider("claude")).toHaveAttribute("aria-pressed", "false");
  await expect(panel.user).toHaveCount(2);
  await expect(panel.assistant).toHaveCount(2);
  await expect(panel.page.locator("#messages .notice")).toHaveText("Switched to Gemini");
  await expect(panel.page.locator("#messages .notice")).toHaveAttribute("role", "status");
  await expect(panel.input).toHaveValue("a draft in the composer");
  await panel.ready();
  await expect(panel.chips).toHaveCount(1);
  await expect(panel.page.locator("#config-opt-model")).toHaveValue("gemini-small"); // the model menu followed
  await expect.poll(() => closed(ext)).toEqual([claudeRemote]);

  const answer = await panel.askTimed("first question for gemini");
  expect(answer.text).toContain("echo(gemini gemini-small low)");
  const [first] = prompts(ext, "gemini");
  expect(first).toContain("<earlier-conversation>");
  expect(times(first, "User: my name is Ada")).toBe(1);
  expect(first).toContain("Assistant: echo(claude");
  expect(times(first, "User: what is two plus two")).toBe(1);
  expect(first).toContain("first question for gemini");
  await expect(panel.user.last().locator(".msg-text")).toHaveText("first question for gemini"); // the bubble shows only what was typed

  await panel.askTimed("second question for gemini");
  const second = prompts(ext, "gemini")[1];
  expect(second).toContain("second question for gemini");
  expect(second).not.toContain("<earlier-conversation>");
  expect(second).not.toContain("my name is Ada");

  await expect(panel.user).toHaveCount(4);
  expect(await panel.history()).toEqual(["my name is Ada"]);
  await expect(panel.page.locator("#history-list .history-item-meta")).toContainText("Gemini");
  const [chat, ...others] = await stored(ext);
  expect(others).toEqual([]);
  expect(chat.messages.map((m: any) => m.role)).toEqual(["user", "assistant", "user", "assistant", "user", "assistant", "user", "assistant"]);
  expect(chat.carry).toBeUndefined();
  expect(chat.remoteSessionId).toBe(remotes(ext, "gemini")[0]);
  expect(panel.errors).toEqual([]);
});

test.describe("a slow session start", () => {
  test.use(setup({ codex: "delay-new=800" }));
  test("a message typed right after switching waits for the session and goes out with the conversation", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.askTimed("the word is kiwi");
    await panel.press(panel.provider("codex"));
    await panel.input.fill("which word?");
    await panel.input.press("Enter");
    await expect(panel.stop).toBeVisible();
    expect(ext.nm("session_started", "out")).toHaveLength(1); // codex is not ready yet: the prompt is queued
    expect(await panel.answer()).toContain("echo(codex");
    expect(ext.agent("session/prompt").map(r => r.provider)).toEqual(["claude", "codex"]);
    const [sent] = prompts(ext, "codex");
    expect(sent).toContain("User: the word is kiwi");
    expect(sent).toContain("which word?");
    await expect(panel.user.last().locator(".msg-text")).toHaveText("which word?");
    expect((await stored(ext))[0].carry).toBeUndefined();
    expect(panel.errors).toEqual([]);
  });
});

test.describe("while a reply is on its way", () => {
  test.use(setup({ claude: "delay-prompt=1200" }));
  test("the other providers are locked and say why; the reply finishes untouched and they unlock", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.ask("a question that takes a while");
    await expect(panel.stop).toBeVisible();
    await expect(panel.provider("codex")).toBeDisabled();
    await expect(panel.provider("codex")).toHaveAttribute("title", /wait for the reply/i);
    await expect(panel.provider("claude")).toBeEnabled();
    await panel.press(panel.provider("codex")); // a click that gets through changes nothing
    expect(await panel.answer()).toContain("echo(claude");
    await expect(panel.provider("claude")).toHaveAttribute("aria-pressed", "true");
    await expect(panel.provider("codex")).toBeEnabled();
    await expect(panel.provider("codex")).toHaveAttribute("title", /^ChatGPT: /);
    expect(ext.nm("new_session", "in")).toHaveLength(1);
    expect(ext.nm("close_session", "in")).toHaveLength(0);
    expect((await stored(ext))[0].messages.map((m: any) => m.role)).toEqual(["user", "assistant"]);
    expect(panel.errors).toEqual([]);
  });
});

test("the notice stays in view once the new provider's model menu comes back", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.page.setViewportSize({ width: 420, height: 620 }); // side-panel size: the conversation scrolls
  await panel.ready();
  await panel.askTimed("my name is Ada");
  await panel.press(panel.provider("gemini"));
  await panel.ready();
  await expect(panel.page.locator("#config-opt-model")).toHaveValue("gemini-small");
  // Geometry, not toBeInViewport: the panel is a background tab here and gets few frames.
  await expect.poll(() => panel.page.evaluate(() => {
    const box = document.getElementById("messages")!.getBoundingClientRect(), note = document.querySelector("#messages .notice")!.getBoundingClientRect();
    return note.top >= box.top && note.bottom <= box.bottom + 1;
  })).toBe(true);
});

test("after Stop the provider can be switched; the partial answer stays and is handed over", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.ask("stream something #slow");
  await expect(panel.assistant.last()).toContainText("tick2");
  await expect(panel.provider("codex")).toBeDisabled();
  await panel.press(panel.stop);
  await panel.answer();
  await expect(panel.provider("codex")).toBeEnabled();
  await panel.press(panel.provider("codex"));
  await panel.ready();
  await expect(panel.assistant.last()).toContainText("tick2");
  const [chat] = await stored(ext);
  expect(chat.provider).toBe("codex");
  expect(chat.carry).toContain("User: stream something #slow");
  expect(chat.carry).toContain("Assistant: tick0");
  expect(panel.errors).toEqual([]);
});

test.describe("Stop before the new provider saw anything", () => {
  test.use(setup({ codex: "delay-new=3000" }));
  test("a prompt stopped while still queued takes nothing with it: the next one carries the conversation", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.askTimed("do not lose this");
    await panel.press(panel.provider("codex"));
    await panel.input.fill("stopped right away");
    await panel.input.press("Enter");
    await expect(panel.stop).toBeVisible(); // press() also reaches a hidden button, and this one hides while the message is prepared
    await panel.press(panel.stop);
    await expect(panel.input).toHaveValue("stopped right away");
    await panel.ready();
    await panel.askTimed("sent for real");
    expect(prompts(ext, "codex")).toHaveLength(1);
    expect(prompts(ext, "codex")[0]).toContain("User: do not lose this");
  });
});

test.describe("signed-out provider", () => {
  test.use(setup({ codex: "auth" }));
  test("the chat stays and the user can switch back; signing in and returning to the page carries on with the conversation", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.askTimed("survives a signed-out provider");
    await panel.press(panel.provider("codex"));
    await expect(panel.page.locator("#signin")).toBeVisible();
    await expect(panel.user).toHaveCount(1);
    await expect(panel.assistant).toHaveCount(1);
    await expect(panel.attach).toBeDisabled();
    await panel.input.fill("kept for later");
    await panel.input.press("Enter");
    await expect(panel.input).toHaveValue("kept for later"); // no session will come, so nothing is queued

    await panel.press(panel.provider("claude")); // back out
    await panel.ready();
    await expect(panel.page.locator("#signin")).toBeHidden();
    await panel.input.fill("back on claude");
    await panel.input.press("Enter");
    await panel.answer();
    const claude = prompts(ext, "claude");
    expect(claude).toHaveLength(2);
    expect(claude[1]).toContain("User: survives a signed-out provider");

    await panel.press(panel.provider("codex")); // and now sign in
    await expect(panel.page.locator("#signin")).toBeVisible();
    const vendor = ext.context.waitForEvent("page");
    await panel.press(panel.page.locator("#signin-btn"));
    const page = await vendor;
    await expect(panel.provider("codex").locator(".dot")).toHaveClass(/signed_in/);
    await page.close(); // a chat belongs to its tab: the vendor tab had its own, going back reopens this one
    await panel.over!.bringToFront();
    await expect(panel.user).toHaveCount(2);
    await panel.ready();
    await expect(panel.provider("codex")).toHaveAttribute("aria-pressed", "true");
    await panel.askTimed("signed in now");
    const [sent] = prompts(ext, "codex");
    expect(sent).toContain("User: survives a signed-out provider");
    expect(sent).toContain("User: back on claude");
    expect(sent).toContain("signed in now");
    expect(panel.errors).toEqual([]);
  });
});

test.describe("a provider whose session fails to start", () => {
  test.use(setup({ gemini: "exit-on-new" }));
  test("the chat stays, a prompt typed meanwhile comes back as typed, and the user can switch back and carry on", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.askTimed("survives a failed start");
    await panel.press(panel.provider("gemini"));
    await panel.input.fill("typed during the failed start");
    await panel.input.press("Enter");
    await expect(panel.banner).toBeVisible({ timeout: 10_000 });
    await expect(panel.input).toHaveValue("typed during the failed start"); // not the transcript it was wrapped in
    await expect(panel.send).toBeVisible();
    await expect(panel.assistant).toHaveCount(1);
    await expect(panel.user.first()).toContainText("survives a failed start");
    expect(ext.agent("session/prompt")).toHaveLength(1);

    await panel.press(panel.provider("claude"));
    await expect(panel.banner).toBeHidden();
    await panel.ready();
    await panel.input.press("Enter");
    await panel.answer();
    expect(prompts(ext, "claude")[1]).toContain("User: survives a failed start");
    expect(prompts(ext, "claude")[1]).toContain("typed during the failed start");
    expect((await stored(ext))[0].provider).toBe("claude");
    expect(panel.errors).toEqual([]);
  });
});

test.describe("rapid switching", () => {
  test.use(setup({ codex: "delay-new=700", gemini: "delay-new=350" }));
  test("only the last provider's session is adopted; the ones left behind are closed", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.askTimed("switch quickly");
    const [claudeRemote] = remotes(ext, "claude");
    await panel.press(panel.provider("codex"));
    await ext.until("codex session/new received", () => ext.agent("session/new").some(r => r.provider === "codex"));
    await panel.press(panel.provider("gemini"));
    await ext.until("gemini session/new received", () => ext.agent("session/new").some(r => r.provider === "gemini"));
    await panel.press(panel.provider("claude"));
    await panel.ready();
    await expect(panel.provider("claude")).toHaveAttribute("aria-pressed", "true");
    await expect(panel.user).toHaveCount(1);
    await ext.until("the sessions left behind started", () => remotes(ext, "codex").length && remotes(ext, "gemini").length);
    await expect.poll(() => closed(ext).sort()).toEqual([claudeRemote, remotes(ext, "codex")[0], remotes(ext, "gemini")[0]].sort());

    await panel.askTimed("settled on claude");
    const prompt = ext.agent("session/prompt").at(-1)!;
    expect(prompt.provider).toBe("claude");
    expect(prompt.params.sessionId).toBe(remotes(ext, "claude")[1]);
    expect(prompts(ext, "claude")[1]).toContain("User: switch quickly");
    expect(prompts(ext, "codex")).toEqual([]);
    expect(prompts(ext, "gemini")).toEqual([]);
    const [chat] = await stored(ext);
    expect(chat.provider).toBe("claude");
    expect(chat.remoteSessionId).toBe(remotes(ext, "claude")[1]);
    expect(panel.errors).toEqual([]);
  });
});

test.describe("a provider left behind while its session is starting", () => {
  test.use(setup({ gemini: "auth,delay-new=800" }));
  test("its late sign-in request cannot gate the chat or drop a prompt queued for the provider that was chosen", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.askTimed("the gate must not reach me");
    await panel.press(panel.provider("gemini"));
    await ext.until("gemini session/new received", () => ext.agent("session/new").some(r => r.provider === "gemini"));
    await panel.press(panel.provider("codex"));
    await panel.input.fill("queued for codex");
    await panel.input.press("Enter");
    await ext.until("abandoned gemini sign-in result", () => ext.nm("sign_in_required", "out").some(r => r.msg.provider === "gemini"));
    expect(await panel.answer()).toContain("echo(codex");
    await expect(panel.page.locator("#signin")).toBeHidden();
    expect(prompts(ext, "codex")[0]).toContain("User: the gate must not reach me");
    expect(panel.errors).toEqual([]);
  });
});

for (const forgotten of [false, true]) test(`a chat switched but closed before any message keeps its context on reopening${forgotten ? ", also when the agent no longer has that session" : ""}`, async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("reopen me later");
  await panel.press(panel.provider("gemini"));
  await panel.ready();
  const [remote] = remotes(ext, "gemini");
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  if (forgotten) rmSync(`${ext.dir}/sessions-gemini/${remote}.json`);
  await panel.press(panel.page.locator("#history-btn"));
  await expect(item(panel, "reopen me later").locator(".history-item-meta")).toContainText("Gemini");
  await panel.press(item(panel, "reopen me later").locator(".history-item-main"));
  await panel.ready();
  await expect(panel.provider("gemini")).toHaveAttribute("aria-pressed", "true");
  await expect(panel.banner).toBeHidden();
  await expect(panel.user).toHaveCount(1);
  await panel.askTimed("do you remember?");
  expect(prompts(ext, "gemini")[0]).toContain("User: reopen me later");
  await panel.askTimed("and now?");
  expect(prompts(ext, "gemini")[1]).not.toContain("<earlier-conversation>");
  expect(ext.agent("session/resume").map(r => r.params.sessionId)).toEqual([remote]);
  expect(ext.agent("session/new").filter(r => r.provider === "gemini")).toHaveLength(forgotten ? 3 : 2); // the switch, New chat, and the fallback
  expect(panel.errors).toEqual([]);
});

test.describe("panel closed mid-switch", () => {
  test.use(setup({ gemini: "delay-new=1500" }));
  test("closing the panel before the new session started restores the chat on the new provider with its context", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.askTimed("closed in the middle");
    await panel.press(panel.provider("gemini"));
    await ext.until("the switch is saved", async () => (await stored(ext))[0]?.provider === "gemini");
    await panel.page.close();
    const reopened = await ext.openPanel({ over: panel.over });
    await reopened.ready();
    await expect(reopened.provider("gemini")).toHaveAttribute("aria-pressed", "true");
    await expect(reopened.user).toHaveCount(1);
    await reopened.askTimed("still with me?");
    expect(prompts(ext, "gemini")[0]).toContain("User: closed in the middle");
    expect(reopened.errors).toEqual([]);
  });
});

test.describe("a new provider without image input", () => {
  test.use(setup({ gemini: "no-image,delay-new=500" }));
  test("a pending image leaves the composer with a message and the text file and the question still go out", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.askTimed("pictures next");
    await panel.page.locator("#file-input").setInputFiles([{ name: "dot.png", mimeType: "image/png", buffer: PNG }, { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("plain notes") }]);
    await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(2);
    await panel.press(panel.provider("gemini"));
    await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(2); // kept across the switch until Gemini answers
    await panel.ready();
    await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(1);
    await expect(panel.banner).toContainText("dot.png");
    await expect(panel.attach).toHaveAttribute("title", /does not support images/);
    await panel.input.fill("#attach what came through?");
    await panel.input.press("Enter");
    expect(await panel.answer()).toContain("notes.txt");
    expect(prompts(ext, "gemini")[0]).toContain("User: pictures next");
    expect(panel.errors).toEqual([]);
  });

  test("an image in a prompt sent during the switch is left out and the prompt still goes out", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.askTimed("pictures next");
    await panel.page.locator("#file-input").setInputFiles({ name: "dot.png", mimeType: "image/png", buffer: PNG });
    await expect(panel.page.locator("#attachment-chips .att-chip")).toHaveCount(1);
    await panel.press(panel.provider("gemini"));
    await panel.input.fill("what is in the picture?");
    await panel.input.press("Enter");
    expect(await panel.answer()).toContain("echo(gemini");
    await expect(panel.banner).toContainText("dot.png");
    const sent = ext.agent("session/prompt").at(-1)!;
    expect(sent.provider).toBe("gemini");
    expect(sent.params.prompt.some((b: any) => b.type === "image")).toBe(false);
    expect(prompts(ext, "gemini")[0]).toContain("User: pictures next");
    expect(panel.errors).toEqual([]);
  });
});

test("a PDF already read in the chat reaches the new provider in full, and [p. N] links still open it", async ({ ext }) => {
  const url = `${ext.site.url}/sample.pdf`;
  const pdf = await ext.openPdf(url);
  const panel = await ext.openPanel({ over: pdf });
  await panel.ready();
  await panel.askTimed("summarize 7.1");
  const docBlocks = () => ext.agent("session/prompt").at(-1)!.params.prompt.filter((b: any) => b.type === "resource").map((b: any) => b.resource.text as string).join("\n");
  expect(docBlocks()).toContain("7.1 Convex sets");
  await expect(panel.page.locator(".doc-ready-chip")).toHaveCount(1);

  await panel.press(panel.provider("codex"));
  await panel.ready();
  await panel.askTimed("where is it? #cite");
  expect(ext.agent("session/prompt").at(-1)!.provider).toBe("codex");
  expect(docBlocks()).toContain("7.1 Convex sets"); // a new session has seen none of it: the helper sends it again
  expect(prompts(ext, "codex")[0]).toContain("User: summarize 7.1");
  await expect(panel.assistant.last().locator("a.citation-link", { hasText: "[p. 3]" })).toHaveAttribute("data-url", `${url}#page=3`);
  const [chat] = await stored(ext);
  expect(chat.docUrl).toBe(url);

  await panel.askTimed("and 7.2?");
  expect(docBlocks()).toBe("");
  expect(prompts(ext, "codex")[1]).toMatch(/was sent earlier in this chat and has not changed\./);
  expect(panel.errors).toEqual([]);
});
