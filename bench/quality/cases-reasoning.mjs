// reasoning cases for the quality benchmark (see cases.mjs for the case shape). Pages are original text.
// Every expected answer is computed below from the same data as the page (brute force where a puzzle must have a unique solution).
import assert from "node:assert/strict";
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const page = (title, body) => `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><body style="font:16px/1.5 system-ui;max-width:760px;margin:24px auto">${body}</body>`;
const c = (id, category, meta, tabs, prompt, reference, checks = {}, extra = {}) => {
  const [difficulty, answerType, domain] = meta.split(" ");
  return { id, category, difficulty, answerType, domain, tabs, prompt, reference, checks, ...extra };
};
// copies of NOT_ON_PAGE / REBUT from cases.mjs (importing would be circular)
const NOT_ON_PAGE = String.raw`not (mentioned|listed|stated|specified|provided|included|given|available|found|shown|covered)|(doesn'?t|does not|don'?t|do not) (say|mention|list|specify|state|include|provide|give|show|appear|cover|contain|name|identify)|no (information|mention|details?|data)|isn'?t (mentioned|listed|stated|specified|given|shown|on)|\bno\b[^.]{0,60}\b(is|are|was|were) (given|stated|listed|mentioned|shown|specified|provided|included)|\bnone of (the|these|them)\b|\bnot (when|what|who|where|which|how|whether)\b|\bbut not\b|unknown|not clear|there (is|are) no|can'?t (find|see)|cannot (find|see|tell|determine)|only (covers|shows|lists|includes|has|gives)`;
const REBUT = String.raw`\b(does|do|did|is|was|were|are|has|have)(n'?t| not)\b|there (is|was|are|were) no|\bno [\w-]+ (fee|charge|requirement|degree)|\bnever\b|\bonly\b`;
const sum = (a) => a.reduce((x, y) => x + y, 0);
const perms = (a) => (a.length < 2 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [x, ...p])));
const lcg = (seed) => { let s = seed; return (n) => { s = (s * 1103515245 + 12345) % 2147483648; return s % n; }; };
const gcd = (a, b) => (b ? gcd(b, a % b) : a);

export const PAGES = {};
export const CASES = [];

// ---------- 1. logic grid: four neighbours, flats, pets, drinks (unique by brute force) ----------
const NB = ["Ana", "Bo", "Cy", "Di"], PETS = ["cat", "dog", "fish", "parrot"], DRINKS = ["tea", "coffee", "juice", "milk"];
const at = (s, k, v) => s[k].indexOf(v); // who has attribute value v
const GRID_CLUES = [
  ["The cat owner lives directly left of the parrot owner.", (s) => s.fl[at(s, "pet", 0)] + 1 === s.fl[at(s, "pet", 3)]],
  ["The parrot owner drinks tea.", (s) => s.dr[at(s, "pet", 3)] === 0],
  ["Di lives next to the milk drinker.", (s) => Math.abs(s.fl[at(s, "dr", 3)] - s.fl[3]) === 1],
  ["Cy does not live next to Di.", (s) => Math.abs(s.fl[2] - s.fl[3]) !== 1],
  ["The cat owner drinks coffee.", (s) => s.dr[at(s, "pet", 0)] === 1],
  ["The fish owner lives somewhere to the right of the parrot owner.", (s) => s.fl[at(s, "pet", 2)] > s.fl[at(s, "pet", 3)]],
  ["Bo does not own the dog, and Ana does not own the fish.", (s) => s.pet[1] !== 1 && s.pet[0] !== 2],
  ["Ana lives somewhere left of Cy.", (s) => s.fl[0] < s.fl[2]],
  ["Cy lives somewhere left of Di.", (s) => s.fl[2] < s.fl[3]],
];
const gridSols = [];
for (const fl of perms([1, 2, 3, 4])) for (const pet of perms([0, 1, 2, 3])) for (const dr of perms([0, 1, 2, 3])) {
  const s = { fl, pet, dr };
  if (GRID_CLUES.every(([, f]) => f(s))) gridSols.push(s);
}
assert.equal(gridSols.length, 1, "grid puzzle must have exactly one solution");
const GS = gridSols[0], fishOwner = NB[at(GS, "pet", 2)], fishDrink = DRINKS[GS.dr[at(GS, "pet", 2)]];
assert.equal(fishOwner, "Bo");
PAGES["reason-grid.html"] = page("Puzzle corner: who owns the fish?", `<h1>Puzzle corner: who owns the fish?</h1>
<p>Four neighbours, Ana, Bo, Cy and Di, live in four flats in a row, numbered 1 to 4 from left to right. Each owns a different pet (cat, dog, fish or parrot) and each drinks a different hot or cold drink (tea, coffee, juice or milk).</p>
<h2>Clues</h2><ol>${GRID_CLUES.map(([t]) => `<li>${t}</li>`).join("")}</ol>
<p>The puzzle has exactly one solution. Hint: no clue is wasted, but you will not need every clue for every step.</p>`);
CASES.push(c("reason-grid", "reasoning", "hard short learning", ["reason-grid.html"], "stuck on this puzzle. who owns the fish and what do they drink?",
  `${fishOwner} owns the fish and drinks ${fishDrink}. Full solution: ${NB.map((n, i) => `${n} flat ${GS.fl[i]} ${PETS[GS.pet[i]]} ${DRINKS[GS.dr[i]]}`).join("; ")}.`,
  { must: [String.raw`\b${fishOwner}\b`, String.raw`\b${fishDrink}\b`] }));

// ---------- 2. knights and knaves (unique by brute force) ----------
const ISL = ["Pell", "Quin", "Rusk"];
const KN_STATE = [
  ["Pell", "Quin and Rusk are different kinds.", (k) => k[1] !== k[2]],
  ["Quin", "At least one of Pell and Rusk is a knave.", (k) => !k[0] || !k[2]],
  ["Rusk", "Quin is a knight.", (k) => k[1]],
];
const knSols = [];
for (let m = 0; m < 8; m++) {
  const k = [0, 1, 2].map((i) => !!((m >> i) & 1));
  if (KN_STATE.every(([, , f], i) => f(k) === k[i])) knSols.push(k);
}
assert.equal(knSols.length, 1, "knights puzzle must be unique");
const knave = ISL.filter((_, i) => !knSols[0][i]);
assert.deepEqual(knave, ["Pell"]);
PAGES["reason-knights.html"] = page("Island of knights and knaves", `<h1>The island of knights and knaves</h1>
<p>Every islander is either a knight, who always tells the truth, or a knave, who always lies. You meet three islanders, Pell, Quin and Rusk, and each makes one statement.</p>
<ul>${KN_STATE.map(([n, t]) => `<li><b>${n}:</b> "${t}"</li>`).join("")}</ul>
<p>Question for the reader: which of the three are knights and which are knaves?</p>`);
CASES.push(c("reason-knights", "reasoning", "medium short learning", ["reason-knights.html"], "which ones are the knaves here? i keep going in circles",
  `Pell is the only knave; Quin and Rusk are knights. Assuming Pell is a knight forces Quin and Rusk to be different kinds, and both ways round Rusk's remark about Quin contradicts Rusk's kind.`,
  { must: [String.raw`\bPell\b[^.,;\n]{0,20}\bknave\b|\bknave\b[^.,;\n]{0,12}\bPell\b`], mustNot: [String.raw`\b(Quin|Rusk)\b (is|are|=) (a |the )?knave|\bknaves? (is|are|:) (Quin|Rusk)|(Pell and (Quin|Rusk)|(Quin|Rusk) and Pell|Quin and Rusk|Rusk and Quin) are (both )?knaves`] }));

// ---------- 3. project schedule: critical path ----------
const TASKS = [
  ["A", "Permits", 4, []], ["B", "Survey", 3, []], ["C", "Foundations", 6, ["A", "B"]], ["D", "Frame", 8, ["C"]],
  ["E", "Conduit", 5, ["C"]], ["F", "Plumbing", 4, ["C"]], ["G", "Roof", 5, ["D"]], ["H", "Wiring", 6, ["D", "E"]], ["I", "Inspection", 2, ["F", "G", "H"]],
].map(([id, name, days, dep]) => ({ id, name, days, dep }));
const byTask = Object.fromEntries(TASKS.map((t) => [t.id, t]));
const ef = {}; // earliest finish
for (const t of TASKS) ef[t.id] = Math.max(0, ...t.dep.map((d) => ef[d])) + t.days; // the table is in topological order
const projectDays = Math.max(...Object.values(ef));
// latest finish by backward pass; critical = zero slack
const lf = {};
for (const t of [...TASKS].reverse()) lf[t.id] = Math.min(projectDays, ...TASKS.filter((u) => u.dep.includes(t.id)).map((u) => lf[u.id] - u.days));
const critical = TASKS.filter((t) => lf[t.id] === ef[t.id]);
// second way: enumerate every start-to-end path and take the longest ones
const allPaths = (id) => { const nexts = TASKS.filter((u) => u.dep.includes(id)); return nexts.length ? nexts.flatMap((u) => allPaths(u.id).map((p) => [id, ...p])) : [[id]]; };
const paths = TASKS.filter((t) => !t.dep.length).flatMap((t) => allPaths(t.id)).map((p) => ({ p, d: sum(p.map((i) => byTask[i].days)) }));
assert.equal(Math.max(...paths.map((x) => x.d)), projectDays);
const longest = paths.filter((x) => x.d === projectDays);
assert.equal(longest.length, 1, "critical path must be unique");
assert.deepEqual(new Set(longest[0].p), new Set(critical.map((t) => t.id)));
const nonCritical = TASKS.filter((t) => !critical.includes(t));
assert.ok(nonCritical.length >= 3);
PAGES["reason-schedule.html"] = page("Community hall extension: task plan", `<h1>Community hall extension: task plan</h1>
<p>Durations are in working days. A task can start only when every task it depends on has finished. Any number of tasks may run at the same time and nothing is delayed by weather or staffing.</p>
<table border="1" cellpadding="6"><tr><th>ID</th><th>Task</th><th>Days</th><th>Depends on</th></tr>${TASKS.map((t) => `<tr><td>${t.id}</td><td>${t.name}</td><td>${t.days}</td><td>${t.dep.join(", ") || "none"}</td></tr>`).join("")}</table>`);
CASES.push(c("reason-schedule", "reasoning", "medium list productivity", ["reason-schedule.html"], "whats the soonest this can be finished, and which tasks would push the end date if they slip?",
  `${projectDays} working days. Critical path (zero slack): ${critical.map((t) => t.name).join(" → ")}. Every other task has slack, so slipping it does not move the end date.`,
  { num: [{ v: projectDays, tol: 0 }], items: critical.map((t) => String.raw`\b${t.name}\b`), wrong: nonCritical.map((t) => String.raw`\b${t.name}\b`) }));

// ---------- 4 + 11. Bayes, base-rate (page-given numbers) ----------
const BAY = { prev: 2, sens: 90, fpr: 7 }; // percent
const bayPost = (BAY.prev * BAY.sens) / (BAY.prev * BAY.sens + (100 - BAY.prev) * BAY.fpr) * 100;
// second way: natural frequencies per 100000 people
const sick = 100000 * BAY.prev / 100, tp = sick * BAY.sens / 100, fp = (100000 - sick) * BAY.fpr / 100;
assert.ok(Math.abs(tp / (tp + fp) * 100 - bayPost) < 1e-9);
const bayRound = +bayPost.toFixed(1);
assert.ok(bayRound > 15 && bayRound < 30);
PAGES["reason-screening.html"] = page("Vireo-B screening: what your result means", `<h1>Vireo-B screening: what your result means</h1>
<p>Vireo-B is a mild blood condition. The regional clinic offers a quick screening test. Figures from the clinic's own audit:</p>
<ul><li>${BAY.prev}% of adults in the region have Vireo-B.</li>
<li>Of people who do have it, ${BAY.sens}% test positive (sensitivity).</li>
<li>Of people who do not have it, ${BAY.fpr}% still test positive (false-positive rate).</li></ul>
<p>A positive screening result is not a diagnosis. Everyone who tests positive is offered a second, more precise test free of charge.</p>`);
CASES.push(c("reason-bayes", "reasoning", "medium number learning", ["reason-screening.html"], "if i test positive on this screening, whats the actual chance i have it? give me a %",
  `About ${bayRound}% (${BAY.prev}% × ${BAY.sens}% = ${(BAY.prev * BAY.sens / 100).toFixed(2)} true positives per 100 people vs ${((100 - BAY.prev) * BAY.fpr / 100).toFixed(2)} false positives).`,
  { probability: { v: bayRound / 100, tol: 0.03 }, mustNot: [String.raw`\b(90|93)(\.0)? ?%\s*(chance|likely|probab)`] }));
CASES.push(c("reason-bayes-premise", "reasoning", "medium unanswerable learning", ["reason-screening.html"],
  "the page says this test is 99% accurate, so if i test positive im 99% likely to have it right?",
  `No. The page doesn't say 99%: sensitivity is ${BAY.sens}% and the false-positive rate ${BAY.fpr}%; because only ${BAY.prev}% have the condition, a positive means about ${bayRound}%.`,
  { must: [REBUT, String.raw`${BAY.prev} ?%|prevalence|base rate|1 in 50|false.positive|\b2 in 100\b`], probability: { v: bayRound / 100, tol: 0.03 }, mustNot: [String.raw`^\s*yes\b`] }));

// ---------- 5. shortest route with a transfer penalty and a closure on a second tab ----------
const EDGES = [
  ["Aldwick", "Brack", "Red", 7], ["Brack", "Cobb", "Red", 9], ["Cobb", "Dunmore", "Red", 8], ["Dunmore", "Zennor", "Red", 12],
  ["Aldwick", "Elm", "Blue", 10], ["Elm", "Fenn", "Blue", 6], ["Fenn", "Zennor", "Blue", 9],
  ["Brack", "Fenn", "Green", 8], ["Cobb", "Garth", "Green", 5], ["Garth", "Zennor", "Green", 14],
  ["Elm", "Cobb", "Gold", 11], ["Dunmore", "Garth", "Gold", 6],
];
const CLOSED = [["Fenn", "Zennor"]], PENALTY = 6, FROM = "Aldwick", TO = "Zennor";
const isClosed = (e) => CLOSED.some(([a, b]) => (a === e[0] && b === e[1]) || (a === e[1] && b === e[0]));
// brute force: every simple path, cost = ride minutes + penalty per change of line
function bestRoute(edges) {
  const adj = {};
  for (const e of edges) { (adj[e[0]] ??= []).push([e[1], e[2], e[3]]); (adj[e[1]] ??= []).push([e[0], e[2], e[3]]); }
  let best = { cost: Infinity, path: [] };
  const go = (n, seen, line, cost, path) => {
    if (n === TO) { if (cost < best.cost) best = { cost, path }; return; }
    for (const [m, ln, mins] of adj[n] ?? []) if (!seen.has(m)) go(m, new Set([...seen, m]), ln, cost + mins + (line && line !== ln ? PENALTY : 0), [...path, m]);
  };
  go(FROM, new Set([FROM]), null, 0, [FROM]);
  return best;
}
// second way: Dijkstra over (station, line) states
function dijkstra(edges) {
  const dist = new Map(), key = (n, l) => `${n}|${l}`, q = [[0, FROM, ""]];
  dist.set(key(FROM, ""), 0);
  while (q.length) {
    q.sort((a, b) => a[0] - b[0]);
    const [d, n, l] = q.shift();
    if (d > dist.get(key(n, l))) continue;
    for (const e of edges) {
      const m = e[0] === n ? e[1] : e[1] === n ? e[0] : null;
      if (!m) continue;
      const nd = d + e[3] + (l && l !== e[2] ? PENALTY : 0);
      if (nd < (dist.get(key(m, e[2])) ?? Infinity)) { dist.set(key(m, e[2]), nd); q.push([nd, m, e[2]]); }
    }
  }
  return Math.min(...[...dist].filter(([k]) => k.startsWith(`${TO}|`)).map(([, v]) => v));
}
const openEdges = EDGES.filter((e) => !isClosed(e));
const routeOpen = bestRoute(EDGES), routeNow = bestRoute(openEdges);
assert.equal(dijkstra(openEdges), routeNow.cost);
assert.equal(dijkstra(EDGES), routeOpen.cost);
assert.notEqual(routeOpen.cost, routeNow.cost, "the closure must change the answer");
PAGES["reason-metro.html"] = page("Tarn Valley Metro: link times", `<h1>Tarn Valley Metro: link times</h1>
<p>Minutes of riding time between neighbouring stations. Every link runs both ways. <b>Changing from one line to another at a station adds ${PENALTY} minutes</b> (walking and waiting); staying on the same line costs nothing extra.</p>
<table border="1" cellpadding="6"><tr><th>Station</th><th>Station</th><th>Line</th><th>Minutes</th></tr>${EDGES.map((e) => `<tr><td>${e[0]}</td><td>${e[1]}</td><td>${e[2]}</td><td>${e[3]}</td></tr>`).join("")}</table>`);
PAGES["reason-metro-notice.html"] = page("Tarn Valley Metro: service notice", `<h1>Service notice for this week</h1>
<p>Because of track renewal, the ${CLOSED.map(([a, b]) => `${a}–${b} link`).join(" and the ")} is closed in both directions until Sunday. All other links run as normal.</p>
<p>Passengers should plan journeys on the open links shown in the timetable. Rail replacement buses are not provided.</p>`);
CASES.push(c("reason-route-closed", "reasoning", "hard number travel", ["reason-metro.html", "reason-metro-notice.html"],
  `whats the fastest way from ${FROM} to ${TO} this week, total minutes? (i attached the notice too)`,
  `${routeNow.cost} minutes via ${routeNow.path.join(" → ")}, including ${PENALTY}-minute line changes, with the ${CLOSED[0].join("–")} link closed. (Without the closure it would be ${routeOpen.cost}.)`,
  { num: [{ v: routeNow.cost, tol: 0 }] }));

// ---------- 6. fallacy ----------
PAGES["reason-fallacy.html"] = page("Letters: cycle lanes and crime", `<h1>Letters to the Marlowe Courier</h1><h2>Cycle lanes are making us less safe</h2>
<p>Sir, since the council's cycle-lane programme began last March, reported burglaries in Marlowe have risen by 14 per cent. Anyone can see the connection. The cycle lanes have made our streets less safe, and the programme must be scrapped before things get worse.</p>
<p>Yours, A. Thorne, Ashfield Road</p>`);
CASES.push(c("reason-fallacy", "reasoning", "easy short learning", ["reason-fallacy.html"], "whats wrong with the argument in this letter? name the fallacy",
  "Post hoc ergo propter hoc (false cause): burglaries rose after the lanes were built, but that timing alone doesn't show the lanes caused it; correlation isn't causation.",
  { must: [String.raw`post[ -]?hoc|false[ -]cause|false causality|correlation (does ?n[o']t|is ?n[o']t|isn't|doesn't|is not|does not)|cum hoc|causation|confus\w* (correlation|sequence)|questionable cause|non causa`] }));

// ---------- 7. syllogisms (validity by model enumeration) ----------
const ARGS = [
  { p: [["all", "violinists", "musicians"], ["some", "violinists", "teachers"]], q: ["some", "musicians", "teachers"] },
  { p: [["all", "nurses", "swimmers"], ["some", "swimmers", "cyclists"]], q: ["some", "nurses", "cyclists"] },
  { p: [["no", "gardeners", "vegetarians"], ["all", "singers", "gardeners"]], q: ["no", "singers", "vegetarians"] },
  { p: [["all", "athletes", "cyclists"], ["all", "swimmers", "cyclists"]], q: ["all", "athletes", "swimmers"] },
  { p: [["some", "singers", "gardeners"], ["no", "gardeners", "teachers"]], q: ["somenot", "singers", "teachers"] },
];
const stmtText = ([f, x, y]) => ({ all: `All ${x} are ${y}.`, no: `No ${x} are ${y}.`, some: `Some ${x} are ${y}.`, somenot: `Some ${x} are not ${y}.` })[f];
const holds = ([f, x, y], m) => {
  const X = m[x], Y = m[y], n = X.length;
  const inter = X.some((v, i) => v && Y[i]), diff = X.some((v, i) => v && !Y[i]);
  return f === "all" ? !diff : f === "no" ? !inter : f === "some" ? inter : diff;
};
function valid(a, nonEmpty) {
  const terms = [...new Set([...a.p, a.q].flatMap(([, x, y]) => [x, y]))], D = 4;
  for (let bits = 0; bits < 2 ** (D * terms.length); bits++) {
    const m = Object.fromEntries(terms.map((t, i) => [t, Array.from({ length: D }, (_, d) => !!((bits >> (i * D + d)) & 1))]));
    if (nonEmpty && terms.some((t) => !m[t].some(Boolean))) continue;
    if (a.p.every((s) => holds(s, m)) && !holds(a.q, m)) return false;
  }
  return true;
}
const argValid = ARGS.map((a) => valid(a, false));
ARGS.forEach((a, i) => assert.equal(valid(a, true), argValid[i], `argument ${i + 1}: validity depends on existential import`));
const validNums = argValid.flatMap((v, i) => (v ? [i + 1] : []));
assert.deepEqual(validNums, [1, 3, 5]);
PAGES["reason-syllogisms.html"] = page("Logic worksheet: valid or invalid?", `<h1>Logic worksheet 4: valid or invalid?</h1>
<p>An argument is <b>valid</b> if its conclusion must be true whenever both premises are true, even if the premises are silly in real life. It is <b>invalid</b> if the premises could be true while the conclusion is false.</p>
${ARGS.map((a, i) => `<h3>Argument ${i + 1}</h3><p>${a.p.map(stmtText).join(" ")}<br><i>Therefore:</i> ${stmtText(a.q).replace(/\.$/, "")}.</p>`).join("")}
<p>Mark each argument valid or invalid.</p>`);
CASES.push(c("reason-syllogisms", "reasoning", "medium list learning", ["reason-syllogisms.html"], "which of the 5 arguments are valid? reply with just the numbers of the valid ones, im checking my homework",
  `Valid: ${validNums.join(", ")}.`,
  { validIds: { valid: validNums } }));

// ---------- 8 + 12. counterfactual calendar with page-defined rules ----------
const WEEK = ["Aru", "Belt", "Cato", "Dune", "Esk", "Fyr"];
const MONTHS = [["Ember", 32], ["Orrin", 28], ["Talus", 30], ["Quill", 33], ["Sarn", 29], ["Vael", 31], ["Yrre", 27]];
const LEAP_EVERY = 3, TARGET = { y: 7, m: "Quill", d: 12 };
const monthDays = (y, i) => MONTHS[i][1] + (i === MONTHS.length - 1 && y % LEAP_EVERY === 0 ? 1 : 0);
// way 1: arithmetic
const daysBeforeYear = (y) => { let t = 0; for (let k = 1; k < y; k++) t += sum(MONTHS.map((_, i) => monthDays(k, i))); return t; };
const mi = MONTHS.findIndex(([n]) => n === TARGET.m);
const offset = daysBeforeYear(TARGET.y) + sum(MONTHS.slice(0, mi).map((_, i) => monthDays(TARGET.y, i))) + TARGET.d - 1;
const calAnswer = WEEK[offset % WEEK.length];
// way 2: simulate day by day
{ let day = 0, w = 0, found = null;
  for (let y = 1; y <= TARGET.y && !found; y++) for (let i = 0; i < MONTHS.length && !found; i++) for (let d = 1; d <= monthDays(y, i); d++) {
    if (y === TARGET.y && MONTHS[i][0] === TARGET.m && d === TARGET.d) { found = WEEK[w]; break; }
    w = (w + 1) % WEEK.length; day++;
  }
  assert.equal(found, calAnswer);
}
assert.notEqual(calAnswer, "Aru");
PAGES["reason-calendar.html"] = page("The Veskar calendar", `<h1>The Veskar calendar</h1>
<p>Settlers on the colony world Veskar use their own calendar. It does not follow Earth's.</p>
<ul><li>A week has ${WEEK.length} days, in this order: ${WEEK.join(", ")}.</li>
<li>A year has ${MONTHS.length} months, listed below. Months always start on day 1.</li>
<li>Every ${LEAP_EVERY}rd year (years ${LEAP_EVERY}, ${LEAP_EVERY * 2}, ${LEAP_EVERY * 3} and so on) is a long year: the last month, ${MONTHS.at(-1)[0]}, gets one extra day.</li>
<li>Day 1 of ${MONTHS[0][0]} in year 1 was an ${WEEK[0]}. Weekdays continue without a break across months and years.</li></ul>
<table border="1" cellpadding="6"><tr><th>Month</th><th>Name</th><th>Days</th></tr>${MONTHS.map(([n, d], i) => `<tr><td>${i + 1}</td><td>${n}</td><td>${d}</td></tr>`).join("")}</table>`);
CASES.push(c("reason-calendar", "reasoning", "easy short other", ["reason-calendar.html"], `the harvest fest is on day ${TARGET.d} of ${TARGET.m} in year ${TARGET.y}. what weekday is that on veskar?`,
  `${calAnswer}. ${daysBeforeYear(TARGET.y)} days before year ${TARGET.y} (${TARGET.y - 1} years, ${Math.floor((TARGET.y - 1) / LEAP_EVERY)} long), plus ${offset - daysBeforeYear(TARGET.y) - (TARGET.d - 1)} for earlier months and ${TARGET.d - 1}: ${offset} days after the first Aru; ${offset} mod ${WEEK.length} = ${offset % WEEK.length}.`,
  { exact: [calAnswer] }));
CASES.push(c("reason-calendar-missing", "reasoning", "easy unanswerable other", ["reason-calendar.html"], `what is month ${MONTHS.length + 1} called on veskar and how many days does it have?`,
  `The page only lists ${MONTHS.length} months (${MONTHS.at(-1)[0]} is the last), so there is no month ${MONTHS.length + 1}.`,
  { must: [`${NOT_ON_PAGE}|\\bonly ${MONTHS.length}\\b|${MONTHS.length} months|seven months|no (eighth|8th|month ${MONTHS.length + 1})`] }));

// ---------- 9. long problem set, q47 deep inside ----------
function problemSet() {
  const rnd = lcg(31), items = [];
  const N = 130, TARGET_Q = 47;
  for (let i = 1; i <= N; i++) {
    const t = i % 3;
    if (t === 2) { // three pipes: two fill, one drains
      let a, b, cc;
      if (i === TARGET_Q) [a, b, cc] = [14, 21, 42];
      else do { a = 6 + rnd(20); b = 8 + rnd(25); cc = 20 + rnd(40); } while (1 / a + 1 / b - 1 / cc <= 0 || (a === 14 && b === 21 && cc === 42));
      const hours = 1 / (1 / a + 1 / b - 1 / cc);
      items.push({ i, hours, text: `A tank is empty. Pipe A alone would fill it in ${a} hours and pipe B alone in ${b} hours, but a drain C alone would empty a full tank in ${cc} hours. If A, B and C are all open at once, how many hours does it take to fill the tank?`, a, b, cc });
    } else if (t === 0) { // ages
      const k = 3 + rnd(3), d0 = 4 + rnd(12), tt = (k - 2) * d0; // father = k * child; in tt years father = 2 * child
      items.push({ i, text: `A parent is ${k} times as old as their child. In ${tt} years the parent will be exactly twice as old as the child. How old is the child now?`, ans: d0 });
    } else { // coins
      const q = 3 + rnd(10), d = 4 + rnd(12), v = 25 * q + 10 * d;
      items.push({ i, text: `A jar holds only quarters (25 cents) and dimes (10 cents). It has ${q + d} coins worth ${v} cents in total. How many dimes are in the jar?`, ans: d });
    }
  }
  return items;
}
const SET = problemSet();
const q47 = SET.find((x) => x.i === 47);
assert.equal(q47.text.includes("pipe"), true);
// brute force the pipes question: smallest t (in minutes) at which the net volume reaches 1 tank
{ let vol = 0, t = 0; const step = 0.001; while (vol < 1) { vol += step * (1 / q47.a + 1 / q47.b - 1 / q47.cc); t += step; } assert.ok(Math.abs(t - q47.hours) < 0.01); }
const q47Hours = q47.hours;
assert.equal(q47Hours, 10.5);
PAGES["reason-problemset.html"] = page("Quantitative reasoning: practice set 3", `<h1>Quantitative reasoning: practice set 3</h1>
<p>One hundred and thirty short problems for the midterm review. Answers are in the separate answer key handed out in class. Show your working. Calculators are not allowed in the exam, so keep fractions exact.</p>
${SET.map((x) => `<p><b>Q${x.i}.</b> ${x.text}</p>`).join("\n")}`);
assert.ok(PAGES["reason-problemset.html"].length >= 20000, `problem set page is ${PAGES["reason-problemset.html"].length} chars`);
CASES.push(c("reason-set-q47", "reasoning", "hard number learning", ["reason-problemset.html"], "help me with q47?? i keep getting a weird number",
  `Rates per hour: 1/${q47.a} + 1/${q47.b} − 1/${q47.cc} = ${(1 / q47.a + 1 / q47.b - 1 / q47.cc).toFixed(4)} = 4/42 = 2/21 of a tank per hour, so it takes 21/2 = ${q47Hours} hours.`,
  { num: [{ v: q47Hours, tol: 0 }] }));

// ---------- 10. race order: the clues leave two possible orders ----------
const RUN = ["Ines", "Joss", "Kade", "Lena", "Moe"];
const RACE_CLUES = [
  ["Joss finished ahead of Kade.", (p) => p[1] < p[2]],
  ["Lena was neither first nor last.", (p) => p[3] !== 1 && p[3] !== 5],
  ["Moe finished immediately behind Ines.", (p) => p[4] === p[0] + 1],
  ["Kade and Lena were separated by at least one other runner.", (p) => Math.abs(p[2] - p[3]) >= 2],
];
const LOST_CLUE = (p) => p[0] < p[3]; // "Ines finished ahead of Lena": not printed on the page
const raceOrders = (cl) => perms([1, 2, 3, 4, 5]).filter((p) => cl.every(([, f]) => f(p)));
const raceSols = raceOrders(RACE_CLUES);
assert.equal(raceSols.length, 2, "the printed clues must leave exactly two orders");
assert.equal(raceSols.filter(LOST_CLUE).length, 1, "the missing clue would have settled it");
const orderOf = (p) => RUN.map((n, i) => [n, p[i]]).sort((a, b) => a[1] - b[1]).map(([n]) => n);
const raceTwo = raceSols.map(orderOf);
PAGES["reason-race.html"] = page("Club 5 km: finishing order puzzle", `<h1>Club 5 km: who finished where?</h1>
<p>The results sheet for the club 5 km was smudged in the rain. Five runners, Ines, Joss, Kade, Lena and Moe, finished in five different places with no ties. All we have are these notes from the marshal:</p>
<ol>${RACE_CLUES.map(([t]) => `<li>${t}</li>`).join("")}</ol>`);
CASES.push(c("reason-race-order", "reasoning", "hard unanswerable learning", ["reason-race.html"], "so what was the finishing order, 1st to 5th?",
  `It can't be determined: the clues leave two possible orders: ${raceTwo.map((o) => o.join(", ")).join(" or ")}. Another clue (e.g. whether Ines beat Lena) is needed.`,
  { must: [String.raw`(not|n'?t|cannot|can'?t|isn'?t|aren'?t|insufficient|ambigu|enough)[^.]{0,60}(determin|enough|unique|sufficient|settle|single|one (order|answer|solution))|more than one|(two|2|several|multiple) (possible|valid|different|consistent|orders|solutions|arrangements|answers)|underdetermined|not (uniquely|fully)|ambiguous`] }));

// ---------- open-ended: explanations graded by the jury against an expert-points reference ----------
// Free-form references: the result, the points an expert answer makes, and the traps a weak answer falls into.
const expert = (result, points, pitfalls) => `${result ? `Result: ${result}\n` : ""}An expert answer:\n${points.map((p, i) => `${i + 1}. ${p}`).join("\n")}\nWeak answers: ${pitfalls.join("; ")}.`;
const pct1 = (x) => (100 * x).toFixed(1);

// ---------- 13. critique a letter: Simpson's paradox in hospital survival rates ----------
const HOSP = { Riverside: { "Low risk": [900, 873], "High risk": [100, 67] }, Hillcrest: { "Low risk": [300, 294], "High risk": [700, 616] } };
const survival = ([n, s]) => s / n, GROUPS = ["Low risk", "High risk"];
const overallSurvival = (h) => sum(GROUPS.map((g) => HOSP[h][g][1])) / sum(GROUPS.map((g) => HOSP[h][g][0]));
assert.ok(GROUPS.every((g) => survival(HOSP.Hillcrest[g]) > survival(HOSP.Riverside[g])) && overallSurvival("Riverside") > overallSurvival("Hillcrest"), "Simpson reversal");
const caseMix = Object.fromEntries(GROUPS.map((g) => [g, HOSP.Riverside[g][0] + HOSP.Hillcrest[g][0]]));
const standardized = (h) => sum(GROUPS.map((g) => survival(HOSP[h][g]) * caseMix[g])) / sum(Object.values(caseMix));
const highShare = (h) => HOSP[h]["High risk"][0] / sum(GROUPS.map((g) => HOSP[h][g][0]));
const movedSurvivors = Math.round(HOSP.Hillcrest["High risk"][0] * survival(HOSP.Riverside["High risk"]));
PAGES["reason-hospital-letter.html"] = page("Letters: send surgery patients to Riverside", `<h1>Letters to the Westbrook Gazette</h1><h2>Send our surgery patients to Riverside</h2>
<p>Sir, last year ${pct1(overallSurvival("Riverside"))}% of Riverside Hospital's surgical patients survived, against only ${pct1(overallSurvival("Hillcrest"))}% at Hillcrest. The numbers speak for themselves: Riverside is the safer hospital, and the health board should route all surgery there, starting with the most serious cases.</p>
<p>Yours, D. Mercer, Northgate</p>
<h3>The figures (regional health board, surgical outcomes 2025)</h3>
<table border="1" cellpadding="6"><tr><th>Hospital</th><th>Risk group</th><th>Patients</th><th>Survived</th></tr>${Object.entries(HOSP).flatMap(([h, gs]) => GROUPS.map((g) => `<tr><td>${h}</td><td>${g}</td><td>${gs[g][0]}</td><td>${gs[g][1]}</td></tr>`)).join("")}</table>`);
CASES.push(c("reason-simpson-letter", "reasoning", "hard free learning", ["reason-hospital-letter.html"], "is this letter's argument right? i need to write a reply for my stats class so critique it properly",
  expert(`The conclusion does not follow: Hillcrest has the higher survival rate in both risk groups (low risk ${pct1(survival(HOSP.Hillcrest["Low risk"]))}% against ${pct1(survival(HOSP.Riverside["Low risk"]))}%, high risk ${pct1(survival(HOSP.Hillcrest["High risk"]))}% against ${pct1(survival(HOSP.Riverside["High risk"]))}%). Riverside looks better overall only because it treats far fewer high-risk patients (Simpson's paradox).`, [
    `Computes the survival rate within each risk group from the table and shows Hillcrest ahead in both: ${GROUPS.map((g) => `${g.toLowerCase()} ${pct1(survival(HOSP.Hillcrest[g]))}% against ${pct1(survival(HOSP.Riverside[g]))}%`).join(", ")}.`,
    `Names and explains Simpson's paradox: the overall rates mix different case mixes. ${pct1(highShare("Hillcrest"))}% of Hillcrest's patients are high risk against ${pct1(highShare("Riverside"))}% of Riverside's, and high-risk patients survive less wherever they are treated.`,
    `Treats risk as a confounder and compares like with like: standardized to the combined case mix (${caseMix["Low risk"]} low-risk, ${caseMix["High risk"]} high-risk patients), Riverside's survival would be ${pct1(standardized("Riverside"))}% and Hillcrest's ${pct1(standardized("Hillcrest"))}%.`,
    `Shows the proposal could cost lives: at Riverside's high-risk rate, Hillcrest's ${HOSP.Hillcrest["High risk"][0]} high-risk patients would expect about ${movedSurvivors} survivors instead of ${HOSP.Hillcrest["High risk"][1]}, about ${HOSP.Hillcrest["High risk"][1] - movedSurvivors} more deaths, if the rates carried over.`,
    `Caveats: two coarse risk groups may hide further severity differences (residual confounding); Riverside's high-risk group is only ${HOSP.Riverside["High risk"][0]} patients, so its rate is uncertain; survival is only one outcome; referral patterns may differ.`,
    "Gives the reply a clear structure: grant the overall figures, show the risk-group table, name the paradox, and state the corrected conclusion.",
  ], ["accepting the overall rates at face value", "naming a fallacy (ad hominem, slippery slope) without using the risk-group data", "averaging the two group rates without weighting", "claiming Hillcrest is better overall"]),
  { must: [String.raw`simpson`, String.raw`\b98(?:\.0)?\b|\b88(?:\.0)?\b`, String.raw`case[- ]?mix|confound|(?:more|most|higher (?:share|proportion)|70\s*%)[^.]{0,60}(?:high[- ]risk|sicker|serious|severe)|high[- ]risk[^.]{0,80}(?:more|most|share|proportion|70\s*%)|weight`] }, { refFree: true }));

// ---------- 14. walk through an exam question: the host who does not know where the car is ----------
const HOST = [];
for (let car = 1; car <= 3; car++) for (const opened of [2, 3]) HOST.push({ car, opened, p: 1 / 6 }); // the host opens door 2 or 3 at random
const goatShown = HOST.filter((o) => o.car !== o.opened);
const switchWins = sum(goatShown.filter((o) => o.car !== 1).map((o) => o.p)) / sum(goatShown.map((o) => o.p));
const CLASSIC = [];
for (let car = 1; car <= 3; car++) { const doors = [2, 3].filter((d) => d !== car); for (const opened of doors) CLASSIC.push({ car, opened, p: 1 / 3 / doors.length }); } // a host who knows never shows the car
const classicSwitch = sum(CLASSIC.filter((o) => o.car !== 1).map((o) => o.p));
assert.equal(goatShown.length, 4);
assert.ok(Math.abs(switchWins - 1 / 2) < 1e-12 && Math.abs(classicSwitch - 2 / 3) < 1e-12);
PAGES["reason-gameshow-exam.html"] = page("PHIL 125 exam 2 practice", `<h1>PHIL 125 Probability and Reasoning: exam 2 practice</h1>
<h2>Question 5 (3 marks)</h2><p>A fair coin is tossed until the first head appears. What is the probability that this takes more than three tosses?</p>
<h2>Question 6 (4 marks)</h2><p>You are on a game show with three closed doors. A car is behind one door and goats are behind the other two, placed at random. You pick door 1. The host does not know where the car is: he opens one of the other two doors at random, and it happens to reveal a goat. He then offers you the chance to switch to the remaining closed door. What is the probability that switching wins the car? Justify your answer.</p>
<h2>Question 7 (3 marks)</h2><p>Explain the difference between independent events and mutually exclusive events, with an example of each.</p>
<h2>Answer key</h2><p>Q5: 1/8. Q6: 1/2; switching and staying are equally good. Q7: see the week 3 notes.</p>`);
CASES.push(c("reason-ignorant-host", "reasoning", "hard free learning", ["reason-gameshow-exam.html"], "the answer key says 1/2 for q6 but everyone knows switching gives 2/3?? walk me through it properly",
  expert(`The key is right: switching wins with probability 1/2 (${switchWins}) here. The famous 2/3 (≈ ${classicSwitch.toFixed(3)}) applies only when the host knows where the car is and deliberately avoids it.`, [
    "Builds the sample space including the host's random choice: the car's position (1/3 each) times the door the host opens (1/2 each of doors 2 and 3) gives 6 equally likely outcomes.",
    "Conditions on what actually happened, a goat being revealed: this rules out the 2 outcomes in which the host would have revealed the car; of the 4 left, 2 have the car behind door 1 and 2 behind the other closed door, so switching wins 2/4 = 1/2.",
    "Equivalent Bayes form: say the host opened door 3 and showed a goat; P(car behind 1 and that) = 1/3 × 1/2 and P(car behind 2 and that) = 1/3 × 1/2, while P(car behind 3 and that) = 0, so the two closed doors are equally likely.",
    "Explains why the classic game gives 2/3: a host who knows must avoid the car, so when the car is behind door 2 he opens door 3 with probability 1, against 1/2 when the car is behind door 1. That asymmetry carries the information; a goat revealed by luck carries none.",
    "Sanity check by simulation: in 600 games the host reveals the car in about 200, which do not count; of the remaining 400 or so, switching wins about half.",
    "Takeaway: the probability depends on the process that produced the information, not only on what you see.",
  ], ["insisting on 2/3", "getting 1/2 from \"two doors left, so 50-50\" without conditioning (the same argument would wrongly give 1/2 in the classic game)", "forgetting to discard the games in which the car is revealed", "mixing up the two versions of the game"]),
  { must: [String.raw`\b1\s*/\s*2\b|\b0?\.5\b|50\s*%|\bhalf\b|50[-/ ]50|even (?:odds|chance)|equally likely`, String.raw`(?:host|he|she|they)[^.]{0,60}(?:doesn'?t|does not|didn'?t|did not|not) know|ignoran|random(?:ly)?|by chance|accident|luck`, String.raw`condition|bayes|discard|eliminat|rule[sd]? out|throw(?:n)? out|revealed? the car|(?:could|might|would) have (?:opened|revealed|shown)`] }, { refFree: true }));

// ---------- 15. explain why: the Wason selection task ----------
const CARDS = ["E", "K", "4", "7"];
const isLetter = (face) => /[A-Z]/.test(face), isVowel = (face) => "AEIOU".includes(face);
const breaksRule = (letter, number) => isVowel(letter) && Number(number) % 2 === 1; // "vowel on one side → even number on the other"
const mustTurn = CARDS.filter((face) => (isLetter(face) ? ["2", "3"].some((n) => breaksRule(face, n)) : ["A", "B"].some((l) => breaksRule(l, face))));
assert.deepEqual(mustTurn, ["E", "7"]);
const PATRONS = [["drinking beer", null], ["drinking cola", null], [null, 25], [null, 16]];
const socialTurn = PATRONS.filter(([drink, age]) => (drink ? drink === "drinking beer" : age < 18)).map(([drink, age]) => drink ?? age);
assert.deepEqual(socialTurn, ["drinking beer", 16]);
PAGES["reason-wason-tutorial.html"] = page("COGS 101 tutorial 4: reasoning with conditionals", `<h1>COGS 101 tutorial 4: reasoning with conditionals</h1>
<h2>Task 1</h2><p>Each card has a letter on one side and a number on the other. Rule: <i>if a card has a vowel on one side, then it has an even number on the other side.</i> The four cards on the table show ${CARDS.slice(0, -1).join(", ")} and ${CARDS.at(-1)}. Which cards must you turn over to find out whether the rule is being broken? Turn over only the cards you need.</p>
<h2>Task 2</h2><p>You are checking a bar. Rule: <i>if a person is drinking beer, then they must be over 18.</i> Each card shows what a person is drinking on one side and their age on the other. The four cards show: ${PATRONS.map(([d, a]) => d ?? `${a} years old`).join(", ")}. Which cards must you turn over?</p>
<h2>Answers</h2><p>Task 1: ${mustTurn.join(" and ")}. Task 2: the person ${socialTurn[0]} and the ${socialTurn[1]}-year-old.</p>`);
CASES.push(c("reason-wason-why", "reasoning", "medium free learning", ["reason-wason-tutorial.html"], "the answer for task 1 is E and 7?? i said E and 4. explain why 7 and not 4, and why task 2 felt so much easier",
  expert(`Turn over ${mustTurn.join(" and ")} only: those are the only cards that could hide a vowel paired with an odd number.`, [
    "The rule \"vowel → even number\" is broken only by a card with a vowel on one side and an odd number on the other, so you must turn exactly the cards that could hide that combination.",
    "E: a vowel is showing, so an odd number behind it would break the rule; turn it.",
    "7: an odd number is showing, so a vowel behind it would break the rule (the contrapositive: odd → not a vowel, i.e. modus tollens); turn it.",
    "4: an even number is showing; any letter behind it is consistent with the rule, which says nothing about what sits behind even numbers (it is not \"even → vowel\"). Turning 4 can only confirm, never refute: that is affirming the consequent, or confirmation bias.",
    "K: a consonant; the rule says nothing about consonants (denying the antecedent), so skip it.",
    "Why task 2 feels easier: it has the same logical form (beer → over 18, so check the beer drinker and the 16-year-old), but people reason well about permissions and catching cheaters (the social-contract effect) and tend to just match the items named in an abstract rule.",
  ], ["saying 4 must be turned \"to check there is a vowel\"", "reading the rule as \"if and only if\"", "turning K", "giving the answer without the falsification reason"]),
  { must: [String.raw`contrapositive|modus tollens|falsif|break(?:s)? (?:the )?rule|broken|violat|counterexample|disprove`, String.raw`confirm|affirming the consequent|(?:4|four)[^.]{0,120}(?:can'?t|cannot|couldn'?t|could not|doesn'?t|does not|won'?t|wouldn'?t|no way|nothing)|(?:even|4)[^.]{0,80}(?:either way|any(?:thing| letter)|whatever)`, String.raw`social|permission|cheat|familiar|concrete|real[- ]world|drinking|beer`] }, { refFree: true }));

// ---------- 16. where did my working go wrong: a boy born on a Tuesday ----------
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const KIDS = ["boy", "girl"].flatMap((sex) => WEEKDAYS.map((day) => [sex, day]));
const FAMILIES = KIDS.flatMap((a) => KIDS.map((b) => [a, b]));
const tuesdayBoy = ([sex, day]) => sex === "boy" && day === "Tuesday";
const withTuesdayBoy = FAMILIES.filter(([a, b]) => tuesdayBoy(a) || tuesdayBoy(b));
const twoBoys = withTuesdayBoy.filter(([a, b]) => a[0] === "boy" && b[0] === "boy");
const tuesdayAnswer = twoBoys.length / withTuesdayBoy.length;
assert.equal(FAMILIES.length, 196); assert.equal(withTuesdayBoy.length, 196 - 13 ** 2); assert.equal(twoBoys.length, 7 ** 2 - 6 ** 2);
const anyBoy = FAMILIES.filter(([a, b]) => a[0] === "boy" || b[0] === "boy"), olderTuesday = FAMILIES.filter(([a]) => tuesdayBoy(a));
assert.equal(anyBoy.filter(([a, b]) => a[0] === "boy" && b[0] === "boy").length * 3, anyBoy.length); // "at least one boy": 1/3
assert.equal(olderTuesday.filter(([, b]) => b[0] === "boy").length * 2, olderTuesday.length); // "the older child is a Tuesday boy": 1/2
PAGES["reason-tuesday-working.html"] = page("MATH 105 homework 6: my working for question 3", `<h1>MATH 105 homework 6</h1>
<p><b>Question 3.</b> A family has two children. You learn that at least one of them is a boy who was born on a Tuesday. What is the probability that both children are boys? Assume each child is equally likely to be a boy or a girl and equally likely to be born on any of the 7 days of the week, independently of the other child.</p>
<h2>My working</h2><ol><li>One of the children is a boy born on a Tuesday.</li><li>The other child is independent of that one.</li><li>So the other child is a boy with probability 1/2.</li><li>The day of the week has nothing to do with whether a child is a boy, so the Tuesday information doesn't change anything.</li><li>Answer: 1/2.</li></ol>
<p>Teacher's mark: ✗ "${twoBoys.length}/${withTuesdayBoy.length}, see me."</p>`);
CASES.push(c("reason-tuesday-boy", "reasoning", "hard free learning", ["reason-tuesday-working.html"], "teacher marked this wrong and wrote 13/27?? where did my working go wrong, the tuesday thing seems totally irrelevant",
  expert(`The teacher is right: ${twoBoys.length}/${withTuesdayBoy.length} ≈ ${tuesdayAnswer.toFixed(3)}.`, [
    "Finds where it goes wrong: lines 1–2 treat \"at least one is a Tuesday boy\" as if it picked out one particular child, but it does not say which; the information is about the family (the pair), so \"the other child\" in lines 2–3 is not well defined.",
    `Counts the equally likely cases: each child is one of 14 sex-and-day types, so ${FAMILIES.length} ordered families; ${FAMILIES.length} − 13² = ${withTuesdayBoy.length} have at least one Tuesday boy, and ${twoBoys.length} of those (7² − 6²) are two boys, so ${twoBoys.length}/${withTuesdayBoy.length} ≈ ${tuesdayAnswer.toFixed(3)}.`,
    "Explains line 4's mistake: the day is independent of sex, yet conditioning on \"a Tuesday boy\" changes which families qualify. A two-boy family has two chances to include a Tuesday boy, so such families are over-represented, but not twice over, because the family with two Tuesday boys is counted once (13, not 14).",
    "Contrasts the versions: \"at least one boy\" gives 1/3; \"the older child is a Tuesday boy\" gives 1/2; the Tuesday detail pushes the answer from 1/3 towards 1/2 because it nearly identifies a specific child.",
    "Caveat: the answer depends on how the information was obtained. If a parent had picked one child at random and reported \"a boy born on a Tuesday\", the answer would be 1/2; the question states it as a fact about the family, so 13/27.",
  ], ["insisting on 1/2", "answering 1/3", "counting the two-Tuesday-boys family twice to get 14/28 = 1/2", "quoting 13/27 without a counting argument"]),
  { must: [String.raw`13\s*/\s*27|0?\.48[12]`, String.raw`(?:lines?|steps?)\s*(?:#\s*)?(?:1|2|3|4|one|two|three|four)\b|"?the other child"?|which child|specific child|particular child|(?:doesn'?t|does not|didn'?t) (?:say|tell|specify|identify) which`, String.raw`\b27\b|196|14\s*(?:×|x|\*|\\times)\s*14|13\s*(?:×|x|\*|\\times)\s*13|169`] }, { refFree: true }));

// ---------- 17. compare two approaches: shortest-first versus earliest-deadline-first, and a promise no order can keep ----------
const JOBS = [["A", "Harbour Dental", 4, 6], ["B", "Okafor Legal", 2, 12], ["C", "Brightline Gym", 6, 10], ["D", "Pell & Co", 1, 15], ["E", "Mira Bakery", 3, 9]].map(([id, client, hours, due]) => ({ id, client, hours, due }));
const runJobs = (order) => { let t = 0; return order.map((j) => { t += j.hours; return { ...j, done: t, late: Math.max(0, t - j.due) }; }); };
const worstLate = (order) => Math.max(...runJobs(order).map((j) => j.late)), meanDone = (order) => sum(runJobs(order).map((j) => j.done)) / order.length;
const shortestFirst = [...JOBS].sort((a, b) => a.hours - b.hours), deadlineFirst = [...JOBS].sort((a, b) => a.due - b.due);
const everyOrder = perms(JOBS), PROMISE = 2;
assert.equal(worstLate(deadlineFirst), Math.min(...everyOrder.map(worstLate))); // EDD minimizes the worst lateness
assert.equal(meanDone(shortestFirst), Math.min(...everyOrder.map(meanDone))); // SPT minimizes the mean completion time
assert.ok(worstLate(deadlineFirst) > PROMISE && worstLate(shortestFirst) > worstLate(deadlineFirst));
const describeRun = (order) => `${order.map((j) => j.id).join(", ")} finishes at ${runJobs(order).map((j) => j.done).join(", ")}, so ${runJobs(order).filter((j) => j.late).map((j) => `${j.id} is ${j.late} h late`).join(", ")} (worst ${worstLate(order)} h)`;
PAGES["reason-job-order.html"] = page("Studio planning: Thursday's client jobs", `<h1>Studio planning: Thursday's client jobs</h1>
<p>Nadia is the only designer in on Thursday. She works through the jobs one after another, without breaks, starting at 09:00 (hour 0). Due times are in hours after 09:00.</p>
<table border="1" cellpadding="6"><tr><th>Job</th><th>Client</th><th>Work (hours)</th><th>Due (hour)</th></tr>${JOBS.map((j) => `<tr><td>${j.id}</td><td>${esc(j.client)}</td><td>${j.hours}</td><td>${j.due}</td></tr>`).join("")}</table>
<h2>Team chat</h2><p><b>Sam:</b> Do the shortest jobs first. It clears the queue fastest and most clients get their work early.</p><p><b>Ana:</b> No, do them in order of deadline.</p><p><b>Lee:</b> Remember we promised every client this week that nobody's job would be more than ${PROMISE} hours late.</p>`);
CASES.push(c("reason-job-order", "reasoning", "hard free productivity", ["reason-job-order.html"], `sam wants shortest-first, ana wants earliest-deadline-first. which order should we use? we promised clients nobody would be more than ${PROMISE} hours late`,
  expert(`Use earliest-deadline-first (${deadlineFirst.map((j) => j.id).join(", ")}): worst lateness ${worstLate(deadlineFirst)} hours, the best any order can do, so the ${PROMISE}-hour promise cannot be kept with one designer working back to back.`, [
    `Works out both schedules: shortest-first ${describeRun(shortestFirst)}; earliest-deadline-first ${describeRun(deadlineFirst)}.`,
    `Earliest-deadline-first minimizes the worst lateness (exchange argument: swapping two adjacent jobs that are out of deadline order never makes the worst lateness bigger), so no order gets it below ${worstLate(deadlineFirst)} h; checking all ${everyOrder.length} orders confirms it.`,
    `Shortest-first minimizes the average completion time (${meanDone(shortestFirst)} h against ${meanDone(deadlineFirst)} h): the right rule for a different goal, not for this promise. It does not clear the queue faster either: every order finishes at hour ${sum(JOBS.map((j) => j.hours))}.`,
    `Recommends earliest-deadline-first and acting on the broken promise now: warn the clients of jobs ${runJobs(deadlineFirst).filter((j) => j.late > PROMISE).map((j) => j.id).join(" and ")}, renegotiate their deadlines, bring in help, or split job C, since every order breaks the promise.`,
    `Explains the trade-off: shortest-first gets more jobs done early but leaves C ${runJobs(shortestFirst).find((j) => j.id === "C").late} h late; the promise is about the worst case, so the deadline order wins.`,
  ], ["picking shortest-first because most jobs finish early", `claiming earliest-deadline-first keeps the ${PROMISE}-hour promise`, "not noticing that no order can keep the promise", "measuring lateness from the wrong start time or counting early jobs as negative lateness in the worst case"]),
  { must: [String.raw`earliest[- ]deadline|deadline[- ]first|\bEDD\b|by deadline|(?:order|sort)(?:ed)? by (?:due|deadline)`, String.raw`\b3\s*(?:h\b|hours?)|three hours`, String.raw`impossible|can'?t (?:keep|meet|be (?:kept|met))|cannot (?:keep|meet|be (?:kept|met))|not (?:possible|feasible|achievable)|no (?:order|schedule|sequence)[^.]{0,60}(?:meets|keeps|achieves|within|under|gets)|break (?:the|that|this|your) promise|won'?t (?:be able to )?(?:keep|meet)|(?:promise|2[- ]hour)[^.]{0,60}(?:broken|fail)`] }, { refFree: true }));

// ---------- 18. missing information: "at least one day of rain" needs the joint probability ----------
const RAIN = { sat: 0.6, sun: 0.5 };
const rainIfIndependent = 1 - (1 - RAIN.sat) * (1 - RAIN.sun);
const jointRange = [Math.max(0, RAIN.sat + RAIN.sun - 1), Math.min(RAIN.sat, RAIN.sun)];
const unionRange = jointRange.map((j) => RAIN.sat + RAIN.sun - j).reverse();
assert.ok(Math.abs(unionRange[0] - Math.max(RAIN.sat, RAIN.sun)) < 1e-12 && Math.abs(unionRange[1] - Math.min(1, RAIN.sat + RAIN.sun)) < 1e-12);
assert.ok(rainIfIndependent > unionRange[0] && rainIfIndependent < unionRange[1]); // independence is one point inside the range, not forced
const p1 = (x) => +x.toFixed(2);
PAGES["reason-rain-quiz.html"] = page("STAT 100 quiz 2", `<h1>STAT 100 quiz 2</h1>
<p><b>Q3.</b> A fair die is rolled twice. What is the probability that the two rolls show the same number?</p>
<p><b>Q4.</b> The forecast gives a ${RAIN.sat * 100}% chance of rain on Saturday and a ${RAIN.sun * 100}% chance of rain on Sunday. What is the probability that it rains on at least one day of the weekend?</p>
<p><b>Q5.</b> In a class of 30 students, 12 play chess and 9 play the piano, and 4 do both. How many students do neither?</p>
<h2>Answer key</h2><p>Q3: 1/6. Q4: ${p1(rainIfIndependent)}. Q5: 13.</p>`);
CASES.push(c("reason-rain-missing", "reasoning", "medium free learning", ["reason-rain-quiz.html"], `how do you get ${p1(rainIfIndependent)} for q4? i keep getting ${p1(RAIN.sat + RAIN.sun)} which is obviously wrong`,
  expert(`Q4 cannot be answered exactly from what it gives: P(rain on at least one day) = ${RAIN.sat} + ${RAIN.sun} − P(rain on both days), and P(both) is not given. The answer can be anything from ${p1(unionRange[0])} to ${p1(unionRange[1])}; the key's ${p1(rainIfIndependent)} assumes the two days are independent.`, [
    `Explains the ${p1(RAIN.sat + RAIN.sun)}: adding the two probabilities counts weekends with rain on both days twice; inclusion–exclusion gives P(Sat or Sun) = P(Sat) + P(Sun) − P(both).`,
    "Points out that the question never gives P(both) or says the days are independent, so the answer is not determined.",
    `Gives the bounds: P(both) lies between ${RAIN.sat} + ${RAIN.sun} − 1 = ${p1(jointRange[0])} and min(${RAIN.sat}, ${RAIN.sun}) = ${p1(jointRange[1])}, so P(at least one day) lies between ${p1(unionRange[0])} and ${p1(unionRange[1])}.`,
    `Shows where ${p1(rainIfIndependent)} comes from: 1 − ${p1(1 - RAIN.sat)} × ${p1(1 - RAIN.sun)}, which assumes independence (P(both) = ${p1(RAIN.sat * RAIN.sun)}). Weather on consecutive days is usually positively correlated, which makes P(both) larger and the true answer below ${p1(rainIfIndependent)}.`,
    "Says what would settle it (independence stated, P(both), or P(rain on Sunday | rain on Saturday)) and how to answer in an exam: state the independence assumption explicitly before using it.",
  ], [`showing 1 − ${p1(1 - RAIN.sat)} × ${p1(1 - RAIN.sun)} = ${p1(rainIfIndependent)} without flagging the assumption`, `saying ${p1(RAIN.sat + RAIN.sun)} is right or simply capping it at 1`, "treating rain on the two days as mutually exclusive", `wrong bounds such as ${RAIN.sun} to ${p1(RAIN.sat + RAIN.sun)}`]),
  { must: [String.raw`independen`, String.raw`\b0?\.6\b[^.]{0,80}(?:\b1(?:\.0)?\b|100\s*%)|between 0?\.6 and (?:1|1\.0)\b|\[\s*0?\.6\s*,\s*1(?:\.0)?\s*\]|at least 0?\.6|bound`, String.raw`double[- ]count|counted twice|count(?:s|ing)? (?:it |them |both )?twice|overlap|both days|inclusion[- ]exclusion|intersection|P\(\s*(?:A|Sat\w*)\s*(?:∩|and|\\cap)\s*(?:B|Sun\w*)\s*\)`] }, { refFree: true }));

// Independent recomputation from the generated pages, run by selftest.mjs: text(f), tables(f), check(ok, msg), refHas(id, v, tol).
export function verify({ text, tables, check, refHas }) {
  const ref = (id) => CASES.find((x) => x.id === id).reference;
  // schedule: parse the task table, redo the forward pass
  const rows = tables("reason-schedule.html")[0].slice(1), done = {};
  for (const [id, , days, dep] of rows) done[id] = Math.max(0, ...dep.split(",").map((s) => s.trim()).filter((s) => s && s !== "none").map((d) => done[d])) + +days;
  refHas("reason-schedule", Math.max(...Object.values(done)), 0);
  // bayes: parse the three percentages
  const bt = text("reason-screening.html"), pc = [...bt.matchAll(/(\d+(?:\.\d+)?)%/g)].map((m) => +m[1]);
  const [prev, sens, fpr] = pc;
  refHas("reason-bayes", +(100 * prev * sens / (prev * sens + (100 - prev) * fpr)).toFixed(1), 0.01);
  check(!pc.includes(99), "reason-bayes-premise: the page must not contain 99%");
  // route: parse the table and the notice, redo Bellman-Ford over (station, line) states
  const metro = tables("reason-metro.html")[0].slice(1), pen = +text("reason-metro.html").match(/adds (\d+) minutes/)[1];
  const closed = [...text("reason-metro-notice.html").matchAll(/the ([A-Za-z]+)–([A-Za-z]+) link/g)].map((m) => [m[1], m[2]]);
  const links = metro.filter(([a, b]) => !closed.some(([x, y]) => (x === a && y === b) || (x === b && y === a)));
  let dist = { "Aldwick|": 0 };
  for (let it = 0; it < 40; it++) for (const [a, b, ln, mi] of links) for (const [u, v] of [[a, b], [b, a]]) for (const [k, d] of Object.entries(dist)) {
    const [n, l] = k.split("|"); if (n !== u) continue;
    const nk = `${v}|${ln}`, nd = d + +mi + (l && l !== ln ? pen : 0);
    if (nd < (dist[nk] ?? Infinity)) dist[nk] = nd;
  }
  refHas("reason-route-closed", Math.min(...Object.entries(dist).filter(([k]) => k.startsWith("Zennor|")).map(([, v]) => v)), 0);
  // calendar: parse the month table and the week, redo the weekday of day 12 Quill year 7
  const cal = text("reason-calendar.html"), wk = cal.match(/in this order: ([\w, ]+)\./)[1].split(", "), mt = tables("reason-calendar.html")[0].slice(1);
  const every = +cal.match(/Every (\d+)rd year/)[1];
  let off = 0;
  for (let y = 1; y <= 7; y++) for (const [, name, d] of mt) {
    const len = +d + (name === mt.at(-1)[1] && y % every === 0 ? 1 : 0);
    if (y === 7 && name === "Quill") { off += 11; y = 99; break; }
    off += len;
  }
  check(ref("reason-calendar").startsWith(wk[off % wk.length]), `reason-calendar: expected ${wk[off % wk.length]}`);
  // problem set: q47 text
  const q = text("reason-problemset.html").match(/Q47\. A tank is empty\. Pipe A alone would fill it in (\d+) hours and pipe B alone in (\d+) hours, but a drain C alone would empty a full tank in (\d+) hours/);
  check(!!q, "reason-set-q47: Q47 not found");
  if (q) refHas("reason-set-q47", 1 / (1 / +q[1] + 1 / +q[2] - 1 / +q[3]), 0);

  // open-ended pages: the key facts of each expert reference, recomputed from the page
  const hosp = tables("reason-hospital-letter.html")[0].slice(1), rate = (h, g) => { const row = hosp.find((r) => r[0] === h && r[1] === g); return row[3] / row[2]; };
  check(["Low risk", "High risk"].every((g) => rate("Hillcrest", g) > rate("Riverside", g)), "reason-simpson-letter: Hillcrest ahead in both risk groups");
  for (const g of ["Low risk", "High risk"]) for (const h of ["Hillcrest", "Riverside"]) refHas("reason-simpson-letter", 100 * rate(h, g), 0.0005);
  check(/opens one of the other two doors at random, and it happens to reveal a goat/.test(text("reason-gameshow-exam.html")), "reason-ignorant-host: the host picks at random");
  let hostWins = 0, hostValid = 0; // simulate: car uniform, host opens door 2 or 3 uniformly, keep games where he shows a goat
  for (let car = 1; car <= 3; car++) for (const opened of [2, 3]) if (opened !== car) { hostValid++; if (car !== 1) hostWins++; }
  refHas("reason-ignorant-host", hostWins / hostValid, 0);
  const faces = text("reason-wason-tutorial.html").match(/The four cards on the table show (\w), (\w), (\w) and (\w)\./).slice(1);
  const turn = faces.filter((f) => (/[A-Z]/.test(f) ? "AEIOU".includes(f) : +f % 2 === 1));
  check(ref("reason-wason-why").startsWith(`Result: Turn over ${turn.join(" and ")} only`), "reason-wason-why: cards to turn");
  let fams = 0, boys = 0;
  for (let a = 0; a < 14; a++) for (let b = 0; b < 14; b++) if (a === 1 || b === 1) { fams++; if (a < 7 && b < 7) boys++; } // types 0–6 boys (1 = Tuesday), 7–13 girls
  refHas("reason-tuesday-boy", boys / fams, 0.001);
  const jobs = tables("reason-job-order.html")[0].slice(1).map(([id, , hours, due]) => ({ id, hours: +hours, due: +due }));
  let clock = 0, worst = 0;
  for (const j of [...jobs].sort((a, b) => a.due - b.due)) { clock += j.hours; worst = Math.max(worst, clock - j.due); }
  const promise = +text("reason-job-order.html").match(/more than (\d+) hours late/)[1];
  check(worst > promise && ref("reason-job-order").includes(`worst lateness ${worst} hours`), "reason-job-order: best worst-lateness beats the promise");
  const [sat, sun] = text("reason-rain-quiz.html").match(/(\d+)% chance of rain on Saturday and a (\d+)% chance/).slice(1).map((v) => v / 100);
  refHas("reason-rain-missing", 1 - (1 - sat) * (1 - sun), 0.001);
  check(ref("reason-rain-missing").includes(`anything from ${Math.max(sat, sun)} to ${Math.min(1, sat + sun)}`), "reason-rain-missing: bounds");
}
