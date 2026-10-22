// Quality benchmark runner (real AIs). Skipped unless E2E_REAL=1. One browser session per provider, every case in a new chat.
//   E2E_REAL=1 BENCH_PROVIDERS=claude,codex BENCH_CASES=prod-json,long-multihop node e2e/run.mjs e2e/tests/90-quality-bench.spec.ts
//   BENCH_SAMPLES=3 asks every case 3 times (in separate chats), for run-to-run variance and tighter confidence intervals.
//   BENCH_VARIANT=append BENCH_CONFIG={"assistantPrompt":"append"} is one A/B arm: the JSON is merged into the helper's config.json.
// Answers go to bench/results/extension-<provider>[@<variant>].jsonl (one line per case and sample, newest run last).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test, expect, REAL, ROOT, type Ext, type Panel, type ProviderId } from "../fixtures";
// @ts-ignore: plain ESM module shared with the capture server
import { CASES } from "../../bench/quality/cases.mjs";
// @ts-ignore
import { startServer, BASE, RESULTS, FIXTURES } from "../../bench/quality/serve.mjs";
// @ts-ignore
import { failed } from "../../bench/quality/score.mjs";
// @ts-ignore
import { provenance, caseFingerprint, reusable, validateSelection, orderedTrials } from "../../bench/quality/run-plan.mjs";

const PROVIDERS = (process.env.BENCH_PROVIDERS ?? "gemini").split(",") as ProviderId[];
const ONLY = process.env.BENCH_CASES ? new Set(process.env.BENCH_CASES.split(",")) : null;
const cases = (CASES as any[]).filter((c) => !ONLY || ONLY.has(c.id));
const RUN = process.env.BENCH_RUN ?? new Date().toISOString().replace(/[:.]/g, "-");
const SAMPLES = Number(process.env.BENCH_SAMPLES ?? 1);
const SEED = process.env.BENCH_SEED ?? "quality-v1";
const HARNESS = process.env.BENCH_HARNESS_TEST === "1";
if (HARNESS && REAL) throw new Error("BENCH_HARNESS_TEST requires E2E_REAL to be unset: fake answers must never be labelled real");
const OUTPUT = HARNESS ? join(ROOT,"work/quality-harness") : RESULTS;
const VARIANT = process.env.BENCH_VARIANT ?? "";
if (VARIANT && !/^[\w-]+$/.test(VARIANT)) throw new Error("BENCH_VARIANT may use only letters, digits, _ and -");
const CONFIG = JSON.parse(process.env.BENCH_CONFIG || "{}");
if (!CONFIG || typeof CONFIG !== "object" || Array.isArray(CONFIG)) throw new Error("BENCH_CONFIG must be a JSON object");
if (Object.keys(CONFIG).length && !VARIANT) throw new Error("BENCH_CONFIG needs BENCH_VARIANT, so its answers never mix with the default arm's");
validateSelection(CASES, ONLY ? [...ONLY] : null, SAMPLES, PROVIDERS);
// config is part of resume (reusable): one arm never resumes another's answers.
const PROVENANCE = { ...provenance(ROOT, CASES), variant: VARIANT || null, config: CONFIG };

test.skip(!REAL && !HARNESS, "quality benchmark: set E2E_REAL=1 to run with the real AIs");
test.use({ setup: { flags: {}, config: { idleSeconds: 0, ...CONFIG }, sync: {}, noHost: false, args: [] } });

let server: any;
test.beforeAll(async () => { server = await startServer(); mkdirSync(OUTPUT, { recursive: true }); });
test.afterAll(async () => { if (server) await new Promise((r) => server.close(r)); });

/**
 * The answer as the user reads it: the markdown segments of the last assistant message, without thinking or buttons.
 * innerText drops list markers, table pipes and heading levels, so lists come back as "- " / "1. " lines, tables as
 * markdown rows and headings as "#" lines (the bullet, numbering and table checks need them). Typeset math would come
 * back one symbol per line, so it goes back to $tex$ / $$tex$$ first.
 */
const answerText = (panel: Panel) => panel.page.evaluate(() => {
  const text = (root: Element) => {
    const out: string[] = [];
    const walk = (n: Element) => {
      for (const ch of [...n.children] as HTMLElement[]) {
        if (ch.tagName === "UL" || ch.tagName === "OL") {
          const start = Number(ch.getAttribute("start")) || 1;
          [...ch.children].forEach((li, i) => out.push(`${ch.tagName === "OL" ? `${start + i}.` : "-"} ${(li as HTMLElement).innerText.trim()}`));
        } else if (ch.tagName === "TABLE") {
          [...(ch as HTMLTableElement).rows].forEach((r, i) => {
            out.push(`| ${[...r.cells].map((c) => c.innerText.trim()).join(" | ")} |`);
            if (i === 0) out.push(`|${[...r.cells].map(() => "---").join("|")}|`);
          });
        } else if (ch.classList.contains("code-block")) out.push("```\n" + (ch.querySelector("pre")?.innerText.trim() ?? "") + "\n```"); // without the language label and Copy button
        else if (/^H[1-6]$/.test(ch.tagName)) out.push(`${"#".repeat(Number(ch.tagName[1]))} ${ch.innerText.trim()}`);
        else if (ch.children.length && !/^(P|PRE|BLOCKQUOTE)$/.test(ch.tagName)) walk(ch);
        else out.push(ch.innerText.trim());
      }
    };
    walk(root);
    return out.filter(Boolean).join("\n");
  };
  const last = [...document.querySelectorAll("#messages .msg.assistant")].at(-1);
  if (!last) return "";
  // data-tex is the source renderMath typeset; textContent is the fallback for builds without it.
  for (const m of last.querySelectorAll("math")) {
    const tex = m.getAttribute("data-tex") ?? m.textContent ?? "";
    m.replaceWith(m.getAttribute("display") === "block" ? `$$${tex}$$` : `$${tex}$`);
  }
  return [...last.querySelectorAll(".md")].map(text).filter(Boolean).join("\n\n");
});

/**
 * The answer as the model wrote it (Markdown and LaTeX), from the chat the panel saves at the end of the turn. Judges read
 * this: the rendered text above turns typeset math into one symbol per line.
 */
const rawAnswer = (panel: Panel) => panel.page.evaluate(async () => {
  for (let i = 0; i < 20; i++) { // the panel saves the chat just after the turn ends
    const { chats = [] } = await chrome.storage.local.get("chats");
    const chat = chats.reduce((a: any, c: any) => ((c.updatedAt ?? 0) > (a?.updatedAt ?? 0) ? c : a), null);
    const lastMessage = chat?.messages?.at(-1);
    if (lastMessage?.role === "assistant") return String(lastMessage.text ?? "");
    await new Promise((r) => setTimeout(r, 100));
  }
  return "";
});

async function openCaseTabs(ext: Ext, c: any) {
  const pages = [];
  for (const t of c.tabs) pages.push(t.endsWith(".pdf") ? await ext.openPdf(`${BASE}/f/${t}`) : await ext.openTab(`${BASE}/f/${t}`));
  if (c.tabs.some((t: string) => t.endsWith(".pdf"))) await pages[0].waitForTimeout(1500); // the PDF viewer settles
  return pages;
}

for (const provider of PROVIDERS) test(`quality: ${provider}`, async ({ ext }) => {
  test.setTimeout(cases.length * SAMPLES * 300_000);
  const system = VARIANT ? `${provider}@${VARIANT}` : provider;
  const out = join(OUTPUT, `${HARNESS ? "harness" : "extension"}-${system}.jsonl`);
  // This is the deliberate cross-origin fixture, not an external website.
  await ext.context.route(/^http:\/\/localhost:8787\//, route => route.continue());
  // Resume: samples already answered (no error, no provider failure such as a usage limit) are skipped; BENCH_REDO=1 asks everything again.
  // Each record carries its case's own hash, so editing or adding other cases never re-asks this one (fixtures are built by now).
  const caseHash = new Map(CASES.map((c: any) => [c.id, caseFingerprint(c, FIXTURES, PROVENANCE.suiteHash)]));
  const good = new Map<string, Set<number>>();
  if (!process.env.BENCH_REDO && existsSync(out)) for (const r of readFileSync(out, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))) {
    if (caseHash.has(r.id) && !failed(r) && reusable(r, { ...PROVENANCE, caseHash: caseHash.get(r.id) }, { reuseLegacy: process.env.BENCH_REUSE_LEGACY === "1" })) { if (!good.has(r.id)) good.set(r.id, new Set()); good.get(r.id)!.add(r.sample ?? 0); }
  }
  const todo = orderedTrials(cases.flatMap((c) => Array.from({ length: SAMPLES }, (_, s) => [c, s] as [any, number]).filter(([, s]) => !good.get(c.id)?.has(s))), SEED) as [any, number][];
  console.log(`[bench] ${system}: ${todo.length} to ask, ${cases.length * SAMPLES - todo.length} reused`);
  let panel: Panel | undefined;
  let errors = 0, consecutiveErrors = 0;
  for (const [c, sample] of todo) {
    const rec: any = { ...PROVENANCE, caseHash: caseHash.get(c.id), run: RUN, seed: SEED, provider, id: c.id, sample, category: c.category, at: new Date().toISOString(),
      browserVersion: ext.context.browser()?.version() ?? "unknown", capture: "rendered-markdown+raw", route: HARNESS ? "stub-harness-NOT-quality-evidence" : "isolated-extension-browser" };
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
      rec.modelOptions = ext.nm("session_config", "out").at(-1)?.msg.options ?? [];
      for (const [i, p] of pages.slice(1).entries()) { // attach the other tabs with @: the query is the URL path (no spaces), the option shows the title
        const title = await p.title();
        await panel.input.fill(`@/f/${c.tabs[i + 1].split("?")[0]}`);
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
      const traceStart = Date.now();
      const r = await panel.askTimed(text, 240_000);
      Object.assign(rec, { firstMs: r.first, doneMs: r.done, answer: await answerText(panel), raw: await rawAnswer(panel) });
      rec.contextTrimmed = ext.nm("context_trimmed", "out").filter((r) => r.t >= traceStart).map((r) => r.msg);
      rec.modelOptions = ext.nm("session_config", "out").at(-1)?.msg.options ?? rec.modelOptions;
      const banner = (await panel.banner.isVisible()) ? (await panel.banner.innerText()).trim() : "";
      if (banner) rec.banner = banner;
      if (failed(rec)) rec.error = `provider failure: ${(banner || rec.answer || "empty answer").split("\n")[0].slice(0, 200)}`; // e.g. a usage limit; asked again on the next run
    } catch (e) {
      rec.error = String((e as Error).message).split("\n")[0].slice(0, 300);
      // A failed case must not inherit the last answer or leave an active turn in the next trial.
      if (panel) { await panel.input.press("Escape").catch(() => {}); await panel.page.close().catch(() => {}); panel = undefined; }
    }
    appendFileSync(out, JSON.stringify(rec) + "\n");
    console.log(`[bench] ${system} ${c.id}${SAMPLES > 1 ? ` #${sample + 1}` : ""}: ${rec.error ? "ERROR " + rec.error : `${rec.doneMs} ms, ${String(rec.answer).split(/\s+/).filter(Boolean).length} words`}`);
    if (rec.error) { errors++; consecutiveErrors++; } else consecutiveErrors = 0;
    if (consecutiveErrors >= 3) { console.error("Stopping after three consecutive failures; remaining trials are pending and can be resumed."); break; }
  }
  expect(errors, "Benchmark execution errors occurred; saved records retained, quality assertions were not substituted").toBe(0);
});
