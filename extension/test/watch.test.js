import { test } from "node:test";
import assert from "node:assert/strict";
import { normalize, hashText, clampInterval, parseVerdict, clip, decide, createWatch, MAX_WATCH_MS } from "../watch.js";

test("normalize: clocks and relative times are noise, other numbers and words are not", async () => {
  const a = normalize("Updated 5 minutes ago\n  10:15:03 PM   Score: 41 \n 2026-12-18T10:15:03Z");
  const b = normalize("Updated 7 minutes ago 11:02:59 PM Score: 41 2026-12-18T11:02:59.120+01:00");
  assert.equal(a, b);
  assert.equal(a, "Updated <ago> <time> Score: 41 <time>");
  assert.notEqual(normalize("Score: 41"), normalize("Score: 42"));
  assert.equal(normalize("A [Image 3] b [Image 4: Red shoe]"), normalize("A b [Image 7: Red shoe]")); // picture numbers shift when an advert appears
  assert.notEqual(await hashText(normalize("Grade: pending")), await hashText(normalize("Grade: 92")));
  assert.equal(await hashText("x"), await hashText("x"));
  assert.match(await hashText("x"), /^[0-9a-f]{64}$/);
});

test("clampInterval: 30 s to 30 min, junk falls back to 60 s", () => {
  assert.deepEqual([5, 30, 61.4, 99999, "120"].map(clampInterval), [30, 30, 61, 1800, 120]);
  assert.deepEqual([undefined, "abc", NaN, null].map(clampInterval).slice(0, 3), [60, 60, 60]);
});

test("parseVerdict: MET with a reason, NOT MET, markdown, and off-format replies", () => {
  assert.deepEqual(parseVerdict("MET: the grade is posted"), { met: true, reason: "the grade is posted" });
  assert.deepEqual(parseVerdict("**MET:** build is green"), { met: true, reason: "build is green" });
  assert.deepEqual(parseVerdict("Let me think.\nmet - it shows 92"), { met: true, reason: "it shows 92" });
  assert.deepEqual(parseVerdict("NOT MET"), { met: false, reason: "" });
  assert.deepEqual(parseVerdict("not met: still pending"), { met: false, reason: "" });
  assert.equal(parseVerdict("The condition is unmet."), null);
  assert.equal(parseVerdict(""), null);
  assert.equal(parseVerdict(undefined), null);
});

test("clip keeps the start and the end of long text", () => {
  const t = "a".repeat(100) + "b".repeat(100);
  const c = clip(t, 30);
  assert.ok(c.startsWith("a".repeat(20)) && c.endsWith("b".repeat(10)) && c.includes("cut"));
  assert.equal(clip("short", 30), "short");
});

const page = { condition: "the grade posts", title: "T", url: "http://x/", text: "Grade: 92" };
const mockModel = (availability, reply) => {
  const calls = { create: 0, prompt: [], destroyed: 0 };
  return { calls, availability: async () => availability, create: async () => { calls.create++; return { prompt: async (p) => { calls.prompt.push(p); return typeof reply === "function" ? reply() : reply; }, destroy: () => calls.destroyed++ }; } };
};

test("decide uses the Prompt API when it is available, and never asks the agent", async () => {
  const lm = mockModel("available", "MET: shows 92");
  const r = await decide({ ...page, languageModel: lm, askAgent: async () => assert.fail("agent asked") });
  assert.deepEqual(r, { met: true, reason: "shows 92", via: "device" });
  assert.equal(lm.calls.destroyed, 1);
  assert.match(lm.calls.prompt[0], /Condition: the grade posts[\s\S]*Grade: 92/);
});

test("decide falls back to the agent when the Prompt API is missing, unavailable, throws or answers off-format", async () => {
  const agent = async () => "NOT MET";
  for (const lm of [undefined, mockModel("unavailable", "MET: x"), mockModel("downloadable", "MET: x"), mockModel("available", () => { throw new Error("boom"); }), mockModel("available", "dunno")]) {
    assert.deepEqual(await decide({ ...page, languageModel: lm, askAgent: agent }), { met: false, reason: "", via: "agent" });
  }
  assert.equal((await decide({ ...page, askAgent: async () => "MET: ok" })).met, true);
  await assert.rejects(decide({ ...page, askAgent: async () => { throw new Error("no session"); } }), /no session/);
});

function harness(over = {}) {
  const chat = { messages: [] }, log = { said: [], met: [], notes: [], agent: 0, renders: [] };
  let text = "Grade: pending 10:00:01", t = 1000, tab = { id: 7, title: "Grades", url: "http://x/" };
  const deps = {
    getChat: () => chat, save() {}, getTab: async () => tab, readText: async () => ({ title: tab.title, url: tab.url, text }),
    reloadTab: async () => { log.reloaded = (log.reloaded ?? 0) + 1; }, busy: () => false, intervalMs: async () => 5,
    languageModel: () => undefined, askAgent: async () => { log.agent++; return /Grade: \d+/.test(text) ? "MET: posted" : "NOT MET"; },
    render: (w) => log.renders.push(w), say: (s) => log.said.push(s), noteResult: (s) => log.notes.push(s), onMet: (w, r) => log.met.push(r), now: () => t, ...over,
  };
  return { watch: createWatch(deps), chat, log, set: (s) => { text = s; }, closeTab: () => { tab = null; }, advance: (ms) => { t += ms; } };
}
const until = async (f) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(f(), "timed out"); };

test("a watch asks once per change: unchanged or clock-only changes cost nothing, NOT MET keeps watching, MET ends it", async () => {
  const h = harness();
  await h.watch.start({ tabId: 7, condition: "the grade posts" });
  await until(() => h.log.agent === 1); // the first look
  await new Promise((r) => setTimeout(r, 60)); // many ticks pass
  assert.equal(h.log.agent, 1);
  h.set("Grade: pending 10:05:44"); // only the clock moved
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(h.log.agent, 1);
  h.set("Grade: in review");
  await until(() => h.log.agent === 2);
  assert.ok(h.watch.current && h.chat.watch, "NOT MET keeps watching");
  h.set("Grade: 92");
  await until(() => h.log.met.length === 1);
  assert.deepEqual(h.log.met, ["posted"]);
  assert.equal(h.watch.current, null);
  assert.equal(h.chat.watch, undefined);
  assert.equal(h.log.renders.at(-1), null);
});

test("a watch ends on stop, on tab close, after 8 hours, and pauses while a user turn runs; reload is per watch", async () => {
  let h = harness();
  await h.watch.start({ tabId: 7, condition: "c" });
  await until(() => h.log.agent === 1);
  await h.watch.stop();
  assert.equal(h.chat.watch, undefined);
  assert.match(h.log.said.at(-1), /Stopped watching/);
  const before = h.log.agent; h.set("Grade: 1"); await new Promise((r) => setTimeout(r, 30));
  assert.equal(h.log.agent, before);

  h = harness();
  await h.watch.start({ tabId: 7, condition: "c" });
  await h.watch.tabClosed(7);
  assert.match(h.log.said.at(-1), /tab was closed/);

  h = harness({ busy: () => true });
  await h.watch.start({ tabId: 7, condition: "c" });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(h.log.agent, 0, "paused while a user turn runs");
  await h.watch.stop();

  h = harness();
  await h.watch.start({ tabId: 7, condition: "c" });
  await until(() => h.log.agent === 1);
  h.advance(MAX_WATCH_MS + 1);
  await until(() => h.chat.watch === undefined);
  assert.match(h.log.said.at(-1), /8 hours/);

  h = harness();
  await h.watch.start({ tabId: 7, condition: "c", reload: true });
  await until(() => h.log.reloaded >= 1);
  await h.watch.stop();
  h = harness(); await h.watch.start({ tabId: 7, condition: "c" }); await until(() => h.log.agent === 1);
  assert.equal(h.log.reloaded, undefined);
  await h.watch.stop();
});

test("a reopened chat resumes its saved watch without asking again when the page has not changed", async () => {
  const h = harness();
  await h.watch.start({ tabId: 7, condition: "c" });
  await until(() => h.log.agent === 1);
  const saved = JSON.parse(JSON.stringify(h.chat)); // as read back from storage
  h.watch.attach(null);
  assert.equal(h.watch.current, null);
  const h2 = harness();
  h2.chat.watch = saved.watch;
  h2.watch.attach(h2.chat);
  assert.equal(h2.log.renders.at(-1).condition, "c");
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(h2.log.agent, 0);
  await h2.watch.stop();
});
