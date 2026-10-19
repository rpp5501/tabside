// Quality benchmark runner (real AIs). Skipped unless E2E_REAL=1. One browser session per provider, every case in a new chat.
//   E2E_REAL=1 BENCH_PROVIDERS=claude,codex BENCH_CASES=prod-json,long-multihop node e2e/run.mjs e2e/tests/90-quality-bench.spec.ts
// Answers go to bench/results/extension-<provider>.jsonl (one line per case, newest run last).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect, REAL, ROOT, type Ext, type Panel, type ProviderId } from "../fixtures";
// @ts-ignore: plain ESM module shared with the capture server
import { CASES } from "../../bench/quality/cases.mjs";
// @ts-ignore
import { startServer, BASE, RESULTS } from "../../bench/quality/serve.mjs";

const PROVIDERS = (process.env.BENCH_PROVIDERS ?? "claude,codex,gemini,nvidia,openrouter").split(",") as ProviderId[];
const ONLY = process.env.BENCH_CASES ? new Set(process.env.BENCH_CASES.split(",")) : null;
const cases = (CASES as any[]).filter((c) => !ONLY || ONLY.has(c.id));
const RUN = process.env.BENCH_RUN ?? new Date().toISOString().replace(/[:.]/g, "-");

test.skip(!REAL, "quality benchmark: set E2E_REAL=1 to run with the real AIs");
test.use({ setup: { flags: {}, config: { idleSeconds: 0 }, sync: {}, noHost: false, args: [] } });

let server: any;
test.beforeAll(async () => { server = await startServer(); mkdirSync(RESULTS, { recursive: true }); });
test.afterAll(async () => { if (server) await new Promise((r) => server.close(r)); });

/** The answer as the user reads it: the markdown segments of the last assistant message, without thinking or buttons. */
const answerText = (panel: Panel) => panel.page.evaluate(() => {
  const last = [...document.querySelectorAll("#messages .msg.assistant")].at(-1);
  return last ? [...last.querySelectorAll(".md")].map((e) => (e as HTMLElement).innerText.trim()).filter(Boolean).join("\n\n") : "";
});

async function openCaseTabs(ext: Ext, c: any) {
  const pages = [];
  for (const t of c.tabs) pages.push(t.endsWith(".pdf") ? await ext.openPdf(`${BASE}/f/${t}`) : await ext.openTab(`${BASE}/f/${t}`));
  if (c.tabs.some((t: string) => t.endsWith(".pdf"))) await pages[0].waitForTimeout(1500); // the PDF viewer settles
  return pages;
}

for (const provider of PROVIDERS) test(`quality: ${provider}`, async ({ ext }) => {
  test.setTimeout(cases.length * 300_000);
  const out = join(RESULTS, `extension-${provider}.jsonl`);
  // Resume: cases already answered without an error are skipped (BENCH_REDO=1 asks everything again).
  const done = new Set(!process.env.BENCH_REDO && existsSync(out) ? readFileSync(out, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => !r.error && r.answer).map((r) => r.id) : []);
  let panel: Panel | undefined;
  for (const c of cases.filter((c) => !done.has(c.id))) {
    const rec: any = { run: RUN, provider, id: c.id, category: c.category, at: new Date().toISOString() };
    try {
      for (const p of ext.context.pages()) if (!p.url().startsWith("chrome-extension://") && p.url() !== "about:blank") await p.close().catch(() => {});
      const pages = await openCaseTabs(ext, c);
      if (!panel) {
        panel = await ext.openPanel({ over: pages[0] });
        await panel.ready(240_000);
        await panel.press(panel.provider(provider));
        await panel.ready(240_000);
      } else {
        await pages[0].bringToFront();
        await panel.press(panel.page.locator("#new-chat"));
        await panel.ready(240_000);
      }
      await expect(panel.provider(provider)).toHaveAttribute("aria-pressed", "true");
      for (const p of pages.slice(1)) { // attach the other tabs with @, by title
        const title = await p.title();
        await panel.input.fill(`@${title.split(" ")[0]}`); // the @ picker's query ends at a space

        const option = panel.page.locator("#mentions li").filter({ hasText: title });
        await expect(option.first()).toBeVisible({ timeout: 10_000 });
        await panel.press(option.first());
      }
      rec.tabsAttached = await panel.chips.count();
      let text = c.prompt;
      if (c.select) { // select text on the page, as the user would before asking "what does this mean?"
        await pages[0].bringToFront();
        await pages[0].evaluate((t: string) => {
          const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          for (let n = w.nextNode(); n; n = w.nextNode()) { const i = n.textContent!.indexOf(t); if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, n.textContent!.length); getSelection()!.removeAllRanges(); getSelection()!.addRange(r); return; } }
        }, c.select);
        await expect(panel.page.locator("#selection li")).toBeVisible({ timeout: 10_000 });
      }
      if (c.skill) { // turn an answer style on for this chat
        await panel.input.fill(`/${c.skill}`);
        await expect(panel.page.locator("#mentions li[role=option]").first()).toBeVisible();
        await panel.input.press("Enter");
        await expect(panel.page.locator("#styles li")).toBeVisible();
      }
      if (c.slash) { // pick a "/" skill; text typed before the slash becomes its {selection}
        await panel.input.fill(`${c.prompt ? c.prompt + " " : ""}/${c.slash.query}`);
        const option = panel.page.locator("#mentions li[role=option]").filter({ hasText: c.slash.pick });
        await expect(option).toBeVisible();
        await panel.press(option);
        text = await panel.input.inputValue();
      }
      rec.sent = text;
      const r = await panel.askTimed(text, 240_000);
      Object.assign(rec, { firstMs: r.first, doneMs: r.done, answer: await answerText(panel) });
      const banner = (await panel.banner.isVisible()) ? (await panel.banner.innerText()).trim() : "";
      if (banner) rec.banner = banner;
    } catch (e) {
      rec.error = String((e as Error).message).split("\n")[0].slice(0, 300);
      if (panel) rec.answer = await answerText(panel).catch(() => "");
    }
    appendFileSync(out, JSON.stringify(rec) + "\n");
    console.log(`[bench] ${provider} ${c.id}: ${rec.error ? "ERROR " + rec.error : `${rec.doneMs} ms, ${String(rec.answer).split(/\s+/).filter(Boolean).length} words`}`);
  }
});
