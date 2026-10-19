// Human-label calibration of the judge (Husain; Thakur et al.: report chance-corrected agreement, not raw agreement).
//   node bench/quality/calibrate.mjs pick [--n 30] [--force]   choose answers to label -> bench/results/human-labels.json
//   node bench/quality/serve.mjs, then http://127.0.0.1:8787/label   label them (blind: no system names)
//   node bench/quality/grade.mjs, then node bench/quality/calibrate.mjs   judge-vs-human Cohen's kappa per criterion
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CASES } from "./cases.mjs";
import { loadAnswers, failed, kappa } from "./score.mjs";

const RESULTS = process.env.BENCH_RESULTS_DIR || fileURLToPath(new URL("../results", import.meta.url));
export const LABELS_FILE = join(RESULTS, "human-labels.json");
import { DIMS } from "./judge-scores.mjs";
export const CRITERIA = DIMS; // humans label the same rubric dimensions as the judge (pass = a careful human accepts it)
export const labelKey = (system, id, sample) => `${system}|${id}|${sample}`;
export const readLabels = () => (existsSync(LABELS_FILE) ? JSON.parse(readFileSync(LABELS_FILE, "utf8")) : { items: [], labels: {} });

/** entries: [{ system, id, sample, judge: {criterion: 1-5} | null, pass: all auto checks passed }]. Judge pass = score >= 4. */
export function humanAgreement(entries) {
  const { labels } = readLabels(), by = new Map(entries.map((e) => [labelKey(e.system, e.id, e.sample), e]));
  const labelled = Object.entries(labels).map(([k, l]) => [by.get(k), l]).filter(([e]) => e);
  const rows = CRITERIA.map((k) => ({ name: `judge ${k}`, ...kappa(labelled.filter(([e, l]) => e.judge && typeof l[k] === "boolean").map(([e, l]) => [l[k], e.judge[k] >= 4])) }));
  rows.push({ name: "auto checks (all pass) vs human accuracy", ...kappa(labelled.filter(([e, l]) => typeof e.pass === "boolean" && typeof l.accuracy === "boolean").map(([e, l]) => [l.accuracy, e.pass])) });
  return { n: Object.keys(labels).length, rows };
}

/** Deterministic stratified pick: spread over systems and answer types, first sample of each case only. */
export function pick(n = 30) {
  const hash = (s) => createHash("sha1").update(s).digest("hex");
  const pool = Object.entries(loadAnswers(RESULTS)).flatMap(([system, answers]) => CASES.filter((c) => answers[c.id]?.[0] && !failed(answers[c.id][0]))
    .map((c) => ({ system, c, a: answers[c.id][0] }))).sort((x, y) => hash(labelKey(x.system, x.c.id, 0)).localeCompare(hash(labelKey(y.system, y.c.id, 0))));
  const out = [], count = (k, v) => out.filter((x) => x[k] === v).length;
  const cost = (x) => count("system", x.system) + count("type", x.c.answerType) + 100 * count("id", x.c.id); // prefer cases not yet picked
  while (out.length < n && pool.length) { // take the candidate whose system and answer type are least represented so far
    pool.sort((x, y) => cost(x) - cost(y));
    const x = pool.shift();
    out.push({ key: labelKey(x.system, x.c.id, 0), system: x.system, id: x.c.id, type: x.c.answerType, sample: 0, tabs: x.c.tabs, prompt: x.c.fullPrompt, reference: x.c.reference, answer: x.a.answer });
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv[2] === "pick") {
    const cur = readLabels();
    if (Object.keys(cur.labels).length && !process.argv.includes("--force")) {
      console.log(`${LABELS_FILE} already has ${Object.keys(cur.labels).length} labels; not overwriting (use --force to start over).`);
      process.exit(1);
    }
    const n = Number(process.argv[process.argv.indexOf("--n") + 1]) || 30;
    const items = pick(n);
    writeFileSync(LABELS_FILE, JSON.stringify({ items, labels: {} }, null, 1));
    console.log(`${items.length} answers to label -> ${LABELS_FILE}\nLabel them at http://127.0.0.1:8787/label (node bench/quality/serve.mjs).`);
  } else {
    const scoresFile = join(RESULTS, "scores.json");
    if (!existsSync(scoresFile)) { console.log("Run node bench/quality/grade.mjs first (it writes scores.json)."); process.exit(1); }
    const h = humanAgreement(JSON.parse(readFileSync(scoresFile, "utf8")));
    console.log(`${h.n} labelled answers. Judge pass = score >= 4. kappa > 0.6 is substantial agreement; < 0.4 means the judge needs work.`);
    console.table(h.rows.map((r) => ({ criterion: r.name, n: r.n, agree: r.agree == null ? "–" : `${Math.round(r.agree * 100)}%`, kappa: r.kappa?.toFixed(2) ?? "–",
      judgePassesHumanPass: r.tpr == null ? "–" : `${Math.round(r.tpr * 100)}%`, judgeFailsHumanFail: r.tnr == null ? "–" : `${Math.round(r.tnr * 100)}%` })));
  }
}
