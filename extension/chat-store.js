// Saved chats: one list in chrome.storage.local under "chats". Every writer (panels, scheduled prompts) goes through
// updateChats, so two windows cannot overwrite each other and a failed read can never be saved back as an empty history.

export const CHATS_KEY = "chats";
export const MAX_CHATS = 200;
const MAX_BYTES = 8 * 1024 * 1024;

const localStore = () => globalThis.chrome?.storage?.local;

// Drops the oldest scheduled answer nobody replied to; only without one, the oldest chat. Never the newest.
function dropOldest(chats) {
  const i = chats.findLastIndex((c) => c.scheduled && c.messages.length <= 2);
  return chats.splice(i > 0 ? i : chats.length - 1, 1)[0];
}

/** Newest first, at most 200 chats and 8 MB; the newest chat is always kept. Changes and returns the same array. */
export function pruneChats(chats) {
  chats.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
  while (chats.length > MAX_CHATS) dropOldest(chats);
  let bytes = chats.length > 1 ? new Blob([JSON.stringify(chats)]).size : 0;
  while (chats.length > 1 && bytes > MAX_BYTES) {
    // JSON array entries are separated by one ASCII comma; keep the brackets.
    bytes -= new Blob([JSON.stringify(dropOldest(chats))]).size + 1;
  }
  return chats;
}

/** The saved chats, [] when there are none yet. Throws when they cannot be read: that is not the same as having none. */
export async function readChats(storage = localStore()) {
  const chats = (await storage.get([CHATS_KEY]))?.[CHATS_KEY];
  if (chats === undefined) return [];
  if (!Array.isArray(chats)) throw new Error("The saved chats are not readable.");
  return chats;
}

let queue = Promise.resolve(); // for a context without navigator.locks (tests): orders the writes of this page only
export const locked = (name, run, locks = globalThis.navigator?.locks) => {
  if (locks) return locks.request(name, run);
  const result = queue.then(run);
  queue = result.catch(() => {});
  return result;
};

/**
 * Reads the chats, lets change(chats) edit the array or return a new one, prunes and saves. One caller at a time across
 * all extension pages. Returns the saved list. Throws when reading or saving fails; what was stored then stays as it was.
 */
export function updateChats(change, storage = localStore(), locks = globalThis.navigator?.locks) {
  return locked("aisp-chats", async () => {
    const chats = await readChats(storage);
    const next = pruneChats((await change(chats)) ?? chats);
    await storage.set({ [CHATS_KEY]: next });
    return next;
  }, locks);
}

// Ids of deleted chats, so another window that still has one open does not save it back. A pruned chat is not in here.
const DELETED_KEY = "deletedChats";
const readDeleted = async (storage) => (await storage.get([DELETED_KEY]))?.[DELETED_KEY] ?? [];

/** Saves one chat. Throws an error named ChatDeletedError, saving nothing, when any window deleted it. */
export const putChat = (chat, storage = localStore(), locks) => updateChats(async (chats) => {
  const idx = chats.findIndex((c) => c.id === chat.id);
  if (idx >= 0) { chats[idx] = chat; return; }
  if ((await readDeleted(storage)).includes(chat.id)) throw Object.assign(new Error("This chat was deleted."), { name: "ChatDeletedError" });
  chats.unshift(chat);
}, storage, locks);

export const removeChat = (id, storage = localStore(), locks) => updateChats(async (chats) => {
  await storage.set({ [DELETED_KEY]: [id, ...(await readDeleted(storage)).filter((d) => d !== id)].slice(0, MAX_CHATS) });
  return chats.filter((c) => c.id !== id);
}, storage, locks);
