// Saved chats in chrome.storage.local: one record per chat under "savedChat:<id>" and a small "chatIndex". Every access
// (panels, scheduled prompts) takes one lock, so two windows cannot overwrite each other and a failed read can never be
// saved back as an empty history. "chats" is the previous layout (one array): see load().

export const CHATS_KEY = "chats";
export const INDEX_KEY = "chatIndex";
export const RECORD_PREFIX = "savedChat:";
export const MAX_CHATS = 1000;
const MAX_BYTES = 32 * 1024 * 1024; // opening History reads it all: about 3 s when full
const KEEP_COPY_MS = 14 * 24 * 60 * 60_000;

const localStore = () => globalThis.chrome?.storage?.local;
const keyOf = (id) => RECORD_PREFIX + id;
const sizeOf = (value) => new Blob([JSON.stringify(value)]).size;
const timeOf = (chat) => [chat.updatedAt, chat.createdAt].find((t) => Number.isFinite(t) && t) ?? 0;
const newestFirst = (a, b) => b.updatedAt - a.updatedAt;
const isChat = (chat) => !!chat && typeof chat === "object" && typeof chat.id === "string";

/** What the index keeps of a chat: enough to order and prune without reading it. */
export const entryOf = (chat) => ({ id: chat.id, updatedAt: timeOf(chat), bytes: sizeOf(chat), disposable: !!(chat.scheduled && chat.messages?.length <= 2) });

/**
 * Newest first, at most 1000 chats and 32 MB (as one JSON array); the newest is always kept. The oldest scheduled answer
 * nobody replied to goes first; only without one, the oldest chat. Changes `entries` and returns the dropped ones.
 */
export function pruneEntries(entries) {
  entries.sort(newestFirst);
  const dropped = [];
  let bytes = entries.reduce((sum, e) => sum + e.bytes + 1, 1); // commas and brackets
  while (entries.length > 1 && (entries.length > MAX_CHATS || bytes > MAX_BYTES)) {
    const i = entries.findLastIndex((e) => e.disposable);
    const [gone] = entries.splice(i > 0 ? i : entries.length - 1, 1);
    bytes -= gone.bytes + 1;
    dropped.push(gone);
  }
  return dropped;
}

// Ids of deleted chats, so another window that still has one open does not save it back. A pruned chat is not in here.
const DELETED_KEY = "deletedChats";
const readDeleted = async (storage) => (await storage.get([DELETED_KEY]))?.[DELETED_KEY] ?? [];

let queue = Promise.resolve(); // for a context without navigator.locks (tests): orders the writes of this page only
export const locked = (name, run, locks = globalThis.navigator?.locks) => {
  if (locks) return locks.request(name, run);
  const result = queue.then(run);
  queue = result.catch(() => {});
  return result;
};

async function readArray(storage) {
  const chats = (await storage.get([CHATS_KEY]))?.[CHATS_KEY];
  if (chats === undefined) return [];
  if (!Array.isArray(chats)) throw new Error("The saved chats are not readable.");
  return chats;
}

/** 0 when there is no "chats" array. */
async function arraySize(storage) {
  if (storage.getBytesInUse) return storage.getBytesInUse(CHATS_KEY);
  const chats = (await storage.get([CHATS_KEY]))?.[CHATS_KEY];
  return chats === undefined ? 0 : sizeOf(chats);
}

// Takes what only the array has, or has newer. Never removes. False when it holds something that is not a chat.
function merge(index, records, chats) {
  const at = new Map(index.chats.map((e, i) => [e.id, i]));
  let all = true;
  for (const chat of chats) {
    if (!isChat(chat)) { all = false; continue; }
    const i = at.get(chat.id);
    if (i !== undefined && timeOf(chat) <= index.chats[i].updatedAt) continue;
    if (i === undefined) at.set(chat.id, index.chats.push(entryOf(chat)) - 1);
    else index.chats[i] = entryOf(chat);
    records[keyOf(chat.id)] = chat;
  }
  return all;
}

const isIndex = (index) => index?.version === 1 && Array.isArray(index.chats) && typeof index.legacyBytes === "number"
  && index.chats.every((e) => typeof e?.id === "string" && typeof e.bytes === "number");

/**
 * The index; call only while holding the lock. The "chats" array is copied into records and stays as a copy for going back
 * to the old version, which reads and writes only that: a changed size means it did, and is merged in. A lost index is
 * rebuilt from the records.
 */
async function load(storage) {
  const [stored, size] = await Promise.all([storage.get([INDEX_KEY]), arraySize(storage)]);
  let index = stored?.[INDEX_KEY];
  const lost = !isIndex(index);
  if (lost) {
    const deleted = await readDeleted(storage); // a record can outlive its delete when the browser stops in between
    const records = Object.entries(await storage.get(null))
      .filter(([key, chat]) => isChat(chat) && key === keyOf(chat.id) && !deleted.includes(chat.id));
    index = { version: 1, chats: records.map(([, chat]) => entryOf(chat)) };
  }
  if (!lost && size === index.legacyBytes) return index;
  const records = {};
  if (size) merge(index, records, await readArray(storage));
  index.chats.sort(newestFirst);
  index.legacyBytes = size;
  index.legacyAt = size ? Date.now() : undefined;
  await storage.set({ ...records, [INDEX_KEY]: index });
  return index;
}

const withIndex = (run, storage, locks) => locked("aisp-chats", async () => run(await load(storage)), locks);

/**
 * Lets edit(index, records) add to both, prunes, and saves them in one write. Pruned records and an expired "chats" copy
 * go only after that write succeeded. Returns the saved index; throws, leaving what was stored, when anything fails.
 */
const write = (edit, storage, locks) => withIndex(async (index) => {
  const records = {};
  let expired = false;
  if (index.legacyAt && Date.now() - index.legacyAt > KEEP_COPY_MS) {
    // One last look: the old version can change the array without changing its size.
    expired = merge(index, records, await readArray(storage));
    if (!expired) index.legacyAt = Date.now(); // else load() clears it once the copy is gone
  }
  await edit(index, records);
  const gone = pruneEntries(index.chats).map((e) => keyOf(e.id));
  for (const key of gone) delete records[key];
  await storage.set({ ...records, [INDEX_KEY]: index });
  if (expired) gone.push(CHATS_KEY);
  if (gone.length) await storage.remove(gone).catch(() => {}); // the chat is saved; a leftover is harmless
  return index;
}, storage, locks);

function put(index, records, chat) {
  const i = index.chats.findIndex((e) => e.id === chat.id);
  if (i < 0) index.chats.unshift(entryOf(chat));
  else index.chats[i] = entryOf(chat);
  records[keyOf(chat.id)] = chat;
}

async function readRecords(storage, ids) {
  const stored = await storage.get(ids.map(keyOf));
  return ids.map((id) => stored[keyOf(id)]).filter((chat) => {
    if (chat !== undefined && !isChat(chat)) throw new Error("The saved chats are not readable.");
    return chat !== undefined;
  });
}

/** The saved chats, newest first, [] when there are none yet. Throws when they cannot be read: that is not the same. */
export const readChats = (storage = localStore(), locks) =>
  withIndex((index) => readRecords(storage, index.chats.map((e) => e.id)), storage, locks);

export const readChat = (id, storage = localStore(), locks) =>
  withIndex(async (index) => index.chats.some((e) => e.id === id) ? (await readRecords(storage, [id]))[0] : undefined, storage, locks);

export const chatIds = (storage = localStore(), locks) => withIndex((index) => index.chats.map((e) => e.id), storage, locks);

/** Saves one chat. Throws an error named ChatDeletedError, saving nothing, when any window deleted it. */
export const putChat = (chat, storage = localStore(), locks) => write(async (index, records) => {
  if (!index.chats.some((e) => e.id === chat.id) && (await readDeleted(storage)).includes(chat.id)) {
    throw Object.assign(new Error("This chat was deleted."), { name: "ChatDeletedError" });
  }
  put(index, records, chat);
}, storage, locks);

/** Adds the chats whose id is not saved yet and returns the ids kept. check() may throw, under the lock, to stop it. */
export async function addChats(list, storage = localStore(), locks, check) {
  const added = [];
  const index = await write(async (index, records) => {
    const deleted = await readDeleted(storage);
    check?.();
    const have = new Set(index.chats.map((e) => e.id));
    for (const chat of list) {
      if (have.has(chat.id)) continue;
      have.add(chat.id);
      added.push(chat.id);
      index.chats.push(entryOf(chat));
      records[keyOf(chat.id)] = chat;
    }
    if (deleted.some((id) => added.includes(id))) records[DELETED_KEY] = deleted.filter((id) => !added.includes(id)); // imported again
  }, storage, locks);
  const kept = new Set(index.chats.map((e) => e.id));
  return added.filter((id) => kept.has(id));
}

/** Lets change(chat) edit one saved chat and saves it. Returns it, or undefined when there is none. */
export async function patchChat(id, change, storage = localStore(), locks) {
  let chat;
  await write(async (index, records) => {
    if (!index.chats.some((e) => e.id === id)) return;
    chat = records[keyOf(id)] ?? (await readRecords(storage, [id]))[0];
    if (!chat) return;
    change(chat);
    put(index, records, chat);
  }, storage, locks);
  return chat;
}

export const removeChat = (id, storage = localStore(), locks) => withIndex(async (index) => {
  const values = { [DELETED_KEY]: [id, ...(await readDeleted(storage)).filter((d) => d !== id)].slice(0, MAX_CHATS), [INDEX_KEY]: index };
  if (index.legacyAt) { // a deleted chat must not stay on disk in the old array either
    const chats = await readArray(storage);
    const kept = chats.filter((c) => c?.id !== id);
    if (kept.length < chats.length) {
      values[CHATS_KEY] = kept;
      index.legacyBytes -= sizeOf(chats) - sizeOf(kept); // should Chrome count differently, load() only merges once more
    }
  }
  index.chats = index.chats.filter((e) => e.id !== id);
  await storage.set(values);
  await storage.remove([keyOf(id)]).catch(() => {}); // the delete is saved; load() skips a leftover
}, storage, locks);
