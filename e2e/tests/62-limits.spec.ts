// The panel at its limits: a full History, a very long chat, very large answers and pages, many steps, and many panels at once.
import { test, expect, savedChats, type Ext, type Panel } from "../fixtures";

const show = (label: string, o: object) => console.log("[limits]", label, JSON.stringify(o));
/** Runs `act` and returns its time and the longest time the panel could not react. */
async function stall(panel: Panel, act: () => Promise<unknown>) {
  await panel.page.evaluate(() => {
    const w = window as any; w.__worst = 0; let last = performance.now();
    clearInterval(w.__beat);
    w.__beat = setInterval(() => { const n = performance.now(); w.__worst = Math.max(w.__worst, n - last - 10); last = n; }, 10);
  });
  const t0 = Date.now();
  await act();
  const ms = Date.now() - t0;
  await panel.page.waitForTimeout(50);
  return { ms, stall: Math.round(await panel.page.evaluate(() => { const w = window as any; clearInterval(w.__beat); return w.__worst; })) };
}
const words = (n: number) => "The quick brown fox explains **linear** algebra with `code` and $a^2+b^2$ again.\n\n".repeat(Math.ceil(n / 82));
/** Fills History with `n` chats of `turns` questions, answers of `chars`. */
const fill = (ext: Ext, n: number, turns: number, answer: string) => ext.sw.evaluate(async ({ n, turns, answer }) => {
  const now = Date.now();
  await chrome.storage.local.set({ chats: Array.from({ length: n }, (_, i) => ({ id: `chat_seed_${i}`, provider: "claude", title: `Seed ${i}`, createdAt: now - i * 60_000 - 3_600_000, updatedAt: now - i * 60_000 - 3_600_000,
    messages: Array.from({ length: turns }, (_, t) => [{ role: "user", text: `question ${t} of chat ${i}`, time: now }, { role: "assistant", text: `answer ${t}: ${answer}`, time: now }]).flat() })) });
}, { n, turns, answer });
const item = (panel: Panel, text: string) => panel.page.locator("#history-list .history-item-main", { hasText: text }).first();

for (const [n, turns, chars] of [[1000, 5, 5500]] as const) test(`History with ${n} chats of ${turns} long answers`, async ({ ext }) => {
  test.setTimeout(120_000);
  await fill(ext, n, turns, words(chars));
  const panel = await ext.openPanel();
  await panel.ready(60_000);
  const { start, ready } = await panel.marks();
  const open = await stall(panel, async () => { await panel.press(panel.page.locator("#history-btn")); await expect(panel.page.locator("#history-list .history-item")).not.toHaveCount(0); });
  const kept = await panel.page.locator("#history-list .history-item").count();
  const search = await stall(panel, async () => { await panel.page.locator("#history-search").fill("question 3 of chat 7"); await expect(item(panel, "Seed 7")).toBeVisible(); });
  await panel.page.locator("#history-search").fill("");
  await panel.press(panel.page.locator("#history-close"));
  const save = await stall(panel, () => panel.askTimed("hello"));
  show("history", { n, turns, chars, startup: ready - start, kept, open, search, save });
  expect(kept).toBe(n);
});

test("a chat of 400 questions", async ({ ext }) => {
  test.setTimeout(180_000);
  await fill(ext, 1, 400, words(1500));
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.press(panel.page.locator("#history-btn"));
  const open = await stall(panel, async () => { await panel.press(item(panel, "Seed 0")); await expect(panel.user).toHaveCount(400, { timeout: 60_000 }); await panel.ready(60_000); });
  await expect.poll(() => panel.messages.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight)).toBeLessThan(40); // it opens at its end
  const type = await stall(panel, () => panel.input.fill("hello"));
  const ask = await stall(panel, () => panel.askTimed("hello again", 60_000));
  const long = await stall(panel, () => panel.askTimed("x #md", 60_000));
  const swap = await stall(panel, async () => { await panel.press(panel.provider("codex")); await panel.ready(60_000); });
  const next = await stall(panel, () => panel.askTimed("hello codex", 60_000));
  show("long chat", { open, type, ask, long, swap, next });
  expect((await savedChats(ext.sw))[0].messages.length).toBe(806);
});

for (const [kind, kb] of [["prose", 500], ["paragraph", 300], ["code", 500], ["table", 300], ["list", 300]] as const) test(`a ${kb} KB answer: ${kind}`, async ({ ext }) => {
  test.setTimeout(240_000);
  const panel = await ext.openPanel();
  await panel.page.bringToFront();
  await panel.ready();
  const turn = await stall(panel, async () => { await panel.ask(`#bulk:${kind}:${kb}`); await panel.answer(200_000); });
  await expect(panel.assistant.last()).toContainText("END-OF-BULK");
  const type = await stall(panel, () => panel.input.fill("hello"));
  show(`answer ${kind}`, { kb, turn, type });
});

test("a turn of 500 steps", async ({ ext }) => {
  test.setTimeout(120_000);
  const panel = await ext.openPanel();
  await panel.ready();
  const turn = await stall(panel, async () => { await panel.ask("#steps:500"); await panel.answer(100_000); });
  await expect(panel.assistant.last()).toContainText("END-OF-STEPS");
  show("steps", { turn, height: await panel.messages.evaluate((e) => e.scrollHeight) });
  expect(turn.stall).toBeLessThan(2000); // 6 s when every step measured the page
});

test("a page of 60,000 elements and 6 MB of text", async ({ ext }) => {
  test.setTimeout(180_000);
  const page = await ext.openTab("/site/alpha.html");
  await page.evaluate(() => { document.body.innerHTML = Array.from({ length: 30_000 }, (_, i) => `<p>Row ${i}: ${"lorem ipsum dolor sit amet ".repeat(7)}</p><button>Button ${i}</button>`).join("") + "<p>NEEDLE-AT-THE-END</p>"; });
  const panel = await ext.openPanel({ over: page });
  await panel.ready();
  const ask = await stall(panel, () => panel.askTimed("hello", 120_000));
  const tree = await stall(panel, () => panel.askTimed("#mcp:get_accessibility_tree:{}", 120_000));
  const tabId = /tab \(id (\d+)\)/.exec(ext.prompts()[0].text)![1];
  const find = await stall(panel, () => panel.askTimed(`#mcp:find_in_page:{"query":"NEEDLE-AT-THE-END","tabId":${tabId}}`, 120_000));
  show("huge page", { ask, tree, find, notices: await panel.page.locator(".notice").allInnerTexts(), errors: panel.errors });
  await expect(panel.assistant.last()).toContainText('"matchCount":1'); // past the first 6 million characters
  expect(panel.errors).toEqual([]);
});

test("2 MB pasted into the question", async ({ ext }) => {
  test.setTimeout(120_000);
  const panel = await ext.openPanel();
  await panel.ready();
  const big = "pasted text ".repeat(170_000);
  const paste = await stall(panel, () => panel.input.fill(big));
  const ask = await stall(panel, async () => { await panel.input.press("Enter"); await panel.answer(100_000); });
  show("paste", { paste, ask, sent: ext.prompts().at(-1)?.text.length, banner: await panel.banner.innerText(), answer: (await panel.assistant.last().innerText()).length });
  expect(ext.prompts().at(-1)!.text.length).toBeGreaterThan(2_000_000);
});

test("six panels answering at once", async ({ ext }) => {
  test.setTimeout(180_000);
  const over = await ext.openTab("/site/alpha.html");
  const panels: Panel[] = [];
  for (let i = 0; i < 6; i++) { const p = await ext.openPanel({ over }); await p.ready(60_000); panels.push(p); }
  const t0 = Date.now();
  await Promise.all(panels.map((p, i) => p.ask(`#bulk:prose:${100 + i}`)));
  await Promise.all(panels.map((p) => p.answer(150_000)));
  show("six panels", { ms: Date.now() - t0, banners: await Promise.all(panels.map((p) => p.banner.isVisible())) });
  for (const p of panels) await expect(p.assistant.last()).toContainText("END-OF-BULK");
  await expect.poll(async () => (await savedChats(ext.sw)).length).toBe(6);
});

test("the helper dies during an answer; what came stays and the chat goes on", async ({ ext }) => {
  const panel = await ext.openPanel();
  await panel.ready();
  await panel.askTimed("my name is Ada");
  await panel.ask("count #slow");
  await expect(panel.assistant.last()).toContainText("tick5");
  await ext.stopHelper();
  await expect(panel.send).toBeVisible({ timeout: 30_000 });
  await expect(panel.banner).toContainText("The helper program stopped and was started again");
  const shown = await panel.messages.innerText();
  show("helper died", { banner: await panel.banner.isVisible() ? await panel.banner.innerText() : "", kept: /tick5/.test(shown), saved: (await savedChats(ext.sw))[0].messages.map((m: any) => m.text.slice(-60)) });
  await panel.ready(30_000);
  await panel.askTimed("still there?", 30_000);
  expect(await panel.assistant.last().innerText()).toContain("still there?");
  show("after", { answer: (await panel.assistant.last().innerText()).slice(0, 200), users: await panel.user.count(), prompt: ext.prompts().at(-1)!.text.includes("Ada") });
});

test("30 quick presses on New chat and between AIs", async ({ ext }) => {
  test.setTimeout(120_000);
  const panel = await ext.openPanel();
  await panel.ready();
  for (let i = 0; i < 30; i++) await panel.press(i % 3 ? panel.page.locator("#new-chat") : panel.provider((["codex", "gemini", "claude"] as const)[(i / 3) % 3]));
  await panel.ready(60_000);
  await panel.askTimed("hello", 60_000);
  show("rapid", { banner: await panel.banner.isVisible(), launches: ext.agent("launch").length, open: ext.agent("session/new").length - ext.agent("session/close").length, errors: panel.errors });
  expect(panel.errors).toEqual([]);
});
