// Original, page-grounded math problems. All numerical references come from fixture data.
import assert from "node:assert/strict";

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
}
