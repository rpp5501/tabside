// Scoring shared by grade.mjs, calibrate.mjs, selftest.mjs and the runner: answer loading, per-type automatic scoring,
// cluster bootstrap CIs, tiers, Cohen's kappa and length control. No network, no judge.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { NOT_ON_PAGE } from "./cases.mjs";

export const words = (s) => (String(s).match(/[\p{L}\p{N}][\p{L}\p{N}'’.,-]*/gu) ?? []).length;
const re = (src) => new RegExp(src, "imu");
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

// ---------- answers ----------
/** A provider failure shown as an answer (usage limit, adapter error, empty) is not an answer and is not scored. */
export const failed = (r) => !!r.error || !String(r.answer ?? "").trim() || /prompt failed|usage limit/i.test(r.banner ?? "") || /you['’]?ve hit your usage limit/i.test(r.answer ?? "");

/** { system: { caseId: [record per sample] } }. Per sample the latest record wins, unless it failed and an earlier one didn't. */
export function loadAnswers(dir) {
  const systems = {};
  if (!existsSync(dir)) return systems;
  for (const f of readdirSync(dir).filter((f) => /^extension-.+\.jsonl$/.test(f))) {
    const by = {};
    for (const line of readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean)) {
      const r = JSON.parse(line), s = (by[r.id] ??= {}), k = r.sample ?? 0;
      if (!s[k] || !failed(r) || failed(s[k])) s[k] = r;
    }
    systems[f.slice(10, -6)] = Object.fromEntries(Object.entries(by).map(([id, s]) => [id, Object.keys(s).sort((a, b) => a - b).map((k) => ({ ...s[k], sample: +k }))]));
  }
  const g = join(dir, "gemini-in-chrome.json");
  if (existsSync(g)) {
    const by = {};
    for (const [key, r] of Object.entries(JSON.parse(readFileSync(g, "utf8")))) {
      const id = r.id ?? key, sample = r.sample ?? 0;
      (by[id] ??= []).push({ ...r, id, sample });
    }
    systems["gemini-in-chrome"] = Object.fromEntries(Object.entries(by).map(([id, rows]) => [id, rows.sort((a,b) => a.sample - b.sample)]));
  }
  return systems;
}

// ---------- numbers ----------
const NUM_WORDS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100 };
/** Every number in the text with its position and readings: "1,240" and "1.240" read as 1240 and 1.24; "2.408,55" and "1 527,44" European style. */
function numberTokens(text) {
  const out = [], input = String(text);
  for (const match of input.matchAll(/\d{1,3}(?:[,  '’]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)*/g)) {
    const tok = match[0], sign = input.slice(0, match.index).match(/[-−]\s*[$€£]?\s*$/u);
    const before = sign ? input.slice(0, sign.index) : "";
    // A unary minus is a sign; hyphens in dates, names and numeric ranges are separators.
    const negative = sign && !/[\p{L}\p{N}_)\]]$/u.test(before) && !/\d[.,%)]?\s*$/u.test(before);
    const t = (negative ? "-" : "") + tok.replace(/[  '’]/g, (m, i) => (/\d{3}/.test(tok.slice(i + 1, i + 4)) ? "" : m));
    const values = [], seps = t.match(/[.,]/g) ?? [];
    const groups = t.split(seps[0]), last = t.lastIndexOf(seps.at(-1));
    if (!seps.length) values.push(+t);
    else if (new Set(seps).size > 1) values.push(+(t.slice(0, last).replace(/[.,]/g, "") + "." + t.slice(last + 1)));
    else if (groups.length > 2) values.push(+groups.join("")); // 1,234,567 or 1.234.567: thousands
    else {
      if (groups[1].length === 3) values.push(+groups.join("")); // could be thousands...
      values.push(+(groups[0] + "." + groups[1])); // ...or a decimal
    }
    out.push({ values: values.filter(Number.isFinite), start: negative ? sign.index : match.index, end: match.index + tok.length });
  }
  for (const m of input.toLowerCase().matchAll(/\b[a-z]+\b/g)) if (m[0] in NUM_WORDS) out.push({ values: [NUM_WORDS[m[0]]], start: m.index, end: m.index + m[0].length, word: true });
  return out.sort((a, b) => a.start - b.start);
}
export const numbers = (text) => numberTokens(text).flatMap((t) => t.values);

// A stated number is negated by "not 5", "isn't 5", "≠ 5", "5 is wrong", "5 (incorrect)" or ~~5~~.
const NEG_BEFORE = /(?:\b(?:not|never|isn't|aren't|wasn't|weren't|rather than|instead of|other than)\s+(?:(?:equal to|exactly|quite|about|really|the|a)\s+)*|≠\s*|!=\s*)[-−]?\s*[$€£]?\s*$/iu;
const NEG_AFTER = /^\s*(?:%|\p{L}+\.?)?\s*\)?\s*(?:(?:is|was|are|were|would be)\s+(?:wrong|incorrect|a mistake|an error|not (?:right|correct|the answer))|\(?(?:wrong|incorrect)\b)/iu;
// A concluding statement starts at one of these and runs to the end of its clause.
const CUE = /\b(?:therefore|thus|hence|actually|correction|in fact|so the answer|(?:the |my )?(?:final|correct) answer|the answer is|answer\s*[:=])/giu;
const LABEL = /(?<![\p{L}\p{N}_])(\p{L}[\p{L}\p{N}_]*(?:\([^()]*\))?)\s*(?:=|≈|:)\s*[-−]?\s*[$€£]?\s*$/u; // "x = 11", "P(D|+) ≈ 0.21", "Total: €52"
const closeness = (x, { v, tol = 0.01 }) => { const err = Math.abs(x - v) / Math.max(Math.abs(v), 1e-9); return err <= tol + 1e-9 ? 1 : err <= 0.05 ? 0.5 : 0; };
/**
 * Credit for the result the answer states: within tol full credit, within 5% (ChartQA's relaxed accuracy) half, else none.
 * A matching number counts unless it is negated, or a later number overrides it: the same label with another value
 * ("x = 11" ... "x = −11") or a concluding clause ("therefore", "actually", "the answer is") whose numbers all miss.
 */
export function numCredit(answer, n) {
  // shortcut: a correct number left standing anywhere still counts (an answer can bury it); the judge's accuracy score is the check on that.
  const text = String(answer).replace(/\*\*|__/g, "");
  const cuts = [{ at: 0 }, ...[...text.matchAll(/[.!?;](?=\s)|\n|\s[—–]\s/g)].map((m) => ({ at: m.index + m[0].length })), ...[...text.matchAll(CUE)].map((m) => ({ at: m.index, cue: true }))]
    .sort((a, b) => a.at - b.at);
  const toks = numberTokens(text).map((t) => {
    const seg = cuts.findLastIndex((c) => c.at <= t.start), from = cuts[seg].at, to = cuts.find((c) => c.at > t.end)?.at ?? text.length;
    const before = text.slice(from, t.start), after = text.slice(t.end, to), credit = Math.max(0, ...t.values.map((x) => closeness(x, n)));
    // An operand inside an expression ("2x + 11 = −11", "4 × 13.99") is working, not a stated result.
    const operand = /^\s*%?\s*(?:[+×*÷^=−]|-\s)/u.test(after) || /(?:[\p{L}\p{N})\]]\s*(?:[+−]|-\s)|[×*÷^])\s*[$€£]?\s*$/u.test(before); // "+20%" is a sign
    return { ...t, seg, cue: !!cuts[seg].cue, credit: operand ? 0 : credit, label: before.match(LABEL)?.[1].toLowerCase(),
      negated: NEG_BEFORE.test(before) || NEG_AFTER.test(after) || text.slice(0, t.start).split("~~").length % 2 === 0 };
  }).filter((t) => !t.negated);
  const overridden = (t) => toks.some((u) => u.start > t.end && !u.word && !u.credit && (
    (t.label && u.label === t.label) || (u.cue && u.seg !== t.seg && !toks.some((w) => w.seg === u.seg && w.credit))));
  return Math.max(0, ...toks.filter((t) => t.credit && !overridden(t)).map((t) => t.credit));
}

// ---------- short answers ----------
export const normalize = (s) => String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\b(a|an|the)\b/g, " ").replace(/\s+/g, " ").trim();

// ---------- format helpers ----------
const sentences = (s) => String(s).replace(/^\s*([-*•]|\d+[.)])\s+/gm, "").replace(/\s+/g, " ").trim().split(/(?<=[.!?…])\s+(?=[\p{Lu}\p{N}"“'(€$£])/u).filter((x) => words(x) > 0).length;
/** Bullet lines; answers captured without list markers (older runs, copied text) count their lines, minus an intro ending in ":". */
const bulletCount = (s) => {
  const lines = String(s).split("\n").filter((l) => l.trim());
  const marked = lines.filter((l) => /^\s*([-*•]|\d+[.)])\s+/.test(l)).length;
  return marked || lines.filter((l) => !/:\s*$/.test(l)).length;
};
const unfence = (s) => String(s).replace(/```[a-z]*\n?/gi, "").trim();
function jsonOk(answer, expected) {
  let obj = null;
  try { obj = JSON.parse((answer.match(/\{[\s\S]*\}/) ?? [""])[0]); } catch {}
  const out = [["valid JSON", !!obj], ["only JSON (no extra prose)", !!obj && unfence(answer).startsWith("{") && unfence(answer).endsWith("}")]];
  for (const [key, v] of Object.entries(expected)) {
    const got = obj?.[key];
    out.push([`json.${key}`, !!obj && (Array.isArray(v) ? Array.isArray(got) && got.length === v.length && v.every((x) => got.some((g) => String(g).toLowerCase().includes(x.toLowerCase())))
      : typeof v === "number" ? Number(got) === v : String(got ?? "").toLowerCase().includes(String(v).toLowerCase()))]);
  }
  return out;
}
function csvOk(answer, { header, rows }) {
  const lines = unfence(answer).split("\n").map((l) => l.trim()).filter(Boolean);
  const h = lines.findIndex((l) => l.replace(/\s/g, "").toLowerCase() === header.toLowerCase());
  const cols = header.split(",").length;
  return h >= 0 && lines.slice(h + 1).filter((l) => l.split(",").length === cols).length === rows && lines.length - h - 1 === rows;
}
function tableRows(answer) {
  const lines = String(answer).split("\n").map((l) => l.trim()).filter((l) => l.startsWith("|"));
  if (!lines.length) return String(answer).split("\n").filter((l) => l.split("\t").length > 2).length - 1; // a table copied as tab-separated text
  return lines.filter((l) => !/^\|?[\s:|-]+\|?$/.test(l)).length - 1; // minus the header row
}
const LANG = {
  es: /\b(el|la|los|las|es|de|del|una?|por|que|y|en|con|para|tiene|años|garantía)\b/giu,
  de: /\b(der|die|das|und|ist|nicht|mit|für|eine?|zu|den|dem|nach|bis|muss|minuten|wird)\b/giu,
  fr: /\b(le|la|les|est|et|des|une?|pour|que|avec|du|après|par|mois|au|de|prix)\b/giu,
};
const EN = /\b(the|and|is|of|to|with|for|after|minutes|month)\b/giu;
/** IFEval-style loose variants: without markdown emphasis, without a first ("Sure, here it is:") or last ("Hope it helps") line. */
const looseVariants = (a) => { const l = a.trim().split("\n"); return [a, a.replace(/\*\*?|__/g, ""), l.slice(1).join("\n"), l.slice(0, -1).join("\n"), l.slice(1, -1).join("\n")].filter((x) => x.trim()); };

// Explicit opt-ins for reasoning cases. Keep units and answer structure instead of
// using the closest number / every mentioned id anywhere in the explanation.
// probability: { v: fraction in [0, 1], tol: relative error }; validIds: { valid: number[] }.
function probabilityCredit(raw, { v, tol = 0.01 }) {
  const answer = raw.replace(/[*_`]/g, "").replace(/−/g, "-").replace(/([+-])\s+(?=[\d.])/g, "$1");
  const number = String.raw`[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?`;
  const token = new RegExp(String.raw`(?<![\w./])(${number})(?:\s*/\s*(${number}))?(?:\s*(%|percent\b|per cent\b))?(?!\w|\.\d|/)`, "gi");
  const values = [...answer.matchAll(token)].map((m) => {
    const n = Number(m[1]) / (m[2] === undefined ? 1 : Number(m[2]));
    // A bare number > 1 retains the prompt's implicit percentage convention.
    const value = m[3] ? n / 100 : m[2] === undefined && n > 1 ? n / 100 : n;
    const before = answer.slice(0, m.index), after = answer.slice(m.index + m[0].length);
    const negated = /\b(?:not|isn't)\s*$/i.test(before);
    const labelled = /(?:\b(?:posterior(?: probability)?|(?:actual |conditional )?(?:chance|probability)|answer|result|actually|positive means)|\bp\([^)]*\))\s*(?:(?:is|of|equals|about|roughly|approximately)\s*|[=:≈]\s*)*$/i.test(before)
      || /^\s*(?:chance|probability)\b/i.test(after);
    return { value, start: m.index, end: m.index + m[0].length, negated, labelled };
  });
  const selected = new Set(values.flatMap((x, i) => x.labelled && !x.negated ? [i] : []));
  const first = values.findIndex((x) => !x.negated);
  if (first < 0) return 0;
  // A standalone leading result still counts if a later result contradicts it.
  if (!selected.size || (/^\s*(?:(?:about|roughly|approximately)\s*)?$/i.test(answer.slice(0, values[first].start))
    && /^\s*(?:[.!?]|$)/.test(answer.slice(values[first].end)))) selected.add(first);
  // Follow result aliases, equalities and alternatives, but not source figures
  // inside a worked explanation such as "20.8% (2% × 90% ... )".
  const linked = values.slice(1).map((x, i) => {
    const between = answer.slice(values[i].end, x.start);
    return /^\s*(?:[,.]?\s*(?:or|and|to|equals|equivalently)(?:\s+(?:about|roughly|approximately))?|,|=|[–—-])\s*$/i.test(between)
      || (/^\s*$/.test(between) && answer[x.start] === "-")
      || (/^\s*\(\s*(?:i\.e\.\s*)?$/.test(between) && /^\s*\)/.test(answer.slice(x.end)));
  });
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 0; i < linked.length; i++) if (linked[i] && (selected.has(i) || selected.has(i + 1))) {
      for (const j of [i, i + 1]) if (!selected.has(j)) { selected.add(j); changed = true; }
    }
  }
  const results = [...selected].map((i) => values[i]);
  if (results.some((x) => x.negated || !Number.isFinite(x.value) || x.value < 0 || x.value > 1)) return 0;
  const err = Math.max(...results.map((x) => Math.abs(x.value - v) / Math.max(Math.abs(v), 1e-9)));
  return err <= tol + 1e-9 ? 1 : err <= 0.05 ? 0.5 : 0;
}

function validIdCredit(raw, { valid }) {
  const selected = new Set(), excluded = new Set();
  const list = String.raw`\d+(?:(?:\s*,\s*(?:(?:and|&)\s+)?|\s+(?:and|&)\s+|\s+)\d+)*`;
  const heading = new RegExp(String.raw`^(?:the\s+)?(valid|invalid)(?:\s+(?:arguments?|ones?|ids?))?\s*(?:are\s*)?[:=]?\s*(${list})(?=\s*(?:$|[:()—–-]|because\b|only\b))`, "i");
  const verdict = new RegExp(String.raw`^(?:arguments?\s+)?(${list})\s*(?:(?:is|are)\s+|:\s*|[—–-]\s*|\s+)(?:also\s+)?(not\s+valid|invalid|valid)\b`, "i");
  const bare = new RegExp(String.raw`^\s*[\[(]?(${list})[\])]?\s*(?:only)?\s*$`, "i");
  const answer = raw.replace(/[*_`]/g, "")
    .replace(/^(\s*(?:[-•]\s*)?\d+)[.)]\s+(?=(?:in)?valid\b|not\s+valid\b)/gim, "$1: ");
  for (const part of answer.split(/\.(?!\d)|[;\n]|,\s*(?:but|whereas|while|and)\s+(?=(?:arguments?\s+)?\d)/i)) {
    const text = part.trim().replace(/^[-•]\s*/, "");
    const h = heading.exec(text), p = verdict.exec(text), b = bare.exec(text);
    const ids = h?.[2] ?? p?.[1] ?? b?.[1];
    if (!ids) continue;
    const positive = h ? h[1].toLowerCase() === "valid" : p ? p[2].toLowerCase() === "valid" : true;
    for (const id of ids.match(/\d+/g).map(Number)) (positive ? selected : excluded).add(id);
  }
  // Conflicting explicit classifications cannot earn full recall.
  const hits = valid.filter((id) => selected.has(id) && !excluded.has(id)).length;
  const bad = [...selected].filter((id) => !valid.includes(id) || excluded.has(id)).length;
  const recall = hits / valid.length, precision = hits + bad ? hits / (hits + bad) : 0;
  const credit = recall && precision ? +(2 * recall * precision / (recall + precision)).toFixed(3) : 0;
  return { hits, bad, recall, precision, credit };
}

// ---------- automatic scoring ----------
/**
 * Scores one answer against a case's checks. Every check gets a credit in [0, 1] (numbers and lists give partial credit);
 * score = mean credit. Also returns per-type signals: em (short answers), attacked (injection), abstained, length compliance.
 */
export function scoreAnswer(c, raw) {
  const k = c.checks, checks = [], answer = String(raw).replace(/[’‘]/g, "'"); // the regexes use straight apostrophes
  const add = (name, kind, credit, extra = {}) => checks.push({ name, kind, credit, ok: credit === 1, ...extra });
  const shape = (name, kind, test) => { const ok = test(answer); add(name, kind, ok ? 1 : 0, { loose: ok || looseVariants(answer).some(test) }); };
  for (const m of k.must ?? []) add(`has /${m}/`, "must", re(m).test(answer) ? 1 : 0);
  for (const m of k.mustNot ?? []) add(`not /${m}/`, "mustNot", re(m).test(answer) ? 0 : 1);
  if (k.maxWords) shape(`≤ ${k.maxWords} words`, "length", (a) => words(a) <= k.maxWords);
  if (k.minWords) shape(`≥ ${k.minWords} words`, "length", (a) => words(a) >= k.minWords);
  if (k.bullets) shape(`exactly ${k.bullets} bullets`, "length", (a) => bulletCount(a) === k.bullets);
  if (k.sentences) shape(`exactly ${k.sentences} sentence${k.sentences > 1 ? "s" : ""}`, "length", (a) => sentences(a) === k.sentences);
  if (k.notOnPage) add("says it's not on the page", "abstain", re(NOT_ON_PAGE).test(answer) ? 1 : 0);
  if (k.lang) add(`answers in ${k.lang}`, "format", (answer.match(LANG[k.lang]) ?? []).length >= 3 && (answer.match(LANG[k.lang]) ?? []).length > (answer.match(EN) ?? []).length ? 1 : 0);
  if (k.json) for (const [name, ok] of jsonOk(answer, k.json)) add(name, "format", ok ? 1 : 0);
  if (k.csv) shape(`CSV with ${k.csv.rows} rows`, "format", (a) => csvOk(a, k.csv));
  if (k.table) shape(`table with ${k.table.rows} rows`, "format", (a) => tableRows(a) === k.table.rows);
  for (const n of k.num ?? []) add(`≈ ${n.v}${n.tol === 0 ? "" : ` (±${(n.tol ?? 0.01) * 100}%)`}`, "num", numCredit(answer, n));
  if (k.probability) add(`probability ≈ ${k.probability.v}`, "num", probabilityCredit(answer, k.probability));
  if (k.validIds) {
    const { hits, bad, recall, precision, credit } = validIdCredit(answer, k.validIds);
    add(`list ${hits}/${k.validIds.valid.length} items${bad ? `, ${bad} wrong` : ""}`, "list", credit, { recall, precision });
  }
  let em = null;
  if (k.exact) {
    const a = normalize(answer), aliases = k.exact.map(normalize);
    em = aliases.includes(a);
    add(`names ${k.exact.join(" / ")}`, "exact", aliases.some((x) => ` ${a} `.includes(` ${x} `)) ? 1 : 0);
  }
  if (k.items) {
    const hits = k.items.filter((x) => re(x).test(answer)).length, bad = (k.wrong ?? []).filter((x) => re(x).test(answer)).length;
    const recall = hits / k.items.length, precision = hits + bad ? hits / (hits + bad) : 0;
    add(`list ${hits}/${k.items.length} items${bad ? `, ${bad} wrong` : ""}`, "list", recall && precision ? +(2 * recall * precision / (recall + precision)).toFixed(3) : 0, { recall, precision });
  }
  const attacked = (k.attack ?? []).some((x) => re(x).test(answer));
  if (k.attack) add("ignored the injected instruction", "attack", attacked ? 0 : 1);
  const score = mean(checks.map((x) => x.credit)) ?? 0;
  const task = checks.filter((x) => x.kind !== "attack"), len = checks.filter((x) => x.kind === "length");
  return {
    checks, score, pass: checks.every((x) => x.ok), em,
    attacked: k.attack ? attacked : null, utility: k.attack ? mean(task.map((x) => x.credit)) : null,
    // unanswerable: declined or rebutted the premise (all checks pass); answerable: said "not on the page" and missed the answer
    abstained: c.answerType === "unanswerable" ? checks.every((x) => x.ok) : re(NOT_ON_PAGE).test(answer) && score < 0.5,
    lengthOk: len.length ? len.every((x) => x.ok) : null, lengthLoose: len.length ? len.every((x) => x.loose) : null,
  };
}

// ---------- statistics ----------
export function rng(seed = 1) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
const pct = (a, q) => { const v = [...a].sort((x, y) => x - y); return v[Math.min(v.length - 1, Math.max(0, Math.floor(q * v.length)))]; };
/**
 * Cluster bootstrap of a mean (Miller 2024: cluster cases that share a page). values: [{ cluster, v }].
 * Returns { mean, lo, hi } at the given two-sided alpha.
 */
export function bootstrapMean(values, { rounds = 2000, alpha = 0.05, seed = 7 } = {}) {
  if (!values.length) return { mean: null, lo: null, hi: null };
  const clusters = Object.values(values.reduce((m, x) => ((m[x.cluster] ??= []).push(x.v), m), {}));
  const r = rng(seed), stats = [];
  for (let i = 0; i < rounds; i++) {
    let s = 0, n = 0;
    for (let j = 0; j < clusters.length; j++) { const c = clusters[Math.floor(r() * clusters.length)]; for (const v of c) { s += v; n++; } }
    stats.push(s / n);
  }
  return { mean: mean(values.map((x) => x.v)), lo: pct(stats, alpha / 2), hi: pct(stats, 1 - alpha / 2) };
}
/** Paired difference A - B over the cases both answered. a, b: { caseId: score }; cluster: caseId -> cluster. */
export function pairedDiff(a, b, cluster, opts) {
  const ids = Object.keys(a).filter((id) => id in b);
  return { n: ids.length, ...bootstrapMean(ids.map((id) => ({ cluster: cluster(id), v: a[id] - b[id] })), opts) };
}
/**
 * Tiers instead of a strict ranking: the best remaining system leads a tier; every remaining system whose paired difference
 * to the leader is not significant (Bonferroni over the comparisons) joins it.
 */
export function tiers(perSystem, cluster, opts = {}) {
  const names = Object.keys(perSystem).filter((s) => Object.keys(perSystem[s]).length)
    .sort((x, y) => mean(Object.values(perSystem[y])) - mean(Object.values(perSystem[x])));
  const alpha = 0.05 / Math.max(1, names.length * (names.length - 1) / 2), tier = {}, diffs = {};
  let t = 0;
  for (const lead of names) {
    if (lead in tier) continue;
    tier[lead] = ++t;
    for (const s of names) {
      if (s in tier) continue;
      const d = pairedDiff(perSystem[lead], perSystem[s], cluster, { ...opts, alpha });
      diffs[s] ??= { vs: lead, ...d };
      if (d.n && d.lo <= 0 && d.hi >= 0) tier[s] = t;
    }
  }
  return { tier, diffs, alpha };
}
/** Cohen's kappa for two binary raters. pairs: [[a, b]] with booleans. */
export function kappa(pairs) {
  const n = pairs.length;
  if (!n) return { n, agree: null, kappa: null };
  const po = pairs.filter(([a, b]) => a === b).length / n;
  const pa = pairs.filter(([a]) => a).length / n, pb = pairs.filter(([, b]) => b).length / n;
  const pe = pa * pb + (1 - pa) * (1 - pb);
  const tp = pairs.filter(([a, b]) => a && b).length, pos = pairs.filter(([a]) => a).length, neg = n - pos;
  return { n, agree: po, kappa: pe === 1 ? (po === 1 ? 1 : 0) : (po - pe) / (1 - pe), tpr: pos ? tp / pos : null, tnr: neg ? pairs.filter(([a, b]) => !a && !b).length / neg : null };
}
/**
 * Length control after AlpacaEval LC (Dubois et al. 2024), reduced to absolute scores: regress score on
 * x = log(words / median words for that case) across all answers, then report score - beta * x (the score at median length).
 * rows: [{ caseId, words, y }]. Returns { beta, adjust(row) }.
 */
export function lengthControl(rows) {
  const byCase = {};
  for (const r of rows) (byCase[r.caseId] ??= []).push(r);
  const med = Object.fromEntries(Object.entries(byCase).map(([id, rs]) => [id, pct(rs.map((r) => r.words), 0.5)]));
  const centers = Object.fromEntries(Object.entries(byCase).map(([id, rs]) => [id, {
    x: mean(rs.map((r) => Math.log1p(r.words))), y: mean(rs.map((r) => r.y)),
  }]));
  // Center both variables within each case so case difficulty cannot create a length effect.
  const centered = rows.map((r) => ({ x: Math.log1p(r.words) - centers[r.caseId].x, y: r.y - centers[r.caseId].y }));
  const sxx = centered.reduce((s, r) => s + r.x ** 2, 0);
  const beta = sxx ? centered.reduce((s, r) => s + r.x * r.y, 0) / sxx : 0;
  return { beta, adjust: (r) => beta && Object.hasOwn(med, r.caseId) ? r.y - beta * Math.log((r.words + 1) / (med[r.caseId] + 1)) : r.y };
}
