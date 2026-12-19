import { test } from "node:test";
import assert from "node:assert/strict";
import { allocateSourceBudget, type BudgetSource } from "../src/docs/source-budget.js";

const pdf: BudgetSource = { id: "pdf", label: "PDF", text: "p".repeat(500_000), required: true };
const tabA: BudgetSource = { id: "a", label: "Tab A", text: "Price is $10. ".repeat(100), required: true };
const tabB: BudgetSource = { id: "b", label: "Tab B", text: "Price is $20. ".repeat(100), required: true };
const total = (r: { text: string }[]) => r.reduce((n, x) => n + x.text.length, 0);

test("100k budget: small conflicting tabs are whole, huge PDF takes the rest", () => {
  const r = allocateSourceBudget([pdf, tabA, tabB], 100_000);
  assert.deepEqual(r.map((x) => x.status), ["partial", "full", "full"]);
  assert.ok(total(r) <= 100_000 && total(r) > 95_000);
  assert.ok(r[0].text.endsWith("[truncated]"));
});

test("reversed order keeps the same coverage and input order", () => {
  const r = allocateSourceBudget([tabB, tabA, pdf], 100_000);
  assert.deepEqual(r.map((x) => x.id), ["b", "a", "pdf"]);
  assert.deepEqual(r.map((x) => x.status), ["full", "full", "partial"]);
});

test("tight budget still reserves evidence from every required source", () => {
  const r = allocateSourceBudget([pdf, tabA, tabB], 600);
  assert.ok(r.every((x) => x.excerptChars > 0));
  assert.ok(total(r) <= 600);
});

test("optional sources get nothing until required ones are served", () => {
  const opt: BudgetSource = { id: "o", label: "Opt", text: "o".repeat(1000) };
  const r = allocateSourceBudget([opt, tabA], 300);
  assert.equal(r[0].status, "omitted");
  assert.equal(r[1].status, "partial");
});

test("unreadable and omitted are reported", () => {
  const bad: BudgetSource = { id: "x", label: "Scan", required: true };
  const r = allocateSourceBudget([bad, tabA], 100_000);
  assert.equal(r[0].status, "unreadable");
  assert.match(r[0].text, /unreadable/);
});

test("zero and tiny budgets never overspend", () => {
  for (const b of [0, 1, 5, 20, 40]) {
    const r = allocateSourceBudget([pdf, tabA, tabB], b);
    assert.equal(r.length, 3);
    assert.ok(total(r) <= b, `budget ${b}`);
  }
  assert.ok(allocateSourceBudget([pdf], 0).every((x) => x.status === "omitted" && x.text === ""));
});

test("never splits a surrogate pair", () => {
  const emoji: BudgetSource = { id: "e", label: "E", text: "😀".repeat(100), required: true };
  for (let b = 20; b < 40; b++) {
    const r = allocateSourceBudget([emoji], b)[0];
    assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(r.text), `budget ${b}`);
    assert.ok(r.text.length <= b);
  }
});
