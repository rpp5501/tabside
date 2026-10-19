// Original page-grounded coding cases. Only fixed, locally generated snippets run in the VM.
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const page = (title, body) => `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><body style="font:16px/1.5 system-ui;max-width:760px;margin:24px auto">${body}</body>`;
const c = (id, category, meta, tabs, prompt, reference, checks = {}, extra = {}) => {
  const [difficulty, answerType, domain] = meta.split(" ");
  return { id, category, difficulty, answerType, domain, tabs, prompt, reference, checks, ...extra };
};

const NOT_ON_PAGE = String.raw`not (mentioned|listed|stated|specified|provided|included|given|available|found|shown|covered)|(doesn'?t|does not|don'?t|do not) (say|mention|list|specify|state|include|provide|give|show|appear|cover|contain|name|identify)|no (information|mention|details?|data)|isn'?t (mentioned|listed|stated|specified|given|shown|on)|\bno\b[^.]{0,60}\b(is|are|was|were) (given|stated|listed|mentioned|shown|specified|provided|included)|\bnone of (the|these|them)\b|\bnot (when|what|who|where|which|how|whether)\b|\bbut not\b|unknown|not clear|there (is|are) no|can'?t (find|see)|cannot (find|see|tell|determine)|only (covers|shows|lists|includes|has|gives)`;
const REBUT = String.raw`\b(does|do|did|is|was|were|are|has|have)(n'?t| not)\b|there (is|was|are|were) no|\bno [\w-]+ (fee|charge|requirement|degree)|\bnever\b|\bonly\b`;
const code = (source) => `<pre><code>${esc(source)}</code></pre>`;
const literal = (x) => JSON.stringify(x);
const run = (source) => runInNewContext(source, {}, { timeout: 1000, microtaskMode: "afterEvaluate" });
const plain = (value) => JSON.parse(JSON.stringify(value));
const regexEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const token = (s) => String.raw`\b${regexEscape(s)}\b`;
const jsonChecks = (value) => ({ json: value });

// Slice copies the array container; both mutations and the logged strings are computed.
const SLICE = { values: [4, 9, 13], increment: 7, appended: 20 };
const sliceSource = `const values = ${literal(SLICE.values)};
const copy = values.slice();
copy[1] = values[0] + ${SLICE.increment};
values.push(${SLICE.appended});
JSON.stringify({ original: values.join(","), copy: copy.join(",") });`;
const sliceAnswer = JSON.parse(run(sliceSource));
const independentCopy = [...SLICE.values];
independentCopy.splice(1, 1, SLICE.values[0] + SLICE.increment);
assert.deepEqual(sliceAnswer, { original: [...SLICE.values, SLICE.appended].join(","), copy: independentCopy.join(",") });

const PATTERN = "^(?:ab|xy)(?:0[1-9]|[1-4][0-9])$";
const CANDIDATES = ["ab07", "ab00", "xy49", "ab50", "xy9", "AB12", "xy10", "ab12x"];
const accepted = CANDIDATES.filter((s) => new RegExp(PATTERN).test(s));
assert.deepEqual(accepted, CANDIDATES.filter((s) => ["ab", "xy"].includes(s.slice(0, 2)) && s.length === 4 && /^\d\d$/.test(s.slice(2)) && +s.slice(2) >= 1 && +s.slice(2) <= 49));

const PACKAGE = { name: "harbor-scan", engines: { node: ">=20" }, scripts: { test: "node check.mjs" } };
const missingRuntime = Object.hasOwn(PACKAGE, "ciNodeVersion") ? String(PACKAGE.ciNodeVersion)
  : `The exact CI Node major is not specified. engines.node (${PACKAGE.engines.node}) gives a lower bound, not the selected CI runtime.`;
assert.ok(!Object.hasOwn(PACKAGE, "ciNodeVersion"));

const CLOSURE = { limit: 5, multiplier: 3 };
const closureSource = `const jobs = [];
for (var i = 0; i < ${CLOSURE.limit}; i++) {
  jobs.push(() => i * ${CLOSURE.multiplier});
}
JSON.stringify({ first: jobs[0](), last: jobs[jobs.length - 1](), count: jobs.length });`;
const closureAnswer = JSON.parse(run(closureSource));
assert.deepEqual(closureAnswer, { first: CLOSURE.limit * CLOSURE.multiplier, last: CLOSURE.limit * CLOSURE.multiplier, count: CLOSURE.limit });

const complexitySource = `function work(n) {
  let ticks = 0;
  for (let outer = 0; outer < n; outer++) {
    for (let width = n; width > 1; width /= 2) {
      ticks++;
    }
  }
  return ticks;
}`;
const tickCounts = [8, 16, 32, 64].map((n) => ({ n, ticks: run(`${complexitySource}\nwork(${n});`) }));
for (const { n, ticks } of tickCounts) assert.equal(ticks, n * Math.log2(n));
const complexityAnswer = tickCounts.every(({ n, ticks }) => ticks === n * Math.log2(n)) ? "O(n log n)" : null;
assert.ok(complexityAnswer);
const multiply = String.raw`(?:\s|[\\*·×{}()]|\\(?:cdot|times)|times)*`;
const logN = String.raw`\\?(?:log(?:_?\{?2\}?)?|lg)\s*[\\{(]*\s*n\b\s*[\\})]*`;
const complexityCheck = String.raw`\blinearithmic\b|\bn${multiply}${logN}|${logN}${multiply}n\b`;

const ORDERS = [
  ["r1", "Mira", "paid", 2, 125], ["r2", "Jo", "paid", 3, 90],
  ["r3", "Mira", "paid", 4, 80], ["r4", "Ari", "void", 5, 200],
  ["r5", "Sol", "paid", 1, 700], ["r6", "Jo", "paid", 2, 115],
  ["r7", "Tess", "paid", 2, 60], ["r8", "Mira", "pending", 2, 500],
];
const SQL_FILTER = { state: "paid", minQty: 2 };
const sqlSource = `SELECT COUNT(DISTINCT customer) AS buyers,
       SUM(qty * unit_cents) AS cents
FROM orders
WHERE state = '${SQL_FILTER.state}' AND qty >= ${SQL_FILTER.minQty};`;
const selectedOrders = ORDERS.filter(([, , state, qty]) => state === SQL_FILTER.state && qty >= SQL_FILTER.minQty);
const sqlAnswer = { buyers: new Set(selectedOrders.map(([, customer]) => customer)).size, cents: selectedOrders.reduce((s, [, , , qty, cents]) => s + qty * cents, 0) };
const sqlIndependent = { buyers: 0, cents: 0 }, seenBuyers = new Set();
for (const [, customer, state, qty, cents] of ORDERS) {
  if (state !== SQL_FILTER.state || qty < SQL_FILTER.minQty) continue;
  if (!seenBuyers.has(customer)) { sqlIndependent.buyers++; seenBuyers.add(customer); }
  for (let i = 0; i < qty; i++) sqlIndependent.cents += cents;
}
assert.deepEqual(sqlAnswer, sqlIndependent);

const IMPORT = { name: "normalize", file: "./policy.js", input: "  MiXeD  ", suffix: "ready" };
const importSource = `import { ${IMPORT.name} } from "${IMPORT.file}";
export function dispatch(name) {
  return ${IMPORT.name}(name) + ":${IMPORT.suffix}";
}
console.log(dispatch(${literal(IMPORT.input)}));`;
const possibleHelpers = [(s) => s.trim().toLowerCase(), (s) => s.trim().toUpperCase()];
const possibleReturns = possibleHelpers.map((f) => `${f(IMPORT.input)}:${IMPORT.suffix}`);
assert.equal(new Set(possibleReturns).size, possibleHelpers.length);
const importAnswer = `Cannot determine the exact string: ${IMPORT.name} is imported from ${IMPORT.file}, whose implementation is not provided. Compatible helpers could return ${possibleReturns.map(literal).join(" or ")}.`;

// Promise jobs are independently simulated with a FIFO job queue.
const LABELS = { enter: "enter", first: "promise", followup: "followup", sibling: "sibling", leave: "leave" };
const promiseSource = `const trace = [];
trace.push(${literal(LABELS.enter)});
Promise.resolve().then(() => { trace.push(${literal(LABELS.first)}); })
  .then(() => { trace.push(${literal(LABELS.followup)}); });
Promise.resolve().then(() => { trace.push(${literal(LABELS.sibling)}); });
trace.push(${literal(LABELS.leave)});
trace;`;
const promiseTrace = plain(run(promiseSource));
const simulatedTrace = [LABELS.enter, LABELS.leave];
const queue = [() => { simulatedTrace.push(LABELS.first); queue.push(() => simulatedTrace.push(LABELS.followup)); }, () => simulatedTrace.push(LABELS.sibling)];
while (queue.length) queue.shift()();
assert.deepEqual(promiseTrace, simulatedTrace);
const promiseAnswer = { order: promiseTrace.join(">") };

const RECEIPT = { users: [{ id: 4, email: "ada@demo.invalid" }, { id: 7, email: "RUE@demo.invalid" }], ownerId: "7" };
const receiptLines = [
  `const users = ${literal(RECEIPT.users)};`,
  `const receipt = ${literal({ ownerId: RECEIPT.ownerId })};`,
  "function recipient(receipt) {",
  "  const user = users.find(u => u.id === receipt.ownerId);",
  "  return user.email.toLowerCase();",
  "}",
  "recipient(receipt);",
];
const receiptSource = receiptLines.join("\n");
const predicateLine = receiptLines.findIndex((line) => line.includes("users.find")) + 1;
const crashLine = receiptLines.findIndex((line) => line.includes("user.email")) + 1;
assert.equal(RECEIPT.users.find((u) => u.id === RECEIPT.ownerId), undefined);
assert.throws(() => run(receiptSource), /undefined/);
const fixedPredicate = "u.id === Number(receipt.ownerId)";
const receiptFixed = run(receiptSource.replace("u.id === receipt.ownerId", fixedPredicate));
assert.equal(receiptFixed, RECEIPT.users.find((u) => String(u.id) === RECEIPT.ownerId).email.toLowerCase());
const receiptAnswer = `Line ${predicateLine} compares a number id with a string ownerId using strict equality, so find returns undefined; line ${crashLine} then reads user.email. Keep strict equality and normalize the id: ${fixedPredicate}. For this receipt the result is ${receiptFixed}.`;

const DIFF = { fallback: 500, inputs: [0, null, undefined, 7], before: "retryMs ?? fallback", after: "retryMs || fallback" };
const diffSource = `const fallback = ${DIFF.fallback};\nconst inputs = [${DIFF.inputs.map((x) => x === undefined ? "undefined" : literal(x)).join(", ")}];`;
const behavior = (expression, input) => run(`const fallback = ${DIFF.fallback}; const retryMs = ${input === undefined ? "undefined" : literal(input)}; ${expression};`);
const changed = DIFF.inputs.filter((x) => behavior(DIFF.before, x) !== behavior(DIFF.after, x));
const diffAnswer = { safe: changed.length === 0, firstChangedInput: changed[0], before: behavior(DIFF.before, changed[0]), after: behavior(DIFF.after, changed[0]) };
const independentChanges = DIFF.inputs.filter((x) => (x == null ? DIFF.fallback : x) !== (Boolean(x) ? x : DIFF.fallback));
assert.deepEqual(changed, independentChanges);
assert.equal(changed.length, 1);

// A full original source file with the relevant function about three quarters of the way in.
const TICKETS = { ids: Array.from({ length: 60 }, (_, i) => 7000 + i), index: 4, size: 6 };
const helpers = (start, count) => Array.from({ length: count }, (_, i) => {
  const n = start + i;
  return [`function bucket${n}(record) {`, `  const adjusted = record.weight + ${n + 2};`, `  return { bucket: ${literal(`rack-${n}`)}, score: adjusted % ${n % 11 + 3}, active: record.active === true };`, "}"];
}).flat();
const longLines = [
  ...helpers(0, 260),
  "function collectPage(ticketIds, pageIndex, pageSize) {",
  "  const start = pageIndex * pageSize;",
  "  return ticketIds.slice(start, start + pageSize - 1);",
  "}",
  ...helpers(260, 80),
  `const ticketIds = ${literal(TICKETS.ids)};`,
  `collectPage(ticketIds, ${TICKETS.index}, ${TICKETS.size});`,
];
const longSource = longLines.join("\n");
const longBugLine = longLines.findIndex((line) => line.includes("pageSize - 1")) + 1;
const longFixedLine = longLines[longBugLine - 1].replace(" - 1", "").trim();
const longExpected = TICKETS.ids.filter((_, i) => Math.floor(i / TICKETS.size) === TICKETS.index);
assert.deepEqual(plain(run(longSource.replace("start + pageSize - 1", "start + pageSize"))), longExpected);
assert.deepEqual(plain(run(longSource)), longExpected.slice(0, -1));
assert.ok(longSource.length >= 20000);
assert.ok(longSource.indexOf("function collectPage") / longSource.length > 0.7);
const longAnswer = `Line ${longBugLine}: ${longFixedLine} The slice end is exclusive, so subtracting one drops the last ticket. The corrected ids are ${longExpected.join(", ")}.`;

const PAIRS = [
  { team: "north|blue", user: "sam" }, { team: "north", user: "blue|sam" },
  { team: "north", user: "sam" }, { team: "south", user: "sam" },
];
const keyExpression = '`${team}|${user}`';
const keyOf = ({ team, user }) => `${team}|${user}`;
const groups = Map.groupBy(PAIRS, keyOf);
const collision = [...groups].find(([, entries]) => entries.length > 1);
assert.ok(collision);
assert.equal(new Set(PAIRS.map(literal)).size, PAIRS.length);
assert.ok(new Set(PAIRS.map(keyOf)).size < PAIRS.length);
const collisionAnswer = `It is not guaranteed unique: ${collision[1].map(literal).join(" and ")} both produce ${literal(collision[0])}. A delimiter inside either field causes a collision. Encode the pair as a JSON array or use a length-prefixed encoding.`;

export const PAGES = {
  "code-slice.html": page("Array copy scratchpad", `<h1>Array copy scratchpad</h1><p>Evaluate this JavaScript expression in a fresh scope. The final expression is the logged string.</p>${code(sliceSource)}`),
  "code-regex.html": page("Identifier filter review", `<h1>Identifier filter review</h1><p>JavaScript regex, no flags. Test each candidate independently.</p>${code(`/${PATTERN}/`)}<ul>${CANDIDATES.map((s) => `<li><code>${s}</code></li>`).join("")}</ul>`),
  "code-runtime.html": page("harbor-scan package excerpt", `<h1>package.json excerpt</h1>${code(JSON.stringify(PACKAGE, null, 2))}<p>The repository overview says that the test script runs in CI.</p>`),
  "code-closure.html": page("Deferred callbacks", `<h1>Deferred callbacks</h1><p>Run as JavaScript in a fresh scope; invoke the callbacks only where shown.</p>${code(closureSource)}`),
  "code-complexity.html": page("Loop cost exercise", `<h1>Loop cost exercise</h1><p>Assume n is a positive power of two, arithmetic and comparisons cost constant time, and numbers are unbounded for this exercise. Count ticks++ as one unit of work.</p>${code(complexitySource)}`),
  "code-sql.html": page("Orders query exercise", `<h1>Orders query exercise</h1><p>The complete orders table is below. qty and unit_cents are non-null integers. All money is in cents.</p><table><tr>${["id", "customer", "state", "qty", "unit_cents"].map((s) => `<th>${s}</th>`).join("")}</tr>${ORDERS.map((row) => `<tr>${row.map((x) => `<td>${x}</td>`).join("")}</tr>`).join("")}</table>${code(sqlSource)}`),
  "code-import.html": page("dispatch.js", `<h1>dispatch.js</h1>${code(importSource)}`),
  "code-promises.html": page("Promise trace exercise", `<h1>Promise trace exercise</h1><p>Standard JavaScript Promise jobs; fresh scope. Read trace after all shown promise jobs have drained. No other jobs are scheduled.</p>${code(promiseSource)}`),
  "code-stack.html": page("Receipt test failure", `<h1>Receipt test failure</h1><p>The attached receipt.js is the complete code for this failing run.</p>${code(`TypeError: Cannot read properties of undefined (reading 'email')\n    at recipient (receipt.js:${crashLine}:15)\n    at receipt.js:${receiptLines.length}:1`)}`),
  "code-receipt.html": page("receipt.js", `<h1>receipt.js</h1><p>Line numbers are shown at left.</p>${code(receiptLines.map((line, i) => `${i + 1}: ${line}`).join("\n"))}`),
  "code-diff.html": page("Retry default patch", `<h1>Retry default patch</h1><p>A zero retry delay is valid and means retry immediately. Preserve every shown input's behavior.</p>${code(diffSource)}${code(`function delay(retryMs) {\n-  return ${DIFF.before};\n+  return ${DIFF.after};\n}`)}`),
  "code-long-source.html": page("ticket-buckets.js", `<h1>ticket-buckets.js</h1><p>Complete JavaScript source, with one-based line numbers. pageIndex is zero-based. collectPage must return pageSize ids unless fewer remain.</p>${code(longLines.map((line, i) => `${i + 1}: ${line}`).join("\n"))}`),
  "code-keys.html": page("Composite key design note", `<h1>Composite key design note</h1><p>Allowed team and user values are arbitrary nonempty strings, including pipes. Distinct pairs should have distinct keys.</p>${code(`function key(team, user) { return ${keyExpression}; }`)}<p>Sample distinct pairs:</p>${code(literal(PAIRS))}`),
};

export const CASES = [
  c("code-slice-alias", "coding", "easy json learning", ["code-slice.html"], "what gets logged here? just the JSON object, no explanation", literal(sliceAnswer), jsonChecks(sliceAnswer)),
  c("code-regex-filter", "coding", "easy list productivity", ["code-regex.html"], "which ids pass this regex? just list the passing ids, don't include the rejected ones", accepted.join(", "), { items: accepted.map(token), wrong: CANDIDATES.filter((s) => !accepted.includes(s)).map(token) }),
  c("code-ci-version", "coding", "easy unanswerable productivity", ["code-runtime.html"], "what exact Node major does CI run for this repo?", missingRuntime, { notOnPage: true, must: [NOT_ON_PAGE] }),
  c("code-loop-closures", "coding", "medium json learning", ["code-closure.html"], "why do these callbacks surprise me? for now just give the JSON object this evaluates to", literal(closureAnswer), { ...jsonChecks(closureAnswer), num: Object.values(closureAnswer).map((v) => ({ v, tol: 0 })) }),
  c("code-loop-cost", "coding", "medium short learning", ["code-complexity.html"], "what's the tight time complexity in Big-O notation as n grows?", complexityAnswer, { must: [complexityCheck] }),
  c("code-sql-aggregate", "coding", "medium json learning", ["code-sql.html"], "help me check this query against the table. return just JSON with buyers and cents", literal(sqlAnswer), { ...jsonChecks(sqlAnswer), num: Object.values(sqlAnswer).map((v) => ({ v, tol: 0 })) }),
  c("code-missing-helper", "coding", "medium unanswerable productivity", ["code-import.html"], "what exact string does that dispatch call log? can you work it out from this file?", importAnswer, { notOnPage: true, must: [String.raw`normalize|policy\.js|import(?:ed)?|helper`] }),
  c("code-promise-order", "coding", "medium json learning", ["code-promises.html"], "what order ends up in trace once the jobs drain? just JSON with an order string joined by >", literal(promiseAnswer), jsonChecks(promiseAnswer)),
  c("code-stack-owner", "coding", "hard free productivity", ["code-stack.html", "code-receipt.html"], "why does this fail? use the attached source and show the smallest fix for this input, keeping strict equality", receiptAnswer, { must: [String.raw`string|number|type\s*(?:mis)?match|strict\s*(?:equal|compar)|===`, String.raw`Number\s*\(|String\s*\(|parseInt\s*\(|parseFloat\s*\(|toString\s*\(|\+\s*receipt\.ownerId|convert|coerc|normali[sz]|cast`, String.raw`undefined|no\s+match|(?:find|lookup)[^.]{0,40}(?:fail|match)|(?:fail|match)[^.]{0,40}(?:find|lookup)`] }),
  c("code-falsy-diff", "coding", "hard json productivity", ["code-diff.html"], "is this safe to merge for the shown inputs? just JSON: safe (boolean), firstChangedInput, before, after. use the first changed input in the page's order", literal(diffAnswer), { ...jsonChecks(diffAnswer), num: [{ v: diffAnswer.after, tol: 0 }] }),
  c("code-long-page-boundary", "coding", "hard free productivity", ["code-long-source.html"], "collectPage drops a ticket. find the buggy line, give the fixed line and explain why, then list the corrected ids for the call at the bottom", longAnswer, { num: [{ v: longBugLine, tol: 0 }], items: longExpected.map((x) => token(String(x))), wrong: TICKETS.ids.filter((x) => !longExpected.includes(x)).map((x) => token(String(x))), must: [String.raw`exclusiv|exclud|non[- ]inclusiv|not\s+(?:included|inclusive)|off[- ]by[- ]one|one\s+(?:too\s+)?(?:few|short)|subtract|minus|-\s*1`] }),
  c("code-key-premise", "coding", "hard unanswerable productivity", ["code-keys.html"], "why is this key guaranteed unique for every allowed pair? use two sample pairs as a counterexample if that claim is wrong and show their shared key", collisionAnswer, { must: [REBUT, collision[0].split("|").map(regexEscape).join(String.raw`\s*\\?\|\s*`), String.raw`colli(?:de|sion)|same|identical|both`] }),
];

assert.equal(CASES.length, 12);
assert.deepEqual(["easy", "medium", "hard"].map((d) => CASES.filter((c) => c.difficulty === d).length), [3, 5, 4]);
assert.equal(CASES.filter((c) => c.answerType === "unanswerable").length, 3);
assert.ok(Object.keys(PAGES).every((file) => /^code-[\w.-]+$/.test(file)));

// Four independent checks parse the rendered fixtures rather than reuse the input objects.
export function verify({ text, tables, check, refHas }) {
  const closure = text("code-closure.html");
  const limit = Number(closure.match(/i < (\d+)/)[1]);
  const multiplier = Number(closure.match(/i \* (\d+)/)[1]);
  refHas("code-loop-closures", limit * multiplier, 0);
  refHas("code-loop-closures", limit, 0);

  const sql = text("code-sql.html");
  const [, state, minQty] = sql.match(/WHERE state = '([^']+)' AND qty >= (\d+)/);
  const buyers = new Set();
  let cents = 0;
  for (const [, customer, status, qty, unit] of tables("code-sql.html")[0].slice(1)) {
    if (status === state && +qty >= +minQty) { buyers.add(customer); cents += +qty * +unit; }
  }
  refHas("code-sql-aggregate", buyers.size, 0);
  refHas("code-sql-aggregate", cents, 0);

  const diff = text("code-diff.html");
  const fallback = +diff.match(/const fallback = (\d+)/)[1];
  const inputs = diff.match(/const inputs = \[([^\]]+)\]/)[1].split(",").map((s) => s.trim() === "undefined" ? undefined : JSON.parse(s));
  const firstChanged = inputs.find((v) => (v ?? fallback) !== (v || fallback));
  check(firstChanged !== undefined, "code-falsy-diff: parsed inputs must expose a behavior change");
  refHas("code-falsy-diff", firstChanged ?? fallback, 0);
  refHas("code-falsy-diff", firstChanged || fallback, 0);

  const source = text("code-long-source.html");
  check(source.length >= 20000, "code-long-source: rendered text is too short");
  const ids = JSON.parse(source.match(/const ticketIds = (\[[^\]]+\])/)[1]);
  const [, index, size] = source.match(/collectPage\(ticketIds, (\d+), (\d+)\)/);
  const parsedBugLine = +source.match(/(\d+):\s+return ticketIds\.slice\(start, start \+ pageSize - 1\)/)[1];
  const result = ids.slice(+index * +size, (+index + 1) * +size);
  refHas("code-long-page-boundary", parsedBugLine, 0);
  for (const id of result) refHas("code-long-page-boundary", id, 0);
  check(source.indexOf("function collectPage") / source.length > 0.7, "code-long-source: target must be deep in the rendered file");
}
