import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_SITE_NOTE_CHARS,
  SITE_NOTE_PREFIX,
  validateSiteHost,
  hostFromUrl,
  readSiteNotes,
  saveSiteNote,
  deleteSiteNote,
  matchSiteNote,
  matchingSiteNotesForTabs,
  formatSiteNoteBlock,
  formatSiteNotesPromptPrefix,
} from "../site-notes.js";

function memorySyncStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    async get(keys) {
      if (keys === null || keys === undefined) return { ...data };
      if (Array.isArray(keys)) {
        const out = {};
        for (const k of keys) if (k in data) out[k] = data[k];
        return out;
      }
      const out = { ...keys };
      for (const k of Object.keys(keys)) if (k in data) out[k] = data[k];
      return out;
    },
    async set(values) {
      Object.assign(data, values);
    },
    async remove(key) {
      delete data[key];
    },
  };
}

test("validateSiteHost accepts valid bare hosts and normalizes case", () => {
  assert.deepEqual(validateSiteHost("example.edu"), { ok: true, host: "example.edu" });
  assert.deepEqual(validateSiteHost("  Canvas.EXAMPLE.EDU "), { ok: true, host: "canvas.example.edu" });
  assert.deepEqual(validateSiteHost("127.0.0.1"), { ok: true, host: "127.0.0.1" });
  assert.deepEqual(validateSiteHost("localhost"), { ok: true, host: "localhost" });
  assert.deepEqual(validateSiteHost("my-site.co.uk"), { ok: true, host: "my-site.co.uk" });
});

test("validateSiteHost rejects schemes, paths, ports, wildcards, and malformed hosts", () => {
  const bad = [
    "",
    "   ",
    "https://example.edu",
    "http://canvas.example.edu/courses",
    "example.edu/courses",
    "example.edu?a=1",
    "example.edu#top",
    "example.edu:8080",
    "*.example.edu",
    ".example.edu",
    "example.edu.",
    "example..edu",
    "bad host",
    "user@example.edu",
    "notahost",
    "999.0.0.1",
    "foo.123",
  ];
  for (const h of bad) {
    const res = validateSiteHost(h);
    assert.equal(res.ok, false, `expected invalid host: ${JSON.stringify(h)}`);
    assert.ok(res.error.length > 5);
  }
});

test("hostFromUrl extracts http/https hostnames and ignores internal schemes", () => {
  assert.equal(hostFromUrl("https://Canvas.EXAMPLE.edu/courses/1"), "canvas.example.edu");
  assert.equal(hostFromUrl("http://127.0.0.1:54321/site/alpha.html"), "127.0.0.1");
  assert.equal(hostFromUrl("chrome://extensions"), "");
  assert.equal(hostFromUrl("file:///C:/paper.pdf"), "");
  assert.equal(hostFromUrl("not a url"), "");
});

test("matchSiteNote matches exact or subdomain and prefers longest host", () => {
  const notes = [
    { host: "example.edu", note: "General note" },
    { host: "canvas.example.edu", note: "List due dates first" },
    { host: "127.0.0.1", note: "Local fixture note" },
  ];
  assert.deepEqual(matchSiteNote("https://canvas.example.edu/courses", notes), { host: "canvas.example.edu", note: "List due dates first" });
  assert.deepEqual(matchSiteNote("sub.canvas.example.edu", notes), { host: "canvas.example.edu", note: "List due dates first" });
  assert.deepEqual(matchSiteNote("https://portal.example.edu/", notes), { host: "example.edu", note: "General note" });
  assert.equal(matchSiteNote("https://evilexample.edu/", notes), null);
  assert.deepEqual(matchSiteNote("http://127.0.0.1:4123/site/alpha.html", notes), { host: "127.0.0.1", note: "Local fixture note" });
});

test("saveSiteNote enforces 1000-character cap and uses sitenote:<host> keys", async () => {
  const storage = memorySyncStorage();
  const longNote = "a".repeat(1500);
  const saved = await saveSiteNote({ host: "Canvas.EXAMPLE.edu", note: longNote }, storage);
  assert.equal(saved.host, "canvas.example.edu");
  assert.equal(saved.note.length, MAX_SITE_NOTE_CHARS);
  assert.deepEqual(storage.data[`${SITE_NOTE_PREFIX}canvas.example.edu`], {
    host: "canvas.example.edu",
    note: "a".repeat(1000),
  });

  await assert.rejects(() => saveSiteNote({ host: "example.edu", note: "   " }, storage), /Enter a note/);
  const list = await readSiteNotes(storage);
  assert.equal(list.length, 1);

  await deleteSiteNote("canvas.example.edu", storage);
  assert.deepEqual(await readSiteNotes(storage), []);
});

test("matchingSiteNotesForTabs deduplicates by matched host and formats prompt block", () => {
  const notes = [
    { host: "example.edu", note: "Be concise" },
    { host: "example.com", note: "Cite links" },
  ];
  const tabs = [
    { url: "https://canvas.example.edu/a" },
    { url: "https://portal.example.edu/b" },
    { url: "https://example.com/page" },
  ];
  const matched = matchingSiteNotesForTabs(tabs, notes);
  assert.deepEqual(matched, [
    { host: "example.edu", note: "Be concise" },
    { host: "example.com", note: "Cite links" },
  ]);
  assert.equal(formatSiteNoteBlock(matched[0]), "Notes from the user for example.edu:\nBe concise");
  assert.equal(
    formatSiteNotesPromptPrefix(matched),
    "Notes from the user for example.edu:\nBe concise\n\nNotes from the user for example.com:\nCite links",
  );
});
