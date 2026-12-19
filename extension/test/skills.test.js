import { test } from "node:test";
import assert from "node:assert/strict";
import { BUILTIN_SKILLS, loadSkills } from "../skills.js";

test("built-in skills have unique ids, a name, and a prompt or (for answer styles) instructions", () => {
  assert.equal(new Set(BUILTIN_SKILLS.map((s) => s.id)).size, BUILTIN_SKILLS.length);
  for (const s of BUILTIN_SKILLS) {
    assert.ok(s.name, s.id);
    assert.ok(s.style ? s.instructions?.length > 50 : s.prompt?.length > 20, s.id);
  }
});

test("Practice on new problems and Review this draft are offered next to the skills they extend", async () => {
  const ids = (await loadSkills()).map((s) => s.id);
  assert.ok(ids.indexOf("transfer") === ids.indexOf("refresher") + 1);
  assert.ok(ids.indexOf("review") === ids.indexOf("humanize") + 1);
  const review = BUILTIN_SKILLS.find((s) => s.id === "review").prompt;
  assert.ok(review.endsWith("\n\n{selection}"), "text typed before the slash is what gets reviewed");
  assert.match(BUILTIN_SKILLS.find((s) => s.id === "transfer").prompt, /Never state the general principle before I try it/);
});

test("table skills ask for the columns the CSV and calendar buttons need", () => {
  const prompt = (id) => BUILTIN_SKILLS.find((s) => s.id === id).prompt;
  assert.match(prompt("dates"), /Date \(YYYY-MM-DD\) \| Time \(HH:MM[^|]*\| Item \| Details/);
  assert.match(prompt("flashcards"), /Front \| Back/);
  assert.ok(prompt("extract-table").endsWith("\n\n{selection}"));
});

test("compare-tabs asks for evidence per cell and explicit unavailable states", () => {
  const prompt = BUILTIN_SKILLS.find((s) => s.id === "compare-tabs").prompt;
  assert.ok(prompt.startsWith("Compare"));
  assert.match(prompt, /\[w-<tabId>: short verbatim phrase\]/);
  assert.match(prompt, /unavailable/i);
});
