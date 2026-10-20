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

// ---------- open-ended: explanations graded by the jury against an expert-points reference ----------
// Free-form references: the result, the points an expert answer makes, and the traps a weak answer falls into.
const expert = (result, points, pitfalls) => `${result ? `Result: ${result}\n` : ""}An expert answer:\n${points.map((p, i) => `${i + 1}. ${p}`).join("\n")}\nWeak answers: ${pitfalls.join("; ")}.`;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// A "readability" PR swaps for...of for forEach(async ...): forEach drops the callbacks' promises.
const sendAllSource = (loop) => `export async function sendAll(batch, mailer, db) {\n  try {\n${loop}\n    await db.markBatchSent(batch.id);\n  } catch (err) {\n    await db.markBatchFailed(batch.id, err.message);\n    throw err;\n  }\n}`;
const FOR_OF = "    for (const invoice of batch.invoices) {\n      await mailer.send(invoice.email, render(invoice));\n    }";
const FOR_EACH = "    batch.invoices.forEach(async (invoice) => {\n      await mailer.send(invoice.email, render(invoice));\n    });";
const invoiceDiff = `@@ -3,11 +3,11 @@ import { render } from "./render.js";
 export async function sendAll(batch, mailer, db) {
   try {
-    for (const invoice of batch.invoices) {
+    batch.invoices.forEach(async (invoice) => {
       await mailer.send(invoice.email, render(invoice));
-    }
+    });
     await db.markBatchSent(batch.id);
   } catch (err) {
     await db.markBatchFailed(batch.id, err.message);
     throw err;
   }
 }`;
const diffSide = (drop) => invoiceDiff.split("\n").slice(1).filter((line) => line[0] !== drop).map((line) => line.slice(1)).join("\n");
assert.equal(diffSide("+"), sendAllSource(FOR_OF));
assert.equal(diffSide("-"), sendAllSource(FOR_EACH));
async function invoiceTrace(loop) { // runs the shipped function with a mailer that answers on a later tick
  const events = [], sendAll = runInNewContext(`(${sendAllSource(loop).replace("export ", "")})`, { render: (invoice) => `invoice ${invoice.id}` });
  const mailer = { send: async (to) => { events.push(`send ${to}`); await sleep(1); events.push(`sent ${to}`); } };
  const db = { markBatchSent: async () => events.push("markBatchSent"), markBatchFailed: async () => events.push("markBatchFailed") };
  await sendAll({ id: "b-77", invoices: ["inv-101", "inv-102", "inv-103"].map((id) => ({ id, email: `${id}@demo.invalid` })) }, mailer, db);
  await sleep(20);
  return events;
}
const sequentialTrace = await invoiceTrace(FOR_OF), forEachTrace = await invoiceTrace(FOR_EACH);
assert.equal(sequentialTrace.at(-1), "markBatchSent");
assert.ok(forEachTrace.indexOf("markBatchSent") < forEachTrace.findIndex((e) => e.startsWith("sent ")));
const CI_LOG = `CI run #4471 · billing · branch dana/foreach · failed (re-run 2 of 2)
$ npm test
> billing@2.4.0 test
> node --test test/

TAP version 13
# Subtest: sendAll
    ok 1 - sends one email per invoice
    ok 2 - marks the batch sent after all invoices are sent
    not ok 3 - marks the batch failed when an invoice bounces
      ---
      error: 'expected db.markBatchFailed to be called once, called 0 times (db.markBatchSent was called 1 time)'
      ...
not ok 1 - sendAll
# Error: Mailbox unavailable: bounce@demo.invalid
#     at FakeMailer.send (test/fakes.js:14:13)
# The error above is an unhandled promise rejection that surfaced after its test had finished.
# tests 3
# pass 2
# fail 1`;

// Lower-bound binary search with lo = mid: floor division never moves lo once hi − lo = 1.
const SEARCH = { xs: [1, 3, 5, 7], target: 6 };
const lowerBound = (xs, target, step) => { let lo = 0, hi = xs.length; for (let guard = 0; lo < hi; guard++) { if (guard > 100) return null; const mid = Math.floor((lo + hi) / 2); if (xs[mid] < target) lo = step(mid); else hi = mid; } return lo; };
const buggySearch = (xs, t) => lowerBound(xs, t, (mid) => mid), fixedSearch = (xs, t) => lowerBound(xs, t, (mid) => mid + 1);
const SEARCH_TESTS = [[[2, 4, 6], 1], [[], 5], [[3, 3, 9], 3]];
for (const [xs, t] of SEARCH_TESTS) assert.equal(buggySearch(xs, t), 0); // the shipped tests only ever expect index 0
for (let t = 0; t <= 8; t++) assert.equal(buggySearch(SEARCH.xs, t) === null, t > SEARCH.xs[0]); // hangs whenever the answer is past index 0
for (let t = 0; t <= 8; t++) assert.equal(fixedSearch(SEARCH.xs, t), SEARCH.xs.filter((x) => x < t).length);
const searchStates = [];
for (let lo = 0, hi = SEARCH.xs.length; searchStates.length < 4;) { searchStates.push([lo, hi]); const mid = Math.floor((lo + hi) / 2); if (SEARCH.xs[mid] < SEARCH.target) lo = mid; else hi = mid; }
assert.deepEqual(searchStates[2], searchStates[3]);
const [stuckLo, stuckHi] = searchStates[2], stuckMid = Math.floor((stuckLo + stuckHi) / 2);
const searchSource = `def first_at_least(xs, target):
    """Index of the first element of sorted xs that is >= target (len(xs) if there is none)."""
    lo, hi = 0, len(xs)
    while lo < hi:
        mid = (lo + hi) // 2
        if xs[mid] < target:
            lo = mid
        else:
            hi = mid
    return lo`;
const searchTests = `from search import first_at_least

${SEARCH_TESTS.map(([xs, t], i) => `def ${["test_target_below_everything", "test_empty_list", "test_target_equals_first"][i]}():\n    assert first_at_least(${literal(xs)}, ${t}) == 0`).join("\n\n")}`;

// Top-k design note: both options break ties by first appearance (Counter order, stable sort), not alphabetically.
const QUERY_SAMPLE = "zebra apple mango zebra apple kiwi mango zebra apple mango kiwi mango".split(" ");
const queryCounts = new Map();
for (const q of QUERY_SAMPLE) queryCounts.set(q, (queryCounts.get(q) ?? 0) + 1); // insertion order, like collections.Counter
const asWritten = [...queryCounts].sort((a, b) => b[1] - a[1]).slice(0, 2); // = sorted(..., reverse=True)[:2] = heapq.nlargest(2, ...)
const bySpec = [...queryCounts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 2);
assert.notDeepEqual(asWritten, bySpec);
// Peaks: A's sorted() materializes every (term, count) pair, about 144 MB at 2.1 million terms (measured with tracemalloc).
const TOPK_RUN = { lines: 49.6, distinct: 2.1, countSeconds: 41, selectA: 2.6, selectB: 0.4, peakA: 456, peakB: 312, limit: 512 };
const optionA = `from collections import Counter

def top_terms(lines, k=10):
    counts = Counter(line.strip() for line in lines)
    return sorted(counts.items(), key=lambda kv: kv[1], reverse=True)[:k]`;
const optionB = `import heapq
from collections import Counter

def top_terms(lines, k=10):
    counts = Counter(line.strip() for line in lines)
    return heapq.nlargest(k, counts.items(), key=lambda kv: kv[1])`;

// Exam recursion: sorting each slice gives T(n) = 2T(n/2) + Θ(n log n); the loop telescopes to max − min.
const spreadSlow = (a, lo = 0, hi = a.length) => {
  if (hi - lo <= 1) return 0;
  const mid = Math.floor((lo + hi) / 2), b = a.slice(lo, hi).sort((x, y) => x - y);
  let total = spreadSlow(a, lo, mid) + spreadSlow(a, mid, hi);
  for (let i = 0; i < b.length - 1; i++) total += b[i + 1] - b[i];
  return total;
};
const spreadFast = (a, lo = 0, hi = a.length) => { // [total, min, max] in Θ(n)
  if (hi - lo <= 1) return [0, a[lo], a[lo]];
  const mid = Math.floor((lo + hi) / 2), [t1, mn1, mx1] = spreadFast(a, lo, mid), [t2, mn2, mx2] = spreadFast(a, mid, hi);
  const mn = Math.min(mn1, mn2), mx = Math.max(mx1, mx2);
  return [t1 + t2 + mx - mn, mn, mx];
};
for (let t = 1; t < 40; t++) { const a = Array.from({ length: t }, (_, i) => (i * 37 + t * 11) % 23); assert.equal(spreadFast(a)[0], spreadSlow(a)); }
const SPREAD_EXAMPLE = [5, 1, 4, 2], spreadExample = spreadSlow(SPREAD_EXAMPLE);
const sortCost = (n) => (n <= 1 ? 0 : 2 * sortCost(n / 2) + n * Math.log2(n)); // T(n) with T(1) = 0
for (let m = 1; m <= 20; m++) assert.ok(Math.abs(sortCost(2 ** m) - 2 ** m * m * (m + 1) / 2) < 1e-6); // = n·log n·(log n + 1)/2
const spreadSource = `def spread(a, lo, hi):
    if hi - lo <= 1:
        return 0
    mid = (lo + hi) // 2
    total = spread(a, lo, mid) + spread(a, mid, hi)
    b = sorted(a[lo:hi])
    for i in range(len(b) - 1):
        total += b[i + 1] - b[i]
    return total`;

// False premise: a lock created inside the function is a new lock on every call, so nothing is excluded.
const ACCOUNT = { balance: 100, amount: 80 };
{ let balance = ACCOUNT.balance; const passed = [balance >= ACCOUNT.amount, balance >= ACCOUNT.amount]; balance -= ACCOUNT.amount; balance -= ACCOUNT.amount; assert.ok(passed.every(Boolean) && balance < 0); } // both checks run before either update
const transferDiff = ` import threading

 def transfer(src, dst, amount):
-    if src.balance >= amount:
-        src.balance -= amount
-        dst.balance += amount
-        return True
-    return False
+    lock = threading.Lock()
+    with lock:
+        if src.balance >= amount:
+            src.balance -= amount
+            dst.balance += amount
+            return True
+        return False`;

// Amortized analysis notes: element copies for n appends, doubling from capacity 1 versus growing by 4 from 4.
const copiesFor = (n, grow, start) => { let cap = start, total = 0; for (let size = 0; size < n; size++) if (size === cap) { total += size; cap = grow(cap); } return total; };
const GROWTH = [16, 64, 256, 1024, 4096].map((n) => ({ n, doubling: copiesFor(n, (c) => 2 * c, 1), plusFour: copiesFor(n, (c) => c + 4, 4) }));
for (const { n, doubling, plusFour } of GROWTH) { const m = Math.floor((n - 1) / 4); assert.equal(doubling, n - 1); assert.equal(plusFour, 4 * m * (m + 1) / 2); }
const growthAt = (n) => GROWTH.find((g) => g.n === n);
const fmtInt = (x) => x.toLocaleString("en-US");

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
  "code-pr-invoices.html": page("PR #318: refactor(invoices): use forEach in sendAll", `<h1>refactor(invoices): use forEach in sendAll #318</h1>
<p><b>dana-w</b> wants to merge 1 commit into <code>main</code> from <code>dana/foreach</code>. Checks: 1 failing.</p>
<h2>Description</h2><p>Small readability cleanup, no behaviour change. CI is flaky on the mailer test again; I re-ran it twice.</p>
<h2>Files changed: src/invoices.js</h2>${code(invoiceDiff)}
<h2>src/invoices.js after this change</h2>${code(`import { render } from "./render.js";\n\n${sendAllSource(FOR_EACH)}`)}`),
  "code-ci-invoices.html": page("CI run #4471: billing", `<h1>CI run #4471 (failed)</h1><p>Job: test · Node 22 · triggered by PR #318.</p>${code(CI_LOG)}`),
  "code-lower-bound.html": page("Issue #88: first_at_least never returns", `<h1>first_at_least never returns #88</h1>
<p><b>Opened by j-okoro.</b> Calling <code>first_at_least(${literal(SEARCH.xs).replace(/,/g, ", ")}, ${SEARCH.target})</code> spins at 100% CPU and never returns. Every test in test_search.py passes, so I'm not sure what is going on.</p>
<h2>search.py</h2>${code(searchSource)}<h2>test_search.py</h2>${code(searchTests)}`),
  "code-topk-design.html": page("Design note: hourly top search terms", `<h1>Design note: hourly top search terms (SRCH-2291)</h1>
<h2>Requirements</h2><ul><li>Input: one hour of query logs, one search term per line: about 50 million lines and 2 million distinct terms per hour.</li><li>Output: the 10 most frequent terms with their counts, most frequent first. Ties are broken alphabetically (A before Z) so that reports are reproducible.</li><li>Each worker has a ${TOPK_RUN.limit} MB memory limit.</li></ul>
<h2>Sample</h2><p>For this ${QUERY_SAMPLE.length}-line sample the expected top 2 is <code>${bySpec.map(([t, n]) => `${t} ${n}`).join(", ")}</code>.</p>${code(QUERY_SAMPLE.join("\n"))}
<h2>Option A (Dana): sort everything</h2>${code(optionA)}
<h2>Option B (Lee): heap of size k</h2>${code(optionB)}
<h2>Measurements</h2><p>Last Tuesday's 14:00 log: ${TOPK_RUN.lines} million lines, ${TOPK_RUN.distinct} million distinct terms.</p>
<table><tr><th>Option</th><th>Counting (s)</th><th>Selecting the top 10 (s)</th><th>Worker peak memory (MB)</th></tr><tr><td>A</td><td>${TOPK_RUN.countSeconds}</td><td>${TOPK_RUN.selectA}</td><td>${TOPK_RUN.peakA}</td></tr><tr><td>B</td><td>${TOPK_RUN.countSeconds}</td><td>${TOPK_RUN.selectB}</td><td>${TOPK_RUN.peakB}</td></tr></table>
<p>We need to pick one by Friday.</p>`),
  "code-recursion-exam.html": page("CS 2040 midterm practice: question 3", `<h1>CS 2040 Algorithms: midterm practice</h1>
<h2>Question 3 (10 marks)</h2><p>Consider this Python function, called as <code>spread(a, 0, len(a))</code> on a list a of n numbers.</p>${code(spreadSource)}
<p>(a) Write a recurrence for the running time T(n). [2]</p><p>(b) Solve the recurrence and give a tight Θ bound, with justification. [4]</p><p>(c) The sorting step dominates the cost. Rewrite the function so that it has a better time bound, and state that bound. [4]</p>`),
  "code-pr-transfer.html": page("PR #219: fix race in transfer()", `<h1>Fix race in transfer() by adding a lock #219</h1>
<p><b>m-patel</b> wants to merge 1 commit into <code>main</code>. Closes #212.</p>
<h2>Issue #212</h2><p>Under load (8 worker threads), account balances occasionally go negative, even though transfer() checks src.balance >= amount first.</p>
<h2>Files changed: bank/transfer.py</h2>${code(transferDiff)}
<h2>Description</h2><p>Wraps the check and the update in a lock so that two transfers can no longer interleave.</p>`),
  "code-dynamic-array-notes.html": page("Lecture 11: dynamic arrays and amortized analysis", `<h1>Lecture 11: dynamic arrays and amortized analysis</h1>
<p>A dynamic array keeps its elements in one fixed-size block. When an append finds the block full, it allocates a bigger block, copies every element across, then writes the new one. Writing an element costs 1 and copying an element costs 1.</p>
<h2>Two growth policies</h2><ul><li>Doubling: start with capacity 1 and double the capacity whenever the block is full.</li><li>Constant growth: start with capacity 4 and add 4 slots whenever the block is full.</li></ul>
<h2>Total copies for n appends</h2>
<table><tr><th>n</th><th>Copies, doubling</th><th>Copies per append</th><th>Copies, +4</th><th>Copies per append</th></tr>${GROWTH.map((g) => `<tr><td>${fmtInt(g.n)}</td><td>${fmtInt(g.doubling)}</td><td>${(g.doubling / g.n).toFixed(2)}</td><td>${fmtInt(g.plusFour)}</td><td>${(g.plusFour / g.n).toFixed(1)}</td></tr>`).join("")}</table>
<h2>Claim</h2><p>With doubling, append costs O(1) amortized. With constant growth it costs Θ(n) amortized, even though most individual appends are still cheap.</p>
<p>Aggregate method: add up the cost of the whole sequence of n operations, then divide by n.</p>`),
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
  // open-ended: explanations; the reference lists what an expert answer makes, the checks only the core ideas
  c("code-review-foreach", "coding", "hard free productivity", ["code-pr-invoices.html", "code-ci-invoices.html"], "can you review this PR? the author says its just a readability cleanup and CI is flaky (log is in the other tab). ok to merge?",
    expert("Not safe to merge: the change alters behaviour, and the CI failure is a real bug, not flakiness.", [
      "Array.prototype.forEach ignores the promises its callback returns, so the await inside the arrow function does not make sendAll wait; forEach returns undefined straight away.",
      `So db.markBatchSent runs right after the sends start: with three invoices the order becomes ${forEachTrace.map((e) => e.split(" ")[0]).join(" → ")}, instead of each send finishing before the batch is marked.`,
      "A bounced invoice now rejects a promise nobody awaits: the try/catch never sees it, markBatchFailed is never called, the batch is recorded as sent, and the rejection is unhandled (Node 15+ terminates the process on an unhandled rejection by default). That is exactly the CI failure: markBatchFailed called 0 times, markBatchSent once, then the late 'Mailbox unavailable' error, so re-running cannot fix it.",
      "It also turns one-at-a-time sending into all-at-once concurrency (a burst of SMTP connections, possible rate limiting).",
      "Fix: keep for (const invoice of batch.invoices) await … for sequential sending, or await Promise.all(batch.invoices.map(...)) for parallel sending (the first rejection reaches the catch), or Promise.allSettled with explicit handling of partial failures, ideally with a concurrency limit. await batch.invoices.forEach(...) does not help.",
      "Testing: keep the bounce test, and add a fake mailer that answers on a later tick plus an assertion that markBatchSent comes after every send.",
    ], ["approving it as a pure style change", "blaming CI flakiness or suggesting another re-run", "suggesting await batch.invoices.forEach(...)", "claiming forEach runs the callbacks one after another and waits"]),
    { must: [String.raw`forEach[^.]{0,160}(?:doesn'?t|does not|won'?t|will not|never|ignores?|isn'?t|is not|not)[^.]{0,80}(?:await|wait|promise)|(?:not|n'?t|never) (?:be )?awaited|fire[- ]and[- ]forget|returns? (?:undefined|immediately|right away)|(?:doesn'?t|does not|won'?t) wait`, String.raw`markBatchSent|marked (?:as )?sent|mark(?:s|ed)? the batch (?:as )?sent`, String.raw`for\s*\(\s*const\s+\w+\s+of|for[- ]of|for\s*\.\.\.\s*of|Promise\.all(?:Settled)?`], mustNot: [String.raw`^\W*(?:lgtm|looks good|yes,? (?:it'?s )?(?:safe|fine|ok))`] }, { refFree: true }),
  c("code-search-hang", "coding", "hard free productivity", ["code-lower-bound.html"], "why does this hang?? the tests all pass. i want to actually understand it (the invariant thing from class), not just get a fix",
    expert(`Change lo = mid to lo = mid + 1; first_at_least(${literal(SEARCH.xs).replace(/,/g, ", ")}, ${SEARCH.target}) then returns ${fixedSearch(SEARCH.xs, SEARCH.target)}.`, [
      `Trace: (lo, hi) goes ${searchStates.slice(0, 3).map(([lo, hi]) => `(${lo}, ${hi})`).join(" → ")}; then mid = (${stuckLo} + ${stuckHi}) // 2 = ${stuckMid} and xs[${stuckMid}] = ${SEARCH.xs[stuckMid]} < ${SEARCH.target} sets lo = ${stuckMid} again, forever.`,
      "Root cause: floor division makes mid == lo whenever hi − lo == 1, so lo = mid makes no progress; every iteration has to shrink [lo, hi) for the loop to end.",
      "Invariant: everything before lo is < target and everything from hi on is ≥ target. When xs[mid] < target, mid itself is known to be too small, so lo = mid + 1 keeps the invariant and strictly shrinks the range; hi = mid is fine because mid < hi.",
      `Termination and result: hi − lo now drops every iteration and the loop stops at lo == hi, which is the answer: ${fixedSearch(SEARCH.xs, SEARCH.target)} here, len(xs) when the target exceeds every element, 0 for an empty list.`,
      "Why the tests pass: the buggy version only terminates when the answer is index 0 (target ≤ xs[0]) or the list is empty, and that is all three tests check. Add cases with the answer in the middle, at len(xs), and with duplicates.",
    ], ["switching to mid = (lo + hi + 1) // 2 without changing the updates (then hi = mid stalls or indexes past the end)", "blaming integer overflow, which Python does not have", "saying it only hangs when the target is missing", "\"fixing\" it with while lo < hi - 1 and returning the wrong index"]),
    { must: [String.raw`mid\s*\+\s*1`, String.raw`mid\s*(?:==|=|is|equals|stays|becomes)\s*lo|lo\s*(?:==|=|is|equals|stays)\s*mid|no progress|(?:doesn'?t|does not|never|won'?t) (?:change|move|shrink|make progress|get smaller)|stuck|same (?:values?|state|range|window|interval)`, String.raw`invariant|everything (?:before|left of|below|to the left of) lo|all (?:elements|items|values|indices) (?:before|left of|below|to the left of)`] }, { refFree: true }),
  c("code-topk-compare", "coding", "hard free productivity", ["code-topk-design.html"], "compare option A and B in this design doc and tell me which one to go with. anything wrong with either?",
    expert(`Go with B's heap selection, but fix the tie-break: heapq.nsmallest(k, counts.items(), key=lambda kv: (-kv[1], kv[0])). As written, both options return ${asWritten.map(([t, n]) => `${t} ${n}`).join(", ")} as the sample's top 2 instead of the required ${bySpec.map(([t, n]) => `${t} ${n}`).join(", ")}.`, [
      `Complexity: both count in O(N) time over N lines and O(U) memory over U distinct terms. A then sorts all U pairs (O(U log U) time plus a U-element list); B keeps a k-element heap (O(U log k) time, O(k) extra). With U ≈ ${TOPK_RUN.distinct} million and k = 10 that matches the measured ${TOPK_RUN.selectA} s against ${TOPK_RUN.selectB} s.`,
      `Memory: B's ${TOPK_RUN.peakB} MB peak is essentially the Counter; A's sorted() also materializes every (term, count) pair, about ${TOPK_RUN.peakA - TOPK_RUN.peakB} MB more (${TOPK_RUN.peakA} of the ${TOPK_RUN.limit} MB limit), so A hits the limit first as distinct terms grow. Both still hold every count.`,
      "Correctness bug in both: ties fall back to first-seen order (Counter keeps insertion order, sorted is stable, and heapq.nlargest is documented to equal sorted(..., reverse=True)[:k]), not to alphabetical order.",
      "Fix with a composite key: sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:k], or heapq.nsmallest with the same key. nlargest cannot flip the string order, and key=lambda kv: (kv[1], kv[0]) breaks ties reverse-alphabetically.",
      "If memory becomes the constraint: count per shard and merge (still exact), or a streaming approximation (Space-Saving or Misra–Gries, or a Count-Min sketch with a heap) if approximate counts are acceptable; exact top-k needs every count.",
      "Recommendation: B with nsmallest and the composite key, plus a unit test built from the sample.",
    ], ["picking A because sorting is simpler, without weighing time and memory", "claiming B removes the memory risk (the Counter still holds every term)", "missing the tie-break bug", "\"fixing\" ties with nlargest and key (count, term), which ranks zebra above apple"]),
    { must: [String.raw`\bties?\b|tie[- ]break|alphabetic|lexicograph`, String.raw`\bapple\b`, String.raw`nsmallest|\(\s*-\s*kv\[1\]\s*,\s*kv\[0\]\s*\)|-\s*(?:count|c|n|cnt|kv\[1\]|x\[1\]|item\[1\])\s*,\s*(?:term|t|word|w|kv\[0\]|x\[0\]|item\[0\])|negat\w*[^.]{0,40}count`, String.raw`log\s*\(?\s*k\b|k\s*log|log\s*10\b|O\(\s*k\s*\)`] }, { refFree: true }),
  c("code-recursion-exam", "coding", "hard free learning", ["code-recursion-exam.html"], "walk me through q3 for my algorithms midterm. i put Θ(n log n) for (b), why is that wrong? and whats the best you can do for (c)?",
    expert("(a) T(n) = 2T(n/2) + Θ(n log n); (b) Θ(n log² n); (c) Θ(n log n) by merging sorted halves, or Θ(n) by noticing that the loop telescopes to max − min.", [
      "(a) Two half-size calls plus sorting a slice of length n (Θ(n log n)), plus the Θ(n) slice copy and loop: T(n) = 2T(n/2) + Θ(n log n), T(1) = Θ(1).",
      "(b) Recursion tree: level i has 2^i calls of size n/2^i, costing about n·log(n/2^i) = n(log n − i) in total; summing over the log n levels gives Θ(n log² n) (exactly n·log n·(log n + 1)/2 for T(n) = 2T(n/2) + n log n with T(1) = 0). Master theorem: f(n) = Θ(n^(log₂ 2) · log n) is the extended case 2, giving Θ(n log² n). Θ(n log n) would need f(n) = Θ(n), which is why it is wrong.",
      "(c) Merge-sort fix: return each call's sorted slice and merge the two halves in Θ(n), so T(n) = 2T(n/2) + Θ(n) = Θ(n log n).",
      `(c) Best: the loop adds the gaps between consecutive sorted values, which telescopes to max − min of a[lo:hi]. Return (total, min, max) from each call and combine in Θ(1): T(n) = 2T(n/2) + Θ(1) = Θ(n), which is optimal because every element must be read. On ${literal(SPREAD_EXAMPLE).replace(/,/g, ", ")} both versions return ${spreadExample}.`,
      "Exam technique: write the non-recursive work explicitly, then check which master-theorem case applies, including the log factor.",
    ], ["answering Θ(n log n) for (b) by treating the sort as linear", "saying the master theorem does not apply and stopping there", "claiming Θ(n²)", "in (c) only saying \"use a faster sort\" (comparison sorting is already optimal)"]),
    { must: [String.raw`n\s*\\?log\s*\^?\s*\{?2\}?\s*\(?n|n\s*\(\s*\\?log\s*n\s*\)\s*\^\s*\{?2|log\s*²\s*n|log²|log\^\{?2\}?|n\s*\\?log\s*n\s*\\?(?:cdot|times|·|\*)?\s*\\?log\s*n|log\s*squared`, String.raw`2\s*T\s*\(\s*n\s*/\s*2\s*\)`, String.raw`telescop|max\s*[-−]\s*min|max(?:imum)? minus (?:the )?min|largest minus (?:the )?smallest|merg`] }, { refFree: true }),
  c("code-lock-premise", "coding", "hard free productivity", ["code-pr-transfer.html"], "can you explain why adding this lock makes transfer thread-safe? trying to understand how locks fix races",
    expert("It does not: the lock is created inside the function, so every call locks its own private lock, no two calls ever exclude each other, and the race in #212 is unchanged.", [
      "Corrects the premise directly: a lock only gives mutual exclusion between threads that acquire the same lock object, and lock = threading.Lock() makes a new one on every call.",
      `Shows the interleaving behind #212: balance ${ACCOUNT.balance}, two threads each transfer ${ACCOUNT.amount}; both pass the >= ${ACCOUNT.amount} check before either subtracts, both subtract, and the balance ends at ${ACCOUNT.balance - 2 * ACCOUNT.amount}. The check and the update must happen as one atomic step.`,
      "Notes that -= and += on attributes are read-modify-write steps that can lose updates even with the GIL; the GIL does not make this code safe.",
      "Fix: one shared lock (a module-level lock used by every transfer; simple, but it serializes all transfers), or one lock per account, taking both accounts' locks in a consistent global order (for example by account id) so that A→B and B→A at the same time cannot deadlock; handle src is dst, since threading.Lock is not re-entrant.",
      "Verification: a stress test with many threads that checks no balance ever goes negative and the total is conserved, or force the bad interleaving with a barrier between the check and the update.",
    ], ["explaining the PR as if it works", "saying the GIL already makes Python code thread-safe", "per-account locks without a lock order (deadlock)", "moving the lock elsewhere without saying which calls share it"]),
    { must: [String.raw`^\W*no\b|${REBUT}|not (?:thread[- ]safe|safe)|isn'?t (?:thread[- ]safe|safe)|won'?t (?:help|work|fix)|doesn'?t (?:help|work|fix|protect)`, String.raw`(?:new|fresh|separate|different|own|local|private)\s+lock|lock (?:is )?(?:created|made|constructed|instantiated) (?:inside|in|on|per|each|every|for each)|each (?:call|thread|invocation) (?:gets|creates|has|makes|uses)|per[- ]call|every call`, String.raw`shared|module[- ]level|global|single lock|same lock|one lock|per[- ]account|class[- ]level`] }, { refFree: true }),
  c("code-amortized-notes", "coding", "medium free learning", ["code-dynamic-array-notes.html"], "explain these notes for my exam. why is doubling O(1) amortized but growing by 4 isnt? i dont really get what amortized even means",
    expert(`With doubling, n appends cause fewer than n copies in total (${fmtInt(growthAt(1024).doubling)} for n = 1,024), so the cost per append is constant over the sequence; growing by 4 makes the copies add up to about n²/8 (${fmtInt(growthAt(1024).plusFour)} for n = 1,024), so the cost per append grows linearly with n.`, [
      "Amortized cost = the total cost of a worst-case sequence of n operations divided by n. It is a guarantee about every sequence, not an average over random inputs, and a single append can still cost Θ(n).",
      "Doubling: resizes happen at sizes 1, 2, 4, …, so the copies form a geometric series 1 + 2 + 4 + … < 2n (exactly n − 1 when n is a power of 2); with the n writes the whole sequence costs under 3n, i.e. O(1) per append.",
      "Growing by 4: resizes happen at 4, 8, 12, …, so the copies form an arithmetic series of about n²/8, Θ(n²) in total and Θ(n) per append; the copies-per-append columns (≈ 1 against ≈ n/8) show it.",
      `Uses the notes' table: for n = ${fmtInt(growthAt(4096).n)} there are ${fmtInt(growthAt(4096).doubling)} copies with doubling against ${fmtInt(growthAt(4096).plusFour)} with +4.`,
      "Any constant growth factor above 1 (1.5 is common) keeps O(1) amortized, trading wasted memory for fewer copies. Accounting view: charge 3 per append, 1 for the write and 2 saved to pay for later copies.",
      "Exam tips: show the total-cost sum explicitly, then divide by n; do not confuse amortized with average-case.",
    ], ["saying every single append is O(1) with doubling", "calling amortized an average over random inputs", "claiming +4 growth is still O(1) amortized because 4 is a constant", "errors summing the series"]),
    { must: [String.raw`geometric|1\s*\+\s*2\s*\+\s*4|doubl\w*[^.]{0,100}(?:2n|twice|less than|fewer than|at most|bounded)`, String.raw`n\s*\^\s*2|n²|quadratic|arithmetic (?:series|progression|sum)|(?:Θ|O|theta|big.?o)\s*\(\s*n\s*\)\s*(?:per|amortized|each|for each)`, String.raw`amorti[sz]\w*[^.]{0,160}(?:total|sequence|sum|spread|divid|per operation|over (?:all|n|many|a))|(?:total|sequence|sum|spread)[^.]{0,160}amorti[sz]`] }, { refFree: true }),
];

assert.equal(CASES.length, 18);
assert.deepEqual(["easy", "medium", "hard"].map((d) => CASES.filter((c) => c.difficulty === d).length), [3, 6, 9]);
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

  // open-ended pages: the facts each expert reference relies on, parsed back from the pages
  const ref = (id) => CASES.find((x) => x.id === id).reference;
  check(text("code-pr-invoices.html").includes("batch.invoices.forEach(async (invoice) =>") && text("code-ci-invoices.html").includes("called 0 times"), "code-review-foreach: forEach diff and the bounce failure on the pages");
  const issue = text("code-lower-bound.html").match(/first_at_least\((\[[\d, ]*\]), (\d+)\) spins/);
  check(!!issue && text("code-lower-bound.html").includes("lo = mid else"), "code-search-hang: failing call and lo = mid on the page");
  if (issue) { const [xs, t] = [JSON.parse(issue[1]), +issue[2]]; check(ref("code-search-hang").includes(`then returns ${xs.filter((x) => x < t).length}.`), "code-search-hang: fixed result"); }
  const sample = PAGES["code-topk-design.html"].match(/<pre><code>([a-z\n]+)<\/code><\/pre>/)[1].split("\n"), tally = {};
  for (const q of sample) tally[q] = (tally[q] ?? 0) + 1;
  const top2 = Object.entries(tally).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 2).map(([q, n]) => `${q} ${n}`).join(", ");
  check(text("code-topk-design.html").includes(`expected top 2 is ${top2}`) && ref("code-topk-compare").includes(`required ${top2}`), "code-topk-compare: alphabetical top 2");
  const [, peakA, peakB] = tables("code-topk-design.html")[0].map((row) => +row[3]);
  refHas("code-topk-compare", peakA - peakB, 0);
  check(text("code-pr-transfer.html").includes("+ lock = threading.Lock() + with lock:"), "code-lock-premise: lock created inside transfer()");
  for (const [n, doubling, , plusFour] of tables("code-dynamic-array-notes.html")[0].slice(1).map((row) => row.map((v) => +v.replace(/,/g, "")))) {
    const m = Math.floor((n - 1) / 4);
    check(doubling === n - 1 && plusFour === 2 * m * (m + 1), `code-amortized-notes: copies for n = ${n}`);
  }
  refHas("code-amortized-notes", copiesFor(1024, (c) => c + 4, 4), 0);
}
