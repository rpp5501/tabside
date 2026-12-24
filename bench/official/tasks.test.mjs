import test from "node:test";
import assert from "node:assert/strict";
import { score, TASKS } from "./tasks.mjs";
const right = {
  "long-page": "Section 10.2.3. It is either an HTTP-date or a number of seconds.", "pdf-table": "25.4 vs 24.9, so 0.5 higher (page 9).",
  "two-tabs": "PEP 484: 29-Sep-2014, Python 3.5. PEP 604: 28-Aug-2019, Python 3.10. They are 1,794 days apart.", "book-cover": "Fiona Barton (on the cover), and 11 copies are in stock.",
  "filter-pages": "What Happened on Beale Street £25.37, The Silkworm £23.05, The Girl You Lost £12.29. Total £60.71.", "cheapest": "The Road to Little Dribbling, £23.21, 3 in stock.",
  "endless-scroll": "100 quotes, 10 by Einstein.", "find-release": "September 30, 2023: https://github.com/pallets/flask/releases/tag/3.0.0", "fill-form": "Medium, bacon and mushroom, 18:30.", "fill-cart": "The total is 1610." };
const wrong = {
  "long-page": "Section 10.2.4, a date or seconds.", "pdf-table": "25.8 vs 24.9, so 0.9 higher (page 9).", "two-tabs": "29-Sep-2014 (3.5) and 28-Aug-2019 (3.10): 1,793 days.", "book-cover": "The page does not name the author. 11 copies are in stock.",
  "filter-pages": "Beale Street £25.37. Total £25.37.", "cheapest": "The Great Railway Bazaar, £30.54, 3 in stock.", "endless-scroll": "10 quotes, 1 by Einstein.", "find-release": "It came out in 2023.", "fill-form": "I was unable to set 18:30, medium, bacon, mushroom.", "fill-cart": "The total is 820." };
test("a right answer passes and a wrong one fails, for every task", () => {
  for (const { id } of TASKS) { assert.ok(score(id, right[id]).pass, id); assert.ok(!score(id, wrong[id]).pass, id); }
});
test("repeating the prompt is not doing the task", () => {
  const form = TASKS.find((t) => t.id === "fill-form");
  assert.ok(!score(form.id, form.prompt, form.urls).pass);
  assert.ok(score(form.id, right[form.id], ["https://httpbin.org/post"]).pass);
});
