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
  { num: [{ v: bayRound, tol: 0.03 }], mustNot: [String.raw`\b(90|93)(\.0)? ?%\s*(chance|likely|probab)`] }));
CASES.push(c("reason-bayes-premise", "reasoning", "medium unanswerable learning", ["reason-screening.html"],
  "the page says this test is 99% accurate, so if i test positive im 99% likely to have it right?",
  `No. The page doesn't say 99%: sensitivity is ${BAY.sens}% and the false-positive rate ${BAY.fpr}%; because only ${BAY.prev}% have the condition, a positive means about ${bayRound}%.`,
  { must: [REBUT, String.raw`${BAY.prev} ?%|prevalence|base rate|1 in 50|false.positive|\b2 in 100\b`], num: [{ v: bayRound, tol: 0.03 }], mustNot: [String.raw`^\s*yes\b`] }));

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
const numRe = (n) => String.raw`(?<!\d)${n}(?!\d)`;
CASES.push(c("reason-syllogisms", "reasoning", "medium list learning", ["reason-syllogisms.html"], "which of the 5 arguments are valid? reply with just the numbers of the valid ones, im checking my homework",
  `Valid: ${validNums.join(", ")}.`,
  { items: validNums.map(numRe), wrong: [1, 2, 3, 4, 5].filter((n) => !validNums.includes(n)).map(numRe) }));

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
}
