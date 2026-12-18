import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MEMORY_KEY,
  MEMORY_ENABLED_KEY,
  MAX_PREFERENCES,
  MAX_RECENT,
  MAX_MEMORY_ENTRY_CHARS,
  MAX_MEMORY_BLOCK_CHARS,
  normalizeMemoryEntry,
  isMemoryEnabled,
  readMemory,
  addPreference,
  addRecentTask,
  deleteMemoryEntry,
  clearMemory,
  formatMemoryBlock,
} from "../memory.js";

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    async get(keys) {
      if (Array.isArray(keys)) {
        const out = {};
        for (const k of keys) if (k in data) out[k] = structuredClone(data[k]);
        return out;
      }
      const out = { ...keys };
      for (const k of Object.keys(keys)) if (k in data) out[k] = structuredClone(data[k]);
      return out;
    },
    async set(values) {
      for (const [k, v] of Object.entries(values)) data[k] = structuredClone(v);
    },
  };
}

test("normalizeMemoryEntry trims, collapses whitespace, and caps at 200 characters", () => {
  assert.equal(normalizeMemoryEntry("  hello\n\nworld  "), "hello world");
  assert.equal(normalizeMemoryEntry("x".repeat(300)).length, MAX_MEMORY_ENTRY_CHARS);
});

test("memory is off by default and addRecentTask stores nothing when disabled", async () => {
  const sync = memoryStorage();
  const local = memoryStorage();
  assert.equal(await isMemoryEnabled(sync), false);
  const res = await addRecentTask("Summarize this page", { local, sync });
  assert.equal(res, null);
  assert.equal(local.data[MEMORY_KEY], undefined);
  assert.deepEqual(await readMemory(local), { preferences: [], recent: [] });
});

test("preferences and recent tasks cap at 12 entries each and evict oldest first", async () => {
  const sync = memoryStorage({ [MEMORY_ENABLED_KEY]: true });
  const local = memoryStorage();
  assert.equal(await isMemoryEnabled(sync), true);

  for (let i = 1; i <= 14; i++) {
    await addPreference(`pref-${i}`, local);
    await addRecentTask(`task-${i}`, { local, sync });
  }
  const mem = await readMemory(local);
  assert.equal(mem.preferences.length, MAX_PREFERENCES);
  assert.equal(mem.recent.length, MAX_RECENT);
  assert.equal(mem.preferences[0], "pref-3");
  assert.equal(mem.preferences.at(-1), "pref-14");
  assert.equal(mem.recent[0], "task-3");
  assert.equal(mem.recent.at(-1), "task-14");

  await deleteMemoryEntry("preferences", 0, local);
  assert.equal((await readMemory(local)).preferences[0], "pref-4");

  await clearMemory(local);
  assert.deepEqual(await readMemory(local), { preferences: [], recent: [] });
});

test("formatMemoryBlock renders sections in order and drops oldest recent entries first to stay within 1500 chars", () => {
  assert.equal(formatMemoryBlock({ preferences: [], recent: [] }), "");

  const onlyPrefs = formatMemoryBlock({ preferences: ["Use bullet points"], recent: [] });
  assert.equal(onlyPrefs, "What the user asked me to remember:\n- Use bullet points");

  const onlyRecent = formatMemoryBlock({ preferences: [], recent: ["Draft syllabus"] });
  assert.equal(onlyRecent, "Recent tasks:\n- Draft syllabus");

  const prefs = Array.from({ length: 6 }, (_, i) => `P${i + 1}: ` + "p".repeat(180));
  const recent = Array.from({ length: 6 }, (_, i) => `R${i + 1}: ` + "r".repeat(180));
  const block = formatMemoryBlock({ preferences: prefs, recent });
  assert.ok(block.length <= MAX_MEMORY_BLOCK_CHARS, `length was ${block.length}`);
  for (const p of prefs) assert.ok(block.includes(p), "all preferences kept before dropping any");
  assert.ok(!block.includes("R1:"), "oldest recent dropped");
  assert.ok(!block.includes("R2:"), "older recent dropped");
  assert.ok(block.includes("R6:"), "newest recent kept");

  const hugePrefs = Array.from({ length: 12 }, (_, i) => `HP${i + 1}: ` + "x".repeat(190));
  const capped = formatMemoryBlock({ preferences: hugePrefs, recent: ["should be dropped"] });
  assert.ok(capped.length <= MAX_MEMORY_BLOCK_CHARS);
  assert.ok(!capped.includes("should be dropped"));
  assert.ok(!capped.includes("HP1:"));
  assert.ok(capped.includes("HP12:"));
});
