// The tasks in bench/official on public websites, with the real AIs signed in as the user. Skipped unless E2E_REAL=1.
//   E2E_REAL=1 REAL_PROVIDERS=claude node e2e/run.mjs 92-official --trace off      (OFFICIAL_TASKS=fill-form,fill-cart for some of them)
// Allow is pressed as soon as a card shows; `cardMs` is the time the AI spent waiting for it. OFFICIAL_STUB=1 tries the steps with the stand-in AI, offline.
// ONE_PAGE=<address of the page made by bench/official/one-page.mjs> instead gives the panel that page and the prompt shown there.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { test, expect, REAL, ROOT, type Panel, type ProviderId } from "../fixtures";
// @ts-ignore: plain ESM module shared with the worksheet
import { TASKS, score } from "../../bench/official/tasks.mjs";

test.skip(!REAL && process.env.OFFICIAL_STUB !== "1", "real AIs on real websites: set E2E_REAL=1");
test.use({ setup: { flags: {}, config: {}, sync: { agentMode: "act" }, noHost: false, args: [] } });
const only = process.env.OFFICIAL_TASKS?.split(",");
const OUT = join(ROOT, "work/official");
const providers = (process.env.REAL_PROVIDERS ?? "claude,codex,gemini").split(",") as ProviderId[];
/** Presses Allow on every card until `stop`, which returns how many there were and how long the AI waited for them. */
function allowCards(panel: Panel) {
  let done = false, cards = 0, cardMs = 0;
  const loop = (async () => {
    for (; !done; await new Promise((r) => setTimeout(r, 100))) {
      const card = panel.page.locator("#messages .perm:has(button:not([disabled]))").last();
      if (!await card.isVisible().catch(() => false)) continue;
      const t0 = Date.now();
      await card.getByRole("button", { name: "Allow", exact: true }).click({ timeout: 5000 }).then(() => { cards++; }, () => {});
      cardMs += Date.now() - t0;
    }
  })();
  return async () => { done = true; await loop; return { cards, cardMs }; };
}

if (process.env.ONE_PAGE) for (const provider of providers) test(`${provider}: ten tasks on one page`, async ({ ext }) => {
  test.setTimeout(3_600_000);
  await ext.context.unrouteAll();
  const home = process.env.ONE_PAGE!, page = await ext.openTab(home);
  const prompt = (await page.locator("#prompt").textContent())!;
  const panel = await ext.openPanel({ over: page });
  if (await panel.provider(provider).getAttribute("aria-pressed") !== "true") await panel.press(panel.provider(provider));
  await panel.ready(150_000);
  const stop = allowCards(panel), turns: string[] = [];
  let run: { id: string; answer: string; ms: number }[] = [];
  for (const text of [prompt, "Continue.", "Continue.", "Continue."]) {
    if (run.length === TASKS.length) break;
    await panel.ask(text);
    await panel.answer(3_000_000);
    turns.push(await panel.assistant.last().innerText());
    const back = await ext.openTab(home); // the AI may have left the page
    run = await back.evaluate(() => JSON.parse(localStorage.timedTasks ?? '{"done":[]}').done);
    await back.close();
  }
  const rec = { provider, ...await stop(), turns: turns.length, model: ext.nm("session_config", "out").at(-1)?.msg.options ?? [], run: run.map((r) => ({ ...r, ...score(r.id, r.answer) })), at: new Date().toISOString() };
  mkdirSync(OUT, { recursive: true });
  appendFileSync(join(OUT, "one-page.jsonl"), JSON.stringify(rec) + "\n");
  console.log("[one page]", provider, rec.run.map((r) => `${r.id} ${r.pass ? "pass" : "FAIL"} ${Math.round(r.ms / 1000)} s`).join(", "), `${rec.cards} cards`, turns.at(-1)?.slice(-400));
  expect(run.length).toBe(TASKS.length);
});

else for (const provider of providers)
  for (const task of (TASKS as any[]).filter((t) => !only || only.includes(t.id))) test(`${provider}: ${task.id}`, async ({ ext }) => {
    test.setTimeout(900_000);
    if (REAL) await ext.context.unrouteAll(); // the fixture blocks the internet
    const pages = [];
    for (const url of task.urls) pages.push(url.includes("/pdf/") ? await ext.openPdf(url) : await ext.openTab(url));
    if (task.urls[0].includes("/pdf/")) await pages[0].waitForTimeout(3000);
    const panel = await ext.openPanel({ over: pages[0] });
    if (await panel.provider(provider).getAttribute("aria-pressed") !== "true") await panel.press(panel.provider(provider));
    await panel.ready(150_000);
    for (const p of pages.slice(1)) {
      await panel.input.fill(`@${new URL(p.url()).pathname}`);
      const option = panel.page.locator("#mentions li[role='option']").first();
      await expect(option).toBeVisible();
      await panel.press(option);
    }
    const tools = ext.nm("tool_call", "out").length, start = Date.now();
    const stop = allowCards(panel);
    let failure = "";
    await panel.ask(task.prompt);
    await panel.answer(600_000).catch((e: Error) => { failure = e.message.split("\n")[0]; });
    const ms = Date.now() - start;
    const { cards, cardMs } = await stop();
    const answer = (await panel.assistant.last().locator(".md").evaluateAll((els) => els.map((e) => [(e as HTMLElement).innerText, ...[...e.querySelectorAll("a")].map((a) => a.href)].join("\n")))).join("\n").trim();
    const banner = await panel.banner.isVisible() ? (await panel.page.locator("#banner-text").innerText()).trim() : "";
    const endUrls = ext.context.pages().map((p) => p.url()).filter((u) => u.startsWith("http"));
    const rec = { provider, id: task.id, ...score(task.id, answer, endUrls), ms, cards, cardMs, failure, banner, model: ext.nm("session_config", "out").at(-1)?.msg.options ?? [],
      tools: ext.nm("tool_call", "out").slice(tools).map((r) => r.msg.tool), endUrls, answer, at: new Date().toISOString() };
    mkdirSync(OUT, { recursive: true });
    appendFileSync(join(OUT, REAL ? "panel.jsonl" : "stub.jsonl"), JSON.stringify(rec) + "\n");
    console.log("[official]", provider, task.id, rec.pass ? "pass" : `FAIL missing ${rec.missing} wrong ${rec.wrong}`, `${Math.round(ms / 1000)} s, ${cards} cards`, failure || banner);
    expect(answer, "an answer").not.toBe("");
  });
