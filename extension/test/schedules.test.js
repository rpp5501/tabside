import { test } from "node:test";
import assert from "node:assert/strict";
import { nextRun, scheduleStore } from "../schedules.js";
import { initSchedules } from "../options-schedules.js";
import { createDocument } from "./dom-harness.js";

process.env.TZ = "America/New_York";
const hourly = { type: "hourly", hours: 2 };
const daily = { type: "daily", time: "08:00" };
const fields = { name: "News", prompt: "Summarize", provider: "claude", when: hourly };

function harness() {
  let data = {}, queue = Promise.resolve();
  const locks = { request: (name, fn) => {
    assert.equal(name, "aisp-schedules");
    const result = queue.then(fn);
    queue = result.catch(() => {});
    return result;
  } };
  const storage = {
    get: async () => structuredClone(data),
    set: async values => { data = structuredClone(values); },
  };
  return { store: scheduleStore(storage, locks), data: () => data, storage };
}

test("daily follows local time through both clock changes and hourly counts elapsed hours", () => {
  const spring = Date.parse("2026-03-07T08:00:00-05:00");
  const fall = Date.parse("2026-10-31T08:00:00-04:00");
  assert.equal(nextRun(daily, spring), spring + 23 * 3_600_000);
  assert.equal(nextRun(daily, fall), fall + 25 * 3_600_000);
  assert.equal(nextRun(daily, spring - 1), spring);
  const beforeJump = Date.parse("2026-03-08T01:30:00-05:00");
  assert.equal(nextRun(hourly, beforeJump), Date.parse("2026-03-08T04:30:00-04:00"));
  const repeated = Date.parse("2026-11-01T01:30:00-04:00");
  assert.equal(nextRun({ ...daily, time: "01:30" }, repeated), repeated + 25 * 3_600_000);
});

test("overdue slots collapse to a single claim, and restart never replays it", async () => {
  const { store, data } = harness();
  await store.save(fields);
  const due = Date.now() - 7 * 3_600_000;
  data().schedules[0].nextRun = due;
  const [first, second] = await Promise.all([store.claim(), store.claim()]);
  assert.equal(first.nextRun, due + 8 * 3_600_000);
  assert.equal(second, null);
  assert.equal(await store.recover(), true);
  assert.equal(await store.claim(), null);
  assert.deepEqual(data().schedules[0].runs.map(r => r.status), ["failed"]);
});

test("manual runs preserve due times and history through edits and pause", async () => {
  const { store, data } = harness();
  const { id, nextRun } = await store.save(fields);
  await store.enable(id, false);
  for (let i = 0; i < 16; i++) {
    const claim = await store.claim(id);
    assert.equal(claim.nextRun, nextRun);
    await assert.rejects(store.remove(id));
    await store.finish(id, { status: "completed", chatId: String(i) });
  }
  await store.save({ ...fields, name: "Edited" }, id);
  const s = data().schedules[0];
  assert.equal(s.enabled, false);
  assert.equal(s.runs.length, 15);
  assert.equal(s.runs[0].chatId, "15");
  assert.equal(s.runs.at(-1).chatId, "1");
  data().schedules[0].nextRun = 1;
  assert.equal(await store.claim(), null);
  await store.enable(id, true);
  assert.ok(data().schedules[0].nextRun > Date.now());
  await store.remove(id);
  assert.deepEqual(await store.list(), []);
});

test("invalid addresses, providers, times, lengths and more than 20 schedules are rejected", async () => {
  const { store } = harness();
  for (const change of [
    { url: "file:///path" }, { url: "javascript:alert()" }, { url: "https://user:pass@host" }, { provider: "unknown" },
    { name: "a".repeat(81) }, { prompt: "b".repeat(4001) }, { when: { ...daily, time: "24:00" } },
    ...[0, 1.5, 25].map(hours => ({ when: { ...hourly, hours } })),
  ]) await assert.rejects(store.save({ ...fields, ...change }));
  await Promise.all(Array.from({ length: 20 }, () => store.save(fields)));
  await assert.rejects(store.save(fields));
  assert.equal((await store.list()).length, 20);
});

test("failed and malformed reads never overwrite the saved list, and failed claims cannot start work", async () => {
  const { store, storage, data } = harness();
  await store.save(fields);
  const original = data();
  storage.set = async () => { throw new Error("full"); };
  await assert.rejects(store.claim(original.schedules[0].id), /full/);
  assert.deepEqual(original.schedules[0].runs, []);
  let writes = 0;
  storage.set = async () => { writes++; };
  storage.get = async () => { throw new Error("unavailable"); };
  await assert.rejects(store.save(fields), /unavailable/);
  storage.get = async () => ({ schedules: {} });
  await assert.rejects(store.save(fields));
  assert.equal(writes, 0);
});

test("options start empty, keep the draft on save failure and send only an id on Retry", async t => {
  if (!globalThis.navigator?.locks) { // Node 22 has none; browsers do
    Object.defineProperty(globalThis.navigator, "locks", { configurable: true, value: { request: (_, run) => run() } });
    t.after(() => { delete globalThis.navigator.locks; });
  }
  const { storage, data } = harness();
  const doc = createDocument();
  const root = doc.createElement("section");
  root.classList = { add() {} };
  const messages = [];
  let refresh;
  globalThis.document = {
    createElement(tag) {
      const el = doc.createElement(tag);
      if (tag === "form") el.reset = () => {};
      return el;
    },
  };
  const calls = [];
  globalThis.chrome = {
    storage: {
      local: storage, onChanged: { addListener: fn => { refresh = fn; } },
      session: { set: async values => { calls.push(["set", values]); } },
    },
    runtime: { sendMessage: async msg => { messages.push(msg); return { ok: true }; } },
    windows: { getCurrent: async () => ({ id: 7 }) },
    tabs: { onAttached: { addListener() {} } },
    sidePanel: { open: async options => { calls.push(["open", options]); } },
  };
  t.after(() => {
    delete globalThis.document;
    delete globalThis.chrome;
  });
  await initSchedules(root);
  assert.equal(data().schedules, undefined);
  const form = root.querySelector(".skill-form");
  const [name, prompt, url, provider, repeat, time, hours] = form.querySelectorAll(".select-input");
  name.value = "<b>News</b>";
  prompt.value = "Summarize";
  url.value = "https://example.org/";
  provider.value = "gemini";
  repeat.value = "daily";
  repeat.onchange();
  assert.equal(hours.disabled, true);
  time.value = "08:00";
  const submit = () => form.onsubmit({ preventDefault() {} });
  const save = storage.set;
  storage.set = async () => { throw new Error("Storage full"); };
  await submit();
  assert.match(root.querySelector(".skill-error").textContent, /Storage full/);
  assert.equal(prompt.value, "Summarize");
  storage.set = save;
  await submit();
  const [s] = data().schedules;
  assert.equal(s.provider, "gemini");
  assert.deepEqual(s.when, daily);
  s.runs.push({ time: Date.now(), status: "failed", error: "Failed to load" });
  refresh({ schedules: {} }, "local");
  await new Promise(resolve => setImmediate(resolve));
  const article = root.children.flatMap(node => node.children).find(node => node.tagName === "article");
  assert.equal(article.children[0].textContent, "<b>News</b>");
  const retry = article.children.find(node => node.tagName === "details").children[1].children[0];
  await retry.onclick();
  assert.deepEqual(messages, [{ type: "run_schedule", id: s.id, lastRun: s.runs[0].time }]);

  // Only completed runs with a saved chat get "Open answer": on the last run line and in Run history.
  s.runs = [
    { time: 3000, status: "completed", chatId: "chat_new" },
    { time: 2000, status: "failed", chatId: "chat_failed", error: "no" },
    { time: 1000, status: "completed" },
  ];
  refresh({ schedules: {} }, "local");
  await new Promise(resolve => setImmediate(resolve));
  const buttons = node => node.children.flatMap(child => [...(child.textContent === "Open answer" && child.tagName === "button" ? [child] : []), ...buttons(child)]);
  const open = buttons(root);
  assert.equal(open.length, 2);
  assert.equal(open[0].attributes.get("aria-label"), `Open answer <b>News</b> from ${new Date(3000).toLocaleString()}`);
  const clicked = open[1].onclick();
  // Both calls happen inside the click itself: sidePanel.open refuses to run after an await.
  assert.deepEqual(calls.map(c => c[0]), ["open", "set"]);
  assert.deepEqual(calls[0][1], { windowId: 7 });
  const request = calls[1][1].openChatRequest;
  assert.deepEqual([request.chatId, request.windowId], ["chat_new", 7]);
  assert.ok(Date.now() - request.at < 5000);
  await clicked;
});
