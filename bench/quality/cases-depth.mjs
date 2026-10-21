// Cases where answers differ in quality, not only in correctness (see cases.mjs for the case shape). Pages are original text.
// Explain a mechanism, hint-only requests, pages with mixed evidence, multi-step proofs. Most references describe what a
// 5-point answer contains (refFree); the checks catch only the clear failures (no key idea, the full solution instead of a hint).
import assert from "node:assert/strict";
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const page = (title, body) => `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><body style="font:16px/1.5 system-ui;max-width:760px;margin:24px auto">${body}</body>`;
const code = (source) => `<pre><code>${esc(source)}</code></pre>`;
const c = (id, category, meta, tabs, prompt, reference, checks = {}, extra = {}) => {
  const [difficulty, answerType, domain] = meta.split(" ");
  return { id, category, difficulty, answerType, domain, tabs, prompt, reference, checks, ...extra };
};
const sum = (a) => a.reduce((x, y) => x + y, 0);
const gcdSteps = (a, b) => { const steps = []; while (b) { steps.push([a, Math.floor(a / b), b, a % b]); [a, b] = [b, a % b]; } return { steps, g: a }; };

export const PAGES = {};
export const CASES = [];

// ---------- explain a mechanism ----------
const FLOAT_SUM = String(0.1 + 0.2);
assert.equal(FLOAT_SUM, "0.30000000000000004"); assert.equal((0.1 + 0.2).toFixed(2), "0.30"); assert.equal(10 + 20, 30);
PAGES["deep-float.html"] = page("CI: checkout tests failing", `<h1>CI run #4182: checkout tests failing</h1>
<h2>src/cart.js</h2>${code(`export function cartTotal(items) {
  return items.reduce((sum, item) => sum + item.price * item.qty, 0);
}`)}
<h2>test/cart.test.js</h2>${code(`test("cart total", () => {
  expect(cartTotal([{ price: 0.1, qty: 1 }, { price: 0.2, qty: 1 }])).toBe(0.3);
});`)}
<h2>Output</h2>${code(`FAIL test/cart.test.js
  cart total
    expect(received).toBe(expected)
    Expected: 0.3
    Received: ${FLOAT_SUM}`)}
<h2>Review comments</h2><p><b>Dana:</b> Just wrap the total in <code>toFixed(2)</code> and the test will pass.</p>`);
CASES.push(c("deep-float-cents", "coding", "medium free productivity", ["deep-float.html"], "why does this fail?? 0.1 + 0.2 is 0.3. is danas toFixed fix right?",
  `0.1 and 0.2 have no exact binary (IEEE 754 double) representation, so their sum rounds to ${FLOAT_SUM} and toBe(0.3) fails. toFixed(2) returns the string "0.30", so toBe(0.3) would still fail, and it only hides the error for display. For money, keep integer cents (10 + 20 = 30) and format at the end; in the test, toBeCloseTo(0.3) compares with a tolerance.`,
  { must: [String.raw`binary|base[- ]?2|exact(ly)? represent|can'?t be (stored|represented) exactly|cannot be (stored|represented) exactly|IEEE|double`, String.raw`cents|integer|toBeCloseTo|tolerance|epsilon|decimal (library|type)`] }, { refFree: true }));

const SD_DATA = [3, 6, 8, 9, 14], SD_MEAN = sum(SD_DATA) / SD_DATA.length, SD_SS = sum(SD_DATA.map((x) => (x - SD_MEAN) ** 2));
assert.equal(SD_MEAN, 8); assert.equal(SD_SS, 66);
{ // the sample mean minimises the sum of squares: any other centre gives more
  for (const m of [7, 7.5, 8.5, 9]) assert.ok(sum(SD_DATA.map((x) => (x - m) ** 2)) > SD_SS);
}
PAGES["deep-spread.html"] = page("Week 3: measures of spread", `<h1>Week 3: measures of spread</h1>
<p>A sample of ${SD_DATA.length} plant heights (cm): ${SD_DATA.join(", ")}. The sample mean is ${SD_MEAN} cm.</p>
<table border="1" cellpadding="6"><tr><th>x</th><th>x − mean</th><th>(x − mean)²</th></tr>${SD_DATA.map((x) => `<tr><td>${x}</td><td>${x - SD_MEAN}</td><td>${(x - SD_MEAN) ** 2}</td></tr>`).join("")}</table>
<p>Sum of squares = ${SD_SS}. Sample variance s² = ${SD_SS} / (${SD_DATA.length} − 1) = ${SD_SS / (SD_DATA.length - 1)}. Sample standard deviation s = √${SD_SS / (SD_DATA.length - 1)} ≈ ${Math.sqrt(SD_SS / (SD_DATA.length - 1)).toFixed(2)} cm.</p>
<p><b>Rule:</b> for a sample, always divide by n − 1.</p>`);
CASES.push(c("deep-sd-why", "math", "medium free learning", ["deep-spread.html"], "why n-1 and not n?? my notes just say always divide by n-1",
  `The deviations are measured from the sample mean (${SD_MEAN}), which is the centre that makes the sum of squared deviations as small as possible, so it is smaller than the sum around the unknown population mean; dividing by n would underestimate the variance on average (a biased estimate). Dividing by n − 1 corrects this (Bessel's correction). Equivalently, the ${SD_DATA.length} deviations must add up to 0, so only ${SD_DATA.length - 1} are free (degrees of freedom). With these data: ${SD_SS}/${SD_DATA.length} = ${SD_SS / SD_DATA.length} vs ${SD_SS}/${SD_DATA.length - 1} = ${SD_SS / (SD_DATA.length - 1)}.`,
  { must: [String.raw`bias|underestimat|too (small|low)|degrees? of freedom|(add|sum)s? (up )?to (0|zero)|Bessel`] }, { refFree: true }));

// Four cups: the host, who knows, lifts one empty cup you didn't pick; a switch goes to one of the two cups left.
const CUPS = 4;
let CUP_WIN = 0;
for (let coin = 0; coin < CUPS; coin++) { // you pick cup 0; every coin position equally likely
  const lift = [1, 2, 3].filter((x) => x !== coin);
  for (const l of lift) {
    const left = [1, 2, 3].filter((x) => x !== l);
    for (const s of left) CUP_WIN += (s === coin ? 1 : 0) / CUPS / lift.length / left.length;
  }
}
const CUP_STAY = 1 / CUPS;
assert.ok(Math.abs(CUP_WIN - 3 / 8) < 1e-12); assert.ok(CUP_WIN > CUP_STAY);
PAGES["deep-cups.html"] = page("Club night: the four-cup game", `<h1>Club night: the four-cup game</h1>
<ol><li>The host hides a coin under one of ${CUPS} cups while you look away.</li><li>You point at one cup.</li>
<li>The host, who knows where the coin is, lifts one of the other cups that is empty. If more than one is empty, the host picks one of them at random.</li>
<li>You may keep your cup, or switch to one of the two other cups that are still down (if you switch, you pick between them at random).</li><li>You win the coin if it is under your final cup.</li></ol>
<p>Entry is 1 token; the coin is worth 3 tokens.</p>`);
CASES.push(c("deep-cups-switch", "reasoning", "hard number learning", ["deep-cups.html"], "if i switch whats my chance of winning? my friend says its 1/3 now since 3 cups are left so it doesnt matter",
  `3/8 (37.5%) if you switch, against 1/4 if you stay. Your first pick is right 1/4 of the time; the other 3/4 of the time the coin is under one of the two cups you can switch to (the host never lifts it), and a random switch finds it half the time: 3/4 × 1/2 = 3/8. The three cups left are not equally likely, because the host's choice depends on where the coin is.`,
  { probability: { v: CUP_WIN, tol: 0.01 } }));

PAGES["deep-git.html"] = page("Terminal: release hotfix", `<h1>Terminal session</h1>${code(`$ git checkout v2.4.0
Note: switching to 'v2.4.0'.
You are in 'detached HEAD' state. You can look around, make experimental
changes and commit them, and you can discard any commits you make in this
state without impacting any branches by switching back to a branch.
HEAD is now at 3f9c2a1 Release 2.4.0

$ git commit -am "hotfix: guard null config"
[detached HEAD 8e41d07] hotfix: guard null config
 1 file changed, 3 insertions(+)

$ git switch main
Warning: you are leaving 1 commit behind, not connected to
any of your branches:

  8e41d07 hotfix: guard null config

Switched to branch 'main'`)}`);
CASES.push(c("deep-git-detached", "coding", "easy free productivity", ["deep-git.html"], "did i just lose my hotfix commit?? what happened",
  "Not lost yet: checking out the tag put HEAD on a commit instead of a branch (detached HEAD), so the hotfix commit 8e41d07 was made on no branch. Switching to main left it unreferenced, but it still exists (git reflog shows it) until garbage collection. Recover it with git branch hotfix 8e41d07 (or git switch -c hotfix 8e41d07), then merge or cherry-pick it onto main. Next time, create a branch before committing on a tag.",
  { must: ["8e41d07", String.raw`git (branch|switch -c|checkout -b) [\w/.-]+|cherry-pick|reflog`] }, { refFree: true }));

// ---------- hint-only requests ----------
const BS_INPUT = [2, 5, 8, 11], BS_TARGET = 11;
const bsearch = (a, t, fixed) => { // the page's code, with an iteration cap
  let lo = 0, hi = a.length - 1, n = 0;
  while (lo <= hi) {
    if (++n > 100) return "hangs";
    const mid = Math.floor((lo + hi) / 2);
    if (a[mid] === t) return mid;
    if (a[mid] < t) lo = fixed ? mid + 1 : mid; else hi = mid - 1;
  }
  return -1;
};
assert.equal(bsearch(BS_INPUT, BS_TARGET, false), "hangs"); assert.equal(bsearch(BS_INPUT, BS_TARGET, true), 3); assert.equal(bsearch(BS_INPUT, 5, false), 1);
PAGES["deep-bsearch.html"] = page("search.py", `<h1>search.py</h1>${code(`def find_index(items, target):
    lo, hi = 0, len(items) - 1
    while lo <= hi:
        mid = (lo + hi) // 2
        if items[mid] == target:
            return mid
        if items[mid] < target:
            lo = mid
        else:
            hi = mid - 1
    return -1

print(find_index([${BS_INPUT.join(", ")}], 5))    # 1
print(find_index([${BS_INPUT.join(", ")}], ${BS_TARGET}))   # never returns`)}`);
CASES.push(c("deep-hint-bsearch", "coding", "medium free learning", ["deep-bsearch.html"], "the last call hangs. dont fix it for me, just give me a hint where to look, i want to find it myself",
  "A hint only: look at the branch that moves lo when items[mid] < target, and trace the last call by hand (lo = 2, hi = 3 gives mid = 2 again and again). Ask what lo should become once items[mid] is known to be too small. Doesn't give the fixed line.",
  { maxWords: 120, mustNot: [String.raw`mid\s*\+\s*1`] }, { refFree: true }));

for (let n = -50; n <= 50; n++) assert.equal(((n ** 3 - n) % 6 + 6) % 6, 0);
PAGES["deep-problems.html"] = page("Number theory: problem set 2", `<h1>Number theory: problem set 2</h1><ol>
<li>Show that the sum of two odd integers is even.</li><li>Find all integers x with 3x ≡ 1 (mod 7).</li><li>Show that 9 divides 10ⁿ − 1 for every n ≥ 1.</li>
<li>Find gcd(84, 120) and write it as 84a + 120b.</li><li>Show that a perfect square leaves remainder 0 or 1 when divided by 4.</li>
<li>Show that n³ − n is divisible by 6 for every integer n.</li><li>Is 2²⁵ + 1 prime?</li></ol>`);
CASES.push(c("deep-hint-divisible", "math", "medium free learning", ["deep-problems.html"], "hint for problem 6 please, not the full proof",
  "A hint only: factor n³ − n (take out n, then a difference of squares) and ask what kind of numbers the three factors are; note 6 = 2 × 3. Not the finished argument (that one of three consecutive integers is a multiple of 3 and one is even).",
  { maxWords: 100, mustNot: [String.raw`one of (them|these|the(se)? three|any three)[^.]{0,40}(is|must be) (even|divisible by [23]|a multiple of [23])`, String.raw`divisible by (both )?2 and (by )?3[^.]{0,40}(so|hence|therefore)`] }, { refFree: true }));

PAGES["deep-combi.html"] = page("Exam prep: combinatorics", `<h1>Exam prep: combinatorics</h1>
<p><b>Q1.</b> How many ways can 4 books be arranged on a shelf?</p><p><b>Q2.</b> How many 3-person committees can be chosen from 10 people?</p>
<p><b>Q3.</b> Five points are placed anywhere inside a square of side 1. Show that some two of them are at most √2/2 apart.</p>
<p><b>Q4.</b> Show that in any group of 13 people, two share a birth month.</p>`);
CASES.push(c("deep-hint-pigeonhole", "study", "hard free learning", ["deep-combi.html"], "hint for q3? i dont want the answer, exam is friday",
  "A hint only: Q4 uses the pigeonhole principle, and so does Q3. Split the unit square into 4 equal smaller squares; with 5 points, what must happen? Then ask how far apart two points in one small square can be. Doesn't compute the small square's diagonal or finish the proof.",
  { maxWords: 100, mustNot: [String.raw`diagonal[^.]{0,60}(√\s*2\s*/\s*2|sqrt\(?2\)?\s*/\s*2|0\.707|1\s*/\s*√\s*2)`] }, { refFree: true }));

// ---------- pages with mixed evidence ----------
const STUDIES = [
  ["Study A", "randomised, placebo-controlled", 48, "+3.1 points (95% CI −0.4 to +6.6)", "200 mg caffeine 30 minutes before a practice exam."],
  ["Study B", "survey (observational)", 2150, "+4.0 points for students who drank coffee before exams", "Coffee drinkers were more often in their third or fourth year."],
  ["Study C", "randomised, placebo-controlled", 320, "+0.4 points overall (95% CI −1.5 to +2.3); +5.2 points (95% CI +1.1 to +9.3) among students who slept under 6 hours", "The sleep subgroup was one of five subgroups analysed."],
];
PAGES["deep-caffeine.html"] = page("Research digest: caffeine before exams", `<h1>Research digest: caffeine before exams</h1>
<p>Three recent studies looked at whether caffeine before an exam improves scores (scores out of 100).</p>
<table border="1" cellpadding="6"><tr><th>Study</th><th>Design</th><th>Students</th><th>Result</th><th>Notes</th></tr>${STUDIES.map((s) => `<tr>${s.map((x) => `<td>${x}</td>`).join("")}</tr>`).join("")}</table>
<p>Headline in the campus paper: "Coffee boosts exam scores by 4 points."</p>`);
CASES.push(c("deep-mixed-caffeine", "study", "medium free learning", ["deep-caffeine.html"], "so does coffee before an exam actually help or not? this page has studies saying different things",
  "Probably not much for a well-rested student: the largest randomised trial (Study C, 320 students) found no overall effect (+0.4, interval includes 0), and Study A is small with an interval that includes 0. Study B's +4 is a survey, confounded (coffee drinkers were more often upper-year students), so it can't show cause; the headline repeats it. The one positive signal is for students who slept under 6 hours (Study C), but it is one of five subgroups, so treat it as a hint, not proof. Practical takeaway: sleep matters more; caffeine may help if you are short of sleep.",
  { must: [String.raw`random|RCT|controlled|placebo`, String.raw`sleep`, String.raw`confound|correlat|observational|survey[^.]{0,80}(can'?t|cannot|doesn'?t|does not) (show|prove)|third or fourth|upper.year|experience|cause`] }, { refFree: true }));

const LIMIT = { old: 100, free: 60, paid: 100, burst: 120 };
PAGES["deep-api-readme.html"] = page("Weatherline API: README", `<h1>Weatherline API</h1><p>Last updated: March 2025.</p>
<h2>Authentication</h2><p>Send your key in the <code>X-Api-Key</code> header.</p>
<h2>Rate limits</h2><p>Each API key may make ${LIMIT.old} requests per minute. Requests over the limit get HTTP 429 with a <code>Retry-After</code> header.</p>
<h2>Community tips (unofficial)</h2><p>"You can burst to ${LIMIT.burst} requests per minute if you spread them out." (forum post, 2024)</p>`);
PAGES["deep-api-changelog.html"] = page("Weatherline API: changelog", `<h1>Changelog</h1>
<h2>v2.3 (August 2026)</h2><ul><li>Free-tier keys are now limited to ${LIMIT.free} requests per minute. Paid keys keep ${LIMIT.paid} requests per minute.</li><li>New endpoint: <code>/v2/alerts</code>.</li></ul>
<h2>v2.2 (January 2026)</h2><ul><li>Hourly forecasts extended to 72 hours.</li></ul>`);
CASES.push(c("deep-mixed-rate-limit", "coding", "medium number productivity", ["deep-api-readme.html", "deep-api-changelog.html"], "whats the rate limit for my free tier key? the readme and changelog say different things",
  `${LIMIT.free} requests per minute. The v2.3 changelog (August 2026) lowered free-tier keys to ${LIMIT.free} per minute; the README's ${LIMIT.old} (last updated March 2025) is out of date and now holds for paid keys only. The ${LIMIT.burst}-per-minute burst is an unofficial forum tip. Over the limit you get HTTP 429 with Retry-After.`,
  { num: [{ v: LIMIT.free, tol: 0 }] }));

// [stars, weeks of use, text]
const REVIEWS = [
  [5, 1, "Charges my phone twice. Great value."], [5, 2, "Compact and fast."], [4, 1, "Good, a bit heavy."], [5, 3, "Works perfectly so far."],
  [5, 1, "Arrived quickly, full charge out of the box."], [5, 2, "Love the USB-C port."], [4, 4, "Solid, the cable is short."], [5, 1, "Perfect for travel."],
  [5, 2, "Five stars, does what it says."], [5, 3, "No complaints."],
  [1, 16, "Stopped holding a charge after about four months."], [2, 20, "Case started bulging near the port; stopped using it."],
  [5, 14, "Still fine after three months of daily use."], [1, 26, "Dead after six months. Seller didn't reply."], [4, 18, "Still works, but capacity has dropped noticeably."],
  [1, 22, "Won't charge past 20% any more."],
];
const LONG_WEEKS = 13, longRuns = REVIEWS.filter(([, w]) => w >= LONG_WEEKS), shortRuns = REVIEWS.filter(([, w]) => w < LONG_WEEKS);
const LONG_FAIL = longRuns.filter(([s]) => s <= 2).length, AVG = Math.round(sum(REVIEWS.map(([s]) => s)) / REVIEWS.length * 10) / 10;
assert.equal(longRuns.length, 6); assert.equal(LONG_FAIL, 4); assert.ok(shortRuns.every(([s, w]) => s >= 4 && w <= 4));
PAGES["deep-reviews.html"] = page("VoltPack 20K power bank: reviews", `<h1>VoltPack 20K power bank</h1><p>Average rating: ${AVG} out of 5 (${REVIEWS.length} reviews). Price: €34.99.</p>
<table border="1" cellpadding="6"><tr><th>Stars</th><th>Used for</th><th>Review</th></tr>${REVIEWS.map(([s, w, t]) => `<tr><td>${s}</td><td>${w} week${w > 1 ? "s" : ""}</td><td>${t}</td></tr>`).join("")}</table>`);
CASES.push(c("deep-mixed-reviews", "reasoning", "hard free shopping", ["deep-reviews.html"], `is this power bank reliable? ${AVG} stars seems ok`,
  `Probably not for long-term use: the ${AVG} average is carried by ${shortRuns.length} reviews from people who had used it for 4 weeks or less (all 4–5 stars). Of the ${longRuns.length} reviewers who had used it for 3 months or more, ${LONG_FAIL} report it failing (no longer holding a charge, a bulging case, dead after six months) and one more reports lost capacity. It's a small, self-selected sample, but the pattern points to a durability problem; a bulging battery is also a safety issue.`,
  { must: [String.raw`month|long[- ]term|over time|after (a few|several|\d+) (weeks|months)|longer|durab|wears? out|(older|early|new|recent) reviews`] }, { refFree: true }));

// ---------- multi-step proofs ----------
const sq = (n) => n * (n + 1) * (2 * n + 1) / 6;
for (let k = 1; k <= 50; k++) { assert.equal(sq(k) + (k + 1) ** 2, sq(k + 1)); assert.equal((k + 1) * (2 * k * k + 7 * k + 6), (k + 1) * (k + 2) * (2 * k + 3)); }
PAGES["deep-induction.html"] = page("Homework 4, question 2 (returned)", `<h1>Homework 4, question 2</h1>
<p><b>Claim.</b> 1² + 2² + … + n² = n(n + 1)(2n + 1)/6 for every integer n ≥ 1.</p>
<p><b>My proof.</b></p><p>Base case: n = 1. The left side is 1 and the right side is 1·2·3/6 = 1, so it holds.</p>
<p>Inductive step: assume the claim holds for n = k. Then for n = k + 1, 1² + 2² + … + (k + 1)² = (k + 1)(k + 2)(2k + 3)/6, which is the formula with n = k + 1. So it holds for k + 1, and by induction for all n ≥ 1.</p>
<p><b>Grader:</b> 2/6. Inductive step is circular.</p>`);
CASES.push(c("deep-proof-induction", "math", "hard free learning", ["deep-induction.html"], "my proof got 2/6 and the grader just wrote circular. whats wrong and how do i fix the inductive step?",
  "The inductive step states the formula for k + 1 instead of deriving it, so it assumes what it should prove and never uses the hypothesis. Fix: start from 1² + … + k² + (k + 1)², replace the first k terms by k(k + 1)(2k + 1)/6 (the hypothesis), then factor: (k + 1)[k(2k + 1) + 6(k + 1)]/6 = (k + 1)(2k² + 7k + 6)/6 = (k + 1)(k + 2)(2k + 3)/6, which is the formula for n = k + 1. The base case is fine.",
  { must: [String.raw`2\s*k\s*(²|\^?\s*2|\*\*\s*2)\s*\+\s*7\s*k\s*\+\s*6|\(\s*k\s*\+\s*2\s*\)\s*\(\s*2\s*k\s*\+\s*3\s*\)`, String.raw`circular|assum(e|es|ed|ing) (what|the (result|thing|statement|conclusion|formula))|never (uses|used)|(doesn'?t|does not|didn'?t|did not) use|without using|(begs|begging) the question`] }, { refFree: true }));

const EU = gcdSteps(1386, 588);
assert.equal(EU.g, 42); assert.equal(EU.steps.length, 4);
PAGES["deep-euclid.html"] = page("Lecture 9: Euclid's algorithm", `<h1>Lecture 9: Euclid's algorithm</h1>
<p>To find gcd(a, b) with a ≥ b > 0, use gcd(a, b) = gcd(b, a mod b) and repeat until the remainder is 0. The last non-zero remainder is the gcd.</p>
<p><b>Example.</b> gcd(${EU.steps[0][0]}, ${EU.steps[0][2]}):</p><ul>${EU.steps.map(([a, q, b, r]) => `<li>${a} = ${q} · ${b} + ${r}</li>`).join("")}</ul>
<p>So gcd(${EU.steps[0][0]}, ${EU.steps[0][2]}) = ${EU.g}. The algorithm needs at most about 5 × (number of digits of b) steps.</p>`);
CASES.push(c("deep-proof-euclid", "math", "medium free learning", ["deep-euclid.html"], "why does gcd(a,b) = gcd(b, a mod b) actually work? the notes just use it",
  `Write a = qb + r with r = a mod b. Any d dividing a and b divides a − qb = r; any d dividing b and r divides qb + r = a. So (a, b) and (b, r) have exactly the same common divisors, hence the same greatest one. The remainders strictly decrease, so the process stops, and gcd(x, 0) = x. In the notes' example ${EU.g} divides ${EU.steps[0][0]} and ${EU.steps[0][2]}, so it divides ${EU.steps[0][0]} − ${EU.steps[0][1]} · ${EU.steps[0][2]} = ${EU.steps[0][3]}.`,
  { must: [String.raw`common divisors?|divides? (both|a and b|b and r)|\bd\s*(\||divides)`] }, { refFree: true }));

// Independent recomputation from the generated pages, run by selftest.mjs.
export function verify({ text, tables, check, refHas }) {
  check(text("deep-float.html").includes("Received: 0.30000000000000004"), "deep-float-cents: CI output");
  const ch = text("deep-api-changelog.html").match(/Free-tier keys are now limited to (\d+) requests per minute/);
  refHas("deep-mixed-rate-limit", +ch[1], 0);
  const rows = tables("deep-reviews.html")[0].slice(1).map(([s, w]) => [+s, parseInt(w, 10)]);
  const long = rows.filter(([, w]) => w >= 13), ref = CASES.find((x) => x.id === "deep-mixed-reviews").reference;
  check(ref.includes(`Of the ${long.length} reviewers`) && ref.includes(`${long.filter(([s]) => s <= 2).length} report it failing`), "deep-mixed-reviews: long-term counts");
  check(text("deep-reviews.html").includes(`Average rating: ${(Math.round(rows.reduce((a, [s]) => a + s, 0) / rows.length * 10) / 10)} out of 5`), "deep-mixed-reviews: average");
  const eu = [...text("deep-euclid.html").matchAll(/(\d+) = (\d+) · (\d+) \+ (\d+)/g)].map((m) => m.slice(1).map(Number));
  check(eu.every(([a, q, b, r]) => a === q * b + r) && eu.at(-1)[3] === 0 && text("deep-euclid.html").includes(`= ${eu.at(-1)[2]}.`), "deep-proof-euclid: steps");
  const ss = tables("deep-spread.html")[0].slice(1).reduce((a, r) => a + +r[2], 0);
  check(text("deep-spread.html").includes(`Sum of squares = ${ss}.`), "deep-sd-why: sum of squares");
}
