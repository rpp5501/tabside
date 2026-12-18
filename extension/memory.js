// Capped local memory: user preferences and recent tasks stored locally on this computer.
// Off by default (sync key "memoryEnabled"). Data lives in chrome.storage.local under "memory".

export const MEMORY_KEY = "memory";
export const MEMORY_ENABLED_KEY = "memoryEnabled";
export const MAX_PREFERENCES = 12;
export const MAX_RECENT = 12;
export const MAX_MEMORY_ENTRY_CHARS = 200;
export const MAX_MEMORY_BLOCK_CHARS = 1500;

const syncStore = () => globalThis.chrome?.storage?.sync;
const localStore = () => globalThis.chrome?.storage?.local;

export function normalizeMemoryEntry(raw) {
  return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_MEMORY_ENTRY_CHARS);
}

function normalizeList(items, limit) {
  if (!Array.isArray(items)) return [];
  const deduped = [];
  const seen = new Set();
  for (const item of items) {
    const entry = normalizeMemoryEntry(item);
    if (!entry || seen.has(entry)) continue;
    seen.add(entry);
    deduped.push(entry);
  }
  return deduped.slice(-limit);
}

export function normalizeMemory(raw) {
  return {
    preferences: normalizeList(raw?.preferences, MAX_PREFERENCES),
    recent: normalizeList(raw?.recent, MAX_RECENT),
  };
}

export async function isMemoryEnabled(storage = syncStore()) {
  if (!storage) return false;
  try {
    const res = await storage.get({ [MEMORY_ENABLED_KEY]: false });
    return Boolean(res?.[MEMORY_ENABLED_KEY]);
  } catch {
    return false;
  }
}

export async function readMemory(storage = localStore()) {
  if (!storage) return { preferences: [], recent: [] };
  try {
    const res = await storage.get([MEMORY_KEY]);
    return normalizeMemory(res?.[MEMORY_KEY]);
  } catch {
    return { preferences: [], recent: [] };
  }
}

export async function writeMemory(memory, storage = localStore()) {
  const clean = normalizeMemory(memory);
  await storage.set({ [MEMORY_KEY]: clean });
  return clean;
}

export async function addPreference(text, storage = localStore()) {
  const entry = normalizeMemoryEntry(text);
  if (!entry) return null;
  const mem = await readMemory(storage);
  mem.preferences = [...mem.preferences.filter((p) => p !== entry), entry].slice(-MAX_PREFERENCES);
  return writeMemory(mem, storage);
}

export async function addRecentTask(text, { local = localStore(), sync = syncStore(), enabled } = {}) {
  const isOn = enabled !== undefined ? Boolean(enabled) : await isMemoryEnabled(sync);
  if (!isOn) return null;
  const entry = normalizeMemoryEntry(text);
  if (!entry) return null;
  const mem = await readMemory(local);
  mem.recent = [...mem.recent.filter((r) => r !== entry), entry].slice(-MAX_RECENT);
  return writeMemory(mem, local);
}

export async function deleteMemoryEntry(kind, index, storage = localStore()) {
  if (kind !== "preferences" && kind !== "recent") return readMemory(storage);
  const mem = await readMemory(storage);
  if (index >= 0 && index < mem[kind].length) {
    mem[kind].splice(index, 1);
    return writeMemory(mem, storage);
  }
  return mem;
}

export async function clearMemory(storage = localStore()) {
  return writeMemory({ preferences: [], recent: [] }, storage);
}

function renderSections(preferences, recent) {
  const sections = [];
  if (preferences.length > 0) {
    sections.push(`What the user asked me to remember:\n${preferences.map((p) => `- ${p}`).join("\n")}`);
  }
  if (recent.length > 0) {
    sections.push(`Recent tasks:\n${recent.map((r) => `- ${r}`).join("\n")}`);
  }
  return sections.join("\n\n");
}

/**
 * Formats the memory block for the first prompt of a new chat.
 * Capped at 1,500 characters total; drops oldest recent entries first.
 */
export function formatMemoryBlock(memory) {
  const clean = normalizeMemory(memory);
  const prefs = [...clean.preferences];
  const recent = [...clean.recent];
  let rendered = renderSections(prefs, recent);
  while (rendered.length > MAX_MEMORY_BLOCK_CHARS && recent.length > 0) {
    recent.shift();
    rendered = renderSections(prefs, recent);
  }
  while (rendered.length > MAX_MEMORY_BLOCK_CHARS && prefs.length > 0) {
    prefs.shift();
    rendered = renderSections(prefs, recent);
  }
  return rendered;
}
