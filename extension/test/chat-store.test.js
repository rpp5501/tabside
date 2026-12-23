import { test } from "node:test";
import assert from "node:assert/strict";
import { putChat, readChats, removeChat, updateChats } from "../chat-store.js";

const chat = (id, updatedAt) => ({ id, updatedAt, messages: [{ role: "user", text: id }] });
const tick = () => new Promise((resolve) => setTimeout(resolve, 2));
function store(data, { failGet = false, failSet = false } = {}) {
  return {
    data,
    async get() { await tick(); if (failGet) throw new Error("read failed"); return structuredClone(data); },
    async set(values) { await tick(); if (failSet) throw new Error("QUOTA_BYTES quota exceeded"); Object.assign(data, structuredClone(values)); },
  };
}
const ids = (s) => s.data.chats?.map((c) => c.id);
const add = (c) => (chats) => void chats.unshift(c);

test("a failed read stops the save and leaves the stored chats alone", async () => {
  const s = store({ chats: [chat("a", 1), chat("b", 2)] }, { failGet: true });
  await assert.rejects(updateChats(add(chat("now", 9)), s, null), /read failed/);
  assert.deepEqual(ids(s), ["a", "b"]);
});

test("a stored value that is not a list is an error, not an empty history", async () => {
  await assert.rejects(readChats(store({ chats: "broken" })), /not readable/);
  assert.deepEqual(await readChats(store({})), []);
});

test("saves started together keep every chat", async () => {
  const s = store({ chats: [chat("old", 1)] });
  await Promise.all([updateChats(add(chat("one", 5)), s, null), updateChats(add(chat("two", 6)), s, null)]);
  assert.deepEqual(ids(s), ["two", "one", "old"]);
});

test("a full store is reported and the next save still runs", async () => {
  const full = store({ chats: [chat("old", 1)] }, { failSet: true });
  await assert.rejects(updateChats(add(chat("now", 9)), full, null), /quota/i);
  assert.deepEqual(ids(full), ["old"]);
  const ok = store({});
  assert.deepEqual((await updateChats(() => [chat("new", 1)], ok, null)).map((c) => c.id), ["new"]);
});

test("the browser's lock is held for the whole read and write", async () => {
  const s = store({ chats: [] }), events = [];
  const locks = { async request(name, run) { events.push(`lock ${name}`); const r = await run(); events.push("release"); return r; } };
  await updateChats(() => { events.push("change"); }, s, locks);
  assert.deepEqual(events, ["lock aisp-chats", "change", "release"]);
});

test("a chat deleted in one window is not saved back by another, but a pruned one is", async () => {
  const s = store({ chats: [chat("a", 1), chat("b", 2)] });
  await Promise.all([removeChat("a", s, null), putChat(chat("b", 3), s, null)]);
  await assert.rejects(putChat(chat("a", 9), s, null), { name: "ChatDeletedError" });
  assert.deepEqual(ids(s), ["b"]);
  await putChat(chat("pruned", 4), s, null); // open in this window, gone from the list, never deleted
  await updateChats(add(chat("a", 5)), s, null); // imported again from a file
  await putChat(chat("a", 6), s, null);
  assert.deepEqual(ids(s), ["a", "pruned", "b"]);
});
