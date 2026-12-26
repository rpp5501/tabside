import test from "node:test";
import assert from "node:assert/strict";
import { LONG_TASKS, score, TASKS } from "./tasks.mjs";
const right = {
  "long-page": "Section 10.2.3. It is either an HTTP-date or a number of seconds.", "pdf-table": "25.4 vs 24.9, so 0.5 higher (page 9).",
  "two-tabs": "PEP 484: 29-Sep-2014, Python 3.5. PEP 604: 28-Aug-2019, Python 3.10. They are 1,794 days apart.", "book-cover": "Fiona Barton (on the cover), and 11 copies are in stock.",
  "filter-pages": "What Happened on Beale Street £25.37, The Silkworm £23.05, The Girl You Lost £12.29. Total £60.71.", "cheapest": "The Road to Little Dribbling, £23.21, 3 in stock.",
  "endless-scroll": "100 quotes, 10 by Einstein.", "find-release": "September 30, 2023: https://github.com/pallets/flask/releases/tag/3.0.0", "fill-form": "Medium, bacon and mushroom, 18:30.", "fill-cart": "The total is 1610.",
  "long-book": "Queequeg's coffin, at his own hint, in Chapter 126.", "long-pdf": "3.14 × 10²³ flops (page 46).", "long-pdfs": "GPT-3: 175 billion parameters, 300 billion tokens. Llama 2: 70B, 2.0T tokens.",
  "long-tabs": "tomllib: 3.11, PEP 680, October 24, 2022. type: 3.12, PEP 695, October 2, 2023. Free-threaded: 3.13, PEP 703, October 7, 2024.",
  "long-summary": "A new interactive interpreter, a free-threaded build, an experimental JIT.", "long-pdf-summary": "It repeats itself, has poor sample efficiency in pre-training, and keeps the biases of its data." };
const wrong = {
  "long-page": "Section 10.2.4, a date or seconds.", "pdf-table": "25.8 vs 24.9, so 0.9 higher (page 9).", "two-tabs": "29-Sep-2014 (3.5) and 28-Aug-2019 (3.10): 1,793 days.", "book-cover": "The page does not name the author. 11 copies are in stock.",
  "filter-pages": "Beale Street £25.37. Total £25.37.", "cheapest": "The Great Railway Bazaar, £30.54, 3 in stock.", "endless-scroll": "10 quotes, 1 by Einstein.", "find-release": "It came out in 2023.", "fill-form": "I was unable to set 18:30, medium, bacon, mushroom.", "fill-cart": "The total is 820.",
  "long-book": "Queequeg's coffin, in Chapter 110.", "long-pdf": "3.14E+23 flops (page 39).", "long-pdfs": "GPT-3: 175B, 300 billion tokens. Llama 2: 70B, 1.4T tokens.",
  "long-tabs": "tomllib: 3.11, PEP 680, October 24, 2022. type: 3.12, PEP 695, October 24, 2023. Free-threaded: 3.13, PEP 703, October 7, 2024.",
  "long-summary": "Many small fixes.", "long-pdf-summary": "It is large and expensive." };
test("a right answer passes and a wrong one fails, for every task", () => {
  for (const { id } of [...TASKS, ...LONG_TASKS]) { assert.ok(score(id, right[id]).pass, id); assert.ok(!score(id, wrong[id]).pass, id); }
});
test("repeating the prompt is not doing the task", () => {
  const form = TASKS.find((t) => t.id === "fill-form");
  assert.ok(!score(form.id, form.prompt, form.urls).pass);
  assert.ok(score(form.id, right[form.id], ["https://httpbin.org/post"]).pass);
});
