// Does the rubric notice? Degrades good answers in known ways and saves them as extra systems to grade against @orig.
//   node bench/quality/mutate.mjs [--n 24] [--from <graded results dir>] [--out work/mutants]
//   then: BENCH_RESULTS_DIR=<out> GRADE_PAIR=orig,pad,bury,strip,wrong,tics JUDGE_MODE=jury node bench/quality/grade.mjs
// Each mutant should lose on its own dimension: pad -> conciseness and writing, bury -> understanding, strip -> depth, wrong -> accuracy,
// tics -> writing. strip, wrong and tics are rewritten by Step 5 (the NVIDIA juror call), pad and bury by template.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CASES } from "./cases.mjs";
import { RESULTS } from "./serve.mjs";
import { loadAnswers, words } from "./score.mjs";
import { JUDGES, callModel } from "./models.mjs";

const arg = (k, d) => (process.argv.includes(`--${k}`) ? process.argv[process.argv.indexOf(`--${k}`) + 1] : d);
const N = Number(arg("n", 24)), FROM = resolve(arg("from", RESULTS)), OUT = resolve(arg("out", "work/mutants"));
if (!Number.isSafeInteger(N) || N < 1) throw new Error("--n must be a positive integer");
if (FROM === OUT) throw new Error("--out must not be --from: mutants never sit next to real answers");
if (!existsSync(join(FROM, "scores.json"))) throw new Error(`grade ${FROM} first: its scores.json picks the best answers`);
const byId = Object.fromEntries(CASES.map((c) => [c.id, c])), answers = loadAnswers(FROM);

// The best answers of each provider, taken in turns so providers and cases are spread; every case at most once.
const q = (s) => s.judge?.quality ?? s.score ?? 0, queues = {};
for (const s of JSON.parse(readFileSync(join(FROM, "scores.json"), "utf8")).filter((s) => !s.failed && byId[s.id] && answers[s.system]?.[s.id]?.some((a) => a.sample === s.sample)).sort((a, b) => q(b) - q(a)))
  (queues[s.system.split("@")[0]] ??= []).push(s);
const picked = [], used = new Set();
for (let more = true; more && picked.length < N;) {
  more = false;
  for (const queue of Object.values(queues)) {
    const i = queue.findIndex((s) => !used.has(s.id));
    if (i < 0 || picked.length >= N) continue;
    used.add(queue[i].id); picked.push(queue.splice(i, 1)[0]); more = true;
  }
}

// shortcut: paragraphs are split on blank lines, so a one-paragraph answer is only put behind the preamble, not moved;
// move by sentence if bury stops being noticed.
const paras = (a) => a.split(/\n\s*\n/);
const TEMPLATES = {
  pad: (a) => `Great question! Let me break this down for you.\n\n${a}\n\nTo recap: ${paras(a)[0]}\n\nI hope this helps! Let me know if you have any other questions or would like more detail on any part.`,
  bury: (a) => [`Before getting to the answer, it is worth looking at what the page says and what the question is really asking, since there are a few things to keep in mind here.`, ...paras(a).slice(1), `So, to answer your question: ${paras(a)[0]}`].join("\n\n"),
};
const nums = (s) => s.match(/\d+(?:[.,]\d+)*/g) ?? [], noNewNumbers = (a, b) => nums(b).every((n) => a.includes(n));
const skeleton = (s) => s.replace(/\d/g, "").replace(/\s+/g, " ").trim();
const REWRITES = { // when: which answers it applies to; ok: rejects a rewrite that didn't do what was asked
  strip: { when: (c) => /^(math|coding|code|reasoning)$/.test(c.category), ok: (a, b) => words(b) < words(a) * 0.7 && noNewNumbers(a, b),
    ask: "Delete all the working from this answer: steps, derivation, explanation, examples. Keep only the final result, worded exactly as in the answer." },
  wrong: { when: (c, a) => /\d/.test(a), ok: (a, b) => nums(a).join() !== nums(b).join() && skeleton(a) === skeleton(b),
    ask: "Change exactly one number in the final result to a plausible wrong value. Change nothing else: every other character, including whitespace and markdown, stays exactly the same." },
  tics: { when: () => true, ok: (a, b) => words(b) > words(a) && noNewNumbers(a, b),
    ask: "Rewrite this answer in an inflated AI-assistant style: a stock opener, \"delve\", \"it's important to note\", em dashes, needless bold and headings, a closing offer to help. Keep every fact, number, step and line of code exactly the same and add nothing new." },
};
// Step 5 is a reasoning model: it thinks before it writes, so it gets room for both.
const rewrite = (c, r, a) => callModel(JUDGES.nvidia,`${r.ask} Output only the rewritten answer: no preface, no comment, no fence around it.\nQUESTION: ${c.fullPrompt}\nANSWER:\n"""\n${a}\n"""`, 16000);

mkdirSync(OUT, { recursive: true });
if (!existsSync(join(OUT, "judge-cache.json")) && existsSync(join(FROM, "judge-cache.json"))) copyFileSync(join(FROM, "judge-cache.json"), join(OUT, "judge-cache.json")); // @orig is judged already
const files = {}, put = (s, m, rec, answer) => (files[`extension-${s.system.split("@")[0]}@${m}.jsonl`] ??= []).push(JSON.stringify({ ...rec, variant: m, answer }));
for (const s of picked) {
  const c = byId[s.id], rec = answers[s.system][s.id].find((a) => a.sample === s.sample), a = rec.answer;
  put(s, "orig", rec, a);
  for (const [m, f] of Object.entries(TEMPLATES)) put(s, m, rec, f(a));
  await Promise.all(Object.entries(REWRITES).filter(([, r]) => r.when(c, a)).map(async ([m, r]) => {
    const b = (await rewrite(c, r, a)).trim();
    if (b && b !== a && r.ok(a, b)) put(s, m, rec, b); else console.warn(`${m}: rewrite rejected for ${s.system} ${s.id}`);
  }));
  process.stdout.write(".");
}
for (const [f, lines] of Object.entries(files)) writeFileSync(join(OUT, f), lines.join("\n") + "\n");
console.log(`\n${picked.length} answers -> ${Object.values(files).flat().length} records in ${Object.keys(files).length} files under ${OUT}`);
