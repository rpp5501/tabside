import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_CHATS, addChats, chatIds, patchChat, putChat, readChat, readChats, removeChat } from "../chat-store.js";

const DAY = 24 * 60 * 60_000;
const chat = (id, updatedAt) => ({ id, updatedAt, messages: [{ role: "user", text: id }] });
const tick = () => new Promise((resolve) => setTimeout(resolve, 2));
// Like chrome.storage.local: values are copies, set is all or nothing. Logs what was read and written.
function store(data, { failGet = false, failSet = false } = {}) {
  return {
    data, failGet, failSet, reads: [], writes: [],
    async get(keys) {
      await tick();
      if (this.failGet) throw new Error("read failed");
      this.reads.push(keys);
      return structuredClone(keys ? Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, data[k]])) : data);
    },
    async set(values) {
      await tick();
      if (this.failSet) throw new Error("QUOTA_BYTES quota exceeded");
      this.writes.push(Object.keys(values));
      Object.assign(data, structuredClone(values));
    },
    async remove(keys) { await tick(); for (const key of keys) delete data[key]; },
    async getBytesInUse(key) { await tick(); return key in data ? JSON.stringify(data[key]).length : 0; },
  };
}
const ids = (s) => s.data.chatIndex?.chats.map((c) => c.id);
const records = (s) => Object.keys(s.data).filter((k) => k.startsWith("savedChat:")).map((k) => k.slice(10)).sort();
const add = (s, ...chats) => addChats(chats, s, null);

test("the first access copies every chat into its own record and keeps the old array", async () => {
  const old = [chat("b", 2), chat("a", 1)];
  const s = store({ chats: structuredClone(old) });
  assert.deepEqual(await readChats(s, null), old);
  assert.deepEqual(s.data.chats, old);
  assert.deepEqual(records(s), ["a", "b"]);
  assert.deepEqual(s.data["savedChat:a"], old[1]);
});

test("a second access reads no other record and rewrites nothing", async () => {
  const s = store({ chats: [chat("b", 2), chat("a", 1)] });
  await chatIds(s, null);
  s.reads.length = s.writes.length = 0;
  assert.deepEqual(await readChat("a", s, null), chat("a", 1));
  assert.deepEqual(s.reads, [["chatIndex"], ["savedChat:a"]]);
  assert.deepEqual(s.writes, []);
});

test("a migration that cannot be written leaves the old array and is tried again", async () => {
  const s = store({ chats: [chat("a", 1)] }, { failSet: true });
  await assert.rejects(readChats(s, null), /quota/i);
  assert.deepEqual(s.data, { chats: [chat("a", 1)] });
  s.failSet = false;
  assert.deepEqual(await readChats(s, null), [chat("a", 1)]);
});

test("a chat deleted and then imported again survives the migration", async () => {
  const s = store({ chats: [chat("a", 1)], deletedChats: ["a"] });
  assert.deepEqual(await chatIds(s, null), ["a"]);
});

test("what the old version wrote afterwards is merged in, and a deleted chat stays deleted", async () => {
  const s = store({ chats: [chat("c", 3), chat("b", 2), chat("a", 1)] });
  await removeChat("a", s, null);
  await putChat({ ...chat("c", 30), title: "newer here" }, s, null);
  // the old version: adds "new", replies in "b" and deletes "c"
  s.data.chats = [{ ...chat("b", 9), title: "replied in the old version" }, chat("new", 8)];
  assert.deepEqual(await chatIds(s, null), ["c", "b", "new"]);
  assert.equal((await readChat("b", s, null)).title, "replied in the old version");
  assert.equal((await readChat("c", s, null)).title, "newer here");
  assert.equal(await readChat("a", s, null), undefined);
});

test("deleting a chat also removes it from the old array", async () => {
  const s = store({ chats: [chat("b", 2), chat("a", 1)] });
  await removeChat("a", s, null);
  assert.deepEqual(s.data.chats, [chat("b", 2)]);
  assert.deepEqual(records(s), ["b"]);
  s.writes.length = 0;
  await readChats(s, null);
  assert.deepEqual(s.writes, []); // its new size was recorded
});

test("the old array is removed after 14 days, after one last merge", async () => {
  const s = store({ chats: [{ ...chat("a", 1), title: "one" }] });
  await chatIds(s, null);
  s.data.chats = [{ ...chat("a", 2), title: "two" }]; // same size, so only the last look sees it
  await putChat(chat("b", 3), s, null);
  assert.ok(s.data.chats);
  s.data.chatIndex.legacyAt -= 15 * DAY;
  await putChat(chat("c", 4), s, null);
  assert.equal("chats" in s.data, false);
  assert.equal((await readChat("a", s, null)).title, "two");
  s.data.chats = [chat("back", 5)]; // the old version used once more
  assert.deepEqual(await chatIds(s, null), ["back", "c", "b", "a"]);
});

test("a lost index is rebuilt from the records", async () => {
  const s = store({ "savedChat:a": chat("a", 1), "savedChat:b": chat("b", 2), chatIndex: "broken" });
  assert.deepEqual(await readChats(s, null), [chat("b", 2), chat("a", 1)]);
});

test("a failed read writes nothing and is not an empty history", async () => {
  const s = store({ chats: [chat("a", 1)] }, { failGet: true });
  await assert.rejects(readChats(s, null), /read failed/);
  await assert.rejects(putChat(chat("now", 9), s, null), /read failed/);
  assert.deepEqual(s.data, { chats: [chat("a", 1)] });
});

test("a stored value that is not a list or a chat is an error, not an empty history", async () => {
  const s = store({ chats: "broken" });
  await assert.rejects(add(s, chat("now", 9)), /not readable/);
  assert.deepEqual(s.data, { chats: "broken" });
  const bad = store({});
  await add(bad, chat("a", 1));
  bad.data["savedChat:a"] = "broken";
  await assert.rejects(readChats(bad, null), /not readable/);
  assert.deepEqual(await readChats(store({}), null), []);
});

test("a save that fails leaves the old record and index", async () => {
  const s = store({});
  await add(s, chat("a", 1));
  const before = structuredClone(s.data);
  s.failSet = true;
  await assert.rejects(putChat(chat("a", 9), s, null), /quota/i);
  assert.deepEqual(s.data, before);
  s.failSet = false;
  await putChat(chat("b", 9), s, null);
  assert.deepEqual(ids(s), ["b", "a"]);
});

test("a save writes only that chat's record and the index", async () => {
  const s = store({});
  await add(s, chat("a", 1), chat("b", 2));
  s.reads.length = s.writes.length = 0;
  await putChat(chat("a", 3), s, null);
  assert.deepEqual(s.writes, [["savedChat:a", "chatIndex"]]);
  assert.deepEqual(s.reads, [["chatIndex"]]);
});

test("rename changes one chat; a missing one is not created", async () => {
  const s = store({});
  await add(s, chat("a", 1), chat("b", 2));
  await patchChat("a", (c) => { c.title = "renamed"; c.updatedAt = 3; }, s, null);
  assert.equal(await patchChat("nope", () => assert.fail(), s, null), undefined);
  assert.deepEqual(ids(s), ["a", "b"]);
  assert.equal(s.data["savedChat:a"].title, "renamed");
});

test("added chats skip saved ids and report only the ones kept", async () => {
  const s = store({});
  await add(s, chat("a", 5000));
  const many = Array.from({ length: MAX_CHATS + 1 }, (_, i) => chat(`n${i}`, i + 1));
  const kept = await add(s, chat("a", 9999), ...many);
  assert.equal(kept.length, MAX_CHATS - 1);
  assert.ok(!kept.includes("a") && !kept.includes("n1") && kept.includes("n2"));
  assert.equal(s.data["savedChat:a"].updatedAt, 5000);
  assert.equal(records(s).length, MAX_CHATS);
});

test("pruning removes the records of old chats over 32 MB, never the newest", async () => {
  const big = (id, t) => ({ id, updatedAt: t, messages: [{ role: "user", text: "x".repeat(12 * 1024 * 1024) }] });
  const s = store({});
  for (const [i, id] of ["a", "b", "c"].entries()) await putChat(big(id, i + 1), s, null);
  assert.deepEqual([ids(s), records(s)], [["c", "b"], ["b", "c"]]);
});

test("saves started together keep every chat", async () => {
  const s = store({ chats: [chat("old", 1)] });
  await Promise.all([putChat(chat("one", 5), s, null), putChat(chat("two", 6), s, null)]);
  assert.deepEqual(ids(s), ["two", "one", "old"]);
  assert.deepEqual(records(s), ["old", "one", "two"]);
});

test("the browser's lock is held for the whole read and write", async () => {
  const s = store({}), events = [];
  const locks = { async request(name, run) { events.push(`lock ${name}`); const r = await run(); events.push("release"); return r; } };
  await addChats([chat("a", 1)], s, locks, () => events.push("change"));
  assert.deepEqual(events, ["lock aisp-chats", "change", "release"]);
});

test("a chat deleted in one window is not saved back by another, but a pruned one is", async () => {
  const s = store({ chats: [chat("b", 2), chat("a", 1)] });
  await Promise.all([removeChat("a", s, null), putChat(chat("b", 3), s, null)]);
  await assert.rejects(putChat(chat("a", 9), s, null), { name: "ChatDeletedError" });
  assert.deepEqual(ids(s), ["b"]);
  await putChat(chat("pruned", 4), s, null); // open in this window, gone from the list, never deleted
  await add(s, chat("a", 5)); // imported again from a file
  await putChat(chat("a", 6), s, null);
  assert.deepEqual(ids(s), ["a", "pruned", "b"]);
});

test("scheduled answers make room for each other and never push out the user's own chats", async () => {
  const mine = Array.from({ length: MAX_CHATS - 50 }, (_, i) => chat(`mine${i}`, i + 1));
  const replied = { ...chat("replied", 5000), scheduled: true, messages: Array(4).fill({ role: "user", text: "x" }) };
  const s = store({ chats: [...mine, replied] });
  for (let i = 1; i <= 120; i++) await add(s, { ...chat(`run${i}`, 10000 + i), scheduled: true });
  const kept = ids(s);
  assert.equal(kept.length, MAX_CHATS);
  assert.equal(records(s).length, MAX_CHATS);
  assert.equal(kept.filter((id) => id.startsWith("mine")).length, MAX_CHATS - 50);
  assert.ok(kept.includes("replied"));
  assert.deepEqual([kept[0], kept.includes("run71"), kept.includes("run72")], ["run120", false, true]);
});

test("a delete that cannot be saved changes nothing, and one whose record stays behind does not come back", async () => {
  const s = store({ chats: [chat("a", 1), chat("b", 2)] });
  await readChats(s, null);
  const before = structuredClone(s.data), { set, remove } = s;
  s.set = async () => { throw new Error("write failed"); };
  await assert.rejects(removeChat("a", s, null), /write failed/);
  assert.deepEqual(s.data, before);
  s.set = set;
  s.remove = async () => { throw new Error("browser stopped"); };
  await removeChat("a", s, null);
  assert.deepEqual(ids(s), ["b"]);
  assert.deepEqual(records(s), ["a", "b"]);
  s.remove = remove;
  delete s.data.chatIndex;
  assert.deepEqual((await readChats(s, null)).map((c) => c.id), ["b"]);
});

test("a chat imported again after a delete is no longer treated as deleted", async () => {
  const s = store({ chats: [chat("a", 1)] });
  await removeChat("a", s, null);
  await add(s, chat("a", 2));
  assert.deepEqual(s.data.deletedChats, []);
  delete s.data.chatIndex;
  assert.deepEqual((await readChats(s, null)).map((c) => c.id), ["a"]);
});

test("an old array that could not be removed after 14 days is removed by the next save", async () => {
  const s = store({ chats: [chat("a", 1)] });
  await readChats(s, null);
  s.data.chatIndex.legacyAt -= 15 * DAY;
  const { remove } = s;
  s.remove = async () => { throw new Error("browser stopped"); };
  await putChat(chat("b", 2), s, null);
  assert.ok(s.data.chats);
  s.remove = remove;
  await putChat(chat("c", 3), s, null);
  assert.equal(s.data.chats, undefined);
  assert.deepEqual((await readChats(s, null)).map((c) => c.id), ["c", "b", "a"]);
  assert.equal(s.data.chatIndex.legacyAt, undefined);
});

test("a time that is not a number does not disturb the order", async () => {
  const s = store({ chats: [chat("text", "2026-01-01"), chat("old", 1), chat("new", 9)] });
  assert.deepEqual((await readChats(s, null)).map((c) => c.id), ["new", "old", "text"]);
});
