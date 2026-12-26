// The tasks in bench/official on public websites, with the real AIs signed in as the user. Skipped unless E2E_REAL=1.
//   E2E_REAL=1 REAL_PROVIDERS=claude node e2e/run.mjs 92-official --trace off      (OFFICIAL_TASKS=fill-form,fill-cart for some of them)
// Allow is pressed as soon as a card shows; `cardMs` is the time the AI spent waiting for it. OFFICIAL_STUB=1 tries the steps with the stand-in AI, offline.
// WAIT=3000 waits that many ms before asking, as a person who types does; without it the first question also waits for the AI to start.
// THINKING=low picks that reasoning level first. `steps` in the results is what the helper did, with ms since the question was sent.
// ONE_PAGE=<address of the page made by bench/official/one-page.mjs> instead gives the panel that page and the prompt shown there.
// With RECORD=<folder> as well, that run is filmed: demo.mp4 (1920x1080, page left, panel right) and events.txt. An address on
// .example is answered with the local copy of the page, so that no account name shows. Needs ffmpeg; E2E_HEADLESS=1 keeps it off the screen.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect, sleep, REAL, ROOT, type Ext, type Panel, type ProviderId } from "../fixtures";
import type { CDPSession, Page } from "@playwright/test";
// @ts-ignore: plain ESM module shared with the worksheet
import { LONG_TASKS, TASKS, score } from "../../bench/official/tasks.mjs";

test.skip(!REAL && process.env.OFFICIAL_STUB !== "1", "real AIs on real websites: set E2E_REAL=1");
test.use({ setup: { flags: {}, config: {}, sync: { agentMode: "act" }, noHost: false, args: [] } });
const only = process.env.OFFICIAL_TASKS?.split(",");
const OUT = join(ROOT, "work/official");
const providers = (process.env.REAL_PROVIDERS ?? "claude,codex,gemini").split(",") as ProviderId[];
/** Presses Allow on every card until `stop`, which returns how many there were and how long the AI waited for them. */
function allowCards(panel: Panel) {
  let done = false, cards = 0, cardMs = 0;
  const presses: number[] = [];
  const loop = (async () => {
    for (; !done; await new Promise((r) => setTimeout(r, 100))) {
      const card = panel.page.locator("#messages .perm:has(button:not([disabled]))").last();
      if (!await card.isVisible().catch(() => false)) continue;
      const t0 = Date.now();
      await card.getByRole("button", { name: "Allow", exact: true }).click({ timeout: 5000 }).then(() => { cards++; presses.push(Date.now()); }, () => {});
      cardMs += Date.now() - t0;
    }
  })();
  return async () => { done = true; await loop; return { cards, cardMs, presses }; };
}
/** Films the tab in front and the panel until the returned function is called; it makes `dir`/demo.mp4 and returns the epoch ms of its first frame. */
async function film(ext: Ext, panel: Panel, first: Page, dir: string) {
  mkdirSync(dir, { recursive: true });
  const SCALE = 1.25, HEIGHT = 864;
  const start = Date.now();
  let done = false;
  const shoot = async (name: string, width: number, target: () => Promise<Page>) => {
    const frames: { file: string; at: number }[] = [], sessions = new Map<Page, Promise<CDPSession>>();
    let last: string | undefined;
    // A picture asked for while the tab changes process may never come: give up on it, and start again with a new connection.
    const soon = <T>(work: Promise<T>) => Promise.race([work, sleep(3000).then(() => { throw new Error("no answer"); })]);
    for (; !done; await sleep(20)) try {
      const page = await soon(target());
      if (!sessions.has(page)) { await soon(page.setViewportSize({ width, height: HEIGHT })); sessions.set(page, page.context().newCDPSession(page)); }
      const cdp = await soon(sessions.get(page)!);
      const { cssVisualViewport: v } = await soon(cdp.send("Page.getLayoutMetrics")); // the clip counts from the top of the document
      const { data } = await soon(cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 92, clip: { x: v.pageX, y: v.pageY, width, height: HEIGHT, scale: SCALE } }));
      if (data === last) continue;
      last = data;
      const file = `${name}-${String(frames.length).padStart(6, "0")}.jpg`;
      writeFileSync(join(dir, file), Buffer.from(data, "base64"));
      frames.push({ file, at: Date.now() });
    } catch { sessions.clear(); await sleep(50); } // the page is moving to another address
    return frames;
  };
  const front = async () => {
    const url = await ext.sw.evaluate(() => chrome.tabs.query({ active: true }).then((t) => t[0]?.url));
    return ext.context.pages().filter((p) => p !== panel.page && p.url() === url).at(-1) ?? first;
  };
  const loops = [shoot("page", 1120, front), shoot("panel", 416, async () => panel.page)];
  return async () => {
    done = true;
    const end = Date.now(), all = await Promise.all(loops);
    all.forEach((frames, i) => writeFileSync(join(dir, `${i}.txt`), "ffconcat version 1.0\n" + frames.map((f, n) => `file ${f.file}\nduration ${(((frames[n + 1]?.at ?? end) - (n ? f.at : start)) / 1000).toFixed(3)}\n`).join("") + `file ${frames.at(-1)!.file}\n`));
    const run = spawnSync("ffmpeg", ["-y", "-f", "concat", "-i", "0.txt", "-f", "concat", "-i", "1.txt", "-filter_complex", "[0]scale=1400:1080,fps=30[a];[1]scale=520:1080,fps=30[b];[a][b]hstack,format=yuv420p", "-t", String((end - start) / 1000), "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "demo.mp4"], { cwd: dir, encoding: "utf8", windowsHide: true });
    expect(run.status, run.stderr?.slice(-1500) ?? String(run.error)).toBe(0);
    console.log("[film]", all.map((f) => `${f.length} pictures`).join(", "), `${Math.round((end - start) / 1000)} s`);
    return start;
  };
}

if (process.env.ONE_PAGE) for (const provider of providers) test(`${provider}: ten tasks on one page`, async ({ ext }) => {
  test.setTimeout(3_600_000);
  await ext.context.unrouteAll();
  const home = process.env.ONE_PAGE!;
  if (new URL(home).hostname.endsWith(".example")) await ext.context.route(`${new URL(home).origin}/**`, (route) => route.fulfill({ contentType: "text/html", body: readFileSync(join(OUT, "one-page/index.html"), "utf8") }));
  const page = await ext.openTab(home);
  const prompt = (await page.locator("#prompt").textContent())!;
  const panel = await ext.openPanel({ over: page });
  if (await panel.provider(provider).getAttribute("aria-pressed") !== "true") await panel.press(panel.provider(provider));
  await panel.ready(150_000);
  const cut = process.env.RECORD ? await film(ext, panel, page, process.env.RECORD) : undefined;
  if (cut) await sleep(2000);
  const stop = allowCards(panel), turns: string[] = [];
  let run: { id: string; answer: string; ms: number; startedAt: string }[] = [];
  for (const text of [prompt, "Continue.", "Continue.", "Continue."]) {
    if (run.length === TASKS.length) break;
    await panel.ask(text);
    await panel.answer(3_000_000);
    turns.push(await panel.assistant.last().innerText());
    const back = await ext.openTab(home); // the AI may have left the page
    run = await back.evaluate(() => JSON.parse(localStorage.timedTasks ?? '{"done":[]}').done);
    await back.close();
  }
  const { presses, ...waited } = await stop();
  const rec = { provider, ...waited, turns: turns.length, model: ext.nm("session_config", "out").at(-1)?.msg.options ?? [], run: run.map((r) => ({ ...r, ...score(r.id, r.answer) })), at: new Date().toISOString() };
  mkdirSync(OUT, { recursive: true });
  appendFileSync(join(OUT, "one-page.jsonl"), JSON.stringify(rec) + "\n");
  console.log("[one page]", provider, rec.run.map((r) => `${r.id} ${r.pass ? "pass" : "FAIL"} ${Math.round(r.ms / 1000)} s`).join(", "), `${rec.cards} cards`, turns.at(-1)?.slice(-400));
  if (cut) {
    await sleep(3000);
    const start = await cut(), at = (t: number) => ((t - start) / 1000).toFixed(1);
    writeFileSync(join(process.env.RECORD!, "events.txt"), [`AI: ${provider}, ${JSON.stringify(rec.model)}`, "Seconds into demo.mp4. A script typed the prompt and pressed every Allow.",
      ...rec.run.map((r: any) => `task ${r.id}: ${at(Date.parse(r.startedAt))} to ${at(Date.parse(r.startedAt) + r.ms)}, ${r.pass ? "right" : `not right (missing ${r.missing}, wrong ${r.wrong})`}: ${r.answer.replace(/\s+/g, " ")}`), `Allow pressed: ${presses.map(at).join(", ")}`].join("\n") + "\n");
  }
  expect(run.length).toBe(TASKS.length);
});

else for (const provider of providers)
  for (const task of only ? ([...TASKS, ...LONG_TASKS] as any[]).filter((t) => only.includes(t.id)) : TASKS as any[]) test(`${provider}: ${task.id}`, async ({ ext }) => {
    test.setTimeout(900_000);
    if (REAL) await ext.context.unrouteAll(); // the fixture blocks the internet
    const pages = [];
    for (const url of task.urls) pages.push(url.includes("/pdf/") ? await ext.openPdf(url) : await ext.openTab(url));
    if (task.urls[0].includes("/pdf/")) await pages[0].waitForTimeout(3000);
    const panel = await ext.openPanel({ over: pages[0] });
    if (await panel.provider(provider).getAttribute("aria-pressed") !== "true") await panel.press(panel.provider(provider));
    await panel.ready(150_000);
    if (process.env.THINKING) {
      await panel.page.locator(`select:has(option[value="${process.env.THINKING}"])`).selectOption(process.env.THINKING);
      await ext.until("the reasoning level", () => ext.nm("session_config", "out").at(-1)?.msg.options.some((o: any) => o.currentValue === process.env.THINKING));
    }
    for (const p of pages.slice(1)) {
      await panel.input.fill(`@${new URL(p.url()).pathname}`);
      const option = panel.page.locator("#mentions li[role='option']").first();
      await expect(option).toBeVisible();
      await panel.press(option);
    }
    if (process.env.WAIT) await sleep(Number(process.env.WAIT));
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
    const steps = ext.nm().filter((r) => r.t >= start).map((r) => [r.t - start, r.dir, r.msg.type, r.msg.tool ?? r.msg.text?.length ?? r.msg.title ?? ""])
      .filter((r, i, all) => !["text_delta", "thought_delta"].includes(r[2]) || r[2] !== all[i - 1]?.[2]);
    const rec = { steps, timing: ext.timing(), provider, id: task.id, ...score(task.id, answer, endUrls), ms, cards, cardMs, failure, banner, model: ext.nm("session_config", "out").at(-1)?.msg.options ?? [],
      tools: ext.nm("tool_call", "out").slice(tools).map((r) => r.msg.tool), endUrls, answer, at: new Date().toISOString() };
    mkdirSync(OUT, { recursive: true });
    appendFileSync(join(OUT, REAL ? "panel.jsonl" : "stub.jsonl"), JSON.stringify(rec) + "\n");
    console.log("[official]", provider, task.id, rec.pass ? "pass" : `FAIL missing ${rec.missing} wrong ${rec.wrong}`, `${Math.round(ms / 1000)} s, ${cards} cards`, failure || banner);
    expect(answer, "an answer").not.toBe("");
  });
