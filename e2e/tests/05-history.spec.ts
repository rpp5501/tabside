// Feature 5: history - open an old chat (resume), search, rename, delete; the active tab is re-added as a context chip on open.
import { test, expect, knownBug, metric, type Ext, type Panel, savedChats } from "../fixtures";

async function twoChats(ext: Ext, panel: Panel) {
  await panel.ready();
  await panel.askTimed("history one: ask claude");
  await panel.press(panel.page.locator("#new-chat")); // switching alone would keep this chat going on codex
  await panel.ready();
  await panel.press(panel.provider("codex"));
  await panel.ready();
  await panel.askTimed("history two: ask codex");
}
const item = (panel: Panel, text: string) => panel.page.locator("#history-list .history-item", { hasText: text });
const openHistory = async (panel: Panel) => { await panel.press(panel.page.locator("#history-btn")); await expect(panel.page.locator("#history-view")).toBeVisible(); };

test("opening an old chat resumes the agent session (session/resume), restores the transcript and keeps talking in it", async ({ ext }) => {
  const panel = await ext.openPanel();
  await twoChats(ext, panel);
  const [claudeRemote] = ext.nm("session_started", "out").map(r => r.msg.remoteSessionId);
  await openHistory(panel);
  await panel.page.evaluate(() => { (window as any).__aisp.ready = 0; });
  const t0 = Date.now();
  await panel.press(item(panel, "history one").locator(".history-item-main"));
  const usable = await panel.page.waitForFunction(() => (window as any).__aisp.ready || undefined, undefined, { polling: 5 }).then(h => h.jsonValue()) as number;
  metric("history", "open old chat: click -> session resumed and usable", usable - t0);

  await expect(panel.page.locator("#history-view")).toBeHidden();
  await expect(panel.provider("claude")).toHaveAttribute("aria-pressed", "true");
  await expect(panel.user).toHaveCount(1);
  await expect(panel.user.first()).toContainText("history one: ask claude");
  await expect(panel.assistant.first()).toContainText("echo(claude");
  // Resumed rather than created: same remote id, no new session on that adapter, and the codex chat we left was closed.
  expect(ext.nm("resume_session", "in").at(-1)!.msg).toMatchObject({ provider: "claude", remoteSessionId: claudeRemote });
  expect(ext.agent("session/resume").map(r => r.params.sessionId)).toEqual([claudeRemote]);
  expect(ext.agent("session/new")).toHaveLength(3);
  expect(ext.agent("session/close").map(r => r.provider)).toEqual(["claude", "claude", "codex"]); // claude closed on New chat and on the switch, codex on opening history
  const a = await panel.askTimed("history one: follow up");
  expect(a.text).toContain("follow up");
  expect(ext.agent("session/prompt").at(-1)!.params.sessionId).toBe(claudeRemote);
  // The follow-up was appended to the same stored chat, not to a new one.
  const chats = () => savedChats(ext.sw);
  await expect.poll(async () => (await chats()).find(c => c.remoteSessionId === claudeRemote).messages.map((m: any) => m.role)).toEqual(["user", "assistant", "user", "assistant"]); // saved just after the answer
  expect(await chats()).toHaveLength(2);
});

test("the active tab is added as a context chip again when a chat is opened from history, even if it was removed before", async ({ ext }) => {
  const panel = await ext.openPanel();
  await twoChats(ext, panel);
  await expect(panel.chips).toHaveCount(1);
  await panel.press(panel.chips.first().locator("button")); // user dismisses the automatic chip
  await expect(panel.chips).toHaveCount(0);
  await openHistory(panel);
  await panel.press(item(panel, "history one").locator(".history-item-main"));
  await panel.ready();
  await expect(panel.chips).toHaveCount(1);
  await expect(panel.chips.first()).toContainText("Alpha Page");
  await panel.askTimed("what is this page?");
  const sent = ext.nm("prompt", "in").at(-1)!.msg;
  expect(sent.contextTabIds).toHaveLength(1);
});

test("choosing the open chat in History while its answer is arriving goes back to it without stopping the answer", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.ask("count #slow");
  await expect(panel.assistant.last()).toContainText("tick2");
  await openHistory(panel);
  await panel.press(item(panel, "count").locator(".history-item-main"));
  await expect(panel.page.locator("#history-view")).toBeHidden();
  expect(await panel.answer()).toContain("tick49");
  expect(ext.nm("close_session", "in")).toHaveLength(0);
});

test("New chat while an answer is arriving keeps what came so far in History", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.ask("count #slow");
  await expect(panel.assistant.last()).toContainText("tick2");
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  await expect.poll(async () => (await savedChats(ext.sw))[0].messages.map((m: any) => `${m.role}: ${m.text.slice(0, 17)}`)).toEqual(["user: count #slow", "assistant: tick0 tick1 tick2"]);
});

test("deleting the open chat while its answer is arriving removes it without an error", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.ask("count #slow");
  await expect(panel.assistant.last()).toContainText("tick2");
  await openHistory(panel);
  panel.page.once("dialog", d => d.accept());
  await panel.press(item(panel, "count").locator(".history-delete-btn"));
  await expect(panel.user).toHaveCount(0);
  await panel.ready();
  expect(await savedChats(ext.sw)).toEqual([]);
  await expect(panel.page.locator("#banner")).toBeHidden();
});

test("search, rename and delete", async ({ ext }) => {
  const panel = await ext.openPanel();
  await twoChats(ext, panel);
  await openHistory(panel);
  await expect(panel.page.locator("#history-list .history-item")).toHaveCount(2);
  await panel.page.locator("#history-search").fill("codex");
  await expect(panel.page.locator("#history-list .history-item")).toHaveCount(1);
  await expect(panel.page.locator("#history-list")).toContainText("history two");
  await panel.page.locator("#history-search").fill("echo(claude"); // searches message text, not only titles
  await expect(panel.page.locator("#history-list .history-item")).toHaveCount(1);
  await panel.page.locator("#history-search").fill("nothing like this");
  await expect(panel.page.locator("#history-list")).toContainText("No matching chats");
  await panel.page.locator("#history-search").fill("");

  await panel.press(item(panel, "history one").locator(".history-rename-btn"));
  await panel.page.locator(".history-rename-input").fill("Renamed chat");
  await panel.page.locator(".history-rename-input").press("Enter");
  await expect(item(panel, "Renamed chat")).toHaveCount(1);

  // Delete a chat that is not open: it disappears from the list and from storage; the open chat keeps its session.
  const sessionsBefore = ext.agent("session/new").length;
  panel.page.once("dialog", d => d.accept());
  await panel.press(item(panel, "Renamed chat").locator(".history-delete-btn"));
  await expect(panel.page.locator("#history-list .history-item")).toHaveCount(1);
  expect((await savedChats(ext.sw)).map((c: any) => c.title)).toEqual(["history two: ask codex"]);
  expect(ext.agent("session/new")).toHaveLength(sessionsBefore);

  // Declining the confirmation keeps the chat.
  panel.page.once("dialog", d => d.dismiss());
  await panel.press(item(panel, "history two").locator(".history-delete-btn"));
  await expect(panel.page.locator("#history-list .history-item")).toHaveCount(1);

  // Deleting the chat that is currently open starts a fresh one.
  panel.page.once("dialog", d => d.accept());
  await panel.press(item(panel, "history two").locator(".history-delete-btn"));
  await expect(panel.page.locator("#history-list")).toContainText("No chat history yet");
  await panel.ready();
  await expect(panel.user).toHaveCount(0);
  expect(ext.agent("session/new")).toHaveLength(sessionsBefore + 1);
});

test.describe("agent resumes with session/load", () => {
  test.use({ setup: { flags: { claude: "load" }, config: {}, sync: {}, noHost: false, args: [] } });
  test("an agent without the resume capability gets session/load", async ({ ext }) => {
    const panel = await ext.openPanel();
    await panel.ready();
    await panel.askTimed("one");
    await panel.press(panel.page.locator("#new-chat"));
    await panel.ready();
    await openHistory(panel);
    await panel.press(panel.page.locator("#history-list .history-item .history-item-main").last());
    await panel.ready();
    expect(ext.agent("session/load")).toHaveLength(1);
    expect(ext.agent("session/resume")).toHaveLength(0);
    expect((await panel.askTimed("two")).text).toContain("two");
  });
});

test("a chat that the agent no longer knows continues in a new session that gets the saved messages once", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("soon forgotten");
  const [remote] = ext.nm("session_started", "out").map(r => r.msg.remoteSessionId);
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  const { rmSync } = await import("node:fs");
  rmSync(`${ext.dir}/sessions-claude/${remote}.json`);
  await openHistory(panel);
  await panel.press(item(panel, "soon forgotten").locator(".history-item-main"));
  await panel.ready();
  await expect(panel.input).toBeEnabled();
  await expect(panel.banner).toBeHidden();
  await expect(panel.user.first()).toContainText("soon forgotten"); // the stored transcript is still there
  await panel.askTimed("and now?");
  const sent = () => ext.prompts().at(-1)!.blocks.map((b: any) => b.text ?? "").join("\n");
  expect(sent()).toContain("<earlier-conversation>");
  expect(sent()).toContain("User: soon forgotten");
  await panel.askTimed("once more");
  expect(sent()).not.toContain("<earlier-conversation>");
  expect(panel.errors).toEqual([]);
});

test("a chat with messages but no agent session reopens in a new session that gets them once", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("no session behind it");
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  // As saved by a panel closed before the session started: a prompt was waiting on "Connecting…".
  await ext.sw.evaluate(async chats => chrome.storage.local.set(Object.fromEntries(chats.map(c => [`savedChat:${c.id}`, { ...c, remoteSessionId: null }]))), await savedChats(ext.sw));
  await openHistory(panel);
  await panel.press(item(panel, "no session behind it").locator(".history-item-main"));
  await panel.ready();
  await panel.askTimed("and now?");
  const sent = () => ext.prompts().at(-1)!.blocks.map((b: any) => b.text ?? "").join("\n");
  expect(sent()).toContain("<earlier-conversation>");
  expect(sent()).toContain("User: no session behind it");
  await panel.askTimed("once more");
  expect(sent()).not.toContain("<earlier-conversation>");
  expect(panel.errors).toEqual([]);
});

test("opening the panel or starting a new chat without writing anything does not fill the history with empty chats", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  for (let i = 0; i < 3; i++) { await panel.press(panel.page.locator("#new-chat")); await panel.ready(); }
  await openHistory(panel);
  // BUG panel.js:783-793: newChat() stores the new, still empty chat immediately; every open and every "New chat" click
  // therefore adds an untitled "New chat" entry (4 here) that nobody can use. Fix: save on the first message (submit() already does).
  await knownBug("history-filled-with-empty-new-chats", async () => {
    await expect(panel.page.locator("#history-list .history-item")).toHaveCount(0, { timeout: 500 });
  });
});

test("chats saved by the previous version are all there after the update, and a deleted one leaves the old copy too", async ({ ext }) => {
  await ext.sw.evaluate(async () => {
    const chat = (n: number) => ({ id: `old${n}`, provider: "claude", title: `Old chat ${n}`, createdAt: n, updatedAt: Date.now() - 86_400_000 + n, messages: [{ role: "user", text: `question ${n}` }, { role: "assistant", text: `answer ${n}` }] });
    await chrome.storage.local.clear();
    await chrome.storage.local.set({ chats: Array.from({ length: 30 }, (_, i) => chat(i)) });
  });
  const panel = await ext.openPanel();
  await panel.ready();
  expect(await panel.history()).toEqual(Array.from({ length: 30 }, (_, i) => `Old chat ${29 - i}`));
  expect((await savedChats(ext.sw)).map(c => c.messages[1].text)).toEqual(Array.from({ length: 30 }, (_, i) => `answer ${29 - i}`));

  panel.page.once("dialog", d => void d.accept());
  await panel.press(item(panel, "Old chat 7").locator(".history-delete-btn"));
  await expect(item(panel, "Old chat 7")).toHaveCount(0);
  const stored = await ext.sw.evaluate(() => chrome.storage.local.get(null)) as any;
  expect(stored["savedChat:old7"]).toBeUndefined();
  expect(stored.chats).toHaveLength(29);
  expect(stored.chats.some((c: any) => c.id === "old7")).toBe(false);
});
