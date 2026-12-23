import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS, loadSettings, saveSettings, matchesSearch, applySearch, checkHelper } from "../options.js";

const el = (props = {}) => {
  const classes = new Set();
  const attrs = {};
  return {
    value: "", checked: false, disabled: false, textContent: "", hidden: false, attrs,
    classList: {
      add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
    },
    setAttribute: (k, v) => { attrs[k] = v; },
    replaceChildren() {},
    ...props,
  };
};

// Fake form: one element per setting, plus the four mode radios and the status badge.
function page({ stored = {}, failLoad = false } = {}) {
  const byId = Object.fromEntries([...Object.keys(DEFAULT_SETTINGS).filter((k) => k !== "agentMode"), "status"].map((id) => [id, el()]));
  const radios = ["read", "guide", "dryrun", "act"].map((value) => el({ value }));
  const writes = [];
  const store = { fail: () => null };
  globalThis.document = {
    getElementById: (id) => byId[id] ?? null,
    createElement: () => el(),
    querySelector: (s) => (s.includes(":checked") ? radios.find((r) => r.checked) : radios.find((r) => s.includes(`value="${r.value}"`))) ?? null,
    querySelectorAll: () => radios,
  };
  globalThis.chrome = { storage: { sync: {
    get: async (defaults) => { if (failLoad) throw new Error("boom"); return { ...defaults, ...stored }; },
    set: async (values) => { const err = store.fail(values); if (err) throw new Error(err); writes.push(values); },
  } } };
  return { byId, status: byId.status, writes, store };
}

test("only the settings that changed are written", async () => {
  const p = page({ stored: { siteDeny: "bank.com" } });
  await loadSettings();
  await saveSettings();
  assert.deepEqual(p.writes, []);
  p.byId.pcAccess.checked = true;
  await saveSettings();
  assert.deepEqual(p.writes, [{ pcAccess: true }]);
  assert.equal(p.status.textContent, "Saved");
});

test("a failed save says so, keeps the text, lets other settings through, and clears on a later good save", async (t) => {
  t.mock.method(console, "error", () => {});
  const p = page();
  await loadSettings();
  p.store.fail = (v) => ("siteDeny" in v ? "QUOTA_BYTES_PER_ITEM quota exceeded" : null);
  p.byId.siteDeny.value = "a.com\nb.com";
  await saveSettings();
  assert.match(p.status.textContent, /^Not saved: .*Never act on these sites.*too long/);
  assert.equal(p.status.attrs.role, "alert");
  assert.equal(p.byId.siteDeny.value, "a.com\nb.com");

  p.byId.pcAccess.checked = true;
  await saveSettings();
  assert.deepEqual(p.writes, [{ pcAccess: true }]);
  assert.match(p.status.textContent, /^Not saved/);

  p.byId.siteDeny.value = "a.com";
  p.store.fail = () => null;
  await saveSettings();
  assert.deepEqual(p.writes.at(-1), { siteDeny: "a.com" });
  assert.equal(p.status.textContent, "Saved");
  assert.equal(p.status.classList.contains("error"), false);
  assert.equal(p.status.attrs.role, "status");
});

test("settings are locked until the stored values have arrived", async () => {
  const p = page({ stored: { siteDeny: "bank.com" } });
  const loading = loadSettings();
  assert.equal(p.byId.siteDeny.disabled, true);
  await loading;
  assert.equal(p.byId.siteDeny.disabled, false);
  assert.equal(p.byId.siteDeny.value, "bank.com");
});

test("a change made while a save is running is not lost", async () => {
  const p = page();
  await loadSettings();
  p.byId.pcAccess.checked = true;
  const first = saveSettings();
  await null;
  p.byId.pcAccess.checked = false;
  await Promise.all([first, saveSettings()]);
  assert.equal(p.writes.at(-1).pcAccess, false);
});

test("after a failed load nothing is written and the settings are locked", async (t) => {
  t.mock.method(console, "warn", () => {});
  const p = page({ failLoad: true });
  await loadSettings();
  assert.match(p.status.textContent, /Could not load/);
  assert.equal(p.byId.siteDeny.disabled, true);
  p.byId.pcAccess.checked = true;
  await saveSettings();
  assert.deepEqual(p.writes, []);
  assert.match(p.status.textContent, /Could not load/);
});

test("search matches every word, ignoring case", () => {
  assert.ok(matchesSearch("Read replies aloud", "ALOUD read"));
  assert.ok(!matchesSearch("Read replies aloud", "read pdf"));
});

// A tree for applySearch: supports the class selectors it uses, and :not([hidden]).
const node = (cls, children = [], text = "", extra = {}) => {
  const n = el({ cls: cls.split(" "), children, ...extra });
  Object.defineProperty(n, "textContent", { get: () => text + children.map((c) => c.textContent).join(" ") });
  const all = () => children.flatMap((c) => [c, ...c.all()]);
  n.all = all;
  n.querySelectorAll = (sel) => all().filter((c) => sel.split(",").some((s) => c.cls.includes(s.trim().replace(/^\./, "").split(":")[0]) && !(s.includes(":not([hidden])") && c.hidden)));
  n.querySelector = (sel) => n.querySelectorAll(sel)[0] ?? null;
  return n;
};

test("search hides what does not match, but never an error or unsaved card, and reports no match", () => {
  const voice = node("setting", [node("setting-label", [], "Read replies aloud")]);
  const rate = node("setting", [node("setting-label", [], "Speaking rate")]);
  const card = node("card", [voice, rate]);
  const error = node("skill-error", [], "Not saved", { hidden: true });
  const skills = node("card", [node("card-title", [], "Skills"), error]);
  const schedules = node("card", [], "", { hidden: true });
  const a = node("group", [card]), b = node("group", [skills, schedules]);
  const root = node("", [a, b]);
  const off = (n) => n.classList.contains("no-match");

  assert.equal(applySearch("aloud", root), true);
  assert.deepEqual([voice, rate, card, a, skills, b].map(off), [false, true, false, false, true, true]);
  assert.equal(applySearch("zebra", root), false);
  error.hidden = false;
  assert.equal(applySearch("zebra", root), true);
  assert.deepEqual([skills, b].map(off), [false, false]);
  assert.equal(applySearch("", root), true);
  assert.deepEqual([voice, rate, card, a, skills, b].map(off), [false, false, false, false, false, false]);
  assert.equal(schedules.hidden, true);
});

test("helper status waits for a starting helper, then reports it", async () => {
  const out = el();
  globalThis.document = { getElementById: () => out };
  let calls = 0;
  globalThis.chrome = { runtime: { sendMessage: async () => ({ helperPath: ++calls > 1 ? "C:\\h.js" : null }) } };
  await checkHelper(0);
  assert.equal(out.textContent, "Connected: C:\\h.js");
  globalThis.chrome.runtime.sendMessage = async () => ({ helperPath: null });
  await checkHelper(0);
  assert.equal(out.textContent, "Not running");
});
