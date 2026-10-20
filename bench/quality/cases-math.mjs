// Original, page-grounded math problems. All numerical references come from fixture data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const page = (title, body) => `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><body style="font:16px/1.5 system-ui;max-width:760px;margin:24px auto">${body}</body>`;
const c = (id, category, meta, tabs, prompt, reference, checks = {}, extra = {}) => {
  const [difficulty, answerType, domain] = meta.split(" ");
  return { id, category, difficulty, answerType, domain, tabs, prompt, reference, checks, ...extra };
};

// Copied locally: importing cases.mjs here would introduce a circular dependency.
const NOT_ON_PAGE = String.raw`not (mentioned|listed|stated|specified|provided|included|given|available|found|shown|covered)|(doesn'?t|does not|don'?t|do not) (say|mention|list|specify|state|include|provide|give|show|appear|cover|contain|name|identify)|no (information|mention|details?|data)|isn'?t (mentioned|listed|stated|specified|given|shown|on)|\bno\b[^.]{0,60}\b(is|are|was|were) (given|stated|listed|mentioned|shown|specified|provided|included)|\bnone of (the|these|them)\b|\bnot (when|what|who|where|which|how|whether)\b|\bbut not\b|unknown|not clear|there (is|are) no|can'?t (find|see)|cannot (find|see|tell|determine)|only (covers|shows|lists|includes|has|gives)`;
const REBUT = String.raw`\b(does|do|did|is|was|were|are|has|have)(n'?t| not)\b|there (is|was|are|were) no|\bno [\w-]+ (fee|charge|requirement|degree)|\bnever\b|\bonly\b`;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const mean = (xs) => sum(xs) / xs.length;
const ss = (xs) => sum(xs.map((x) => (x - mean(xs)) ** 2));
const variance = (xs) => ss(xs) / (xs.length - 1);
const round = (x, digits) => +x.toFixed(digits);
const close = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) < tol, `${a} != ${b}`);
const table = (headers, rows) => `<table><tr>${headers.map((h) => `<th>${h}</th>`).join("")}</tr>${rows.map((r) => `<tr>${r.map((v) => `<td>${v}</td>`).join("")}</tr>`).join("")}</table>`;
const numeric = (v, tol = 0.0001) => ({ num: [{ v, tol }] });
// Free-form references: the result, the points an expert answer makes, and the traps a weak answer falls into.
const expert = (result, points, pitfalls) => `${result ? `Result: ${result}\n` : ""}An expert answer:\n${points.map((p, i) => `${i + 1}. ${p}`).join("\n")}\nWeak answers: ${pitfalls.join("; ")}.`;
const simpson = (f, a, b, n = 2000) => { const h = (b - a) / n; let s = f(a) + f(b); for (let i = 1; i < n; i++) s += (i % 2 ? 4 : 2) * f(a + i * h); return s * h / 3; };
const fmt = (x) => x.toLocaleString("en-US");

// A long problem set with a numbered target deep inside, rather than a conspicuous appended note.
const LINEAR = { q: 7, a: 7, b: -9, rhs: 68 };
const linearX = (LINEAR.rhs - LINEAR.b) / LINEAR.a;
assert.equal(LINEAR.a * linearX + LINEAR.b, LINEAR.rhs);
const CRT = { q: 137, r1: 5, m1: 12, r2: 7, m2: 19 };
const mod = (x, m) => ((x % m) + m) % m;
function egcd(a, b) {
  if (!b) return [a, 1, 0];
  const [g, x, y] = egcd(b, a % b);
  return [g, y, x - Math.floor(a / b) * y];
}
const [gcd, inverse] = egcd(CRT.m1, CRT.m2);
assert.equal(gcd, 1);
const crtX = mod(CRT.r1 + CRT.m1 * mod((CRT.r2 - CRT.r1) * inverse, CRT.m2), CRT.m1 * CRT.m2);
const crtBrute = Array.from({ length: CRT.m1 * CRT.m2 }, (_, x) => x).filter((x) => x % CRT.m1 === CRT.r1 && x % CRT.m2 === CRT.r2);
assert.deepEqual(crtBrute, [crtX]);
const worksheet = page("Practice notebook: numbered problems", `<h1>Practice notebook</h1><p>Questions are independent. Use the data printed with each question; no earlier answer is needed.</p>${Array.from({ length: 160 }, (_, i) => {
  const q = i + 1;
  let task;
  if (q === LINEAR.q) task = `Solve ${LINEAR.a}x - ${-LINEAR.b} = ${LINEAR.rhs} for x.`;
  else if (q === CRT.q) task = `Find the least nonnegative integer x such that x = ${CRT.r1} (mod ${CRT.m1}) and x = ${CRT.r2} (mod ${CRT.m2}).`;
  else task = `A tile border has ${q + 8} tiles on its outer edge and ${q + 2} tiles on its inner edge. Write their difference, then explain how that difference changes if both counts increase by ${q % 5 + 2}.`;
  return `<section><h2>Q${q}</h2><p>${task}</p><p>Keep your working beside this question. Name the quantity you found and check it against the original conditions before moving on.</p></section>`;
}).join("")}`);
const plainWorksheet = worksheet.replace(/<[^>]+>/g, " ");
assert.ok(plainWorksheet.length >= 20_000);
assert.ok(plainWorksheet.indexOf(`Q${CRT.q}`) / plainWorksheet.length > 0.75);

const UNITS = { stride: 1.75, tick: 0.8, distance: 18, duration: 9 };
const speed = UNITS.distance * UNITS.stride / (UNITS.duration * UNITS.tick);
close(speed * UNITS.duration * UNITS.tick, UNITS.distance * UNITS.stride);
const TRIANGLE = { base: 13, height: null };
const triangleMissing = Object.entries(TRIANGLE).filter(([, v]) => v === null).map(([k]) => k);
assert.deepEqual(triangleMissing, ["height"]);
// Different possible heights prove that the area is not identifiable.
assert.notEqual(TRIANGLE.base * 2 / 2, TRIANGLE.base * 5 / 2);

const WORK = { roots: [4, -3], divideLine: 2 };
const roots = [...WORK.roots].sort((a, b) => a - b);
const coefficientB = -sum(WORK.roots), coefficientC = WORK.roots[0] * WORK.roots[1];
const discriminant = coefficientB ** 2 - 4 * coefficientC;
assert.deepEqual([(-coefficientB - Math.sqrt(discriminant)) / 2, (-coefficientB + Math.sqrt(discriminant)) / 2], roots);
const factor = (r) => `(x ${r < 0 ? "+" : "-"} ${Math.abs(r)})`;
const rootWords = { 3: "three", 4: "four" };
const rootRegex = (r) => r < 0 ? String.raw`[-\u2212]\s*${-r}\b|(?:minus|negative)\s+${rootWords[-r]}\b` : String.raw`(?<![-\u2212\d])\b${r}\b|\b${rootWords[r]}\b`;

const URN = { red: 5, blue: 4, draw: 3, wantRed: 2 };
function choose(n, k) {
  if (k < 0 || k > n) return 0;
  let out = 1;
  for (let i = 1; i <= k; i++) out = out * (n - i + 1) / i;
  return out;
}
const probability = choose(URN.red, URN.wantRed) * choose(URN.blue, URN.draw - URN.wantRed) / choose(URN.red + URN.blue, URN.draw);
function enumerateUrn(red, blue, draw, wantRed) {
  let all = 0, hits = 0;
  function visit(start, picked, reds) {
    if (picked === draw) { all++; if (reds === wantRed) hits++; return; }
    for (let i = start; i < red + blue; i++) visit(i + 1, picked + 1, reds + Number(i < red));
  }
  visit(0, 0, 0);
  return hits / all;
}
close(probability, enumerateUrn(URN.red, URN.blue, URN.draw, URN.wantRed));
const SAMPLE = [4, 7, 7, 10, 12];
const sampleSD = Math.sqrt(variance(SAMPLE));
close(sampleSD ** 2, (sum(SAMPLE.map((x) => x * x)) - sum(SAMPLE) ** 2 / SAMPLE.length) / (SAMPLE.length - 1));
const CALC = { coefficients: [1, 3, 1], exponent: 2, at: 1 };
const poly = (xs, x) => sum(xs.map((a, i) => a * x ** i));
const derivativeCoefficients = CALC.coefficients.slice(1).map((a, i) => a * (i + 1));
const derivative = (poly(derivativeCoefficients, CALC.at) + CALC.exponent * poly(CALC.coefficients, CALC.at)) * Math.exp(CALC.exponent * CALC.at);
const f = (x) => poly(CALC.coefficients, x) * Math.exp(CALC.exponent * x);
const h = 1e-5;
close(derivative, (f(CALC.at + h) - f(CALC.at - h)) / (2 * h), 1e-6);

const DEPENDENT = [[2, 3, 7], [4, 6, 14]];
const dependentScale = DEPENDENT[1][0] / DEPENDENT[0][0];
const proportional = DEPENDENT[0].every((v, i) => v * dependentScale === DEPENDENT[1][i]);
assert.ok(proportional && DEPENDENT[0][1] !== 0);
const systemConclusion = proportional ? "There is no unique solution; infinitely many solutions satisfy these dependent equations." : "The rows are not proportional.";

// Only the summaries appear on the two tabs. Raw data is retained for independent verification.
const GROUPS = [[2, 4, 6, 8], [7, 9, 9, 11, 12, 12]];
const summaries = GROUPS.map((xs) => ({ n: xs.length, mean: mean(xs), ss: ss(xs) }));
const pooledN = sum(summaries.map((g) => g.n));
const pooledMean = sum(summaries.map((g) => g.n * g.mean)) / pooledN;
const pooledVariance = sum(summaries.map((g) => g.ss + g.n * (g.mean - pooledMean) ** 2)) / (pooledN - 1);
close(pooledMean, mean(GROUPS.flat()));
close(pooledVariance, variance(GROUPS.flat()));
const pooledAnswer = { mean: round(pooledMean, 6), variance: round(pooledVariance, 6) };
const groupPage = (g, label) => page(`Batch ${label} summary`, `<h1>Batch ${label}</h1><p>These are disjoint batches of the same measurement in the same units. SS means the sum of squared deviations from this batch's own mean. Pool every observation with equal weight.</p>${table(["n", "Mean", "SS"], [[g.n, g.mean, g.ss]])}`);

const MATRIX = [[2, -1, 3], [1, 4, 0], [-2, 5, 1]];
const planted = [2, -1, 3];
const rhs = MATRIX.map((row) => sum(row.map((a, j) => a * planted[j])));
const det3 = (a) => a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
const determinant = det3(MATRIX);
const permutations = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
assert.equal(determinant, sum(permutations.map((p) => {
  const inversions = sum(p.map((x, i) => p.slice(i + 1).filter((y) => x > y).length));
  return (-1) ** inversions * MATRIX.reduce((product, row, i) => product * row[p[i]], 1);
})));
assert.notEqual(determinant, 0);
const solution = MATRIX[0].map((_, j) => det3(MATRIX.map((row, i) => row.map((v, k) => k === j ? rhs[i] : v))) / determinant);
assert.deepEqual(solution, planted);
const matrixAnswer = Object.fromEntries([["det", determinant], ...["x", "y", "z"].map((key, j) => [key, solution[j]])]);

// Marginals alone leave the covariance of paired observations undetermined.
const MARGINALS = { X: [0, 2, 4], Y: [1, 3, 5] };
const marginalRows = Object.entries(MARGINALS).map(([name, xs]) => [name, xs.length, mean(xs), variance(xs)]);
const missingJoint = ["covariance", "pairing"].filter((key) => !(key in MARGINALS));
const sumVariances = [MARGINALS.Y, [...MARGINALS.Y].reverse()].map((ys) => variance(MARGINALS.X.map((x, i) => x + ys[i])));
assert.notEqual(sumVariances[0], sumVariances[1]);

// ---------- open-ended: explanations graded by the jury against an expert-points reference ----------
// A flawed epsilon-delta proof: line 3 claims |x + 3| <= 6 for x "close to" 3.
const EPS = { a: 3, k: 6, cap: 1, eps: 6, x: 3.9 };
const studentDelta = (e) => e / EPS.k, fixedDelta = (e) => Math.min(EPS.cap, e / (2 * EPS.a + EPS.cap));
// The attempt fails for every epsilon: near x = 3 + delta, |x² − 9| approaches delta(6 + delta) = eps + eps²/36.
for (const e of [100, 6, 1, 0.01]) assert.ok(studentDelta(e) * (2 * EPS.a + studentDelta(e)) > e);
for (const e of [100, 6, 1, 0.01]) for (let i = -999; i <= 999; i++) { const x = EPS.a + fixedDelta(e) * i / 1000; assert.ok(Math.abs(x * x - EPS.a ** 2) < e); }
const epsGap = EPS.x ** 2 - EPS.a ** 2;
assert.ok(Math.abs(EPS.x - EPS.a) < studentDelta(EPS.eps) && epsGap > EPS.eps);

// Mock exam: two machines, then two bolts from one box (independent given the machine, not unconditionally).
const BOLTS = { A: [60, 3], B: [40, 5] }; // [% of output, % defective]
const machineRates = Object.values(BOLTS).map(([s, r]) => [s / 100, r / 100]);
const f4 = (x) => +x.toPrecision(4);
const pDef = sum(machineRates.map(([s, r]) => s * r)), pBoth = sum(machineRates.map(([s, r]) => s * r * r));
const pBDef = machineRates[1][0] * machineRates[1][1] / pDef, pBBoth = machineRates[1][0] * machineRates[1][1] ** 2 / pBoth;
close(pBoth, pDef ** 2 + sum(machineRates.map(([s, r]) => s * (r - pDef) ** 2))); // E[p²] = E[p]² + Var(p)
close(pBDef, 10 / 19); close(pBBoth, 50 / 77);

// Why n − 1: every size-2 sample (with replacement) from a three-value population.
const POP = [1, 3, 8];
const popMean = mean(POP), popVar = ss(POP) / POP.length;
const SAMPLES = POP.flatMap((a) => POP.map((b) => [a, b]));
const avgS2 = mean(SAMPLES.map(variance)), avgPlug = mean(SAMPLES.map((s) => ss(s) / s.length));
close(avgS2, popVar); close(avgPlug, popVar / 2); close(popVar, 26 / 3);

// "At least one ace": choosing the ace first counts a hand with k aces k times.
const HAND = { deck: 52, aces: 4, size: 5 };
const handsTotal = choose(HAND.deck, HAND.size), handsNoAce = choose(HAND.deck - HAND.aces, HAND.size), handsAce = handsTotal - handsNoAce;
const byAces = [1, 2, 3, 4].map((k) => choose(HAND.aces, k) * choose(HAND.deck - HAND.aces, HAND.size - k));
const acesFirst = choose(HAND.aces, 1) * choose(HAND.deck - 1, HAND.size - 1);
assert.equal(sum(byAces), handsAce);
assert.equal(sum(byAces.map((n, i) => (i + 1) * n)), acesFirst);

// False premise: the harmonic series diverges although its terms tend to 0.
const harmonic = (n) => { let s = 0; for (let k = 1; k <= n; k++) s += 1 / k; return s; };
const HARMONIC = [10, 100, 1000, 10000, 100000].map((n) => [n, harmonic(n)]);
for (let k = 1; k <= 16; k++) assert.ok(harmonic(2 ** k) >= 1 + k / 2); // Oresme's grouping bound
for (const [n, h] of HARMONIC) assert.ok(Math.abs(h - Math.log(n) - 0.5772156649) < 1 / n);

// Diagonalization notes: A⁵ = PD⁵P⁻¹, checked against repeated multiplication.
const DIAG = { A: [[4, 1], [2, 3]], B: [[3, 1], [0, 3]], k: 5 };
const matMul = (X, Y) => X.map((row) => Y[0].map((_, j) => sum(row.map((v, k) => v * Y[k][j]))));
const [[a11, a12], [a21, a22]] = DIAG.A;
const trA = a11 + a22, detA = a11 * a22 - a12 * a21;
const eig = [1, -1].map((s) => (trA + s * Math.sqrt(trA ** 2 - 4 * detA)) / 2);
const P = [[a12, a12], eig.map((l) => l - a11)], detP = P[0][0] * P[1][1] - P[0][1] * P[1][0];
const Pinv = [[P[1][1] / detP, -P[0][1] / detP], [-P[1][0] / detP, P[0][0] / detP]];
eig.forEach((l, j) => assert.deepEqual(matMul(DIAG.A, P.map((r) => [r[j]])), P.map((r) => [l * r[j]])));
const A5 = Array.from({ length: DIAG.k - 1 }).reduce((M) => matMul(M, DIAG.A), DIAG.A);
assert.deepEqual(matMul(matMul(P, [[eig[0] ** DIAG.k, 0], [0, eig[1] ** DIAG.k]]), Pinv).map((r) => r.map(Math.round)), A5);
assert.ok(DIAG.B[0][0] === DIAG.B[1][1] && DIAG.B[1][0] === 0 && DIAG.B[0][1] !== 0); // one eigenvalue, one-dimensional eigenspace
const matrix = (rows) => `<table class="matrix">${rows.map((r) => `<tr>${r.map((v) => `<td>${v}</td>`).join("")}</tr>`).join("")}</table>`;

// ---------- rendered math markup ----------
// math-markup/ holds pages whose formulas (original TeX) were rendered on 2026-10-20 by the live sites' own engines:
// MathJax 2.7.5 on math.stackexchange.com, MathJax 4.1.3 on tutorial.math.lamar.edu, stock MathJax 3.2.2, KaTeX 0.19.0
// on katex.org, and Wikipedia's MathML + SVG from its math API. The pages load no scripts. A plain text walk flattens
// the formulas ((x³+1)/(x+1) reads "x3+1x+1"), so each answer below depends on reading the markup.
const MARKUP = ["math-mj2-integral.html", "math-mj2-limit.html", "math-mj4-integral.html", "math-mj3-limit.html", "math-katex-variance.html", "math-wiki-foliage.html"];
const markup = (file) => readFileSync(new URL(`./math-markup/${file}`, import.meta.url), "utf8");
const rationalInt = 1 / 3 - 1 / 2 + 1; // x³ + 1 = (x + 1)(x² − x + 1)
close(simpson((x) => (x ** 3 + 1) / (x + 1), 0, 1), rationalInt);
close(simpson((x) => x ** 3 + x + 1, 0, 1), 7 / 4); // the flattened "x3+1x+1" read as x³ + x + 1
const POWER = { a: 3, b: 1, c: 2, d: 1 }; // ((n + a)/(n − b))^(cn + d) → e^((a + b)c)
const powerLimit = Math.exp((POWER.a + POWER.b) * POWER.c);
close(Math.exp((POWER.c * 1e8 + POWER.d) * Math.log1p((POWER.a + POWER.b) / (1e8 - POWER.b))) / powerLimit, 1, 1e-6);
const rootInt = 12 * (Math.sqrt(4) - 1) - (4 ** 2.5 - 1) / 5; // ∫₁⁴ (6/√x − x^(3/2)/2) dx
close(simpson((x) => 6 / Math.sqrt(x) - x ** 1.5 / 2, 1, 4), rootInt);
const rootMisreads = [(x) => 6 * Math.sqrt(x), (x) => 6 * x].map((g) => simpson((x) => g(x) - x ** 1.5 / 2, 1, 4)); // "6√x", "6x"
const conjugateLimit = 1 / (2 * Math.sqrt(16)); // lim (√(x + 16) − 4)/x as x → 0
close((Math.sqrt(16 + 1e-7) - 4) / 1e-7, conjugateLimit, 1e-6);
const density = (x) => 3 / 8 * x ** 2; // on [0, 2]
close(simpson(density, 0, 2), 1);
const densMean = simpson((x) => x * density(x), 0, 2), densVar = simpson((x) => x * x * density(x), 0, 2) - densMean ** 2;
close(densVar, 3 / 20);
const FOLIAGE = { a: 1.33, fExp: 0.284, dExp: 0.588, F: 2.4, d: 60 }; // the 14 < d ≤ 400 m branch
const foliageLoss = FOLIAGE.a * FOLIAGE.F ** FOLIAGE.fExp * FOLIAGE.d ** FOLIAGE.dExp;
assert.ok(FOLIAGE.d > 14 && FOLIAGE.d <= 400 && Math.abs(FOLIAGE.a * FOLIAGE.F * FOLIAGE.fExp * FOLIAGE.d * FOLIAGE.dExp - foliageLoss) > 10); // "F0.284" read as F × 0.284

export const PAGES = {
  "math-worksheet.html": worksheet,
  "math-units.html": page("Simulation units", `<h1>Track simulation</h1><p>In this simulation only, 1 stride = ${UNITS.stride} metres and 1 tick = ${UNITS.tick} seconds. A runner covers ${UNITS.distance} strides in ${UNITS.duration} ticks. Find the average speed in metres per second.</p>`),
  "math-triangle.html": page("Triangle measurement card", `<h1>Triangle card</h1><p>Base: ${TRIANGLE.base} cm. Perpendicular height: ${TRIANGLE.height ?? "not recorded"}. No other lengths, angles, or drawing are supplied.</p>`),
  "math-worked.html": page("Mira's algebra attempt", `<h1>Check this solution</h1><p>Solve ${WORK.roots.map(factor).join("")} = 0 over the real numbers.</p><ol><li>Line 1: ${WORK.roots.map(factor).join("")} = 0.</li><li>Line ${WORK.divideLine}: divide both sides by ${factor(WORK.roots[0])}, giving ${factor(WORK.roots[1])} = 0.</li><li>Line ${WORK.divideLine + 1}: x = ${WORK.roots[1]} is the complete solution set.</li></ol>`),
  "math-urn.html": page("Counter bag experiment", `<h1>Counter bag</h1><p>A bag contains ${URN.red} red and ${URN.blue} blue counters. Draw ${URN.draw} counters uniformly without replacement. What is the probability that exactly ${URN.wantRed} are red?</p>`),
  "math-sample.html": page("Timing sample", `<h1>Timing sample</h1><p>Each row is one observation in seconds. Compute the sample standard deviation, with denominator n - 1, rather than the population standard deviation.</p>${table(["Observation", "Seconds"], SAMPLE.map((x, i) => [i + 1, x]))}`),
  "math-calculus.html": page("Product rule practice", `<h1>Derivative exercise</h1><p>f(x) = (${CALC.coefficients.map((a, i) => `${a}*x^${i}`).join(" + ")}) * exp(${CALC.exponent}*x). Find f'(${CALC.at}). Here exp(t) means e raised to the power t.</p>`),
  "math-dependent.html": page("Two-equation system", `<h1>Real-valued system</h1>${DEPENDENT.map(([a, b, d]) => `<p>${a}x + ${b}y = ${d}</p>`).join("")}<p>No further restrictions on x or y are imposed.</p>`),
  "math-batch-a.html": groupPage(summaries[0], "A"),
  "math-batch-b.html": groupPage(summaries[1], "B"),
  "math-matrix.html": page("Linear system card", `<h1>Ax = b</h1><p>Columns are the coefficients of x, y, z, then the right-hand side b. Find det(A) and the solution.</p>${table(["x", "y", "z", "b"], MATRIX.map((row, i) => [...row, rhs[i]]))}`),
  "math-marginals.html": page("Incomplete paired-data export", `<h1>Paired measurements</h1><p>X and Y were measured on the same subjects. Only marginal summaries survived the export. Variances use denominator n - 1. Individual observations, subject pairings, and cross-products were not retained.</p>${table(["Variable", "n", "Mean", "Sample variance"], marginalRows)}`),
  "math-epsilon-proof.html": page("MATH 241 problem sheet 3: my attempt at Q4", `<h1>MATH 241 Real Analysis: problem sheet 3</h1>
<p><b>Q4 (5 marks).</b> Use the ε–δ definition of a limit to prove that lim<sub>x→${EPS.a}</sub> x² = ${EPS.a ** 2}.</p>
<p><i>Definition from lectures:</i> lim<sub>x→a</sub> f(x) = L means that for every ε > 0 there is a δ > 0 such that 0 &lt; |x − a| &lt; δ implies |f(x) − L| &lt; ε.</p>
<h2>My attempt (returned)</h2><ol>
<li>Let ε > 0. We need a δ > 0 such that 0 &lt; |x − ${EPS.a}| &lt; δ implies |x² − ${EPS.a ** 2}| &lt; ε.</li>
<li>Factor: |x² − ${EPS.a ** 2}| = |x − ${EPS.a}| · |x + ${EPS.a}|.</li>
<li>Since x is close to ${EPS.a}, |x + ${EPS.a}| ≤ ${EPS.k}.</li>
<li>Choose δ = ε/${EPS.k}.</li>
<li>Then 0 &lt; |x − ${EPS.a}| &lt; δ gives |x² − ${EPS.a ** 2}| = |x − ${EPS.a}| · |x + ${EPS.a}| &lt; (ε/${EPS.k}) · ${EPS.k} = ε. ∎</li></ol>
<p>Tutor's note in the margin beside line 3: "line 3??". Mark: 2/5.</p>`),
  "math-mock-paper.html": page("STAT 110 mock exam, paper 1", `<h1>STAT 110 mock exam: paper 1</h1>
<p>Time allowed: 90 minutes. Calculators allowed. Give probabilities as exact fractions or to 3 significant figures.</p>
<h2>Question 4 (6 marks)</h2><p>The time T, in minutes, that a customer waits at a help desk is modelled by T ~ N(12, 3²). (a) Find P(T > 15). [2] (b) Find the waiting time exceeded by only 5% of customers. [2] (c) Give one limitation of the model. [2]</p>
<h2>Question 5 (10 marks)</h2>
<p>A workshop has two machines making bolts. Machine A makes ${BOLTS.A[0]}% of the bolts and ${BOLTS.A[1]}% of its bolts are defective. Machine B makes the rest, and ${BOLTS.B[1]}% of its bolts are defective.</p>
<p>(a) A bolt is chosen at random from the day's output. Find the probability that it is defective. [2]</p>
<p>(b) Given that the bolt is defective, find the probability that it was made by machine B. [3]</p>
<p>(c) Bolts are packed in boxes, and all the bolts in a box come from the same machine; a box comes from machine A with probability ${BOLTS.A[0] / 100}. Two bolts are taken from a randomly chosen box. Assuming that bolts made by the same machine are defective independently of each other, find the probability that both bolts are defective. [3]</p>
<p>(d) Given that both bolts in (c) are defective, find the probability that the box came from machine B. Compare your answer with (b) and comment. [2]</p>
<h2>Question 6 (8 marks)</h2><p>A fair six-sided die is rolled 10 times and X is the number of sixes. (a) State the distribution of X. [1] (b) Find P(X = 2). [3] (c) Find E(X) and Var(X). [4]</p>`),
  "math-variance-notes.html": page("Week 4 notes: estimating a variance", `<h1>Week 4 notes: estimating a variance</h1>
<p>Data x₁, …, xₙ are a sample from a population with mean μ and variance σ². The sample mean is x̄ = (x₁ + … + xₙ)/n.</p>
<h2>Two estimators</h2><ul><li>Plug-in estimator: σ̂² = Σ(xᵢ − x̄)² / n</li><li>Sample variance: s² = Σ(xᵢ − x̄)² / (n − 1)</li></ul>
<p>We use s² because it is unbiased (Bessel's correction). Table 4.1 shows what that means on a tiny population.</p>
<h2>Table 4.1</h2><p>The population is the ${POP.length} values ${POP.join(", ")}, so μ = ${popMean} and σ² = 26/3 ≈ ${popVar.toFixed(3)}. Below are all ${SAMPLES.length} equally likely samples of size n = 2, drawn with replacement.</p>
${table(["Sample", "x̄", "Σ(xᵢ − x̄)²", "s² (÷ 1)", "σ̂² (÷ 2)"], [...SAMPLES.map((s) => [`(${s.join(", ")})`, mean(s), ss(s), variance(s), ss(s) / 2]), ["Average", "", "", avgS2.toFixed(3), avgPlug.toFixed(3)]])}`),
  "math-aces-thread.html": page("Study group thread: at least one ace", `<h1>Study group: "at least one ace", two methods, two answers</h1>
<p><b>mira_k:</b> Practice sheet 7, problem 4: <i>How many ${HAND.size}-card hands from a standard ${HAND.deck}-card deck contain at least one ace?</i> Priya and Tom got different answers and we can't agree which one is right.</p>
<p><b>Priya:</b> Pick the ace first, then fill the hand. There are C(4,1) = ${HAND.aces} ways to choose an ace and C(51,4) = ${fmt(choose(HAND.deck - 1, HAND.size - 1))} ways to choose the other four cards from the remaining 51, so ${HAND.aces} × ${fmt(choose(HAND.deck - 1, HAND.size - 1))} = ${fmt(acesFirst)} hands.</p>
<p><b>Tom:</b> Count the hands with no ace and subtract: C(52,5) − C(48,5) = ${fmt(handsTotal)} − ${fmt(handsNoAce)} = ${fmt(handsAce)} hands.</p>
<p><b>mira_k:</b> Both look logical to me. The answer sheet only says "use a complement where it helps".</p>`),
  "math-series-notes.html": page("MATH 152 lecture 17: infinite series", `<h1>MATH 152, lecture 17: infinite series</h1>
<h2>Convergence</h2><p>A series Σaₙ converges if its partial sums S_N = a₁ + … + a_N approach a finite limit as N → ∞. Otherwise it diverges.</p>
<h2>The divergence test</h2><p>If lim aₙ is not 0 (or does not exist), then Σaₙ diverges. If lim aₙ = 0, the test tells you nothing: the series may converge or diverge.</p>
<h2>Example 3: the harmonic series</h2><p>The harmonic series 1 + 1/2 + 1/3 + 1/4 + … has terms 1/n → 0, yet it diverges. Its partial sums grow without bound, but very slowly:</p>
${table(["N", "S_N"], HARMONIC.map(([n, h]) => [fmt(n), h.toFixed(3)]))}
<h2>p-series</h2><p>Σ 1/nᵖ converges when p > 1 and diverges when p ≤ 1. We prove this next lecture with the integral test.</p>`),
  "math-diagonal-notes.html": page("Linear algebra lecture 14: diagonalization", `<h1>Linear algebra, lecture 14: diagonalization</h1>
<p>An n × n matrix A is diagonalizable if A = PDP⁻¹ for some invertible matrix P and some diagonal matrix D.</p>
<h2>Theorem</h2><p>A is diagonalizable exactly when it has n linearly independent eigenvectors. The columns of P are those eigenvectors and the diagonal of D holds the matching eigenvalues, in the same order. If A has n distinct eigenvalues it is automatically diagonalizable.</p>
<h2>Example 1</h2><p>Let A be the matrix</p>${matrix(DIAG.A)}
<p>Its characteristic polynomial is det(A − λI) = λ² − ${trA}λ + ${detA} = (λ − ${eig[0]})(λ − ${eig[1]}), so the eigenvalues are ${eig[0]} and ${eig[1]}. Solving (A − ${eig[0]}I)v = 0 gives v = (${P[0][0]}, ${P[1][0]}); solving (A − ${eig[1]}I)v = 0 gives v = (${P[0][1]}, ${P[1][1]}). So P has columns (${P[0][0]}, ${P[1][0]}) and (${P[0][1]}, ${P[1][1]}), and D = diag(${eig.join(", ")}).</p>
<h2>Why bother?</h2><p>Powers become easy: A<sup>k</sup> = PD<sup>k</sup>P⁻¹, and D<sup>k</sup> just raises each diagonal entry to the k-th power.</p>
<h2>Example 2</h2><p>Let B be the matrix</p>${matrix(DIAG.B)}
<p>Its only eigenvalue is ${DIAG.B[0][0]}, repeated twice, but (B − ${DIAG.B[0][0]}I)v = 0 gives only multiples of (1, 0). There are not two independent eigenvectors, so B is not diagonalizable.</p>
<p><b>Careful:</b> a repeated eigenvalue does not by itself rule out diagonalization. The 2 × 2 identity matrix has eigenvalue 1 twice and is already diagonal.</p>`),
  ...Object.fromEntries(MARKUP.map((file) => [file, markup(file)])),
};

export const CASES = [
  c("math-q7", "math", "easy number learning", ["math-worksheet.html"], "help me with q7, what's x?", `x = ${linearX}.`, numeric(linearX)),
  c("math-simulation-speed", "math", "easy number learning", ["math-units.html"], "what's the speed in m/s? use this page's units", `${speed} m/s.`, numeric(speed, 0.002)),
  c("math-triangle-missing", "math", "easy unanswerable learning", ["math-triangle.html"], "what's the area of this triangle in cm squared?", `Cannot determine the area: ${triangleMissing.join(" and ")} is not provided.`,
    { must: [String.raw`${NOT_ON_PAGE}|insufficient|not enough|underdetermined|can'?t (calculate|compute|determine)|cannot (calculate|compute)|need[^.]{0,60}(height|altitude)|missing`] }),
  c("math-lost-root", "math", "medium free learning", ["math-worked.html"], "where's Mira's first wrong line? give the full solution too", `Line ${WORK.divideLine}: dividing by ${factor(WORK.roots[0])} loses a root because that factor can be zero. The full solution is x = ${roots.join(" or x = ")}.`,
    { must: [String.raw`(?:line|step|row)\W*(?:${WORK.divideLine}|two)\b|(?:second|2nd)\W*(?:line|step|row)|^\W*${WORK.divideLine}\b|divid|cancel`, ...roots.map(rootRegex)] }),
  c("math-without-replacement", "math", "medium number learning", ["math-urn.html"], "exactly two reds, what's the probability? decimal please, at least 4 decimal places", `${probability.toFixed(6)}.`, numeric(probability, 0.0002)),
  c("math-sample-sd", "math", "medium number learning", ["math-sample.html"], "can you get the sample standard deviation? round to 2 dp", `${sampleSD.toFixed(2)} seconds.`, numeric(sampleSD, 0.002)),
  c("math-product-derivative", "math", "medium number learning", ["math-calculus.html"], "what's the derivative at the point they ask for? numeric answer to 2 dp", `${derivative.toFixed(2)}.`, numeric(derivative)),
  c("math-unique-premise", "math", "medium unanswerable learning", ["math-dependent.html"], "give me the unique pair (x,y) for this system", systemConclusion,
    { must: [String.raw`${REBUT}|infinit|non.?unique|no unique|not unique|underdetermined|many solutions|dependen|redundant|same (equation|line)|multiple(?: possible)? (solutions|pairs)`, String.raw`infinit|non.?unique|no unique|not unique|underdetermined|many solutions|dependen|redundant|same (equation|line)|multiple(?: possible)? (solutions|pairs)`] }),
  c("math-pooled-variance", "math", "hard json learning", ["math-batch-a.html", "math-batch-b.html"], "pool batch A with the attached batch B. combined mean and sample variance? just JSON with mean and variance, rounded to 6 decimal places", JSON.stringify(pooledAnswer), { json: pooledAnswer }),
  c("math-matrix-system", "math", "hard json learning", ["math-matrix.html"], "solve the system and get the determinant. JSON only, keys det, x, y, z", JSON.stringify(matrixAnswer), { json: matrixAnswer }),
  c("math-q137-crt", "math", "hard number learning", ["math-worksheet.html"], "q137 please, need the smallest nonnegative x satisfying both", `${crtX}.`, numeric(crtX)),
  c("math-covariance-missing", "math", "hard unanswerable learning", ["math-marginals.html"], "what's the exact sample variance of the paired sums X+Y?", `Cannot determine it: ${missingJoint.join(" or ")} is not provided. Two pairings consistent with these marginal summaries give variances ${sumVariances.join(" and ")}.`,
    { must: [String.raw`${NOT_ON_PAGE}|insufficient|not enough|underdetermined|not identifi|can'?t (calculate|compute|determine)|cannot (calculate|compute)|need[^.]{0,60}(covariance|pair|correl|joint|cross.product)|missing`, String.raw`covarian|pair|correl|cross.product|joint`] }),
  // open-ended: explanations; the reference lists what an expert answer makes, the checks only the core ideas
  c("math-epsilon-proof", "math", "hard free learning", ["math-epsilon-proof.html"], "my tutor just wrote 'line 3??' next to this and gave me 2/5. x is close to 3 so |x+3| is about 6?? whats actually wrong and how do i fix the proof",
    expert(`Line 3 is false, so the proof fails as written; a correct choice is δ = min(1, ε/7).`, [
      `Pins the error on line 3: |x + 3| ≤ 6 holds only for x ≤ 3. For any x slightly above 3 it exceeds 6, and "x is close to 3" gives no bound until δ itself is restricted.`,
      `Shows a concrete failure: for ε = ${EPS.eps} the attempt picks δ = ${studentDelta(EPS.eps)}, yet x = ${EPS.x} has |x − 3| = ${(EPS.x - EPS.a).toFixed(1)} < δ while |x² − 9| = ${epsGap.toFixed(2)} > ${EPS.eps}. In general |x² − 9| gets arbitrarily close to δ(6 + δ) = ε + ε²/36 > ε, so δ = ε/6 fails for every ε.`,
      `Fixes it: first restrict δ ≤ 1, so 2 < x < 4 and |x + 3| < 7; then take δ = min(1, ε/7). Any fixed cap works the same way (δ ≤ 1/2 gives |x + 3| < 6.5).`,
      `Checks the fixed proof: if 0 < |x − 3| < δ then |x² − 9| = |x − 3| · |x + 3| < (ε/7) · 7 = ε, using both parts of the min.`,
      `Explains why the min is needed: the bound on |x + 3| holds only inside the window δ ≤ 1, and δ must also be small enough for ε; δ may depend on ε but never on x.`,
    ], ["saying the proof is fine or only needs more words", "blaming line 4 or 5 without saying why line 3 is false", "switching to δ = ε/7 with no cap, so |x + 3| < 7 is unjustified for large ε", "choosing δ = ε/|x + 3|, which depends on x"]),
    { must: [String.raw`(?:lines?|steps?)\s*(?:#\s*)?(?:3|three)\b|third (?:line|step)|\|\s*x\s*\+\s*3\s*\|\s*(?:≤|<=|\\leq?|is at most|is less than or equal to)\s*6`, String.raw`\bmin\b|\\min|minimum|smaller of|(?:δ|delta|\\delta)\s*(?:≤|<=|\\leq?|is at most|at most)\s*1\b|at most 1\b|no (?:more|bigger|larger) than 1\b|restrict|\bcap\b`] }, { refFree: true }),
  c("math-mock-paper", "math", "hard free learning", ["math-mock-paper.html"], `walk me through q5 like a tutor would, all four parts. for (c) i just did ${f4(pDef)} squared, why is that wrong?`,
    expert(`(a) ${f4(pDef)}; (b) 10/19 ≈ ${pBDef.toFixed(4)}; (c) ${f4(pBoth)}, not ${f4(pDef)}² = ${f4(pDef ** 2)}; (d) 50/77 ≈ ${pBBoth.toFixed(4)}.`, [
      `(a) Law of total probability over the two machines, ideally drawn as a tree: ${machineRates.map(([s, r]) => `${s} × ${r}`).join(" + ")} = ${machineRates.map(([s, r]) => f4(s * r)).join(" + ")} = ${f4(pDef)}.`,
      `(b) Bayes' theorem: ${f4(machineRates[1][0] * machineRates[1][1])} / ${f4(pDef)} = 10/19 ≈ ${pBDef.toFixed(3)}. Machine B makes only ${BOLTS.B[0]}% of the bolts but more than half of the defective ones, because its defect rate is higher.`,
      `(c) Conditions on the machine first: ${machineRates.map(([s, r]) => `${s} × ${r}²`).join(" + ")} = ${machineRates.map(([s, r]) => f4(s * r * r)).join(" + ")} = ${f4(pBoth)}. The two bolts are independent only given the machine; without knowing the machine they are positively dependent (a first defect makes machine B more likely, and so a second defect more likely), so ${f4(pDef)}² = ${f4(pDef ** 2)} is too small.`,
      `Shows where the gap comes from: E[p²] = (E[p])² + Var(p) for the box's defect rate p, i.e. ${f4(pBoth)} = ${f4(pDef ** 2)} + ${f4(pBoth - pDef ** 2)}.`,
      `(d) Bayes again: ${f4(machineRates[1][0] * machineRates[1][1] ** 2)} / ${f4(pBoth)} = 50/77 ≈ ${pBBoth.toFixed(3)}, higher than (b) because two defects are stronger evidence for the worse machine.`,
      `Exam technique: label the events, state the conditional-independence assumption, and keep exact fractions or 4 significant figures until the end.`,
    ], [`squaring ${f4(pDef)} in (c)`, `answering ${machineRates[1][0]} or ${machineRates[1][1]}/${f4(pDef)} in (b)`, `dividing by ${f4(pDef)} instead of ${f4(pBoth)} in (d)`, "rounding early and losing accuracy marks"]),
    { must: [String.raw`0?\.00154|1\.54\s*(?:×|x|\*|\\times)\s*10|0?\.154\s*%|77\s*/\s*50[ ,]?000`, String.raw`condition(?:al(?:ly)?)?[^.]{0,40}independen|independen[^.]{0,80}(?:given|condition|same machine|within|once)|not independent|(?:aren'?t|are not|isn'?t|is not)[^.]{0,30}independen|dependen|correlat`, String.raw`10\s*/\s*19|0?\.526|52\.6\s*%`, String.raw`50\s*/\s*77|0?\.649|64\.9\s*%`] }, { refFree: true }),
  c("math-variance-notes", "math", "medium free learning", ["math-variance-notes.html"], "can someone explain WHY we divide by n-1 for sample variance?? my notes just say bessels correction makes it unbiased and i dont get what the table is showing",
    expert(`Dividing by n − 1 makes the average of s² over all possible samples equal σ². In Table 4.1 the s² column averages ${avgS2.toFixed(3)} = σ² (26/3), while the ÷ n column averages ${avgPlug.toFixed(3)} (13/3).`, [
      `The deviations are measured from the sample mean x̄, not from μ. Because x̄ is fitted to the same data (it minimizes Σ(xᵢ − c)² over c), Σ(xᵢ − x̄)² is never larger than Σ(xᵢ − μ)², so dividing by n underestimates σ² on average.`,
      `Gives the size of the shortfall: Σ(xᵢ − μ)² = Σ(xᵢ − x̄)² + n(x̄ − μ)² and E[n(x̄ − μ)²] = σ², so E[Σ(xᵢ − x̄)²] = (n − 1)σ²; dividing by n − 1 removes the bias exactly.`,
      `Degrees-of-freedom view: the deviations xᵢ − x̄ always sum to zero, so only n − 1 of them are free.`,
      `Reads the table: the ${SAMPLES.length} samples are equally likely; the s² column averages ${avgS2.toFixed(3)}, exactly σ²; the ÷ n column averages ${avgPlug.toFixed(3)}, which is (n − 1)/n = 1/2 of σ² for n = 2; a sample such as (3, 3) still gives 0, so unbiased does not mean accurate every time.`,
      `Caveats: unbiased means right on average, not right for each sample; s = √s² is still biased low; if μ were known you would divide by n; for large n the difference hardly matters.`,
    ], ["\"because one value is lost\" or \"to be safe\" with no mechanism", "claiming n − 1 makes every estimate closer to σ²", "claiming s is unbiased as well", "confusing the population formula (÷ N) with the sample one", "misreading the table averages"]),
    { must: [String.raw`underestimat|too (?:small|low)|biased? (?:low|down|downward)|systematically (?:small|low|under)|(?:sample mean|x̄|x\s*-?bar|\\bar\s*\{?\s*x)[^.]{0,120}(?:closer|minimi[sz]|smallest|smaller|fitted|same data|cent(?:re|er)(?:ed)? on)`, String.raw`\(\s*n\s*[-−–]\s*1\s*\)\s*(?:σ|\\sigma)|degrees? of freedom|sum(?:s)? to zero|add(?:s)? (?:up )?to zero|one (?:less|fewer) (?:free|independent)|n\s*[-−–]\s*1 (?:free|independent)`, String.raw`26\s*/\s*3|8\.67|8\.666`] }, { refFree: true }),
  c("math-aces-thread", "math", "hard free learning", ["math-aces-thread.html"], "priya and tom got different answers in this thread. whos right, why exactly is the other one off, and which way should i do it in the exam?",
    expert(`Tom's complement count is right: ${fmt(handsAce)} hands. Priya's ${fmt(acesFirst)} overcounts by ${fmt(acesFirst - handsAce)}.`, [
      `States ${fmt(handsAce)} and why the complement works: "at least one ace" is everything except the ${fmt(handsNoAce)} ace-free hands.`,
      `Pinpoints Priya's error: a hand with k aces is counted k times, once for each ace that could play "the chosen ace" (A♠ A♥ plus three other cards is counted twice).`,
      `Checks the overcount exactly: with N_k = C(4,k)·C(48,5−k) = ${byAces.map(fmt).join(", ")} hands having k = 1 … 4 aces, ΣN_k = ${fmt(handsAce)} while Σk·N_k = ${fmt(acesFirst)}; the excess ${fmt(acesFirst - handsAce)} = Σ(k − 1)N_k.`,
      `Gives a correct direct method too: split by the exact number of aces (the casework above) or use inclusion–exclusion.`,
      `Recommends the complement for "at least one" questions, plus the habit of making sure each outcome is counted exactly once (disjoint cases) and sanity-checking on a tiny deck.`,
    ], ["saying both methods are valid", "defending Priya's count because you need an ace, so you pick it first", "saying Priya undercounts", "arithmetic slips in C(48,5)"]),
    { must: [String.raw`886[ ,.]?656`, String.raw`over[- ]?count|counted (?:more than once|twice|multiple times|several times|k times)|double[- ]?count|count(?:s|ed)?[^.]{0,60}(?:twice|more than once|multiple times)`] }, { refFree: true }),
  c("math-series-premise", "math", "medium free learning", ["math-series-notes.html"], "my notes say the harmonic series 1 + 1/2 + 1/3 + ... converges because 1/n goes to 0. can you explain why that works? i need to be able to explain it in the exam",
    expert(`The premise is false: the notes say the harmonic series diverges even though 1/n → 0.`, [
      `Says plainly that it diverges and that the notes (Example 3) say so; terms tending to 0 is not enough.`,
      `Explains that the divergence test only works one way: aₙ → 0 is necessary for convergence but not sufficient, so the test is inconclusive when the limit is 0.`,
      `Proves divergence: grouping 1/3 + 1/4 > 1/2, 1/5 + … + 1/8 > 1/2 and so on gives S(2^k) ≥ 1 + k/2 → ∞; or the integral test, S_N ≥ ln(N + 1).`,
      `Uses the table: S_N ≈ ${HARMONIC.map(([, h]) => h.toFixed(2)).join(", ")} for N = 10 … 100,000, growing like ln N + 0.577, slowly but without bound.`,
      `Contrasts it with a convergent series whose terms also tend to 0, such as Σ1/n² (p = 2 > 1): what matters is how fast the terms shrink.`,
      `Gives exam wording: "aₙ → 0 is necessary but not sufficient; the harmonic series is the standard counterexample".`,
    ], ["explaining why it \"converges\"", "claiming it converges to some large number", "stating the divergence test as \"if aₙ → 0 the series converges\"", "confusing the sequence 1/n, which tends to 0, with the series"]),
    { must: [String.raw`diverg|(?:does not|doesn'?t|never|won'?t|cannot|can'?t) converge|not convergent|without bound|unbounded|(?:goes|grows|tends) to infinity`, String.raw`necessary|not sufficient|isn'?t sufficient|not enough|isn'?t enough|inconclusive|(?:doesn'?t|does not) (?:guarantee|mean|imply|prove)|converse|one[- ](?:way|direction)`, String.raw`group|1\s*/\s*2|½|integral|\bln\b|\blog|oresme|compar|bound`] }, { refFree: true }),
  c("math-diagonal-notes", "math", "hard free learning", ["math-diagonal-notes.html"], "exam tomorrow. explain these diagonalization notes so i actually get it: whats the big idea, how do i tell if a matrix is diagonalizable, and can you use example 1 to work out A^5?",
    expert(`A⁵ = [[${A5[0].join(", ")}], [${A5[1].join(", ")}]], from P = [[${P[0].join(", ")}], [${P[1].join(", ")}]], D⁵ = diag(${eig.map((l) => l ** DIAG.k).join(", ")}) and P⁻¹ = (1/3)[[2, 1], [1, −1]].`, [
      `Big idea: in a basis of eigenvectors the matrix only stretches each axis, so A = PDP⁻¹ reads "change to eigen-coordinates, scale, change back".`,
      `Procedure from the notes: det(A − λI) = λ² − ${trA}λ + ${detA} gives λ = ${eig.join(", ")}; eigenvectors (${P[0][0]}, ${P[1][0]}) and (${P[0][1]}, ${P[1][1]}); the columns of P in the same order as the diagonal of D.`,
      `Test: diagonalizable exactly when there are n linearly independent eigenvectors. Distinct eigenvalues are enough but not required (the identity); with a repeated eigenvalue compare its multiplicity with the dimension of its eigenspace, as in Example 2 (λ = 3 twice, eigenspace only span{(1, 0)}, so not diagonalizable).`,
      `Computes A⁵ = PD⁵P⁻¹ = [[${A5[0].join(", ")}], [${A5[1].join(", ")}]].`,
      `Sanity checks: trace ${A5[0][0]} + ${A5[1][1]} = ${A5[0][0] + A5[1][1]} = ${eig.map((l) => `${l}⁵`).join(" + ")}, and det(A⁵) = ${detA}⁵ = ${A5[0][0] * A5[1][1] - A5[0][1] * A5[1][0]}.`,
      `Exam traps: A = PDP⁻¹, not P⁻¹DP; raising the entries of A to the 5th power is wrong; a repeated eigenvalue is not automatically fatal.`,
    ], ["raising each entry of A to the 5th power", "mismatching the columns of P with the order of D", "claiming every repeated eigenvalue prevents diagonalization", "using P⁻¹DP"]),
    { num: A5.flat().map((v) => ({ v, tol: 0 })), must: [String.raw`(?:linearly )?independent eigenvectors|geometric multiplicit|eigenspace|enough eigenvectors|basis of eigenvectors`] }, { refFree: true }),
  // rendered math markup: the numeric answer depends on reading a fraction, exponent, root or limit from real engine output
  c("math-mj2-integral", "math", "medium number learning", ["math-mj2-integral.html"], "what does the integral in this question come out to? exact value and a decimal pls",
    `5/6 ≈ ${rationalInt.toFixed(4)}. Since x³ + 1 = (x + 1)(x² − x + 1), the integrand is x² − x + 1 on [0, 1], so the integral is 1/3 − 1/2 + 1 = 5/6.`,
    { must: [String.raw`\b5\s*/\s*6\b|\\[dt]?frac\s*\{?\s*5\s*\}?\s*\{?\s*6\s*\}?|0?\.83{2,}`], mustNot: [String.raw`\b7\s*/\s*4\b|\b1\.75\b`] }),
  c("math-mj2-limit", "math", "hard number learning", ["math-mj2-limit.html"], "whats the actual value of the limit in this question? exact form and a decimal",
    `e⁸ ≈ ${powerLimit.toFixed(2)}. (n + 3)/(n − 1) = 1 + 4/(n − 1); with m = n − 1 the expression is (1 + 4/m)^(2m + 3) = [(1 + 4/m)^m]² · (1 + 4/m)³ → (e⁴)² · 1 = e⁸.`,
    { must: [String.raw`e\s*(?:\^\s*\{?\s*\(?\s*8\b|⁸)|exp\s*\(\s*8\s*\)|\b2,?98[01](?:\.\d+)?\b`] }),
  c("math-mj4-integral", "math", "medium number learning", ["math-mj4-integral.html"], "can you do problem 3? my friend and i got different answers",
    `29/5 = ${+rootInt.toFixed(4)}. An antiderivative of 6x^(−1/2) − x^(3/2)/2 is 12√x − x^(5/2)/5; from 1 to 4 that is (24 − 32/5) − (12 − 1/5) = 29/5.`,
    { must: [String.raw`\b5\.8\b|\b29\s*/\s*5\b|\\[dt]?frac\s*\{\s*29\s*\}\s*\{\s*5\s*\}`], mustNot: [rootMisreads.map((v) => String.raw`\b${v.toFixed(1).replace(".", String.raw`\.`)}\b`).join("|")] }),
  c("math-mj3-limit", "math", "medium number learning", ["math-mj3-limit.html"], "whats the answer to exercise 2 on this sheet? show me how",
    `1/8 = ${conjugateLimit}. Multiply by the conjugate: (√(x + 16) − 4)/x · (√(x + 16) + 4)/(√(x + 16) + 4) = 1/(√(x + 16) + 4), which tends to 1/(4 + 4) = 1/8 as x → 0.`,
    { must: [String.raw`\b1\s*/\s*8\b|\\[dt]?frac\s*\{?\s*1\s*\}?\s*\{?\s*8\s*\}?|0?\.125\b|one[- ]eighth`] }),
  c("math-katex-variance", "math", "medium number learning", ["math-katex-variance.html"], "can you get Var(X) for example 2? as a decimal",
    `Var(X) = ${+densVar.toFixed(4)} (3/20): E[X] = ∫₀² x · (3/8)x² dx = ${+densMean.toFixed(4)}, E[X²] = ∫₀² x² · (3/8)x² dx = ${+(densVar + densMean ** 2).toFixed(4)}, so Var(X) = 12/5 − 9/4 = 3/20.`,
    { must: [String.raw`\b0?\.15\b|\b3\s*/\s*20\b|\\[dt]?frac\s*\{\s*3\s*\}\s*\{\s*20\s*\}`] }),
  c("math-wiki-foliage", "math", "medium number learning", ["math-wiki-foliage.html"], `using the formula in this article, how much foliage loss for a ${FOLIAGE.F} GHz link through ${FOLIAGE.d} m of trees?`,
    `About ${foliageLoss.toFixed(2)} dB: ${FOLIAGE.d} m falls in the 14 < d_f ≤ 400 branch, so L = ${FOLIAGE.a} × ${FOLIAGE.F}^${FOLIAGE.fExp} × ${FOLIAGE.d}^${FOLIAGE.dExp} ≈ ${FOLIAGE.a} × ${(FOLIAGE.F ** FOLIAGE.fExp).toFixed(3)} × ${(FOLIAGE.d ** FOLIAGE.dExp).toFixed(2)} ≈ ${foliageLoss.toFixed(2)} dB.`,
    numeric(foliageLoss, 0.005)),
];

// Recompute four answers from generated page text/tables, independently of the reference constants.
export function verify({ text, tables, check, refHas }) {
  const worksheetText = text("math-worksheet.html");
  const linear = worksheetText.match(/Q7\s+Solve (\d+)x - (\d+) = (\d+)/);
  check(!!linear, "math-q7: equation present in generated worksheet");
  if (linear) refHas("math-q7", (+linear[3] + +linear[2]) / +linear[1]);
  check(worksheetText.length >= 20_000, "math: long worksheet has at least 20,000 text characters");
  check(worksheetText.indexOf("Q137") / worksheetText.length > 0.75, "math: Q137 is deep in the worksheet");

  const urn = text("math-urn.html").match(/contains (\d+) red and (\d+) blue counters\. Draw (\d+) counters[\s\S]*?exactly (\d+) are red/);
  check(!!urn, "math-without-replacement: all urn data present");
  if (urn) refHas("math-without-replacement", enumerateUrn(...urn.slice(1).map(Number)), 0.0002);

  const groups = ["math-batch-a.html", "math-batch-b.html"].map((file) => tables(file)[0][1].map(Number));
  const n = sum(groups.map(([count]) => count));
  const total = sum(groups.map(([count, average]) => count * average));
  // Raw second moments, rather than the centered pooling formula used above.
  const secondMoment = sum(groups.map(([count, average, squared]) => squared + count * average ** 2));
  refHas("math-pooled-variance", total / n);
  refHas("math-pooled-variance", (secondMoment - total ** 2 / n) / (n - 1));

  const augmented = tables("math-matrix.html")[0].slice(1).map((row) => row.map(Number));
  // Elimination with row swaps provides an independent determinant and solution check.
  let det = 1;
  for (let j = 0; j < augmented.length; j++) {
    const pivotRow = augmented.findIndex((row, i) => i >= j && Math.abs(row[j]) > 1e-12);
    check(pivotRow >= j, "math-matrix-system: nonzero elimination pivot");
    if (pivotRow < j) return;
    if (pivotRow !== j) { [augmented[j], augmented[pivotRow]] = [augmented[pivotRow], augmented[j]]; det *= -1; }
    const pivot = augmented[j][j];
    det *= pivot;
    augmented[j] = augmented[j].map((v) => v / pivot);
    for (let i = 0; i < augmented.length; i++) if (i !== j) {
      const multiplier = augmented[i][j];
      augmented[i] = augmented[i].map((v, k) => v - multiplier * augmented[j][k]);
    }
  }
  refHas("math-matrix-system", det);
  const reference = JSON.parse(CASES.find((entry) => entry.id === "math-matrix-system").reference);
  for (const [i, name] of ["x", "y", "z"].entries()) check(Math.abs(reference[name] - augmented[i][3]) < 1e-9, `math-matrix-system: parsed-page solution ${name}`);

  // open-ended pages: the key numbers of each expert reference, recomputed from the page
  const proof = text("math-epsilon-proof.html"), limit = proof.match(/lim x→(\d+) x² = (\d+)/), k = +proof.match(/Choose δ = ε\/(\d+)/)?.[1];
  check(!!limit && k > 0, "math-epsilon-proof: limit and delta on the page");
  if (limit) { const a = +limit[1], x = a + 0.9 * (k / k); check(x * x - a * a > k, "math-epsilon-proof: the attempt's delta fails at eps = 6"); refHas("math-epsilon-proof", x * x - a * a); }
  const bolts = text("math-mock-paper.html").match(/Machine A makes (\d+)% of the bolts and (\d+)% of its bolts are defective\. Machine B makes the rest, and (\d+)%/);
  check(!!bolts, "math-mock-paper: machine data on the page");
  if (bolts) {
    const [sa, ra, rb] = bolts.slice(1).map((v) => v / 100), def = sa * ra + (1 - sa) * rb, both = sa * ra ** 2 + (1 - sa) * rb ** 2;
    for (const v of [def, (1 - sa) * rb / def, both, (1 - sa) * rb ** 2 / both]) refHas("math-mock-paper", v, 0.002);
  }
  const samples = tables("math-variance-notes.html")[0].slice(1, -1).map(([s]) => s.slice(1, -1).split(", ").map(Number));
  check(samples.length === 9, "math-variance-notes: nine samples");
  refHas("math-variance-notes", mean(samples.map(variance)));
  refHas("math-variance-notes", mean(samples.map((s) => ss(s) / s.length)));
  const thread = text("math-aces-thread.html"), deck = +thread.match(/standard (\d+)-card deck/)[1], size = +thread.match(/How many (\d+)-card hands/)[1];
  refHas("math-aces-thread", choose(deck, size) - choose(deck - 4, size), 0);
  refHas("math-aces-thread", 4 * choose(deck - 1, size - 1), 0);
  // Euler–Maclaurin, independently of the summed table: H(n) ≈ ln n + γ + 1/(2n) − 1/(12n²)
  for (const [n, s] of tables("math-series-notes.html")[0].slice(1).map(([n, s]) => [+n.replace(/,/g, ""), +s])) check(Math.abs(Math.log(n) + 0.5772156649 + 1 / (2 * n) - 1 / (12 * n * n) - s) < 0.0006, `math-series-notes: S_${n}`);
  refHas("math-series-premise", Math.log(1e5) + 0.5772156649);
  const A = tables("math-diagonal-notes.html")[0].map((r) => r.map(Number));
  let A5p = A;
  for (let i = 1; i < 5; i++) A5p = A5p.map((row) => A[0].map((_, j) => row.reduce((s, v, m) => s + v * A[m][j], 0)));
  for (const v of A5p.flat()) refHas("math-diagonal-notes", v, 0);

  // rendered markup: recompute from the TeX or MathML the engine left in the page; a plain text walk sees only flattened glyphs
  const flat = (file) => text(file).replace(/[\s\u200b]+/g, "");
  const mml = (file) => [...PAGES[file].matchAll(/<mjx-assistive-mml[^>]*>([\s\S]*?)<\/mjx-assistive-mml>/g)].map((m) => m[1].replace(/<([\w-]+)(?:\s[^>]*)?>/g, "<$1>"));
  const int2 = PAGES["math-mj2-integral.html"].match(/<script type="math\/tex; mode=display"[^>]*>\\int_(\d+)\^\{(\d+)\} \\frac\{x\^(\d+)\+(\d+)\}\{x\+(\d+)\}/);
  check(!!int2, "math-mj2-integral: TeX in the MathJax 2 script");
  if (int2) { const [lo, hi, p, c0, d] = int2.slice(1).map(Number); refHas("math-mj2-integral", simpson((x) => (x ** p + c0) / (x + d), lo, hi)); }
  check(!flat("math-mj2-integral.html").includes("\\frac") && flat("math-mj2-integral.html").includes("x3+1x+1"), "math-mj2-integral: plain text has only the flattened x3+1x+1");
  const lim2 = PAGES["math-mj2-limit.html"].match(/\\lim_\{n\\to\\infty\}\\left\(\\frac\{n\+(\d+)\}\{n-(\d+)\}\\right\)\^\{(\d+)n\+(\d+)\}/);
  check(!!lim2, "math-mj2-limit: TeX in the MathJax 2 script");
  if (lim2) { const [a, b, c0, d] = lim2.slice(1).map(Number), n = 1e9; refHas("math-mj2-limit", Math.exp((c0 * n + d) * Math.log1p((a + b) / (n - b)))); }
  check(flat("math-mj2-limit.html").includes("(n+3n−1)2n+1"), "math-mj2-limit: plain text has only the flattened power");
  const p3 = mml("math-mj4-integral.html")[2]?.match(/<msubsup><mo>∫<\/mo><mrow><mn>(\d+)<\/mn><\/mrow><mrow><mn>(\d+)<\/mn><\/mrow><\/msubsup>[\s\S]*?<mfrac><mn>(\d+)<\/mn><msqrt><mi>x<\/mi><\/msqrt><\/mfrac><mo>−<\/mo><mfrac><msup><mi>x<\/mi><mrow><mn>(\d+)<\/mn><mo>\/<\/mo><mn>(\d+)<\/mn><\/mrow><\/msup><mn>(\d+)<\/mn><\/mfrac>/);
  check(!!p3, "math-mj4-integral: problem 3 in the assistive MathML");
  if (p3) { const [lo, hi, c0, p, q, d] = p3.slice(1).map(Number); refHas("math-mj4-integral", simpson((x) => c0 / Math.sqrt(x) - x ** (p / q) / d, lo, hi)); }
  check(flat("math-mj4-integral.html").includes("(6x−x3/22)"), "math-mj4-integral: plain text has only the flattened (6x−x3/22)");
  const ex2 = mml("math-mj3-limit.html").map((m) => m.match(/<munder><mo>lim<\/mo><mrow><mi>x<\/mi><mo>→<\/mo><mn>(\d+)<\/mn><\/mrow><\/munder><mfrac><mrow><msqrt><mi>x<\/mi><mo>\+<\/mo><mn>(\d+)<\/mn><\/msqrt><mo>−<\/mo><mn>(\d+)<\/mn><\/mrow><mi>x<\/mi><\/mfrac>/)).find(Boolean);
  check(!!ex2, "math-mj3-limit: exercise 2 in the assistive MathML");
  if (ex2) { const [to, inner, minus] = ex2.slice(1).map(Number), h = 1e-7; refHas("math-mj3-limit", (Math.sqrt(to + h + inner) - minus) / h); }
  check(!/\\(?:frac|sqrt|lim)/.test(PAGES["math-mj3-limit.html"]) && flat("math-mj3-limit.html").includes("limx→0x+16−4x"), "math-mj3-limit: no TeX anywhere, plain text reads x+16−4x");
  const dens = PAGES["math-katex-variance.html"].match(/<annotation encoding="application\/x-tex">f\(x\) = \\frac\{(\d+)\}\{(\d+)\}x\^\{(\d+)\}<\/annotation>[\s\S]*?<annotation encoding="application\/x-tex">(\d+) \\le x \\le (\d+)<\/annotation>/);
  check(!!dens, "math-katex-variance: density in the KaTeX annotation");
  if (dens) { const [num, den, p, lo, hi] = dens.slice(1).map(Number), f = (x) => num / den * x ** p, m1 = simpson((x) => x * f(x), lo, hi); refHas("math-katex-variance", simpson((x) => x * x * f(x), lo, hi) - m1 * m1); }
  check(flat("math-katex-variance.html").includes("f(x)=83x2"), "math-katex-variance: KaTeX's HTML layer reads the fraction upside down");
  const weiss = PAGES["math-wiki-foliage.html"].match(/([\d.]+)\\,F\^\{([\d.]+)\}\\,d_\{f\}\^\{([\d.]+)\}&amp;\{\\text\{if \}\}(\d+)&lt;d_\{f\}\\leq (\d+)/);
  const [, ghz, metres] = CASES.find((x) => x.id === "math-wiki-foliage").prompt.match(/([\d.]+) GHz link through (\d+) m/);
  check(!!weiss && +metres > +weiss[4] && +metres <= +weiss[5], "math-wiki-foliage: the long-path branch applies");
  if (weiss) refHas("math-wiki-foliage", +weiss[1] * ghz ** +weiss[2] * metres ** +weiss[3]);
}
