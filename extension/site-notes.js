// Per-site notes: standing user instructions sent only when a matching site is in the chat.
// Storage (chrome.storage.sync): one key per note ("sitenote:<host>" -> { host, note }).

export const SITE_NOTE_PREFIX = "sitenote:";
export const MAX_SITE_NOTE_CHARS = 1000;

const syncStore = () => globalThis.chrome?.storage?.sync;
const IPV4_RE = /^\d+\.\d+\.\d+\.\d+$/;
const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function isValidIpv4(host) {
  if (!IPV4_RE.test(host)) return false;
  return host.split(".").every((part) => {
    const n = Number(part);
    return n >= 0 && n <= 255 && String(n) === part;
  });
}

/**
 * Validates and normalizes a bare hostname (no scheme, path, query, port, or wildcards).
 * Returns { ok: true, host } or { ok: false, error }.
 */
export function validateSiteHost(rawHost) {
  const s = String(rawHost ?? "").trim().toLowerCase();
  if (!s) return { ok: false, error: "Enter a website host, such as canvas.example.edu." };
  if (s.includes("://")) return { ok: false, error: "Enter only the host name, without http:// or https://." };
  if (s.includes("@")) return { ok: false, error: "Enter only the host name, without user@." };
  if (/[/?#]/.test(s)) return { ok: false, error: "Enter only the host name, without a path or page address." };
  if (s.includes(":")) return { ok: false, error: "Enter only the host name, without a port number." };
  if (/\s/.test(s)) return { ok: false, error: "Host names cannot contain spaces." };
  if (s.includes("*")) return { ok: false, error: "Enter a host name without wildcards (*)." };
  if (s.startsWith(".") || s.endsWith(".") || s.includes("..")) {
    return { ok: false, error: "Enter a valid host name, such as example.edu." };
  }
  if (s === "localhost") return { ok: true, host: s };
  if (IPV4_RE.test(s)) {
    return isValidIpv4(s)
      ? { ok: true, host: s }
      : { ok: false, error: "Enter a valid IPv4 address or host name." };
  }
  if (s.length > 253) return { ok: false, error: "Host name is too long." };
  const parts = s.split(".");
  if (parts.length < 2) {
    return { ok: false, error: "Enter a full host name, such as example.edu." };
  }
  if (!parts.every((p) => LABEL_RE.test(p)) || !/[a-z]/.test(parts[parts.length - 1])) {
    return { ok: false, error: "Enter a valid host name, such as canvas.example.edu." };
  }
  return { ok: true, host: s };
}

/** Extracts the lowercase hostname from an http(s) URL, or "" for other URLs. */
export function hostFromUrl(url) {
  if (!url) return "";
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function normalizeSiteNoteText(raw) {
  return String(raw ?? "").trim().slice(0, MAX_SITE_NOTE_CHARS);
}

/** Reads all saved site notes from chrome.storage.sync, sorted by host. */
export async function readSiteNotes(storage = syncStore()) {
  let all = {};
  try {
    all = (await storage?.get(null)) ?? {};
  } catch {
    return [];
  }
  const notes = [];
  for (const key of Object.keys(all)) {
    if (!key.startsWith(SITE_NOTE_PREFIX)) continue;
    const val = all[key];
    const check = validateSiteHost(val?.host ?? key.slice(SITE_NOTE_PREFIX.length));
    const note = normalizeSiteNoteText(val?.note);
    if (!check.ok || !note) continue;
    notes.push({ host: check.host, note });
  }
  notes.sort((a, b) => a.host.localeCompare(b.host));
  return notes;
}

/** Validates and saves a site note under sitenote:<host>. */
export async function saveSiteNote({ host, note }, storage = syncStore()) {
  const check = validateSiteHost(host);
  if (!check.ok) throw new Error(check.error);
  const text = normalizeSiteNoteText(note);
  if (!text) throw new Error("Enter a note for this site.");
  const entry = { host: check.host, note: text };
  await storage.set({ [SITE_NOTE_PREFIX + check.host]: entry });
  return entry;
}

export async function deleteSiteNote(host, storage = syncStore()) {
  const check = validateSiteHost(host);
  const keyHost = check.ok ? check.host : String(host ?? "").trim().toLowerCase();
  await storage.remove(SITE_NOTE_PREFIX + keyHost);
}

/**
 * Finds the best matching note for a hostname or URL.
 * Exact match or subdomain ("example.edu" matches "canvas.example.edu"); longest host wins.
 */
export function matchSiteNote(hostnameOrUrl, notes) {
  const target = String(hostnameOrUrl ?? "").includes("://")
    ? hostFromUrl(hostnameOrUrl)
    : String(hostnameOrUrl ?? "").trim().toLowerCase();
  if (!target || !Array.isArray(notes) || notes.length === 0) return null;

  const targetIsIpv4 = isValidIpv4(target);
  let best = null;
  for (const entry of notes) {
    const h = entry?.host;
    if (!h || !entry?.note) continue;
    const matches = targetIsIpv4
      ? target === h
      : (target === h || target.endsWith("." + h));
    if (matches && (!best || h.length > best.host.length)) {
      best = { host: h, note: entry.note };
    }
  }
  return best;
}

/** Returns unique matching site notes for a list of tabs, at most one per matched host. */
export function matchingSiteNotesForTabs(tabs, notes) {
  const byHost = new Map();
  for (const tab of tabs ?? []) {
    const match = matchSiteNote(tab?.url, notes);
    if (match && !byHost.has(match.host)) {
      byHost.set(match.host, match);
    }
  }
  return [...byHost.values()];
}

export function formatSiteNoteBlock({ host, note }) {
  return `Notes from the user for ${host}:\n${note}`;
}

export function formatSiteNotesPromptPrefix(entries) {
  return (entries ?? []).map(formatSiteNoteBlock).join("\n\n");
}
