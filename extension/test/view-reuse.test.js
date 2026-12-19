import { test } from "node:test";
import assert from "node:assert/strict";
import { VIEW_REUSE_NOTE, imageDigest, createViewReuse } from "../view-reuse.js";

const view = (overrides = {}) => ({
  chatId: "chat-1",
  sessionId: "session-1",
  provider: "claude",
  tabId: 7,
  url: "https://example.com/video#page=3",
  mimeType: "image/jpeg",
  digest: "0".repeat(64),
  bytes: 4096,
  ...overrides,
});

function withConfirmed(...views) {
  const reuse = createViewReuse();
  for (const v of views) {
    reuse.stage(v);
    reuse.confirm();
  }
  return reuse;
}

test("an identical view is reusable only after it was confirmed", () => {
  const reuse = createViewReuse();
  reuse.stage(view());
  assert.equal(reuse.isReusable(view()), false);
  reuse.confirm();
  assert.equal(reuse.isReusable(view()), true);
});

test("VIEW_REUSE_NOTE points the model at the earlier screenshot", () => {
  assert.match(VIEW_REUSE_NOTE, /unchanged/);
  assert.match(VIEW_REUSE_NOTE, /earlier screenshot/);
});

test("imageDigest returns a stable 64-hex digest of the decoded bytes", async () => {
  const payload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString("base64");
  const digest = await imageDigest(payload);
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(await imageDigest(payload), digest);
});

test("imageDigest changes when one decoded byte changes", async () => {
  const a = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString("base64");
  const b = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 4]).toString("base64");
  assert.notEqual(await imageDigest(b), await imageDigest(a));
});

test("imageDigest decodes forgivingly, so padding and whitespace do not change it", async () => {
  const bytes = Buffer.from("screenshot bytes").toString("base64");
  const stripped = bytes.replace(/=+$/, "");
  const spaced = `${stripped.slice(0, 4)} ${stripped.slice(4)}`;
  const digest = await imageDigest(bytes);
  assert.equal(await imageDigest(stripped), digest);
  assert.equal(await imageDigest(spaced), digest);
});

test("a changed image digest makes the view not reusable", async () => {
  const before = view({ digest: await imageDigest(Buffer.from([1, 2, 3]).toString("base64")) });
  const after = view({ digest: await imageDigest(Buffer.from([1, 2, 4]).toString("base64")) });
  const reuse = withConfirmed(before);
  assert.equal(reuse.isReusable(before), true);
  assert.equal(reuse.isReusable(after), false);
});

test("any changed identifier makes the view not reusable", () => {
  const reuse = withConfirmed(view());
  for (const change of [
    { url: "https://example.com/video#page=4" },
    { tabId: 8 },
    { chatId: "chat-2" },
    { sessionId: "session-2" },
    { provider: "codex" },
    { mimeType: "image/png" },
    { bytes: 4097 },
    { digest: "1".repeat(64) },
  ]) {
    assert.equal(reuse.isReusable(view(change)), false, JSON.stringify(change));
  }
});

test("drop() forgets the staged view when nothing was confirmed before", () => {
  const reuse = createViewReuse();
  reuse.stage(view());
  reuse.drop();
  reuse.confirm();
  assert.equal(reuse.isReusable(view()), false);
});

test("drop() keeps an earlier confirmed identical view", () => {
  const reuse = withConfirmed(view());
  reuse.stage(view());
  reuse.drop();
  assert.equal(reuse.isReusable(view()), true);
});

test("drop() keeps the earlier confirmed view even when the staged one differed", () => {
  const reuse = withConfirmed(view());
  reuse.stage(view({ url: "https://example.com/video#page=4" }));
  reuse.drop();
  assert.equal(reuse.isReusable(view()), true);
  assert.equal(reuse.isReusable(view({ url: "https://example.com/video#page=4" })), false);
});

test("only the latest staged view is confirmed", () => {
  const reuse = createViewReuse();
  reuse.stage(view({ digest: "a".repeat(64) }));
  reuse.stage(view({ digest: "b".repeat(64) }));
  reuse.confirm();
  assert.equal(reuse.isReusable(view({ digest: "a".repeat(64) })), false);
  assert.equal(reuse.isReusable(view({ digest: "b".repeat(64) })), true);
});

test("confirming a staged view replaces the earlier one for the same chat and tab", () => {
  const reuse = withConfirmed(view());
  reuse.stage(view({ url: "https://example.com/video#page=4" }));
  reuse.confirm();
  assert.equal(reuse.isReusable(view()), false);
  assert.equal(reuse.isReusable(view({ url: "https://example.com/video#page=4" })), true);
});

test("confirm() with nothing staged leaves the confirmed entry alone", () => {
  const reuse = withConfirmed(view());
  reuse.confirm();
  assert.equal(reuse.isReusable(view()), true);
});

test("invalidate({ tabId }) forgets that tab in every chat", () => {
  const a = view({ chatId: "chat-1", tabId: 1 });
  const b = view({ chatId: "chat-1", tabId: 2 });
  const c = view({ chatId: "chat-2", tabId: 1 });
  const reuse = withConfirmed(a, b, c);
  reuse.invalidate({ tabId: 1 });
  assert.equal(reuse.isReusable(a), false);
  assert.equal(reuse.isReusable(c), false);
  assert.equal(reuse.isReusable(b), true);
});

test("invalidate({ chatId }) forgets that chat in every tab", () => {
  const a = view({ chatId: "chat-1", tabId: 1 });
  const b = view({ chatId: "chat-1", tabId: 2 });
  const c = view({ chatId: "chat-2", tabId: 1 });
  const reuse = withConfirmed(a, b, c);
  reuse.invalidate({ chatId: "chat-1" });
  assert.equal(reuse.isReusable(a), false);
  assert.equal(reuse.isReusable(b), false);
  assert.equal(reuse.isReusable(c), true);
});

test("invalidate({}) forgets every confirmed entry", () => {
  const a = view({ chatId: "chat-1", tabId: 1 });
  const b = view({ chatId: "chat-2", tabId: 2 });
  const reuse = withConfirmed(a, b);
  reuse.invalidate({});
  assert.equal(reuse.isReusable(a), false);
  assert.equal(reuse.isReusable(b), false);
});

test("invalidate drops a staged view in scope so it cannot be confirmed afterwards", () => {
  const reuse = createViewReuse();
  reuse.stage(view());
  reuse.invalidate({ tabId: 7 });
  reuse.confirm();
  assert.equal(reuse.isReusable(view()), false);
});

test("the store keeps at most 50 chat+tab entries, dropping the oldest", () => {
  const reuse = createViewReuse();
  for (let i = 0; i < 60; i++) {
    reuse.stage(view({ tabId: i }));
    reuse.confirm();
  }
  for (let i = 0; i < 10; i++) assert.equal(reuse.isReusable(view({ tabId: i })), false, `tab ${i} should be evicted`);
  for (let i = 10; i < 60; i++) assert.equal(reuse.isReusable(view({ tabId: i })), true, `tab ${i} should be kept`);
});
