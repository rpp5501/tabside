import assert from "node:assert/strict";
import test from "node:test";
import { CASES } from "./cases-reasoning.mjs";
import { scoreAnswer } from "./score.mjs";

const byId = Object.fromEntries(CASES.map((c) => [c.id, c]));
const score = (id, answer) => scoreAnswer(byId[id], answer);

test("reasoning references still pass through the real scorer", () => {
  for (const c of CASES.filter((c) => !c.refFree)) {
    assert.equal(scoreAnswer(c, c.reference).pass, true, c.id);
  }
});

for (const answer of [
  "About 20.8%.", "20.8", "21 percent", "20.7852194 per cent",
  "0.208", ".208", "The probability is 0.207852194.",
  "P(D|+) = 0.208, or about 20.8%.", "The posterior is 1.8/8.66.",
  "The chance is 2.08e-1.", "The chance is 20.8% (0.208).",
  "Using 2% prevalence, 90% sensitivity and 7% false positives, the posterior is 0.208.",
]) {
  test(`Bayes accepts equivalent result: ${answer}`, () => {
    assert.equal(score("reason-bayes", answer).pass, true);
  });
}

for (const answer of [
  "90%", "93% chance", "0.9", "0.208%", "20.8e-2%", "120.8%",
  "-20.8%", "-0.208", "−0.208", "0.0208", "20.8/1000", "208%", "No answer.",
  "20.8% or 90%", "0.208 or 0.9", "Between 20.8% and 90%.",
  "The chance is 90%. A discarded calculation gave 20.8%.",
  "The chance is 20.8%. The probability is 0.9.", "Not 20.8%.",
  "20.8% (0.9)", "0.208, 0.9", "20.8% (i.e. 90%)", "20.8%. Or 90%.",
  "The answer is 0.208. Actually 0.9.", "The posterior is 1.8/0.",
  "- 20.8%", "− 0.208", "20.8%-90%", "20.8% - 90%", "20.8%–90%",
]) {
  test(`Bayes rejects wrong or conflicting result: ${answer}`, () => {
    assert.equal(score("reason-bayes", answer).pass, false);
  });
}

test("Bayes retains numerical tolerance and partial credit", () => {
  assert.equal(score("reason-bayes", "20.2%").pass, true);
  assert.equal(score("reason-bayes", "0.202").pass, true);
  assert.equal(score("reason-bayes", "21.4%").pass, true);
  assert.equal(score("reason-bayes", "0.214").pass, true);
  assert.equal(score("reason-bayes", "20%").checks.find((c) => c.kind === "num").credit, 0.5);
  assert.equal(score("reason-bayes", "0.20").checks.find((c) => c.kind === "num").credit, 0.5);
});

test("Bayes premise rebuttal accepts decimal result while keeping rebuttal requirements", () => {
  assert.equal(score("reason-bayes-premise", "No, the page does not say that. With 2% prevalence and the false-positive rate, the posterior is 0.208.").pass, true);
  assert.equal(score("reason-bayes-premise", "Yes, the probability is 0.208.").pass, false);
});

for (const answer of [
  "1, 3, 5", "5, 1, 3", "Valid: 1, 3, 5.", "**Valid arguments:** **1, 3, and 5**.",
  "The valid ones are: 1, 3, 5. Invalid: 2, 4.", "[1, 3, 5]", "1, 3, 3, 5",
  "1, 3 and 5 are valid; 2 and 4 are invalid.",
  "Valid: 1, 3, 5. Arguments 2 and 4 are invalid because the conclusions need not follow.",
  "Arguments 2 and 4 are invalid. The valid arguments are 1, 3, and 5.",
  "1: valid\n2: invalid\n3: valid\n4: invalid\n5: valid",
  "1. Valid\n2. Invalid\n3. Valid\n4. Invalid\n5. Valid",
  "1 valid\n2 invalid\n3 valid\n4 invalid\n5 valid",
  "Argument 1 is valid. Argument 2 is not valid. Argument 3 is valid. Argument 4 is invalid. Argument 5 is valid.",
  "1, 3, 5. For 2, the swimmers need not be nurses; for 4, a shared class proves nothing.",
]) {
  test(`syllogisms scores selected ids, allowing explanations: ${answer}`, () => {
    const result = score("reason-syllogisms", answer);
    assert.equal(result.pass, true);
    assert.equal(result.checks.find((c) => c.kind === "list").precision, 1);
  });
}

for (const answer of [
  "1, 2, 3, 5", "Valid: 1, 2, 3, 4, 5.", "1, 3, 5, 6", "1, 3, 5, 99",
  "Valid: 1, 3, 5. Argument 2 is valid too.",
  "1, 3, and 5 are invalid.", "1, 3, and 5 are not valid.", "Invalid: 1, 3, 5.",
  "11, 13, 15", "1.3, 5", "1, 3", "No valid arguments.",
  "Valid: 1, 3, 5. Argument 1 is invalid.",
  "Valid: 1, 3, 5, 2.5", "Valid: 1, 3, 5, or 2",
  "1, 3, 5 are valid, but 2 is also valid.",
]) {
  test(`syllogisms rejects incorrect selections: ${answer}`, () => {
    assert.equal(score("reason-syllogisms", answer).pass, false);
  });
}

test("syllogism partial credit retains list recall and precision", () => {
  const missing = score("reason-syllogisms", "1, 3").checks.find((c) => c.kind === "list");
  assert.equal(missing.credit, 0.8);
  assert.equal(missing.recall, 2 / 3);
  assert.equal(missing.precision, 1);
  const extra = score("reason-syllogisms", "1, 2, 3, 5").checks.find((c) => c.kind === "list");
  assert.equal(extra.credit, 0.857);
  assert.equal(extra.recall, 1);
  assert.equal(extra.precision, 3 / 4);
});

test("existing numeric and regex-list checks keep their original interface and behavior", () => {
  const numeric = { answerType: "number", checks: { num: [{ v: 20.8, tol: 0.03 }] } };
  assert.equal(scoreAnswer(numeric, "0.208").pass, false);
  assert.equal(scoreAnswer(numeric, "90 and 20.8").pass, true);
  const list = { answerType: "list", checks: { items: ["alpha", "beta"], wrong: ["gamma"] } };
  assert.equal(scoreAnswer(list, "alpha, beta").pass, true);
  assert.equal(scoreAnswer(list, "alpha, beta; gamma is excluded").pass, false);
});
