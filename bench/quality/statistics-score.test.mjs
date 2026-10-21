import assert from "node:assert/strict";
import test from "node:test";
import { CASES } from "./cases.mjs";
import { numbers, numCredit, scoreAnswer, tiers, lengthControl } from "./score.mjs";

test("numeric signs survive ASCII and Unicode minus, including currencies", () => {
  for (const answer of ["x = -11", "x = −11", "x = − 11", "answer: -$11", "€-11"]) {
    assert.deepEqual(numbers(answer), [-11], answer);
    assert.equal(numCredit(answer, { v: 11, tol: 0 }), 0, answer);
    assert.equal(numCredit(answer, { v: -11, tol: 0 }), 1, answer);
  }
  assert.deepEqual(numbers("−1,240.50 and -2.408,55 and −1 527,44"), [-1240.5, -2408.55, -1527.44]);
  assert.deepEqual(numbers("-1,240"), [-1240, -1.24]);
});

test("numeric checks credit the stated result, not any matching number", () => {
  for (const [answer, v, credit] of [
    ["The answer is not 5. It is 4.", 5, 0], ["The answer is not 5. It is 4.", 4, 1],
    ["5 is wrong; it's 4.", 5, 0], ["~~5~~ 4", 5, 0], ["x ≠ 5, so x = 4", 5, 0], ["It isn't 5.", 5, 0],
    ["I first got 5, but actually it is 4.", 5, 0], ["The answer is 5 — actually 4.", 5, 0], ["Final answer: 4", 5, 0],
    ["x = 11, and after the check x = −11", 11, 0], ["2x + 11 = −11, so x = −11", 11, 0],
    ["**x = 11**", 11, 1], ["2x = 22, so x = 11", 11, 1], ["x = 11. Check: 2x = 22 ✓", 11, 1],
    ["It takes 47 minutes. Other crossings take 30 and 55 minutes.", 47, 1], ["23 singers (founded in 1931).", 23, 1],
    ["Therefore you need 675 g lentils and 1.8 L stock.", 675, 1], ["Lentils: 675 g. Stock: 1.8 L.", 1.8, 1],
    ["You scored 3/5.", 3, 1], ["+20.1%", 20.1, 1], ["not only 5 but 6", 5, 1],
    ["4 × $13.99 = $55.96", 13.99, 0], ["4 × $13.99 = $55.96", 55.96, 1],
  ]) assert.equal(numCredit(answer, { v, tol: 0 }), credit, answer);
});

test("math-q7 rejects the wrong sign", () => {
  const c = CASES.find((c) => c.id === "math-q7");
  assert.equal(scoreAnswer(c, "x = 11").pass, true);
  for (const answer of ["x = -11", "x = −11"]) {
    assert.equal(scoreAnswer(c, answer).score, 0);
    assert.equal(scoreAnswer(c, answer).pass, false);
  }
});

test("dates, hyphenated names and ranges retain unsigned component numbers", () => {
  for (const [answer, expected] of [
    ["2026-11-17", [2026, 11, 17]],
    ["TR-9 and Q-11", [9, 11]],
    ["5-7 days; 5 - 7 days; 5–7 days", [5, 7, 5, 7, 5, 7]],
    ["−5 to −3", [-5, -3]],
    ["€1,240.50 and 2.408,55 and 1 527,44", [1240.5, 2408.55, 1527.44]],
    ["about seven years", [7]],
  ]) assert.deepEqual(numbers(answer), expected, answer);
});

test("tiers separate a significant negative paired difference despite overall ordering", () => {
  const result = tiers({ A: { shared: 0, onlyA: 1, onlyA2: 1 }, B: { shared: 0.5, onlyB: 0 } }, (id) => id);
  assert.equal(result.diffs.B.lo, -0.5);
  assert.equal(result.diffs.B.hi, -0.5);
  assert.notEqual(result.tier.A, result.tier.B);
});

test("tiers join zero-containing intervals and separate significant positive differences", () => {
  const result = tiers({ A: { one: 1, two: 0 }, B: { one: 0, two: 1 }, C: { one: 0, two: 0 } }, (id) => id);
  assert.equal(result.tier.A, result.tier.B);
  const separated = tiers({ A: { one: 1 }, B: { one: 0 } }, (id) => id);
  assert.notEqual(separated.tier.A, separated.tier.B);
  const tied = tiers({ A: { one: 1 }, B: { one: 1 } }, (id) => id);
  assert.equal(tied.tier.A, tied.tier.B);
});

test("Bonferroni covers the maximum unordered pair count of nonempty systems", () => {
  const systems = { A: { c: 1 }, B: { c: 0.8 }, C: { c: 0.6 }, D: { c: 0.4 }, empty: {} };
  assert.equal(tiers(systems, (id) => id).alpha, 0.05 / 6);
  assert.equal(tiers({ A: { c: 1 } }, (id) => id).alpha, 0.05);
  assert.equal(tiers({}, (id) => id).alpha, 0.05);
});

test("length control does not invent an effect from case difficulty and unequal length spreads", () => {
  const rows = [
    { caseId: "easy", words: 100, y: 5 }, { caseId: "easy", words: 200, y: 5 },
    { caseId: "hard", words: 10, y: 1 }, { caseId: "hard", words: 1000, y: 1 },
  ];
  const lc = lengthControl(rows);
  assert.equal(lc.beta, 0);
  for (const r of rows) assert.equal(lc.adjust(r), r.y);
});

test("length control estimates within-case covariance and ignores case score offsets", () => {
  const rows = [
    { caseId: "a", words: 9, y: 10 }, { caseId: "a", words: 99, y: 12 },
    { caseId: "b", words: 0, y: 100 }, { caseId: "b", words: 999, y: 106 },
  ];
  const lc = lengthControl(rows);
  assert.ok(Math.abs(lc.beta - 2 / Math.log(10)) < 1e-12);
  assert.ok(Math.abs(lc.adjust(rows[0]) - lc.adjust(rows[1])) < 1e-12);
  assert.ok(Math.abs(lc.adjust(rows[2]) - lc.adjust(rows[3])) < 1e-12);
  const shifted = rows.map((r) => ({ ...r, y: r.y + (r.caseId === "a" ? 500 : -300) }));
  assert.ok(Math.abs(lengthControl(shifted).beta - lc.beta) < 1e-12);
  assert.ok(lc.adjust(rows[2]) > 5, "the generic API must not clamp to a judge-specific scale");
});

test("length control leaves empty and unidentifiable fits unchanged", () => {
  const row = { caseId: "new", words: 20, y: 0.6 };
  const empty = lengthControl([]);
  assert.equal(empty.beta, 0);
  assert.equal(empty.adjust(row), row.y);
  const rows = [{ caseId: "a", words: 10, y: 1 }, { caseId: "a", words: 10, y: 5 }, { caseId: "b", words: 100, y: 3 }];
  const lc = lengthControl(rows);
  assert.equal(lc.beta, 0);
  for (const r of rows) assert.equal(lc.adjust(r), r.y);
});
