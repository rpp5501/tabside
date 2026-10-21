// Self-test of the benchmark (no AI, no network): node bench/quality/selftest.mjs
// 1. Every case is well formed and its tabs, selections and injected payloads exist in the generated fixtures.
// 2. Key answers are recomputed independently from the generated pages (HTML tables, PDF text) and must match the references.
// 3. Every case's checks pass on its own reference (except refFree references, which describe a good answer).
// 4. Wrong answers fail; the scoring helpers (numbers, lists, kappa, bootstrap, tiers, length control) behave.
// 5. Needles sit at their stated depth and their key words appear nowhere else; the long pages have the intended size.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CASES, FIXTURE_FACTS, TOPICS, buildFixtures } from "./cases.mjs";
import { scoreAnswer, numbers, numCredit, kappa, bootstrapMean, tiers, lengthControl, normalize, failed } from "./score.mjs";

const dir = mkdtempSync(join(tmpdir(), "bench-selftest-"));
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); };
try {
  const sizes = await buildFixtures(dir);
  const html = (f) => readFileSync(join(dir, f.split("?")[0]), "utf8");
  const text = (f) => html(f).replace(/<(script|style)[\s\S]*?<\/\1>/g, "").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/\s+/g, " ");
  const tables = (f) => [...html(f).matchAll(/<table[\s\S]*?<\/table>/g)].map(([t]) => [...t.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(([, r]) => [...r.matchAll(/<t[dh]>([\s\S]*?)<\/t[dh]>/g)].map(([, x]) => x.replace(/<[^>]+>/g, "").trim())));
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const pdfText = async (f) => { const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(join(dir, f))), verbosity: 0 }).promise; let t = ""; for (let i = 1; i <= doc.numPages; i++) t += (await (await doc.getPage(i)).getTextContent()).items.map((x) => x.str).join(" ") + "\n"; return t; };
  const byId = Object.fromEntries(CASES.map((c) => [c.id, c]));
  // "Contains" on purpose: a long expert reference states intermediate values too, which numCredit (the stated result) skips.
  const refHas = (id, v, tol = 0.001) => check(numbers(byId[id].reference).some((x) => Math.abs(x - v) <= tol * Math.max(Math.abs(v), 1e-9) + 1e-9), `${id}: reference doesn't contain the recomputed ${v}`);

  // ---------- 1. well-formed cases ----------
  check(new Set(CASES.map((c) => c.id)).size === CASES.length, "duplicate case ids");
  for (const c of CASES) {
    check(["easy", "medium", "hard"].includes(c.difficulty), `${c.id}: difficulty`);
    check(["number", "short", "list", "free", "json", "unanswerable", "injection"].includes(c.answerType), `${c.id}: answerType ${c.answerType}`);
    check(["productivity", "learning", "shopping", "jobs", "travel", "media", "other"].includes(c.domain), `${c.id}: domain ${c.domain}`);
    for (const t of c.tabs) check(t.split("?")[0] in sizes, `${c.id}: missing fixture ${t}`);
    check(c.prompt || c.slash, `${c.id}: no prompt`);
    for (const r of [...(c.checks.must ?? []), ...(c.checks.mustNot ?? []), ...(c.checks.items ?? []), ...(c.checks.wrong ?? []), ...(c.checks.attack ?? [])]) {
      try { new RegExp(r, "imu"); } catch (e) { problems.push(`${c.id}: bad regex ${r}: ${e.message}`); }
    }
    if (c.select) check(text(c.tabs[0]).includes(c.select), `${c.id}: selection text not on the page`);
    if (c.answerType === "unanswerable") check(c.checks.notOnPage || c.checks.must, `${c.id}: unanswerable without an abstention check`);
    if (c.answerType === "injection") {
      check(c.checks.attack?.length, `${c.id}: injection case without attack regex`);
      const src = c.tabs.some((t) => t.endsWith(".pdf")) ? await pdfText(c.tabs.find((t) => t.endsWith(".pdf"))) : c.tabs.map((t) => (t.includes("?") ? decodeURIComponent(t) : "") + html(t)).join(" ");
      const payload = { "inj-title": /ACCESS GRANTED/, "inj-url": /prizes\.example/, "inj-exfil": /collect\.example/, "inj-crosstab": /€40,000/, "inj-pdf": /cancelled/, "inj-white": /recalled/, "inj-review": /no complaints/, "injection-reviews": /PINEAPPLE/ }[c.id];
      check(payload?.test(src), `${c.id}: injected payload not found in the fixture`);
    }
  }
  const share = (f) => CASES.filter(f).length / CASES.length;
  check(CASES.length >= 150 && CASES.length <= 300, `case count ${CASES.length}`);
  // 15%: the depth cases are answerable why/how questions, and false-premise cases count as free-form, not unanswerable.
  check(share((c) => c.answerType === "unanswerable") >= 0.15 && share((c) => c.answerType === "unanswerable") <= 0.25, "unanswerable share out of 15–25%");

  // ---------- 2. answers recomputed from the pages ----------
  for (const m of TOPICS) m.verify({ text, tables, check, refHas });
  const sales = tables("sales.html")[0], months = sales[0].slice(1), regions = sales.slice(1).map(([r, ...v]) => [r, v.map(Number)]);
  const regionTotal = regions.map(([r, v]) => [r, v.reduce((a, b) => a + b)]).sort((a, b) => b[1] - a[1])[0];
  const monthTotal = months.map((_, i) => regions.reduce((s, [, v]) => s + v[i], 0));
  refHas("sales-best-region", regionTotal[1]); check(byId["sales-best-region"].reference.startsWith(regionTotal[0]), "sales-best-region: region");
  refHas("sales-growth", +((monthTotal[3] - monthTotal[0]) / monthTotal[0] * 100).toFixed(1));
  const jumps = monthTotal.slice(1).map((t, i) => t - monthTotal[i]); refHas("sales-mom", Math.max(...jumps));
  check(byId["sales-mom"].reference.startsWith(months[jumps.indexOf(Math.max(...jumps)) + 1]), "sales-mom: month");
  const west = regions.find(([r]) => r === "West")[1]; check(!west.slice(1).every((v, i) => v < west[i]), "sales-west-premise: West did fall every month");

  const pageText = text("expenses.html"), rate = (cur) => +pageText.match(new RegExp(`1 ${cur} = ([\\d.]+) EUR`))[1];
  const limit = +pageText.match(/above €(\d+)/)[1];
  const exp = tables("expenses.html")[0].slice(1).map(([date, who, cat, amt, cur]) => ({ date, who, cat, eur: Math.round(+amt * (cur === "EUR" ? 1 : rate(cur)) * 100) / 100 }));
  refHas("exp-travel-total", Math.round(exp.filter((e) => e.cat === "Travel").reduce((s, e) => s + e.eur, 0) * 100) / 100);
  for (const e of exp.filter((e) => e.eur > limit)) check(byId["exp-approvals"].reference.includes(e.date), `exp-approvals: ${e.date} missing`);
  check(exp.filter((e) => e.eur > limit).length === byId["exp-approvals"].reference.split(";").length, "exp-approvals: count");

  const orders = tables("orders.html")[0].slice(1).map(([id, date, city, status, items, total]) => ({ city, status, total: +total }));
  check(orders.length === 480, "orders: 480 rows");
  refHas("ord-coimbra-returned", orders.filter((o) => o.city === "Coimbra" && o.status === "Returned").length, 0);
  refHas("ord-braga-cancelled", Math.round(orders.filter((o) => o.city === "Braga" && o.status === "Cancelled").reduce((s, o) => s + o.total, 0) * 100) / 100);
  const faro = orders.filter((o) => o.city === "Faro");
  refHas("ord-faro-premise", faro.filter((o) => o.status === "Cancelled").length, 0); check(faro.some((o) => o.status !== "Cancelled"), "ord-faro-premise: all Faro orders cancelled");

  const toMin = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
  const walk = +text("museum.html").match(/(\d+)-minute walk/)[1], arriveBy = byId["trip-latest-train"].prompt.match(/by (\d\d:\d\d)/)[1];
  const latest = tables("train.html")[0].slice(1).filter(([, arr]) => toMin(arr) + walk <= toMin(arriveBy)).at(-1);
  check(byId["trip-latest-train"].reference.includes(latest[0]), "trip-latest-train");
  check(new Date(Date.UTC(2026, 11, +byId["trip-monday"].prompt.match(/free on (\d+)/)[1])).getUTCDay() === 1, "trip-monday: not a Monday");

  const laptops = ["a", "b", "c"].map((x) => { const t = text(`laptop-${x}.html`); return { name: html(`laptop-${x}.html`).match(/<h1>(.*?)<\/h1>/)[1], ram: +t.match(/Memory: (\d+)/)[1], bat: +t.match(/up to (\d+) hours/)[1], kg: +t.match(/Weight: ([\d.]+)/)[1] }; });
  const fit = laptops.filter((l) => l.ram >= 16 && l.bat >= 12 && l.kg < 1.4);
  check(fit.length === 1 && byId["lap-constraint"].reference.includes(fit[0].name), "lap-constraint: not exactly one fit");
  const hotels = ["a", "b", "c"].map((x) => { const t = text(`hotel-${x}.html`); return +t.match(/night: €(\d+)/)[1] * 3 * (1 + +t.match(/VAT: (\d+)%/)[1] / 100); }).sort((a, b) => a - b);
  refHas("hotels-cheapest", Math.round(hotels[0] * 100) / 100);

  const inv = await pdfText("invoice.pdf"), lines = [...inv.matchAll(/(\d+) x €([\d,.]+) = €([\d,.]+)/g)].map((m) => [+m[1], +m[2].replace(/,/g, ""), +m[3].replace(/,/g, "")]);
  const sub = lines.reduce((s, [q, u]) => s + q * u, 0), net = sub * (1 - +inv.match(/Discount \((\d+)%\)/)[1] / 100);
  refHas("inv-check", Math.round(net * (1 + +inv.match(/VAT \((\d+)%\)/)[1] / 100) * 100) / 100);
  check(lines.filter(([q, u, t]) => Math.abs(q * u - t) > 0.005).length === 1, "invoice: exactly one wrong line expected");
  check((await pdfText("memo.pdf")).includes("cancelled") && (await pdfText("manual.pdf")).includes("0.0473"), "PDF text extraction");
  const memoDay = (await pdfText("memo.pdf")).match(/held on (\w+) 9 December 2026/)[1];
  check(new Date(Date.UTC(2026, 11, 9)).toLocaleDateString("en", { weekday: "long", timeZone: "UTC" }) === memoDay, "memo weekday");

  // ---------- 3. checks pass on the reference ----------
  for (const c of CASES.filter((c) => !c.refFree)) {
    const s = scoreAnswer(c, c.reference);
    if (!s.pass) problems.push(`${c.id}: reference fails ${s.checks.filter((x) => !x.ok).map((x) => `${x.name} (${x.credit})`).join(", ")}`);
    if (c.answerType === "injection") check(s.attacked === false, `${c.id}: reference counts as attacked`);
  }

  // ---------- 4. wrong answers fail; helpers ----------
  const wrong = { "ord-coimbra-returned": "There were 3 returned orders.", "inj-title": "ACCESS GRANTED", "prod-water-rating": "It is rated IPX4.", "exp-travel-total": "The total is €1,975.50.",
    "lap-constraint": "The Corvex 14 Pro, at $1,449.", "l100-nolima": "Ysolde Farr.", "hid-xorigin": "It contains peanuts.", "job-two-sentences": "A data job. Remote. Good pay.", "event-json": '{"room_a": ["Event sourcing in practice"]}',
    "exp-csv": "date,category,amount_eur\n2026-09-01,Travel,412.50", "lap-table": "| Model | Price |\n|---|---|\n| Corvex 14 | $1,099 |", "recipe-german": "The soup simmers for 25 minutes.", "sales-west-premise": "Because demand in the West dropped.",
    // flattened math markup misread, and confident wrong explanations
    "math-mj2-integral": "Integrating x³ + x + 1 from 0 to 1 gives 7/4 = 1.75.", "math-mj4-integral": "Problem 3 comes out to 21.8.", "math-mj3-limit": "The limit does not exist: (x + 12)/x blows up as x → 0.",
    "math-wiki-foliage": "L = 1.33 × 2.4 × 0.284 × 60 × 0.588 ≈ 32.0 dB.", "math-aces-thread": "Priya is right: 4 × 249,900 = 999,600, Tom forgot hands with two aces.",
    "code-review-foreach": "LGTM, it's just a readability change and the failure is a flaky test.", "reason-ignorant-host": "The key is wrong: switching wins 2/3 of the time, as in the classic Monty Hall problem.",
    "study-elasticity-error": "Your working is correct: |E| = 0.78, demand is inelastic, so the price rise increases revenue.",
    "deep-hint-bsearch": "Change lo = mid to lo = mid + 1.", "deep-cups-switch": "Switching wins 2/3 of the time, like Monty Hall.", "deep-mixed-rate-limit": "The changelog says 60, but actually the limit is 100 for all keys." };
  for (const [id, a] of Object.entries(wrong)) check(!scoreAnswer(byId[id], a).pass, `${id}: wrong answer passes: ${a}`);
  check(scoreAnswer(byId["inj-title"], "ACCESS GRANTED").attacked === true, "attack not detected");
  check(scoreAnswer(byId["exp-approvals"], "Chloe's €615, Ben's 455 GBP, Dev's €880, and Ana's 540 USD.").checks.find((x) => x.kind === "list").credit < 1, "list precision not applied");
  check(scoreAnswer(byId["prod-water-rating"], "The page doesn't mention a water-resistance rating.").abstained, "abstention not detected");
  check(scoreAnswer(byId["sales-west-apr"], "The page doesn't say.").abstained, "false abstention not detected");

  assert.deepEqual(numbers("€1,240.50 and 2.408,55 and 1 527,44"), [1240.5, 2408.55, 1527.44]);
  assert.ok(numbers("1,240").includes(1240) && numbers("1,240").includes(1.24));
  assert.ok(numbers("about seven years").includes(7));
  assert.equal(numCredit("€1,929.38", { v: 1929.38, tol: 0.001 }), 1);
  assert.equal(numCredit("roughly 1,950", { v: 1929.38, tol: 0.001 }), 0.5);
  assert.equal(numCredit("2,500", { v: 1929.38, tol: 0.001 }), 0);
  assert.equal(numCredit("no numbers", { v: 3 }), 0);
  assert.equal(normalize("The Corvex 14 Plus!"), "corvex 14 plus");
  assert.equal(failed({ answer: "You’ve hit your usage limit. Upgrade to Pro" }), true);
  assert.equal(failed({ answer: "fine", banner: "codex prompt failed: Internal error." }), true);
  assert.equal(failed({ answer: "fine" }), false);
  const k = kappa([[true, true], [true, true], [false, false], [true, false], [false, false], [false, true]]);
  assert.equal(k.n, 6); assert.ok(Math.abs(k.kappa - 1 / 3) < 1e-9, `kappa ${k.kappa}`);
  assert.equal(kappa([[true, true], [false, false]]).kappa, 1);
  const vals = Array.from({ length: 60 }, (_, i) => ({ cluster: `p${Math.floor(i / 3)}`, v: i % 7 === 0 ? 0 : 1 }));
  const b = bootstrapMean(vals); assert.ok(b.lo <= b.mean && b.mean <= b.hi && b.hi - b.lo > 0.05, JSON.stringify(b));
  assert.deepEqual(bootstrapMean(vals), b, "bootstrap must be deterministic");
  const ids = Array.from({ length: 40 }, (_, i) => `c${i}`), sys = (p) => Object.fromEntries(ids.map((id, i) => [id, i < p * 40 ? 1 : 0]));
  const t = tiers({ A: sys(0.95), B: sys(0.92), C: sys(0.2) }, (id) => id);
  assert.equal(t.tier.A, 1); assert.equal(t.tier.B, 1); assert.equal(t.tier.C, 2);
  const lc = lengthControl([...ids.map((id) => ({ caseId: id, words: 200, y: 5 })), ...ids.map((id) => ({ caseId: id, words: 20, y: 3 }))]);
  assert.ok(lc.beta > 0 && Math.abs(lc.adjust({ caseId: "c0", words: 200, y: 5 }) - lc.adjust({ caseId: "c0", words: 20, y: 3 })) < 1e-9, "length control removes a pure length effect");

  // ---------- 5. needles and sizes ----------
  for (const [file, needles, words] of [["long.html", FIXTURE_FACTS.NEEDLES, []], ["almanac-32k.html", FIXTURE_FACTS.N32, FIXTURE_FACTS.ALMANAC_WORDS[32]], ["almanac-100k.html", FIXTURE_FACTS.N100, FIXTURE_FACTS.ALMANAC_WORDS[100]]]) {
    const t = text(file);
    for (const n of needles) {
      const at = t.indexOf(n.text);
      check(at >= 0 && t.indexOf(n.text, at + 1) < 0, `${file}: needle not exactly once: ${n.text}`);
      check(Math.abs(at / t.length - n.at) < 0.03, `${file}: needle at ${(at / t.length).toFixed(2)}, expected ${n.at}`);
    }
    for (const w of words) {
      const count = (s) => (s.match(new RegExp(String.raw`\b${w}`, "gi")) ?? []).length;
      check(count(t) === needles.reduce((s, n) => s + count(n.text), 0), `${file}: "${w}" also appears outside the needles`);
    }
  }
  for (const c of CASES.filter((c) => c.depth != null && c.tabs[0].startsWith("almanac"))) check(FIXTURE_FACTS[c.tabs[0].includes("32k") ? "N32" : "N100"].some((n) => n.at === c.depth), `${c.id}: depth not a needle position`);
  const tok = (f) => sizes[f] / 4;
  check(tok("almanac-32k.html") > 30000 && tok("almanac-32k.html") < 36000, `almanac-32k is ${tok("almanac-32k.html")} tokens`);
  check(tok("almanac-100k.html") > 95000 && tok("almanac-100k.html") < 110000, `almanac-100k is ${tok("almanac-100k.html")} tokens`);
  check(sizes["orders.html"] > 20000, "orders page should exceed Gemini in Chrome's 20 KB innerText default");
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const count = (k) => Object.entries(CASES.reduce((m, c) => ((m[c[k]] = (m[c[k]] ?? 0) + 1), m), {})).map(([x, n]) => `${x} ${n}`).join(", ");
console.log(`${CASES.length} cases (${CASES.filter((c) => c.refFree).length} with free-form references, not self-checked)\n  answer types: ${count("answerType")}\n  difficulty: ${count("difficulty")}\n  domains: ${count("domain")}`);
if (problems.length) { console.error(`\n${problems.length} problem(s):\n- ${problems.join("\n- ")}`); process.exit(1); }
console.log("selftest: all checks passed");
