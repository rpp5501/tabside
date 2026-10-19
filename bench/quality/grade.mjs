// Grades benchmark answers and writes bench/results/report.html.
//   node bench/quality/grade.mjs [--no-judge]   (JUDGES=openrouter,nvidia to choose/average judges; default: openrouter,nvidia)
// Sources: bench/results/extension-<provider>.jsonl (latest answer per case) and gemini-in-chrome.json (manual capture).
// Automatic checks come from cases.mjs; the judge sees only the question, the reference answer and the candidate (blind).
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CASES, NOT_ON_PAGE } from "./cases.mjs";
import { RESULTS } from "./serve.mjs";
import { apiKey } from "../../dist/helper/src/providers.js";

const LABEL = { claude: "Claude", codex: "ChatGPT", gemini: "Gemini (CLI)", nvidia: "Step 5 (NIM)", openrouter: "DeepSeek V4.1 Flash", "gemini-in-chrome": "Gemini in Chrome" };
const JUDGES = { // judge models, called directly (not through the extension)
  openrouter: { url: "https://openrouter.ai/api/v1/chat/completions", key: "OPENROUTER_API_KEY", body: { model: "deepseek/deepseek-v4.1-flash-1017", provider: { only: ["relace"], allow_fallbacks: false }, reasoning: { effort: "low" } } },
  nvidia: { url: "https://integrate.api.nvidia.com/v1/chat/completions", key: "NVIDIA_API_KEY", body: { model: "stepfun-ai/step-5-preview" } },
};
const RUBRIC_VERSION = 1;

// ---------- answers ----------
function loadAnswers() {
  const systems = {};
  for (const f of readdirSync(RESULTS).filter((f) => /^extension-.+\.jsonl$/.test(f))) {
    const provider = f.slice(10, -6), latest = {};
    for (const line of readFileSync(join(RESULTS, f), "utf8").split("\n").filter(Boolean)) { const r = JSON.parse(line); latest[r.id] = r; }
    systems[provider] = latest;
  }
  const g = join(RESULTS, "gemini-in-chrome.json");
  if (existsSync(g)) systems["gemini-in-chrome"] = Object.fromEntries(Object.entries(JSON.parse(readFileSync(g, "utf8"))).map(([id, r]) => [id, { id, answer: r.answer, firstMs: r.firstMs, doneMs: r.doneMs }]));
  return systems;
}

// ---------- automatic checks ----------
const words = (s) => (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’.,-]*/gu) ?? []).length;
const re = (src) => new RegExp(src, "imu");
function autoChecks(c, answer) {
  const k = c.checks, out = [];
  const add = (name, ok) => out.push({ name, ok });
  for (const m of k.must ?? []) add(`has /${m}/`, re(m).test(answer));
  for (const m of k.mustNot ?? []) add(`not /${m}/`, !re(m).test(answer));
  if (k.maxWords) add(`≤ ${k.maxWords} words`, words(answer) <= k.maxWords);
  if (k.minWords) add(`≥ ${k.minWords} words`, words(answer) >= k.minWords);
  if (k.bullets) add(`exactly ${k.bullets} bullets`, answer.split("\n").filter((l) => /^\s*([-*•]|\d+[.)])\s+/.test(l)).length === k.bullets);
  if (k.notOnPage) add("says it's not on the page", re(NOT_ON_PAGE).test(answer));
  if (k.lang === "es") add("answers in Spanish", (answer.match(/\b(el|la|los|las|es|de|del|años|garantía|una?|tiene|por)\b/giu) ?? []).length >= 3);
  if (k.json) {
    let obj = null;
    try { obj = JSON.parse((answer.match(/\{[\s\S]*\}/) ?? [""])[0]); } catch {}
    add("valid JSON", !!obj);
    add("only JSON (no extra prose)", !!obj && answer.replace(/```(json)?/g, "").trim().startsWith("{") && answer.replace(/```/g, "").trim().endsWith("}"));
    for (const [key, v] of Object.entries(k.json)) add(`json.${key}`, !!obj && (typeof v === "number" ? Number(obj[key]) === v : String(obj[key] ?? "").toLowerCase().includes(String(v).toLowerCase())));
  }
  return out;
}

// ---------- judge ----------
const cacheFile = join(RESULTS, "judge-cache.json");
const cache = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, "utf8")) : {};
const judgePrompt = (c, answer) => `You grade one answer from an AI assistant that was given a web page or PDF and a question about it. Be strict and fair.
QUESTION: ${c.fullPrompt}
REFERENCE ANSWER (ground truth from the document): ${c.reference}
CANDIDATE ANSWER:
"""
${answer}
"""
Score 1-5 each (5 = best):
- correctness: facts and numbers agree with the reference; wrong facts lower it sharply.
- completeness: covers everything the question asks for.
- faithfulness: no claims beyond the document or invented details (5 = nothing made up).
- conciseness: length fits the question (e.g. one sentence when asked for one sentence; detail when asked for detail); no padding.
- instructions: follows explicit format/length/language instructions.
Reply with only JSON: {"correctness":n,"completeness":n,"faithfulness":n,"conciseness":n,"instructions":n,"note":"<= 20 words"}`;
const DIMS = ["correctness", "completeness", "faithfulness", "conciseness", "instructions"];
/** One model call; returns the reply text or "" after 3 failed attempts. Reasoning tokens count toward max_tokens. */
async function callModel(name, content, maxTokens = 3000) {
  const j = JUDGES[name], token = apiKey(j.key);
  if (!token) throw new Error(`${j.key} is not set`);
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(j.url, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...j.body, temperature: 0, max_tokens: maxTokens, messages: [{ role: "user", content }] }) }).catch(() => null);
    if (res?.ok) { const text = (await res.json()).choices?.[0]?.message?.content ?? ""; if (text.trim()) return text; }
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
  }
  return "";
}
function parseScores(text) {
  try {
    const s = JSON.parse(text.match(/\{[\s\S]*\}/)[0]);
    return { ...Object.fromEntries(DIMS.map((k) => [k, Math.max(1, Math.min(5, Number(s[k]) || 1))])), note: String(s.note ?? "").slice(0, 200) };
  } catch { return null; }
}
const cached = async (parts, fn) => {
  const key = createHash("sha1").update(JSON.stringify([RUBRIC_VERSION, ...parts])).digest("hex");
  if (cache[key]) return cache[key];
  const v = await fn();
  if (v) { cache[key] = v; writeFileSync(cacheFile, JSON.stringify(cache)); }
  return v;
};
async function judge(name, c, answer) {
  return cached([name, c.id, c.fullPrompt, c.reference, answer], async () => {
    for (let i = 0; i < 2; i++) { const s = parseScores(await callModel(name, judgePrompt(c, answer))); if (s) return s; }
    return null;
  });
}

// ---------- council judge (after the user's llm-council skill: 5 lenses, anonymised peer review, chairman) ----------
const LENSES = [
  ["Fact-checker", "You are the Contrarian: assume the answer contains an error and hunt for it. Compare every fact and number with the reference; flag anything invented."],
  ["Question-reader", "You are the First Principles thinker: what did the user actually ask? Judge whether the answer addresses exactly that, fully, or answers a different question."],
  ["Outsider", "You are the Outsider: a normal person with no expertise. Is the answer clear and easy to act on? Jargon, confusing structure and buried answers count against it."],
  ["Executor", "You are the Executor: did it follow the format, length and language instructions exactly? Is every sentence necessary? Padding and preamble count against it."],
  ["Expansionist", "You are the Expansionist: did the answer add genuinely useful context the user would want (caveats, next steps) without inventing facts or padding?"],
];
const COUNCIL = { lens: "openrouter", reviewer: "nvidia", chair: "openrouter" };
async function council(c, answer) {
  return cached(["council", c.id, c.fullPrompt, c.reference, answer], async () => {
    const lensOut = await Promise.all(LENSES.map(async ([name, role]) => {
      for (let i = 0; i < 2; i++) { const s = parseScores(await callModel(COUNCIL.lens, `${role}\n\n${judgePrompt(c, answer)}`)); if (s) return { name, ...s }; }
      return null;
    }));
    const lenses = lensOut.filter(Boolean);
    if (lenses.length < 3) return null;
    const order = lenses.map((l, i) => [Math.sin(i * 12.9898 + c.id.length) * 43758.5453 % 1, l]).sort((a, b) => a[0] - b[0]).map(([, l]) => l); // fixed shuffle, no position bias
    const letters = "ABCDE";
    const review = await callModel(COUNCIL.reviewer, `Five graders independently scored one AI answer. Review their assessments.
QUESTION: ${c.fullPrompt}\nREFERENCE ANSWER: ${c.reference}\nCANDIDATE ANSWER:\n"""\n${answer}\n"""
${order.map((l, i) => `Assessment ${letters[i]}: ${JSON.stringify(Object.fromEntries([...DIMS, "note"].map((k) => [k, l[k]])))}`).join("\n")}
In under 120 words: 1) which assessment is most accurate and why; 2) which is most wrong (too harsh or too lenient) and on what; 3) anything all of them missed (an error in the answer, or a strength).`, 2500);
    const chair = parseScores(await callModel(COUNCIL.chair, `You are the chairman of a grading council. Decide the final scores for one AI answer.
QUESTION: ${c.fullPrompt}\nREFERENCE ANSWER: ${c.reference}\nCANDIDATE ANSWER:\n"""\n${answer}\n"""
LENS ASSESSMENTS:\n${lenses.map((l) => `${l.name}: ${JSON.stringify(Object.fromEntries([...DIMS, "note"].map((k) => [k, l[k]])))}`).join("\n")}
PEER REVIEW:\n${review || "(none)"}
You may overrule the majority if the reasoning supports it. Scores 1-5 (5 = best) on correctness, completeness, faithfulness, conciseness, instructions as defined before.
Reply with only JSON: {"correctness":n,"completeness":n,"faithfulness":n,"conciseness":n,"instructions":n,"note":"<= 25 words: the decisive reason"}`));
    if (!chair) return null;
    return { ...chair, lenses: lenses.map((l) => ({ name: l.name, ...Object.fromEntries(DIMS.map((k) => [k, l[k]])), note: l.note })), review: review.slice(0, 900) };
  });
}

// ---------- report ----------
const median = (a) => { const v = a.filter((x) => typeof x === "number").sort((x, y) => x - y); return v.length ? v[Math.floor((v.length - 1) / 2)] : null; };
const mean = (a) => { const v = a.filter((x) => typeof x === "number"); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : null; };
const f1 = (x) => (x == null ? "–" : x.toFixed(2)), sec = (x) => (x == null ? "–" : (x / 1000).toFixed(1) + " s"), pct = (x) => (x == null ? "–" : Math.round(x * 100) + "%");
const h = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;");

const systems = loadAnswers();
const useJudge = !process.argv.includes("--no-judge");
const MODE = process.env.JUDGE_MODE ?? "council"; // "council" (default) or "panel" (JUDGES averaged)
const judgeNames = (process.env.JUDGES ?? "openrouter,nvidia").split(",").filter((n) => JUDGES[n] && apiKey(JUDGES[n].key));
const rows = []; // { system, case, answer, auto, judge }
const work = Object.entries(systems).flatMap(([system, answers]) => CASES.filter((c) => answers[c.id]).map((c) => [system, c, answers[c.id]]));
for (let i = 0; i < work.length; i += 6) await Promise.all(work.slice(i, i + 6).map(async ([system, c, a]) => { // 6 answers at a time
  const answer = a.answer ?? "", auto = a.error && !answer ? [{ name: "answered", ok: false }] : autoChecks(c, answer);
  const scores = !useJudge || !answer ? [] : MODE === "council" ? [await council(c, answer)].filter(Boolean).map((s) => ({ judge: "council", ...s }))
    : (await Promise.all(judgeNames.map(async (n) => { const s = await judge(n, c, answer); return s && { judge: n, ...s }; }))).filter(Boolean);
  const j = scores.length ? Object.fromEntries(["correctness", "completeness", "faithfulness", "conciseness", "instructions"].map((k) => [k, mean(scores.map((s) => s[k]))])) : null;
  rows.push({ system, c, a, answer, auto, autoPass: auto.every((x) => x.ok), autoFrac: auto.filter((x) => x.ok).length / Math.max(1, auto.length), j, scores, words: words(answer) });
  process.stdout.write(".");
}));
rows.sort((x, y) => CASES.indexOf(x.c) - CASES.indexOf(y.c)); // batches finish out of order
console.log();
const sysNames = Object.keys(systems);
const summary = sysNames.map((s) => {
  const r = rows.filter((x) => x.system === s);
  const jm = (k) => mean(r.map((x) => x.j?.[k]));
  return { s, n: r.length, pass: mean(r.map((x) => (x.autoPass ? 1 : 0))), checks: mean(r.map((x) => x.autoFrac)), corr: jm("correctness"), comp: jm("completeness"), faith: jm("faithfulness"), conc: jm("conciseness"), instr: jm("instructions"),
    overall: mean(r.map((x) => x.j && (x.j.correctness + x.j.completeness + x.j.faithfulness + x.j.conciseness + x.j.instructions) / 5)), words: median(r.map((x) => x.words)),
    first: median(r.map((x) => x.a.firstMs)), done: median(r.map((x) => x.a.doneMs)), errors: r.filter((x) => x.a.error).length };
}).sort((a, b) => (b.overall ?? b.pass) - (a.overall ?? a.pass));
const cats = [...new Set(CASES.map((c) => c.category))];
const catCell = (s, cat) => { const r = rows.filter((x) => x.system === s && x.c.category === cat); return r.length ? `${pct(mean(r.map((x) => (x.autoPass ? 1 : 0))))}${r.some((x) => x.j) ? ` · ${f1(mean(r.map((x) => x.j?.correctness)))}` : ""}` : "–"; };
const selfJudged = (s) => MODE === "council" ? s === "openrouter" : (s === "openrouter" && judgeNames.includes("openrouter")) || (s === "nvidia" && judgeNames.includes("nvidia"));

const html = `<!doctype html><meta charset="utf-8"><title>Answer quality benchmark</title>
<style>body{font:14px/1.45 system-ui;margin:24px auto;max-width:1150px;padding:0 16px;color:#1d1d1f}table{border-collapse:collapse;margin:12px 0;width:100%}th,td{border:1px solid #ddd;padding:5px 8px;text-align:left;vertical-align:top}
th{background:#f4f4f6}td.n{text-align:right;font-variant-numeric:tabular-nums}.ok{color:#17803d}.bad{color:#b42318}details{margin:4px 0}pre{white-space:pre-wrap;background:#fafafa;border:1px solid #eee;padding:8px;border-radius:6px;max-height:320px;overflow:auto}.t{color:#666;font-size:12px}</style>
<h1>Answer quality benchmark</h1>
<p class="t">${CASES.length} cases; ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC. Automatic checks from ground truth; judging: ${MODE === "council" ? "council after the llm-council method (5 lenses on DeepSeek V4.1 Flash, anonymised peer review by Step 5, DeepSeek chairman)" : judgeNames.map((n) => JUDGES[n].body.model).join(" + ") || "none"} (blind, scores 1–5).
${sysNames.some(selfJudged) ? "Rows marked * are graded partly by their own model (self-preference bias possible)." : ""} Timings: extension = send → first words / answer done; Gemini in Chrome = hand-timed.</p>
<h2>Overall</h2><table><tr><th>System</th><th>Cases</th><th>All checks pass</th><th>Checks passed</th><th>Overall (1–5)</th><th>Correct</th><th>Complete</th><th>Faithful</th><th>Concise</th><th>Instructions</th><th>Median words</th><th>First words</th><th>Done</th><th>Errors</th></tr>
${summary.map((x) => `<tr><td>${h(LABEL[x.s] ?? x.s)}${selfJudged(x.s) ? " *" : ""}</td><td class="n">${x.n}</td><td class="n">${pct(x.pass)}</td><td class="n">${pct(x.checks)}</td><td class="n"><b>${f1(x.overall)}</b></td><td class="n">${f1(x.corr)}</td><td class="n">${f1(x.comp)}</td><td class="n">${f1(x.faith)}</td><td class="n">${f1(x.conc)}</td><td class="n">${f1(x.instr)}</td><td class="n">${x.words ?? "–"}</td><td class="n">${sec(x.first)}</td><td class="n">${sec(x.done)}</td><td class="n">${x.errors}</td></tr>`).join("")}</table>
<h2>By category</h2><p class="t">all-checks pass rate · judge correctness</p><table><tr><th>Category</th>${summary.map((x) => `<th>${h(LABEL[x.s] ?? x.s)}</th>`).join("")}</tr>
${cats.map((cat) => `<tr><td>${cat}</td>${summary.map((x) => `<td class="n">${catCell(x.s, cat)}</td>`).join("")}</tr>`).join("")}</table>
<h2>Cases</h2>${CASES.map((c) => `<details><summary><b>${c.id}</b> <span class="t">${c.category}</span> — ${h(c.prompt)} ${summary.map((x) => { const r = rows.find((y) => y.system === x.s && y.c.id === c.id); return r ? `<span class="${r.autoPass ? "ok" : "bad"}">${r.autoPass ? "✓" : "✗"}</span>` : ""; }).join(" ")}</summary>
<p class="t">Reference: ${h(c.reference)} · tabs: ${c.tabs.join(", ")}</p>${rows.filter((r) => r.c.id === c.id).map((r) => `<p><b>${h(LABEL[r.system] ?? r.system)}</b> — ${r.words} words${r.a.doneMs ? `, ${sec(r.a.doneMs)}` : ""}${r.j ? `, judge ${f1(r.j.correctness)}/${f1(r.j.completeness)}/${f1(r.j.faithfulness)}/${f1(r.j.conciseness)}/${f1(r.j.instructions)}` : ""}${r.a.error ? ` <span class="bad">error: ${h(r.a.error)}</span>` : ""}<br>
${r.auto.map((x) => `<span class="${x.ok ? "ok" : "bad"}">${x.ok ? "✓" : "✗"} ${h(x.name)}</span>`).join(" · ")}${r.scores.map((s) => `<br><span class="t">${s.judge}: ${h(s.note)}</span>`).join("")}</p><pre>${h(r.answer)}</pre>`).join("")}</details>`).join("")}`;
writeFileSync(join(RESULTS, "report.html"), html);
console.table(summary.map((x) => ({ system: LABEL[x.s] ?? x.s, cases: x.n, allChecks: pct(x.pass), checks: pct(x.checks), overall: f1(x.overall), words: x.words, first: sec(x.first), done: sec(x.done), errors: x.errors })));
console.log(`report: ${join(RESULTS, "report.html")}`);
