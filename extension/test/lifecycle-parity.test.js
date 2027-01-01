import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { createDocument, serialize } from "./dom-harness.js";
import { renderMarkdown, safeUrl, mathReady, copyFrom, CITATION_ALIAS_KEY, WEB_SOURCE_STATUSES, isValidWebSourceKey, safeWebSourceUrl } from "../markdown.js";
import { frameDiff, FRAME_DIFF_THRESHOLD, FRAME_THUMB_WIDTH, FRAME_THUMB_HEIGHT } from "../frame-gate.js";
import { describeOutgoing, fileKinds, readingLabel, tabTexts } from "../outgoing.js";
import { createVoiceController } from "../voice.js";
import { splitSiteLessons } from "../site-notes.js";
import { createRoutinesUi } from "../panel-routines.js";
import { createPassagesUi, quoted, withPassages } from "../panel-passages.js";
import * as taskState from "../task-state.js";
import * as localPdf from "../local-pdf.js";
import { VIEW_REUSE_NOTE, imageDigest, createViewReuse } from "../view-reuse.js";
import { isUiHelpQuestion } from "../ui-help.js";
import { addChats, patchChat, putChat, readChat, readChats, removeChat } from "../chat-store.js";
await mathReady;

const source = (await readFile(new URL("../panel.js", import.meta.url), "utf8")).replace(/^import .*$/gm, "");
const tick = () => new Promise(resolve => setImmediate(resolve));

// Exercise the panel through its port and DOM callbacks, without a browser or private state mutations.
async function panel(extra = {}) {
  const document = createDocument();
  globalThis.document = document;
  const sent = [], callbacks = {}, timers = new Map(), saved = {};
  let timer = 0;
  const port = {
    postMessage: message => sent.push(message),
    onMessage: { addListener: callback => { callbacks.message = callback; } },
    onDisconnect: { addListener: callback => { callbacks.disconnect = callback; } },
  };
  await vm.runInNewContext(`(async () => { ${source}\n})()`, {
    chrome: {
      runtime: { connect: () => port }, tabs: { query: async () => [] },
      storage: { local: { get: async () => saved, set: async values => Object.assign(saved, values) } },
    },
    document, console, renderMarkdown, safeUrl, mathReady, copyFrom, CITATION_ALIAS_KEY, WEB_SOURCE_STATUSES, isValidWebSourceKey, safeWebSourceUrl, createVoiceController, tabShowsVisualMedia: async () => false, URLSearchParams, Blob,
    addChats, patchChat, putChat, readChat, readChats, removeChat, structuredClone, localStorage: { getItem: (key) => key === "dataConsent" ? "yes" : null, setItem() {}, removeItem() {} },
    frameDiff, FRAME_DIFF_THRESHOLD, FRAME_THUMB_WIDTH, FRAME_THUMB_HEIGHT, describeOutgoing, fileKinds, readingLabel, tabTexts,
    hostFromUrl: () => "", readSiteNotes: async () => [], matchingSiteNotesForTabs: () => [], formatSiteNotesPromptPrefix: () => "",
    isMemoryEnabled: async () => false, readMemory: async () => ({}), addRecentTask: async () => {}, formatMemoryBlock: () => "",
    createSiteNoteEditor: () => ({ open() {}, close() {} }), openRememberForm: () => {}, actChip: () => () => {},
    splitSiteLessons, createRoutinesUi, createPassagesUi, quoted, withPassages, executeTool: async () => { throw new Error("no tools here"); }, endTakeover: async () => {},
    ...taskState, ...localPdf, VIEW_REUSE_NOTE, imageDigest, createViewReuse, isUiHelpQuestion,
    addEventListener() {}, location: { search: "" }, window: { addEventListener() {} },
    setTimeout: (fn, ms) => { timers.set(++timer, { fn, ms }); return timer; },
    clearTimeout: id => timers.delete(id),
    ...extra,
  });
  const receive = async message => { callbacks.message(message); await tick(); };
  const start = async (sessionId = "active") => {
    await receive({ type: "providers", providers: ["claude", "codex", "gemini"].map(id => ({ id, installed: true, signIn: "signed_in" })) });
    await receive({ type: "session_started", provider: "claude", sessionId, remoteSessionId: `remote-${sessionId}` });
    await receive({ type: "session_config", sessionId, options: [{ id: "model", currentValue: "small", options: [{ value: "small", name: "Small" }, { value: "large", name: "Large" }] }] });
  };
  const submit = async text => {
    document.getElementById("input").value = text;
    document.getElementById("composer").listeners.get("submit")({ preventDefault() {} });
    await tick();
  };
  const redraw = () => { for (const [id, value] of [...timers]) { timers.delete(id); value.fn(); } };
  return { document, sent, receive, start, submit, redraw, disconnect: callbacks.disconnect };
}

test("late session events cannot add messages, permissions, documents, settings or errors to the replacement chat", async () => {
  const h = await panel();
  await h.start("old");
  h.document.getElementById("providers").children[1].onclick();
  await h.receive({ type: "session_started", provider: "codex", sessionId: "new", remoteSessionId: "remote-new" });
  const before = serialize(h.document.getElementById("messages"));
  for (const message of [
    { type: "text_delta", text: "STALE TEXT" },
    { type: "thought_delta", text: "STALE THOUGHT" },
    { type: "tool_status", callId: "stale-tool", title: "STALE TOOL", status: "in_progress" },
    { type: "permission_request", requestId: "stale-permission", title: "STALE PERMISSION" },
    { type: "document_ready", source: "https://example.test/stale.pdf", title: "STALE DOCUMENT", pages: 3 },
    { type: "session_config", options: [{ id: "stale", currentValue: "x", options: [] }] },
    { type: "error", message: "STALE ERROR" },
    { type: "turn_done", stopReason: "cancelled" },
  ]) await h.receive({ ...message, sessionId: "old" });
  h.redraw();
  assert.equal(serialize(h.document.getElementById("messages")), before);
  assert.equal(h.document.getElementById("settings").hidden, true);
  assert.equal(h.document.getElementById("banner-text").textContent.includes("STALE"), false);
  await h.submit("new chat still works");
  assert.equal(h.sent.at(-1).type, "prompt");
  assert.equal(h.sent.at(-1).sessionId, "new");
});

test("a configuration failure returns a waiting prompt to the composer so it can be retried", async () => {
  const h = await panel();
  await h.start();
  const model = h.document.getElementById("settings").children[0].children[1];
  model.value = "large";
  model.onchange();
  await h.submit("keep my unsent question");
  assert.equal(h.sent.filter(message => message.type === "prompt").length, 0);
  await h.receive({ type: "error", sessionId: "active", message: "Could not set model: unavailable" });
  assert.equal(h.document.getElementById("banner-text").textContent, "Could not set model: unavailable");
  assert.equal(h.document.getElementById("send").hidden, false);
  assert.equal(h.document.getElementById("input").value, "keep my unsent question");
  assert.equal(Boolean(h.document.getElementById("settings").children[0].children[1].disabled), false);
  await h.submit("keep my unsent question");
  assert.equal(h.sent.filter(message => message.type === "prompt").length, 1);
});

test("background disconnection ends a busy permission card and requires reopening before another send", async () => {
  const h = await panel();
  await h.start();
  await h.submit("permission please");
  await h.receive({ type: "permission_request", sessionId: "active", requestId: "permission", title: "Navigate the page" });
  const card = h.document.getElementById("messages").querySelector(".perm");
  assert.ok(card);
  h.disconnect();
  assert.equal(h.document.getElementById("send").hidden, false);
  assert.equal(h.document.getElementById("send").disabled, true);
  assert.match(h.document.getElementById("banner-text").textContent, /Close and reopen/);
  assert.equal(card.children[1].children[0].disabled, true);
  assert.equal(card.children[1].children[1].disabled, true);
  assert.equal(card.children[1].children[2].textContent, "Expired");
  const assistant = h.document.getElementById("messages").querySelector(".assistant");
  assert.equal(assistant.attributes.has("aria-busy"), false);
  const sends = h.sent.length;
  await h.submit("keep this until the panel is reopened");
  assert.equal(h.sent.length, sends);
  assert.equal(h.document.getElementById("input").value, "keep this until the panel is reopened");
});

test("a lost background connection reloads the panel once (keeping the draft), but not in a loop", async () => {
  const store = new Map(), storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
  let reloads = 0;
  const extra = { sessionStorage: storage, location: { search: "", reload: () => { reloads++; } }, JSON, Date };
  const h = await panel(extra);
  await h.start();
  h.document.getElementById("input").value = "half-typed question";
  await h.disconnect();
  assert.equal(reloads, 1);
  assert.equal(store.get("draft"), "half-typed question");
  assert.doesNotThrow(() => h.document.getElementById("input").dispatchEvent?.({ type: "input" })); // no postMessage on the dead port
  const again = await panel(extra); // the reloaded panel gets its draft back
  assert.equal(again.document.getElementById("input").value, "half-typed question");
  await again.start();
  await again.disconnect(); // second drop within 10 s: still one more reload
  const third = await panel(extra);
  await third.disconnect(); // third in a row: stop reloading and say so
  assert.equal(reloads, 2);
  assert.match(third.document.getElementById("banner-text").textContent, /Close and reopen/);
});

test("an old provider's sign-in gate cannot block the provider selected afterward", async () => {
  const h = await panel();
  await h.start();
  h.document.getElementById("providers").children[1].onclick();
  await h.receive({ type: "session_started", provider: "codex", sessionId: "codex-chat", remoteSessionId: "remote-codex" });
  await h.receive({ type: "sign_in_required", provider: "claude" });
  assert.equal(h.document.getElementById("signin").hidden, true);
  await h.submit("selected provider question");
  assert.equal(h.sent.at(-1).sessionId, "codex-chat");
});
