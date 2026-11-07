// Feature 2: new session, provider switching (claude <-> codex <-> gemini), closing abandoned sessions, history saved per chat.
import { test, expect, metric, type ProviderId } from "../fixtures";

const remoteIds = (ext: any) => ext.nm("session_started", "out").map((r: any) => r.msg.remoteSessionId as string);

test("new chat: a fresh session starts quickly and the previous one is closed with session/close", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("first chat");
  const [firstRemote] = remoteIds(ext);

  await panel.page.evaluate(() => { (window as any).__aisp.ready = 0; }); // the mark fires again when the attach button re-enables
  const t0 = Date.now();
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  const usable = await panel.page.waitForFunction(() => (window as any).__aisp.ready || undefined, undefined, { polling: 5 }).then(h => h.jsonValue()) as number;
  metric("sessions", "new chat: click -> session usable", usable - t0);
  await expect(panel.messages).toContainText("Ask about this page");
  await expect(panel.user).toHaveCount(0);

  const closes = ext.agent("session/close");
  expect(closes.map(c => c.params.sessionId)).toEqual([firstRemote]);
  expect(ext.nm("close_session", "in")).toHaveLength(1);
  expect(ext.agent("session/new")).toHaveLength(2);
  expect(ext.agent("initialize")).toHaveLength(1); // same adapter reused
  const a = await panel.askTimed("second chat");
  expect(a.text).toContain("second chat");
  expect(ext.agent("session/prompt").at(-1)!.params.sessionId).not.toBe(firstRemote);
  expect(ext.timing(/claude session\/new \d+ms/).length).toBe(2); // helper timing.log has an entry per session
});

test("provider switching: claude -> codex -> gemini -> claude, each with a prompt sent immediately", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("hello from claude");
  const order: ProviderId[] = ["codex", "gemini", "claude"];
  let previous: ProviderId = "claude";
  for (const [i, id] of order.entries()) {
    const coldAdapter = ext.adapterPids(id).length === 0;
    await panel.arm();
    const t0 = Date.now();
    await panel.press(panel.provider(id));
    // Do not wait for the session: type and send right away (the prompt is queued until session_started).
    await panel.input.fill(`question ${i} for ${id}`);
    await panel.input.press("Enter");
    const ms = (await panel.turnMarks()).done - t0;
    const answer = await panel.answer();
    await expect(panel.provider(id)).toHaveAttribute("aria-pressed", "true");
    expect(answer).toContain(`echo(${id} ${id}-small low)`);
    expect(answer).toContain(`question ${i} for ${id}`);
    metric("sessions", `switch ${previous} -> ${id} (${coldAdapter ? "cold adapter" : "adapter already running"}): click -> answer`, ms);
    previous = id;
  }
  // Every abandoned session was closed on the adapter that owned it, and nothing else was.
  const started = ext.nm("session_started", "out").map(r => ({ remote: r.msg.remoteSessionId as string, provider: r.msg.provider as ProviderId }));
  expect(started.map(s => s.provider)).toEqual(["claude", "codex", "gemini", "claude"]);
  const closes = ext.agent("session/close");
  expect(closes.map(c => [c.provider, c.params.sessionId])).toEqual(started.slice(0, 3).map(s => [s.provider, s.remote]));
  expect(ext.nm("close_session", "in")).toHaveLength(3);
  // One chat throughout: switching keeps the conversation on screen.
  await expect(panel.user).toHaveCount(4);
  expect(panel.errors).toEqual([]);
});

test("hovering a provider button launches its adapter (prewarm) before the click", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  expect(ext.adapterPids("codex")).toHaveLength(0);
  const t0 = Date.now();
  await panel.provider("codex").dispatchEvent("pointerenter");
  const init = await ext.until("codex adapter launched", () => ext.agent("initialize").find(r => r.provider === "codex"));
  metric("sessions", "hover provider button -> adapter initialized", init.t - t0);
  expect(ext.nm("prewarm", "in").some(r => r.msg.provider === "codex")).toBe(true);
  expect(ext.agent("session/new").filter(r => r.provider === "codex")).toHaveLength(0); // prewarm starts the process only, no session
  await panel.page.evaluate(() => { (window as any).__aisp.ready = 0; });
  const t1 = Date.now();
  await panel.press(panel.provider("codex"));
  const usable = await panel.page.waitForFunction(() => (window as any).__aisp.ready || undefined, undefined, { polling: 5 }).then(h => h.jsonValue()) as number;
  metric("sessions", "switch claude -> codex after hover prewarm: click -> session usable", usable - t1);
});

test("history is saved per chat with provider and first prompt as title; clicking the active provider does nothing", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.press(panel.provider("claude")); // already active with a session: no new chat
  expect(ext.nm("new_session", "in")).toHaveLength(1);
  await panel.askTimed("chat one about claude");
  await panel.press(panel.page.locator("#new-chat")); // switching alone would keep this chat going on codex
  await panel.ready();
  await panel.press(panel.provider("codex"));
  await panel.ready();
  await panel.askTimed("chat two about codex");
  await panel.press(panel.page.locator("#new-chat"));
  await panel.ready();
  await panel.askTimed("chat three on codex again");

  await panel.press(panel.page.locator("#history-btn"));
  await expect(panel.page.locator("#history-view")).toBeVisible();
  const items = panel.page.locator("#history-list .history-item");
  await expect(items).toHaveCount(3); // newest first, no empty "New chat" entries left behind
  await expect(items.nth(0)).toContainText("chat three on codex again");
  await expect(items.nth(0).locator(".history-item-meta")).toContainText("ChatGPT");
  await expect(items.nth(1)).toContainText("chat two about codex");
  await expect(items.nth(2)).toContainText("chat one about claude");
  await expect(items.nth(2).locator(".history-item-meta")).toContainText("Claude");
  const stored = await ext.sw.evaluate(async () => (await chrome.storage.local.get("chats")).chats);
  expect(stored.map((c: any) => [c.provider, c.messages.map((m: any) => m.role)])).toEqual([
    ["codex", ["user", "assistant"]], ["codex", ["user", "assistant"]], ["claude", ["user", "assistant"]]]);
  expect(stored.every((c: any) => c.remoteSessionId)).toBe(true);
});
