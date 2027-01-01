import { test } from "node:test";
import assert from "node:assert/strict";
import { withPassages } from "../panel-passages.js";

const p = (text, comment = "") => ({ text, comment, from: "an earlier message in this chat" });

test("comments go with the person's words and passages stay a quote, matched by number", () => {
  const two = withPassages([p("alpha", "why?"), p("beta"), p("gamma", " shorter ")], "thanks");
  assert.equal(two.text, "1. why?\n3. shorter\n\nthanks");
  assert.equal(two.quote, "1. alpha\n\n2. beta\n\n3. gamma");
  assert.match(two.before, /these 3 passages[\s\S]*2\. From an earlier message in this chat:\n"""\nbeta\n"""/);
});

test("one passage is not numbered; none changes nothing", () => {
  const one = withPassages([p("alpha", "why?")], "");
  assert.deepEqual([one.text, one.quote], ["why?", "alpha"]);
  assert.equal(one.before, 'The user is replying to this passage from an earlier message in this chat:\n"""\nalpha\n"""');
  assert.deepEqual(withPassages([], "hi"), { text: "hi", quote: "", before: "" });
});
