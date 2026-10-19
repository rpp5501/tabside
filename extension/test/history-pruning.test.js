import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const panel = await readFile(new URL("../panel.js", import.meta.url), "utf8");
const source = panel.match(/^function pruneChats\(chats\) \{[\s\S]*?^\}/m)?.[0];
assert.ok(source, "test the panel's actual pruning function without starting the UI");
const loadPruner = (json = JSON) => vm.runInNewContext(`${source}\npruneChats`, { Blob, JSON: json });
const pruneChats = loadPruner();
const MAX_BYTES = 8 * 1024 * 1024;
const byteSize = value => new Blob([JSON.stringify(value)]).size;
const chat = (id, updatedAt, text = "") => ({ id, updatedAt, messages: [{ role: "assistant", text }] });

// Keep the original algorithm as an independent retention oracle.
function baselinePrune(chats) {
  chats.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
  if (chats.length > 200) chats.length = 200;
  let str = JSON.stringify(chats);
  while (chats.length > 1 && new Blob([str]).size > MAX_BYTES) {
    chats.pop();
    str = JSON.stringify(chats);
  }
  return chats;
}

test("pruning returns the same empty array", () => {
  const chats = [];
  assert.equal(pruneChats(chats), chats);
  assert.deepEqual(chats, []);
});

test("pruning keeps timestamp fallbacks, stable ties and chat state unchanged", () => {
  const saved = {
    ...chat("tie-first", 30, "Read [p. 2]."), provider: "codex", title: "Saved chat",
    remoteSessionId: "remote", docUrl: "file:///C:/paper.pdf", styles: ["adhd"],
  };
  const before = structuredClone(saved);
  const chats = [chat("missing"), chat("zero", 0), saved, chat("fallback"), chat("tie-second", 30), chat("recent", 50)];
  chats[1].createdAt = 10;
  chats[3].createdAt = 20;
  assert.equal(pruneChats(chats), chats);
  assert.deepEqual(chats.map(c => c.id), ["recent", "tie-first", "tie-second", "fallback", "zero", "missing"]);
  assert.equal(chats[1], saved);
  assert.deepEqual(saved, before);
});

test("pruning keeps the newest 200 before applying the byte limit", () => {
  const chats = Array.from({ length: 201 }, (_, i) => chat(String(i), i));
  chats[0].messages[0].text = "x".repeat(MAX_BYTES + 1);
  const expected = baselinePrune([...chats]);
  const actual = pruneChats(chats);
  assert.equal(actual.length, 200);
  assert.deepEqual(actual.map(c => c.id), Array.from({ length: 200 }, (_, i) => String(200 - i)));
  assert.deepEqual(actual, expected);
});

for (const delta of [-1, 0, 1]) test(`pruning matches the UTF-8 limit at ${delta >= 0 ? "+" : ""}${delta} bytes`, () => {
  const older = chat("older", 1, "é漢😀\ud800x\udc00\r\n\"\\");
  const newer = { ...chat("newer", 2, "😀漢é"), styles: ["adhd"], title: "Résumé" };
  const chats = [older, newer];
  newer.messages[0].text += "x".repeat(MAX_BYTES + delta - byteSize(chats));
  assert.equal(byteSize(chats), MAX_BYTES + delta);
  const expected = baselinePrune([...chats]);
  const actual = pruneChats(chats);
  assert.deepEqual(actual.map(c => c.id), delta > 0 ? ["newer"] : ["newer", "older"]);
  assert.deepEqual(actual, expected);
  assert.equal(actual[0], newer);
});

test("pruning retains one oversized newest chat intact", () => {
  const newest = chat("newest", 3, "😀".repeat(MAX_BYTES / 4 + 1));
  const chats = [chat("oldest", 1), newest, chat("older", 2)];
  const expected = baselinePrune([...chats]);
  assert.equal(pruneChats(chats), chats);
  assert.deepEqual(chats, expected);
  assert.equal(chats.length, 1);
  assert.equal(chats[0], newest);
  assert.ok(byteSize(chats) > MAX_BYTES);
});

test("removing Unicode chats leaves an exactly full archive without dropping another chat", () => {
  const newest = chat("newest", 4);
  const middle = chat("middle", 3, "Keep this chat too.");
  newest.messages[0].text = "x".repeat(MAX_BYTES - byteSize([newest, middle]));
  const chats = [chat("oldest", 1, "😀漢é\ud800x\udc00"), middle, chat("older", 2, "漢😀é"), newest];
  const expected = baselinePrune([...chats]);
  pruneChats(chats);
  assert.deepEqual(chats.map(c => c.id), ["newest", "middle"]);
  assert.deepEqual(chats, expected);
  assert.equal(byteSize(chats), MAX_BYTES);
});

test("pruning multiple chats bounds serialization to at most twice the archive size", () => {
  const chats = Array.from({ length: 12 }, (_, i) => chat(String(i), 12 - i, "漢😀".repeat(150_000)));
  const archiveChars = JSON.stringify(chats).length;
  let serializedChars = 0;
  const trackedPruner = loadPruner({
    stringify(value) {
      const text = JSON.stringify(value);
      serializedChars += text.length;
      return text;
    },
  });
  const expected = baselinePrune([...chats]);
  assert.equal(trackedPruner(chats), chats);
  assert.deepEqual(chats.map(c => c.id), expected.map(c => c.id));
  assert.ok(chats.length < 12 && chats.length > 1);
  assert.ok(serializedChars <= 2 * archiveChars, `serialized ${serializedChars} characters for a ${archiveChars}-character archive`);
});
