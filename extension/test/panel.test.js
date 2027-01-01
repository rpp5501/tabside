import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { createHash, randomUUID } from "node:crypto";
import { createDocument, serialize } from "./dom-harness.js";
import { renderMarkdown, safeUrl, mathReady, copyFrom, CITATION_ALIAS_KEY, WEB_SOURCE_STATUSES, isValidWebSourceKey, safeWebSourceUrl } from "../markdown.js";
import { frameDiff, FRAME_DIFF_THRESHOLD, FRAME_THUMB_WIDTH, FRAME_THUMB_HEIGHT } from "../frame-gate.js";
import { describeOutgoing, fileKinds, readingLabel, tabTexts } from "../outgoing.js";
import { createVoiceController } from "../voice.js";
import { tableRows, toCsv, toIcs } from "../export.js";
import { hostFromUrl, readSiteNotes, matchingSiteNotesForTabs, formatSiteNotesPromptPrefix, splitSiteLessons } from "../site-notes.js";
import { createRoutinesUi } from "../panel-routines.js";
import { createPassagesUi, quoted, withPassages } from "../panel-passages.js";
import { isMemoryEnabled, readMemory, addRecentTask, formatMemoryBlock } from "../memory.js";
import { createExternalReadNotice } from "../external-notice.js";
import { CARRY_CHARS, buildTaskHandoff } from "../task-handoff.js";
import * as taskState from "../task-state.js";
import * as localPdf from "../local-pdf.js";
import { VIEW_REUSE_NOTE, imageDigest, createViewReuse } from "../view-reuse.js";
import { isUiHelpQuestion } from "../ui-help.js";
import { addChats, patchChat, putChat, readChat, readChats, removeChat } from "../chat-store.js";
await mathReady;

const source = (await readFile(new URL("../panel.js", import.meta.url), "utf8")).replace(/^import .*$/gm, "");
const isChatKey = key => /^(chats$|chatIndex$|savedChat:|deletedChats$)/.test(key);
/** The saved chats in the store's layout, newest first. */
const chatsOf = saved => (saved.chatIndex?.chats ?? []).map(entry => saved[`savedChat:${entry.id}`]);
async function harness({ session, saved = {}, sync, get, set, render = renderMarkdown, post, query, tabs = [], scripting, dom, protocol = "https:", tools, local = {}, tabsApi } = {}) {
  const document = createDocument();
  globalThis.document = document;
  const sent = [], reads = [], writes = [], timers = new Map(), listeners = new Set();
  const downloads = [], blobs = new Map();
  class TestURL extends URL {
    static createObjectURL(blob) {
      const href = `blob:test-${blobs.size}`;
      blobs.set(href, blob);
      return href;
    }
    static revokeObjectURL(href) { blobs.delete(href); }
  }
  const createElement = document.createElement;
  document.createElement = (tag) => {
    const node = createElement(tag);
    if (tag === "a") node.click = () => downloads.push({ name: node.download, blob: blobs.get(node.href) });
    return node;
  };
  let timerId = 0;
  const port = { postMessage: msg => { post?.(msg); sent.push(msg); }, onMessage: { addListener() {} }, onDisconnect: { addListener() {} } };
  const syncStorage = sync ? {
    get: async keys => {
      if (keys === null || keys === undefined) return { ...sync };
      if (Array.isArray(keys)) { const out = {}; for (const k of keys) if (k in sync) out[k] = sync[k]; return out; }
      const out = { ...keys }; for (const k of Object.keys(keys)) if (k in sync) out[k] = sync[k]; return out;
    },
    set: async values => { Object.assign(sync, values); },
    remove: async key => { delete sync[key]; },
  } : undefined;
  const changed = [], sessionChanged = [], badges = [];
  const chrome = {
    windows: { getCurrent: async () => ({ id: 7 }) },
    action: { setBadgeText: async ({ text }) => { badges.push(text); } },
    runtime: { connect: () => port, getURL: (path) => `chrome-extension://test/${path}` },
    scripting, dom,
    tabs: { query: async q => { query?.(q); return tabs; }, ...tabsApi },
    storage: {
      onChanged: { addListener: fn => changed.push(fn) },
      ...(session ? { session: {
        get: async key => key in session ? { [key]: session[key] } : {},
        remove: async key => { delete session[key]; },
        onChanged: { addListener: fn => sessionChanged.push(fn) },
      } } : {}),
      ...(syncStorage ? { sync: syncStorage } : {}),
      local: {
        getBytesInUse: async key => key in saved ? JSON.stringify(saved[key]).length : 0,
        remove: async key => { delete saved[key]; },
        get: async keys => {
          if (keys === null) return structuredClone(get ? await get(keys) : saved);
          if (keys[0] === "lastProvider") return Object.fromEntries(keys.filter(k => k in saved).map(k => [k, saved[k]])); // panel startup; not a settings read
          if (keys[0] === "controlsCollapsed") return {}; // panel startup (collapsed header); not a settings read
          if (keys[0] === "panelZoom") return {}; // panel startup (saved zoom); not a settings read
          if (keys[0] === "composerHeight") return {}; // panel startup (saved message box height); not a settings read
          if (keys[0] === "scheduleNotice") return { scheduleNotice: saved.scheduleNotice }; // panel startup; not a settings read
          reads.push(keys);
          const values = get ? await get(keys) : saved;
          return isChatKey(keys[0]) ? structuredClone(values) : values;
        },
        set: async values => {
          writes.push(values);
          if (set) await set(values);
          Object.assign(saved, Object.keys(values).some(isChatKey) ? structuredClone(values) : values);
        },
      },
    },
  };
  const api = await vm.runInNewContext(`(async () => { ${source}\nreturn { state, onMessage, appendDelta, renderDirty, turnDone, newChat, openChat, forkChat, prewarm, flushQueued, handleDocumentReady, importChats, saveCurrentChat, renameChat, deleteChat, renderHistoryList, restoreOrNew, tabActivated, saveConfigs, getSavedConfigs, setRunning, transcript, chatMarkdown, submit, flushConfig: () => configQueue, watchPdf, setSharingScreenActive, setLocalVideo: (v) => { localVideo = v; }, frameGate: () => lastFrameThumb, refreshSiteNotes, renderChips, routinesUi, passagesUi }; })()`, {
    chrome, document, console, renderMarkdown: render, tableRows, toCsv, toIcs, safeUrl, mathReady, copyFrom, CITATION_ALIAS_KEY, WEB_SOURCE_STATUSES, isValidWebSourceKey, safeWebSourceUrl, createVoiceController, createExternalReadNotice, tabShowsVisualMedia: async () => false, URL: TestURL, URLSearchParams, Blob,
    addChats, patchChat, putChat, readChat, readChats, removeChat, structuredClone,
    localStorage: { getItem: (key) => local[key] ?? (key === "dataConsent" ? "yes" : null), setItem: (key, value) => { local[key] = value; }, removeItem: (key) => { delete local[key]; } },
    crypto: { randomUUID },
    FileReader: class {
      async readAsDataURL(blob) {
        this.result = "data:;base64," + Buffer.from(await blob.arrayBuffer()).toString("base64");
        this.onload();
      }
    },
    frameDiff, FRAME_DIFF_THRESHOLD, FRAME_THUMB_WIDTH, FRAME_THUMB_HEIGHT, describeOutgoing, fileKinds, readingLabel, tabTexts,
    hostFromUrl,
    readSiteNotes: () => readSiteNotes(chrome.storage.sync),
    matchingSiteNotesForTabs,
    formatSiteNotesPromptPrefix,
    splitSiteLessons, createRoutinesUi, createPassagesUi, quoted, withPassages, executeTool: async (tool, args) => tools(tool, args), endTakeover: async () => {},
    isMemoryEnabled: () => isMemoryEnabled(chrome.storage.sync),
    readMemory: () => readMemory(chrome.storage.local),
    addRecentTask: (text, opts) => addRecentTask(text, { ...opts, local: chrome.storage.local, sync: chrome.storage.sync }),
    formatMemoryBlock,
    CARRY_CHARS, buildTaskHandoff,
    ...taskState, ...localPdf, VIEW_REUSE_NOTE, imageDigest, createViewReuse, isUiHelpQuestion,
    createSiteNoteEditor: () => ({ open() {}, close() {} }),
    openRememberForm: () => {},
    actChip: () => () => {},
    addEventListener: (type, fn) => { if (type === "message") listeners.add(fn); }, removeEventListener: (_type, fn) => listeners.delete(fn),
    getSelection: () => ({ anchorNode: null, focusNode: null, toString: () => "" }),
    location: { search: "", protocol }, window: { addEventListener() {} },
    setTimeout: (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; },
    clearTimeout: id => timers.delete(id),
  });
  const emitLocal = changes => changed.forEach(fn => fn(changes, "local"));
  const emitSession = changes => sessionChanged.forEach(fn => fn(changes, "session"));
  return { ...api, document, sent, reads, writes, timers, saved, listeners, chrome, downloads, emitLocal, emitSession, badges };
}

function config(sessionId, model = "default", effort = "medium", mode = "chat") {
  return { type: "session_config", sessionId, options: [
    { id: "model", currentValue: model, options: [{ value: "default", name: "Default" }, { value: "saved", name: "Saved" }] },
    { id: "effort", currentValue: effort, options: [{ value: "medium", name: "Medium" }, { value: "low", name: "Low" }] },
    { id: "mode", currentValue: mode, options: [{ value: "chat", name: "Chat" }] },
  ] };
}

test("panel sends provider discovery once and leaves hello to background", async () => {
  const h = await harness();
  // The selected provider's adapter is prewarmed first so its (possibly slow) launch overlaps provider discovery.
  assert.deepEqual(h.sent.map(m => m.type), ["prewarm", "list_providers"]);
  assert.equal(h.sent[0].provider, h.state.provider);
  assert.equal(h.sent[0].sessionId, undefined);
});

test("panel reopens on the last used provider and prewarms it", async () => {
  const h = await harness({ saved: { lastProvider: "gemini" } });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(h.state.provider, "gemini");
  assert.deepEqual(h.sent.map(m => [m.type, m.provider]), [["prewarm", "gemini"], ["list_providers", undefined]]);
});

test("Gemini hover and keyboard focus prewarm before provider selection", async () => {
  const h = await harness();
  h.onMessage({ type: "providers", providers: ["claude", "codex", "gemini"].map(id => ({ id, installed: true, signIn: "unknown" })) });
  const button = h.document.getElementById("providers").children.find(b => b.textContent.includes("Gemini"));
  const count = () => h.sent.filter(m => m.type === "prewarm" && m.provider === "gemini").length;
  button.onpointerenter(); assert.equal(count(), 1);
  button.onfocus(); assert.equal(count(), 2);
  assert.equal(h.state.provider, "claude");
});

test("provider settings use one storage read and one changed-value write", async () => {
  const h = await harness({ saved: { "config:claude:model": "saved", "config:claude:effort": "low", "config:claude:mode": "chat" } });
  h.state.sessionId = "chat";
  h.onMessage(config("chat")); await h.flushConfig();
  assert.equal(h.reads.length, 1);
  assert.equal(h.reads[0].length, 3);
  assert.deepEqual(h.sent.filter(m => m.type === "set_config").map(m => m.optionId), ["model", "effort"]);
  h.onMessage(config("chat", "saved", "low")); await h.flushConfig();
  assert.equal(h.writes.length, 0);
  h.onMessage(config("chat", "default", "medium")); await h.flushConfig();
  assert.equal(h.writes.length, 1);
  assert.equal(Object.keys(h.writes[0]).length, 2);
  h.onMessage(config("chat", "default", "medium")); await h.flushConfig();
  assert.equal(h.writes.length, 1);
});

test("stale settings load cannot apply old provider settings to a new chat", async () => {
  let resolve, started;
  const reading = new Promise(r => { started = r; });
  const h = await harness({ get: () => new Promise(r => { resolve = r; started(); }) });
  h.state.sessionId = "old";
  h.onMessage(config("old")); await reading;
  h.state.sessionId = "new"; h.state.provider = "codex";
  resolve({ "config:claude:model": "saved" }); await h.flushConfig();
  assert.equal(h.sent.some(m => m.type === "set_config"), false);
});

test("panel retains stable markdown nodes and appends thought text without replacing nodes", async () => {
  const h = await harness();
  const text = "# Intro\n\nA paragraph\n\n# More\n\nlast";
  h.appendDelta("text", text); h.renderDirty();
  const segment = h.state.cur.seg;
  const node = segment.el.firstChild;
  h.appendDelta("text", " more\n\nend"); h.renderDirty();
  assert.equal(segment.el.firstChild, node);
  assert.equal(segment.el.childNodes.map(serialize).join(""), serialize(renderMarkdown(text + " more\n\nend")));
  h.appendDelta("thought", "one"); h.renderDirty();
  const thought = h.state.cur.seg;
  h.appendDelta("thought", " two"); h.renderDirty();
  assert.equal(thought.el.firstChild, thought.textNode);
  assert.equal(thought.el.textContent, "one two");
  h.turnDone({ stopReason: "end_turn" });
  assert.equal(h.state.cur, null);
});

test("new chat clears pending stream redraw", async () => {
  const h = await harness();
  h.appendDelta("text", "old");
  assert.equal(h.timers.size, 2); // the redraw, and the scroll that follows the answer
  h.newChat();
  assert.equal(h.timers.size, 1);
  assert.equal(h.state.cur, null);
});

test("PDF readiness refreshes citations in retained blocks", async () => {
  const h = await harness();
  h.appendDelta("text", "# Source [p. 3]\n\nOne\n\nTwo\n\nThree"); h.renderDirty();
  const segment = h.state.cur.seg;
  assert.ok(segment.stableNodes > 0);
  assert.ok(serialize(segment.el).includes("citation-badge"));
  h.handleDocumentReady({ source: "file:///C:/paper.pdf", title: "Paper", pages: 8 });
  assert.ok(serialize(segment.el).includes("file:///C:/paper.pdf#page=3"));
});

test("provider switch closes the previous session and preserves queued startup behavior", async () => {
  const h = await harness();
  h.state.sessionId = "old";
  h.document.getElementById("providers").children[1].onclick();
  assert.equal(h.state.provider, "codex");
  assert.deepEqual(h.sent.slice(-2).map(m => m.type), ["close_session", "new_session"]);
  assert.equal(h.sent.at(-2).sessionId, "old");
  assert.equal(h.sent.at(-1).provider, "codex");
});

test("history reopening preserves messages, PDF links and remote session identity", async () => {
  const h = await harness();
  h.state.sessionId = "old";
  h.appendDelta("text", "pending");
  await h.openChat({ id: "saved", provider: "codex", remoteSessionId: "remote", docUrl: "file:///C:/paper.pdf", messages: [{ role: "assistant", text: "Read [p. 2]." }] });
  assert.equal(h.timers.size, 1); // only the scroll is left, not the old chat's redraw
  assert.deepEqual(h.sent.slice(-2).map(m => m.type), ["close_session", "resume_session"]);
  assert.equal(h.sent.at(-1).remoteSessionId, "remote");
  assert.ok(serialize(h.document.getElementById("messages")).includes("file:///C:/paper.pdf#page=2"));
});

for (const remoteSessionId of ["remote-saved", null]) test(`history starts its ${remoteSessionId ? "resume" : "new"} request before rendering, preserving every message`, async () => {
  let h;
  const rendered = [];
  const render = (text, options) => {
    const acquisitions = h.sent.filter(m => m.type === "resume_session" || m.type === "new_session");
    assert.equal(acquisitions.length, 1, "session startup should already be running during transcript rendering");
    assert.equal(h.state.sessionPending, true);
    assert.equal(h.state.sessionConfigApplied, false);
    rendered.push({ text, options });
    return renderMarkdown(text, options);
  };
  h = await harness({ render });
  h.state.sessionId = "old";
  h.state.sessionPending = false;
  h.state.sessionConfigApplied = true;
  const chat = { id: "saved", provider: "codex", remoteSessionId, docUrl: "file:///C:/paper.pdf", messages: [
    { role: "user", text: "Explain the full argument — 東京 😀", attachments: [{ kind: "image", name: "diagram.png" }] },
    { role: "assistant", text: "Read **all** of [p. 2].\n\n```js\nconst evidence = 123;\n```" },
    { role: "user", text: "Keep the final evidence too." },
    { role: "assistant", text: "Final evidence: END_OF_HISTORY." },
  ] };
  const original = structuredClone(chat);
  await h.openChat(chat);
  const acquisition = remoteSessionId
    ? { type: "resume_session", provider: "codex", remoteSessionId }
    : { type: "new_session", provider: "codex" };
  assert.deepEqual(JSON.parse(JSON.stringify(h.sent.slice(-2))), [{ type: "close_session", sessionId: "old" }, acquisition]);
  assert.deepEqual(structuredClone(rendered), chat.messages.filter(m => m.role === "assistant").map(m => ({ text: m.text, options: { docUrl: chat.docUrl } })));
  const { carry, ...kept } = chat;
  assert.deepEqual(kept, original);
  assert.equal(Boolean(carry), !remoteSessionId); // nothing to resume: the new session gets the messages once
  const transcript = serialize(h.document.getElementById("messages"));
  for (const evidence of ["東京 😀", "diagram.png", "file:///C:/paper.pdf#page=2", "const evidence = 123;", "END_OF_HISTORY"])
    assert.ok(transcript.includes(evidence), `preserve ${evidence}`);
});

test("a saved reasoning level waits for its model when another setting is confirmed first", async () => {
  const h = await harness({ saved: { "config:claude:model": "saved", "config:claude:mode": "plan", "config:claude:effort": "max" } });
  const options = (model, mode, effort, efforts) => [["mode", mode, ["auto", "plan"]], ["model", model, ["other", "saved"]], ["effort", effort, efforts]]
    .map(([id, currentValue, values]) => ({ id, name: id, currentValue, options: values.map(value => ({ value, name: value })) }));
  const answer = async (...now) => { h.onMessage({ type: "session_config", sessionId: "s", options: options(...now) }); await h.flushConfig(); };
  h.onMessage({ type: "session_started", provider: "claude", sessionId: "s", remoteSessionId: "r" });
  await answer("other", "auto", "low", ["low"]);
  await answer("other", "plan", "low", ["low"]); // the mode is in place, the model is not
  await answer("saved", "plan", "low", ["low", "max"]);
  assert.deepEqual(h.sent.filter(m => m.type === "set_config").map(m => [m.optionId, m.value]), [["mode", "plan"], ["model", "saved"], ["effort", "max"]]);
  assert.equal(h.state.pendingConfig.size, 1);
  h.onMessage({ type: "session_config", sessionId: "s", options: options("other", "plan", "", []).slice(0, 2) }); await h.flushConfig();
  assert.equal(h.state.pendingConfig.size, 0, "a setting the model does not have holds up no message");
});

test("an immediately queued history follow-up waits for the saved model and reasoning confirmations", async () => {
  const h = await harness({ saved: { "config:claude:model": "saved", "config:claude:effort": "low" } });
  await h.openChat({ id: "saved", provider: "claude", remoteSessionId: "remote", messages: [{ role: "assistant", text: "Earlier evidence" }] });
  h.state.queued = { type: "prompt", text: "Use the full evidence and my saved settings.", contextTabIds: [123] };
  h.onMessage({ type: "session_started", provider: "claude", sessionId: "resumed", remoteSessionId: "remote" });
  h.onMessage(config("resumed")); await h.flushConfig();
  assert.equal(h.sent.filter(m => m.type === "prompt").length, 0);
  h.onMessage(config("resumed", "saved", "medium")); await h.flushConfig();
  assert.equal(h.sent.filter(m => m.type === "prompt").length, 0);
  h.onMessage(config("resumed", "saved", "low")); await h.flushConfig();
  const prompts = h.sent.filter(m => m.type === "prompt");
  assert.equal(prompts.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(prompts[0])), { type: "prompt", sessionId: "resumed", text: "Use the full evidence and my saved settings.", contextTabIds: [123] });
});

test("history remains fully readable if its startup request encounters a disconnected port", async () => {
  const h = await harness({ post: msg => { if (msg.type === "resume_session") throw new Error("Attempting to use a disconnected port object"); } });
  await h.openChat({ id: "saved", provider: "claude", remoteSessionId: "remote", docUrl: "file:///C:/paper.pdf", messages: [
    { role: "user", text: "Keep my question." },
    { role: "assistant", text: "Keep all evidence [p. 4]. END_OF_HISTORY" },
  ] });
  const transcript = serialize(h.document.getElementById("messages"));
  for (const evidence of ["Keep my question.", "END_OF_HISTORY", "file:///C:/paper.pdf#page=4"])
    assert.ok(transcript.includes(evidence));
  assert.equal(h.state.sessionPending, false);
  assert.equal(h.state.isReadOnly, true);
  assert.equal(h.document.getElementById("send").disabled, true);
  assert.match(h.document.getElementById("banner-text").textContent, /Couldn't reopen/);
  assert.equal(h.sent.filter(m => m.type === "new_session" || m.type === "prompt").length, 0);
});

test("history starts its active-tab lookup before acquisition so early follow-ups keep page context", async () => {
  let queried = false, acquiredWithQuery = false;
  const h = await harness({
    tabs: [{ id: 123, title: "Active evidence", url: "https://example.test/evidence" }],
    query: q => { assert.deepEqual(structuredClone(q), { active: true, lastFocusedWindow: true }); queried = true; },
    post: msg => { if (msg.type === "resume_session") acquiredWithQuery = queried; },
  });
  await h.openChat({ id: "saved", provider: "claude", remoteSessionId: "remote", messages: [{ role: "assistant", text: "Saved evidence" }] });
  assert.equal(acquiredWithQuery, true, "start the tab lookup before session acquisition");
  assert.equal(h.state.chips.has(123), true);
  assert.equal(h.state.autoTabId, 123);
});

test("queued prompt waits until saved model setting has been applied", async () => {
  const h = await harness({ saved: { "config:claude:model": "saved" } });
  h.state.sessionId = "chat";
  h.state.queued = { type: "prompt", text: "hello" };
  h.onMessage(config("chat")); await h.flushConfig();
  assert.equal(h.sent.filter(m => m.type === "prompt").length, 0);
  h.onMessage(config("chat", "saved")); await h.flushConfig();
  assert.equal(h.sent.filter(m => m.type === "prompt").length, 1);
  assert.equal(h.sent.at(-1).sessionId, "chat");
});

for (const first of ["model", "effort"]) test(`saved model and reasoning wait for both confirmations: ${first} first`, async () => {
  const saved = { "config:claude:model": "saved", "config:claude:effort": "low" };
  const h = await harness({ saved });
  h.state.sessionId = "chat";
  h.state.queued = { type: "prompt", text: "use my choices" };
  h.onMessage(config("chat")); await h.flushConfig();
  assert.equal(h.state.pendingConfig.size, 2);
  h.onMessage(first === "model" ? config("chat", "saved", "medium") : config("chat", "default", "low"));
  await h.flushConfig();
  assert.equal(h.state.pendingConfig.size, 1);
  assert.equal(h.sent.filter(m => m.type === "prompt").length, 0);
  const pendingGroup = h.document.getElementById("settings").children.find(group => group.children[1].id === `config-opt-${first === "model" ? "effort" : "model"}`);
  assert.equal(pendingGroup.children[1].value, first === "model" ? "low" : "saved");
  assert.equal(pendingGroup.children[1].disabled, true);
  assert.equal(saved["config:claude:model"], "saved");
  assert.equal(saved["config:claude:effort"], "low");
  h.onMessage(config("chat", "saved", "low")); await h.flushConfig();
  assert.equal(h.state.pendingConfig.size, 0);
  assert.equal(h.sent.filter(m => m.type === "prompt").length, 1);
});

test("provider settings reads wait for outstanding manual choice writes", async () => {
  let resolve;
  const saved = {};
  const h = await harness({ saved, set: () => new Promise(r => { resolve = r; }) });
  const saving = h.saveConfigs("claude", { model: "saved" });
  await Promise.resolve();
  const loading = h.getSavedConfigs("claude", config("chat").options);
  await Promise.resolve();
  assert.equal(h.reads.length, 0);
  resolve(); await saving;
  assert.equal((await loading)["config:claude:model"], "saved");
});

test("prewarm remains throttled and does not wake an actively answering session", async () => {
  const h = await harness();
  h.state.sessionId = "chat";
  h.prewarm(); h.prewarm();
  assert.equal(h.sent.filter(m => m.type === "prewarm" && m.sessionId).length, 1);
  h.state.running = true;
  h.prewarm();
  assert.equal(h.sent.filter(m => m.type === "prewarm" && m.sessionId).length, 1);
});

// ---- switching provider inside a chat ----
const EXCHANGE = [{ role: "user", text: "first question" }, { role: "assistant", text: "first answer" }];
/** A chat with one exchange, live on Claude. */
async function liveChat(options) {
  const h = await harness(options);
  h.state.started = true;
  await h.openChat({ id: "c1", provider: "claude", remoteSessionId: "r1", title: "first question", messages: structuredClone(EXCHANGE) });
  h.onMessage({ type: "session_started", provider: "claude", sessionId: "s1", remoteSessionId: "r1", promptCapabilities: { image: true } });
  return h;
}
const pill = (h, label) => h.document.getElementById("providers").children.find(b => b.textContent.includes(label));
const started = (id, provider, promptCapabilities = { image: true }) => ({ type: "session_started", provider, sessionId: id, remoteSessionId: `remote-${id}`, promptCapabilities });
const plain = value => JSON.parse(JSON.stringify(value));
const shown = h => serialize(h.document.getElementById("messages"));

const retries = h => h.document.getElementById("messages").querySelectorAll(".msg-retry");
async function pendingQuestion(attachment, tabs) {
  const page = { id: 8, title: "Original page", url: "https://example.test/" };
  const h = await liveChat({ tabs: tabs ?? [page] });
  h.onMessage({ type: "providers", providers: [
    { id: "claude", installed: true, signIn: "signed_in" },
    { id: "codex", installed: true, signIn: "unknown" },
    { id: "gemini", installed: true, signIn: "signed_in" },
    { id: "nvidia", installed: false, signIn: "unknown" },
    { id: "openrouter", installed: true, signIn: "signed_out" },
  ] });
  h.state.chips.set(8, page);
  h.state.attachments.push(attachment ?? { file: { name: "note.txt", type: "text/plain", size: 13, text: async () => "original file" } });
  h.document.getElementById("input").value = "Which detail matters?";
  await h.submit();
  return h;
}

test("retry sends the original pages, attachment and one question to the chosen AI once", async () => {
  const h = await pendingQuestion();
  const prompts = () => h.sent.filter(m => m.type === "prompt");
  h.onMessage({ type: "error", sessionId: "s1", message: "Usage limit reached" });
  h.onMessage({ type: "turn_done", sessionId: "s1", stopReason: "error" });
  const buttons = retries(h);
  assert.deepEqual(buttons.map(b => b.textContent), ["Try with ChatGPT", "Try with Gemini"]);
  assert.equal(prompts().length, 1);
  h.state.chips.clear();
  await buttons[0].onclick();
  await buttons[0].onclick();
  assert.equal(retries(h).length, 0);
  assert.equal(h.state.provider, "codex");
  assert.match(h.document.getElementById("outgoing").textContent, /OpenAI.*Original page/);
  assert.equal(prompts().length, 1);
  h.onMessage(started("s2", "codex"));
  h.onMessage({ type: "session_config", sessionId: "s2", options: [] });
  await h.flushConfig();
  await settle();
  assert.equal(prompts().length, 2);
  const retry = prompts()[1];
  assert.equal(retry.sessionId, "s2");
  assert.match(retry.text, /Assistant: first answer/);
  assert.equal(retry.text.split("Which detail matters?").length, 2);
  assert.equal(shown(h).split("Which detail matters?").length, 2);
  assert.deepEqual(plain(retry.contextTabIds), [8]);
  assert.deepEqual(plain(retry.attachments), plain(prompts()[0].attachments));
});

test("a page that changes while the other AI starts is not sent to it", async () => {
  const page = { id: 8, title: "Original page", url: "https://example.test/" };
  const tabs = [{ ...page }];
  const h = await pendingQuestion(undefined, tabs);
  h.turnDone({ stopReason: "error" });
  await retries(h)[0].onclick();
  tabs[0].url = "https://example.test/private";
  h.onMessage(started("s2", "codex"));
  h.onMessage({ type: "session_config", sessionId: "s2", options: [] });
  await h.flushConfig();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.sent.filter(m => m.type === "prompt").length, 1);
  assert.match(h.document.getElementById("banner-text").textContent, /changed or closed/);
  assert.equal(h.document.getElementById("input").value, "Which detail matters?");
  assert.equal(h.state.running, false);
});

test("a second Enter while a question is being prepared sends nothing and keeps its text", async () => {
  const h = await liveChat();
  const input = h.document.getElementById("input");
  input.value = "first";
  const sending = h.submit();
  input.value = "second";
  await h.submit();
  await sending;
  assert.deepEqual(h.sent.filter(m => m.type === "prompt").map(m => m.text), ["first"]);
  assert.equal(input.value, "second");
});

test("a file that cannot be read gives the question and its files back", async () => {
  const h = await liveChat();
  h.document.getElementById("input").value = "summarize it";
  h.state.attachments.push({ id: "a", isImg: false, file: { name: "gone.txt", type: "text/plain", size: 1, text: async () => { throw new Error("file not found"); } } });
  await h.submit();
  assert.equal(h.sent.some(m => m.type === "prompt"), false);
  assert.match(h.document.getElementById("banner-text").textContent, /file not found/);
  assert.equal(h.document.getElementById("input").value, "summarize it");
  assert.deepEqual(plain(h.state.attachments.map(a => a.file.name)), ["gone.txt"]);
});

test("typing in the History search filters what is loaded instead of reading every chat again", async () => {
  const h = await harness({ saved: { chats: [historyChat("alpha"), historyChat("beta")] } });
  await h.document.getElementById("history-btn").onclick();
  await new Promise(resolve => setImmediate(resolve));
  const before = h.reads.length;
  h.document.getElementById("history-search").value = "bet";
  await h.renderHistoryList(true);
  assert.equal(h.reads.length, before);
  assert.match(serialize(h.document.getElementById("history-list")), /beta(?!.*alpha)/);
});

test("a question sent while the first chat is still opening is kept", async () => {
  const h = await harness();
  h.state.sessionPending = true;
  h.document.getElementById("input").value = "typed at once";
  const sending = h.submit();
  h.newChat(); // the helper answered while the question was being prepared
  await sending;
  h.onMessage(started("s1", h.state.provider));
  h.onMessage({ type: "session_config", sessionId: "s1", options: [] });
  await h.flushConfig();
  assert.deepEqual(h.sent.filter(m => m.type === "prompt").map(m => [m.sessionId, m.text]), [["s1", "typed at once"]]);
  assert.match(shown(h), /typed at once/);
});

test("a late restart of the chat just left does not become the new chat's session", async () => {
  const h = await liveChat();
  h.newChat();
  h.onMessage({ ...started("s1", "claude"), replaced: true });
  assert.equal(h.state.sessionId, null);
  h.onMessage(started("s2", "claude"));
  assert.equal(h.state.sessionId, "s2");
});

test("empty answers offer retry until another question or a reopened chat", async () => {
  const h = await pendingQuestion();
  h.turnDone({ stopReason: "end_turn" });
  assert.equal(retries(h).length, 2);
  h.document.getElementById("input").value = "another question";
  await h.submit();
  assert.equal(retries(h).length, 0);
  h.turnDone({ stopReason: "error" });
  assert.equal(retries(h).length, 2);
  const stale = retries(h)[0];
  await h.openChat(h.state.currentChat);
  assert.equal(retries(h).length, 0);
  await stale.onclick();
  assert.equal(h.state.provider, "claude");
});

test("a partial answer that failed offers at most three currently available alternatives", async () => {
  const h = await pendingQuestion();
  h.emitLocal({ nvidiaKey: { newValue: "a" }, openrouterKey: { newValue: "b" } });
  h.appendDelta("text", "Partial answer");
  h.turnDone({ stopReason: "error" });
  const providers = ["claude", "codex", "gemini", "nvidia", "openrouter"].map(id => ({ id, installed: true, signIn: "unknown" }));
  h.onMessage({ type: "providers", providers });
  assert.deepEqual(retries(h).map(b => b.textContent), ["Try with ChatGPT", "Try with Gemini", "Try with NVIDIA"]);
  providers[1].signIn = "signed_out";
  h.onMessage({ type: "providers", providers });
  assert.deepEqual(retries(h).map(b => b.textContent), ["Try with Gemini", "Try with NVIDIA", "Try with OpenRouter"]);
});

test("a retry reuploads large files and reports a file it can no longer read", async () => {
  for (const missing of [false, true]) {
    const file = { name: "large.pdf", type: "application/pdf", size: 14 * 1024 * 1024, slice: () => new Blob(["part"]) };
    const h = await pendingQuestion({ file });
    h.turnDone({ stopReason: "error" });
    if (missing) file.slice = () => { throw new Error("file gone"); };
    await retries(h)[0].onclick();
    if (missing) {
      assert.match(h.document.getElementById("banner-text").textContent, /attachment.*no longer available/i);
      assert.equal(h.state.provider, "claude");
    } else {
      h.onMessage(started("s2", "codex"));
      h.flushQueued();
      await new Promise(resolve => setImmediate(resolve));
      const ids = h.sent.filter(m => m.type === "prompt").map(m => m.attachments[0].uploadId);
      assert.equal(ids.length, 2);
      assert.notEqual(ids[0], ids[1]);
      assert.equal(h.sent.filter(m => m.type === "upload_part" && m.uploadId === ids[1]).length, 2);
    }
  }
});

test("scrolling a PDF does not count as a changed page", async () => {
  for (const [url, provider] of [["https://example.test/#page=7", "codex"], ["https://example.test/#inbox", "claude"]]) {
    const h = await pendingQuestion(undefined, [{ id: 8, url }]);
    h.turnDone({ stopReason: "error" });
    await retries(h)[0].onclick();
    assert.equal(h.state.provider, provider, url);
  }
});

test("retry stops if a page changed or the chosen AI cannot take the image", async () => {
  const changed = await pendingQuestion(undefined, [{ id: 8, url: "https://other.test/" }]);
  changed.turnDone({ stopReason: "error" });
  await retries(changed)[0].onclick();
  assert.equal(changed.state.provider, "claude");
  assert.equal(changed.sent.filter(m => m.type === "prompt").length, 1);
  assert.match(changed.document.getElementById("banner-text").textContent, /page.*changed/i);

  const file = Object.assign(new Blob(["image"], { type: "image/png" }), { name: "view.png" });
  const h = await pendingQuestion({ file, isImg: true });
  h.turnDone({ stopReason: "error" });
  await retries(h)[0].onclick();
  h.onMessage(started("s2", "codex", { image: false }));
  h.flushQueued();
  await new Promise(resolve => setImmediate(resolve)); // the pages are checked once more before sending
  assert.equal(h.sent.filter(m => m.type === "prompt").length, 1);
  assert.match(h.document.getElementById("banner-text").textContent, /cannot use the attached image/);
});

test("stop, page actions and uncertain task steps suppress retry", async () => {
  for (const event of ["stop", "click", "scroll", "uncertain"]) {
    const h = await pendingQuestion();
    if (event === "stop") h.document.getElementById("stop").onclick();
    else if (event === "uncertain") h.state.currentChat.task = { steps: [{ status: "uncertain" }] };
    else h.onMessage({ type: "tool_event", sessionId: "s1", tool: event, phase: "start", callId: "call", args: {} });
    h.turnDone({ stopReason: "error" });
    assert.equal(retries(h).length, 0, event);
  }
});

test("usage follows the active session and offers a same-provider handoff while the chat is nearly full", async () => {
  const h = await liveChat();
  const meter = h.document.getElementById("context-usage"), offer = h.document.getElementById("context-offer");
  const usage = (sessionId, used) => h.onMessage({ type: "context_usage", sessionId, used, size: 100 });
  usage("s1", 72);
  assert.equal(meter.textContent, "72% full");
  assert.equal(meter.hidden, false);
  assert.match(meter.attributes.get("aria-label"), /72%/);
  usage("late", 95);
  assert.equal(meter.textContent, "72% full");
  assert.equal(offer.hidden, true);
  usage("s1", 80);
  assert.equal(offer.hidden, false);
  usage("s1", 125);
  assert.equal(meter.textContent, "100% full");
  const old = h.state.currentChat;
  await h.document.getElementById("fresh-chat").onclick();
  assert.notEqual(h.state.currentChat.id, old.id);
  assert.equal(h.state.currentChat.provider, old.provider);
  assert.match(h.state.currentChat.carry, /first answer/);
  assert.equal(meter.hidden, true);
  assert.equal(offer.hidden, true);
  assert.equal(h.sent.some(m => m.type === "prompt"), false);
  assert.ok(chatsOf(h.saved).some(chat => chat.id === old.id && chat.messages.length === 2));
  await h.openChat(old);
  h.onMessage(started("s2", "claude"));
  assert.equal(offer.hidden, true);
  usage("s2", 81);
  assert.equal(offer.hidden, false, "still offered after leaving without using it");
  pill(h, "Gemini").onclick();
  usage("s2", 90);
  assert.equal(meter.hidden, true);
});

test("switching keeps the chat and its History entry; the next session gets the messages in its first prompt only", async () => {
  const h = await liveChat();
  const chat = h.state.currentChat, input = h.document.getElementById("input");
  h.state.chips.set(7, { id: 7, title: "Page", url: "https://example.test/" });
  h.state.docUrl = chat.docUrl = "file:///C:/paper.pdf";
  input.value = "my draft";
  pill(h, "Gemini").onclick();

  assert.deepEqual(plain(h.sent.slice(-2)), [{ type: "close_session", sessionId: "s1" }, { type: "new_session", provider: "gemini" }]);
  assert.equal(h.state.currentChat, chat);
  assert.equal(h.state.sessionId, null);
  assert.equal(h.state.sessionPending, true);
  assert.equal(chat.provider, "gemini");
  assert.equal(chat.remoteSessionId, null);
  assert.equal(chat.carry, "User: first question\n\nAssistant: first answer");
  assert.ok(shown(h).includes("first question") && shown(h).includes("first answer"));
  assert.equal(input.value, "my draft");
  assert.equal(h.state.chips.has(7), true);
  assert.equal(h.state.docUrl, "file:///C:/paper.pdf");
  const notice = h.document.getElementById("messages").children.at(-1);
  assert.equal(notice.className, "msg notice");
  assert.equal(notice.textContent, "Switched to Gemini");
  assert.equal(notice.attributes.get("role"), "status");
  assert.equal(pill(h, "Gemini").attributes.get("aria-pressed"), "true");
  assert.equal(h.document.getElementById("settings").hidden, true); // Claude's model menu is gone
  assert.deepEqual(plain(h.writes.find(w => "lastProvider" in w)), { lastProvider: "gemini" });
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(plain(chatsOf(h.saved).map(c => [c.id, c.provider, c.remoteSessionId])), [["c1", "gemini", null]]); // reopening finds it under Gemini

  h.onMessage(started("s2", "gemini"));
  assert.equal(chat.remoteSessionId, "remote-s2");
  input.value = "next question";
  await h.submit();
  const first = h.sent.at(-1);
  assert.equal(first.sessionId, "s2");
  assert.match(first.text, /<earlier-conversation>[\s\S]*User: first question[\s\S]*Assistant: first answer[\s\S]*<\/earlier-conversation>\n\nnext question$/);
  h.turnDone({ stopReason: "end_turn" });
  input.value = "another question";
  await h.submit();
  assert.equal(h.sent.at(-1).text, "another question");
});

test("a second switch replaces a carry the first provider never used", async () => {
  const h = await liveChat();
  pill(h, "Gemini").onclick();
  h.state.currentChat.messages.push({ role: "user", text: "added later" });
  pill(h, "ChatGPT").onclick();
  assert.equal(h.state.currentChat.carry, "User: first question\n\nAssistant: first answer\n\nUser: added later");
});

test("a reply on its way locks the other providers, visibly, and a click cannot touch the turn", async () => {
  const h = await liveChat();
  h.setRunning(true);
  const codex = pill(h, "ChatGPT");
  assert.equal(codex.disabled, true);
  assert.match(codex.title, /wait for the reply/i);
  assert.equal(pill(h, "Claude").disabled, false);
  const before = h.sent.length;
  codex.onclick();
  assert.equal(h.sent.length, before);
  assert.equal(h.state.provider, "claude");
  assert.equal(h.state.sessionId, "s1");
  assert.equal(h.writes.some(w => "lastProvider" in w), false);
  h.turnDone({ stopReason: "end_turn" });
  assert.equal(pill(h, "ChatGPT").disabled, false);
  assert.match(pill(h, "ChatGPT").title, /^ChatGPT: /);
});

test("sign-in required: the chat stays, a prompt queued meanwhile goes back as typed, and switching back carries on", async () => {
  const h = await liveChat();
  const input = h.document.getElementById("input");
  pill(h, "ChatGPT").onclick();
  input.value = "typed right away";
  await h.submit();
  assert.equal(h.state.running, true);
  h.onMessage({ type: "sign_in_required", provider: "codex" });
  assert.equal(input.value, "typed right away"); // not the transcript the prompt was wrapped in
  assert.equal(h.state.running, false);
  assert.equal(h.state.sessionPending, false);
  assert.equal(h.document.getElementById("signin").hidden, false);
  assert.ok(shown(h).includes("first answer"));
  pill(h, "Claude").onclick();
  assert.equal(h.document.getElementById("signin").hidden, true);
  assert.deepEqual(plain(h.sent.at(-1)), { type: "new_session", provider: "claude" });
  assert.match(h.state.currentChat.carry, /Assistant: first answer/);
  assert.equal(h.state.currentChat.provider, "claude");
});

test("finishing the sign-in starts the session for the chat that was waiting, with its messages", async () => {
  const h = await liveChat();
  pill(h, "ChatGPT").onclick();
  h.onMessage({ type: "sign_in_required", provider: "codex" });
  const statuses = signIn => ["claude", "codex"].map(id => ({ id, installed: true, signIn: id === "codex" ? signIn : "signed_in" }));
  const before = h.sent.length;
  h.onMessage({ type: "providers", providers: statuses("signed_out") });
  assert.equal(h.sent.length, before);
  h.onMessage({ type: "providers", providers: statuses("signed_in") });
  assert.deepEqual(plain(h.sent.at(-1)), { type: "new_session", provider: "codex" });
  assert.equal(h.document.getElementById("signin").hidden, true);
  assert.match(h.state.currentChat.carry, /User: first question/);
  h.onMessage(started("s2", "codex"));
  h.onMessage({ type: "providers", providers: statuses("signed_in") }); // a later refresh is not a sign-in
  assert.equal(h.sent.filter(m => m.type === "new_session" && m.provider === "codex").length, 2);
});

test("a failed session start keeps the chat, clicking the provider again retries in place, and one start at a time", async () => {
  const h = await liveChat();
  pill(h, "Gemini").onclick();
  h.onMessage({ type: "error", message: "gemini adapter failed" });
  assert.equal(h.document.getElementById("banner").hidden, false);
  assert.equal(h.state.sessionPending, false);
  assert.ok(shown(h).includes("first answer"));
  const notices = () => h.document.getElementById("messages").children.filter(e => e.className === "msg notice").length;
  assert.equal(notices(), 1);
  pill(h, "Gemini").onclick(); // same provider, no session
  assert.deepEqual(plain(h.sent.at(-1)), { type: "new_session", provider: "gemini" });
  assert.equal(h.document.getElementById("banner").hidden, true);
  assert.ok(shown(h).includes("first answer"));
  assert.equal(notices(), 1); // nothing switched
  const before = h.sent.length;
  pill(h, "Gemini").onclick(); // that start is on its way
  assert.equal(h.sent.length, before);
});

test("a session from a provider the user left, or one too many, is closed instead of left running", async () => {
  const h = await liveChat();
  pill(h, "Gemini").onclick();
  pill(h, "ChatGPT").onclick();
  h.onMessage(started("late", "gemini"));
  assert.equal(h.state.sessionId, null);
  assert.deepEqual(plain(h.sent.at(-1)), { type: "close_session", sessionId: "late" });
  h.onMessage(started("s2", "codex"));
  assert.equal(h.state.sessionId, "s2");
  assert.equal(h.state.currentChat.provider, "codex");
  h.onMessage(started("extra", "codex"));
  assert.equal(h.state.sessionId, "s2");
  assert.deepEqual(plain(h.sent.at(-1)), { type: "close_session", sessionId: "extra" });
});

test("switching while a chat is still reopening: a late failure neither restarts the old provider nor locks the chat", async () => {
  const h = await harness();
  await h.openChat({ id: "c1", provider: "claude", remoteSessionId: "r1", messages: structuredClone(EXCHANGE) });
  pill(h, "Gemini").onclick();
  h.onMessage({ type: "error", message: "could not reopen this chat; start a new one" });
  assert.equal(h.sent.filter(m => m.type === "new_session").map(m => m.provider).join(), "gemini");
  assert.equal(h.state.isReadOnly, false);
  assert.ok(shown(h).includes("first answer"));
});

test("a question typed while a chat the AI lost is reopening goes out with the earlier messages, once", async () => {
  const h = await harness({ saved: { openrouterKey: "k" } });
  await new Promise(r => setTimeout(r, 0));
  await h.openChat({ id: "c1", provider: "openrouter", remoteSessionId: "r1", messages: structuredClone(EXCHANGE) });
  h.document.getElementById("input").value = "and now?";
  await h.submit();
  h.onMessage({ type: "error", message: "could not reopen this chat; start a new one" });
  assert.equal(h.state.currentChat.carry, "User: first question\n\nAssistant: first answer");
  h.onMessage(started("s2", "openrouter"));
  h.onMessage({ type: "session_config", sessionId: "s2", options: [] });
  await new Promise(r => setTimeout(r, 0));
  const { text } = h.sent.find(m => m.type === "prompt");
  assert.match(text, /^<earlier-conversation>[\s\S]*Assistant: first answer\n<\/earlier-conversation>\n\nand now\?$/);
  assert.equal(text.match(/and now\?/g).length, 1);
  h.turnDone({ stopReason: "end_turn" });
  assert.equal(h.state.currentChat.carry, undefined);
});

test("a chat that could not reopen and went read-only can be picked up by another provider", async () => {
  const h = await harness();
  await h.openChat({ id: "c1", provider: "claude", remoteSessionId: "r1", messages: structuredClone(EXCHANGE) });
  h.onMessage({ type: "error", message: "boom" });
  assert.equal(h.state.isReadOnly, true);
  pill(h, "Gemini").onclick();
  assert.equal(h.state.isReadOnly, false);
  assert.equal(h.document.getElementById("input").disabled, false);
  assert.ok(shown(h).includes("first answer"));
  assert.match(h.state.currentChat.carry, /first answer/);
});

test("a stopped turn keeps the carry: the model may never have received it", async () => {
  const h = await liveChat();
  h.state.currentChat.carry = "earlier";
  h.setRunning(true);
  h.turnDone({ stopReason: "cancelled" });
  assert.equal(h.state.currentChat.carry, "earlier");
});

test("the transcript handed over keeps the text a message quoted", async () => {
  const h = await harness();
  const text = h.transcript([{ role: "user", text: "what does this mean?", quote: "the selected sentence" }, { role: "assistant", text: "It means this." }]);
  assert.match(text, /^User: .*the selected sentence[\s\S]*what does this mean\?\n\nAssistant: It means this\.$/);
});

test("Save as .md credits each answer to the provider that gave it", async () => {
  const h = await liveChat();
  pill(h, "Gemini").onclick();
  h.state.currentChat.messages.push({ role: "user", text: "second question" }, { role: "assistant", text: "second answer" });
  const md = h.chatMarkdown(h.state.currentChat);
  assert.ok(md.includes("## Claude\n\nfirst answer"));
  assert.ok(md.includes("## Gemini\n\nsecond answer"));
});

test("images the new provider cannot take leave the composer with a message; the other attachments stay", async () => {
  const h = await liveChat();
  h.state.attachments.push({ id: "a", file: { name: "dot.png", size: 1 }, isImg: true }, { id: "b", file: { name: "notes.txt", size: 1 }, isImg: false });
  pill(h, "Gemini").onclick();
  assert.equal(h.state.attachments.length, 2); // what Gemini takes is not known yet
  h.onMessage(started("s2", "gemini", { image: false }));
  assert.deepEqual(plain(h.state.attachments.map(a => a.file.name)), ["notes.txt"]);
  assert.match(h.document.getElementById("banner-text").textContent, /dot\.png/);
});

test("images in a prompt queued during the switch are left out when the new provider takes none", async () => {
  const h = await liveChat();
  pill(h, "Gemini").onclick();
  h.state.queued = { type: "prompt", text: "look", attachments: [{ kind: "image", name: "dot.png", mimeType: "image/png", data: "x" }, { kind: "file", name: "notes.txt", mimeType: "text/plain", text: "y" }] };
  h.onMessage(started("s2", "gemini", { image: false }));
  h.flushQueued();
  const prompt = h.sent.at(-1);
  assert.equal(prompt.type, "prompt");
  assert.deepEqual(plain(prompt.attachments.map(a => a.name)), ["notes.txt"]);
  assert.match(h.document.getElementById("banner-text").textContent, /dot\.png/);
});

test("the extension ID is pinned, so history and the helper's allowed origin don't depend on the install folder", async () => {
  const { key } = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
  const hex = createHash("sha256").update(Buffer.from(key, "base64")).digest("hex").slice(0, 32);
  assert.equal([...hex].map(c => String.fromCharCode(97 + parseInt(c, 16))).join(""), "cbobhdegaecakgiibjdikmebcjlgbipn");
});

const historyChat = (id, updatedAt = Date.now()) => ({
  id, provider: "claude", title: id, updatedAt, remoteSessionId: null, docUrl: null,
  messages: [{ role: "user", text: id }],
});
const chatFile = (...chats) => new Blob([JSON.stringify(chats)], { type: "application/json" });

test("a failed history read preserves the store and reports that the current chat was not saved", async () => {
  const saved = { chats: [historyChat("saved")] };
  const before = structuredClone(saved);
  const h = await harness({ saved, get: () => { throw new Error("read failed"); } });
  h.state.currentChat = historyChat("current");
  await h.saveCurrentChat();
  await h.renderHistoryList();
  assert.deepEqual(saved, before);
  assert.equal(h.writes.length, 0);
  assert.equal(h.document.getElementById("banner").hidden, false);
  assert.match(h.document.getElementById("banner-text").textContent, /not saved.*try again/i);
  assert.match(h.document.getElementById("history-list").textContent, /could not read chat history/i);
});

test("a full store warns once until a save succeeds", async () => {
  let full = true;
  const h = await harness({ set: () => { if (full) throw new Error("QUOTA_BYTES exceeded"); } });
  h.state.currentChat = historyChat("current");
  const banner = h.document.getElementById("banner");
  await h.saveCurrentChat();
  assert.equal(banner.hidden, false);
  assert.match(h.document.getElementById("banner-text").textContent, /not saved.*back up.*delete old chats/i);
  h.document.getElementById("banner-close").onclick();
  await h.saveCurrentChat();
  assert.equal(banner.hidden, true);
  full = false;
  await h.saveCurrentChat();
  assert.deepEqual(chatsOf(h.saved), [h.state.currentChat]);
  full = true;
  await h.saveCurrentChat();
  assert.equal(banner.hidden, false);
});

test("a save keeps its original chat and messages if the user switches chats during the read", async () => {
  const reading = Promise.withResolvers(), release = Promise.withResolvers();
  const saved = { chats: [] }, local = {};
  const h = await harness({ saved, local, get: async () => { reading.resolve(); await release.promise; return saved; } });
  const original = historyChat("original", 1);
  h.state.currentChat = original;
  const saving = h.saveCurrentChat();
  await reading.promise;
  original.messages[0].text = "changed after save";
  h.state.currentChat = historyChat("next", 2);
  assert.equal(local.openChat, "original"); // noted before the save, so a panel closed right now reopens it
  delete local.openChat; // as New chat does; the save must not write it back
  release.resolve();
  await saving;
  assert.deepEqual(chatsOf(saved), [historyChat("original", 1)]);
  assert.equal(local.openChat, undefined);
  await h.saveCurrentChat();
  assert.deepEqual(chatsOf(saved), [historyChat("next", 2), historyChat("original", 1)]);
  assert.equal(local.openChat, "next");
});

for (const action of ["rename", "delete", "import"]) {
  test(`history ${action} uses the changes another window saves while it waits`, async () => {
    const writing = Promise.withResolvers(), release = Promise.withResolvers();
    const saved = { chats: [historyChat("target", 1)] };
    const h = await harness({ saved, set: async (values) => {
      if (values["savedChat:target"]?.messages[0].text === "another window's edit" && saved["savedChat:target"].messages[0].text !== "another window's edit") {
        writing.resolve();
        await release.promise;
      }
    } });
    const otherChat = historyChat("other-window", 2);
    const other = Promise.all([
      patchChat("target", (c) => { c.messages[0].text = "another window's edit"; }, h.chrome.storage.local),
      putChat(otherChat, h.chrome.storage.local),
    ]);
    await writing.promise;
    const change = {
      rename: () => h.renameChat("target", "New title"),
      delete: () => h.deleteChat("target"),
      import: () => h.importChats(chatFile({ ...otherChat, title: "duplicate" }, historyChat("imported", 3))),
    }[action]();
    await new Promise((resolve) => setImmediate(resolve));
    release.resolve();
    await Promise.all([other, change]);
    const byId = Object.fromEntries(chatsOf(saved).map((c) => [c.id, c]));
    assert.deepEqual(byId["other-window"], otherChat);
    if (action === "delete") {
      assert.equal(byId.target, undefined);
    } else {
      assert.equal(byId.target.messages[0].text, "another window's edit");
      assert.equal(byId.target.title, action === "rename" ? "New title" : "target");
    }
    if (action === "import") {
      assert.deepEqual(byId.imported, historyChat("imported", 3));
      assert.equal(h.document.getElementById("history-note").textContent, "Imported 1 of 2 chats.");
    }
  });
}

test("deleting the open chat wins over an in-flight save and a save queued during deletion", async () => {
  const writing = Promise.withResolvers(), release = Promise.withResolvers();
  const saved = { chats: [historyChat("keep", 1), historyChat("delete", 2)] };
  const h = await harness({ saved, set: async () => { writing.resolve(); await release.promise; } });
  h.state.currentChat = historyChat("delete", 3);
  const saving = h.saveCurrentChat();
  await writing.promise;
  const deleting = h.deleteChat("delete");
  h.state.currentChat.messages.push({ role: "assistant", text: "late reply" });
  const lateSave = h.saveCurrentChat();
  release.resolve();
  await Promise.all([saving, deleting, lateSave]);
  assert.deepEqual(chatsOf(saved), [historyChat("keep", 1)]);
  assert.notEqual(h.state.currentChat.id, "delete");
});

test("startup keeps the last chat available for restore after a failed read", async () => {
  let failed = true;
  const local = { openChat: "last" };
  const saved = { chats: [historyChat("last")] };
  const h = await harness({ saved, local, get: () => {
    if (failed) throw new Error("read failed");
    return saved;
  } });
  await h.restoreOrNew();
  assert.equal(local.openChat, "last");
  assert.ok(h.state.currentChat);
  failed = false;
  await h.restoreOrNew();
  assert.equal(h.state.currentChat.id, "last");
});

test("a failed tab history read leaves the open chat and lets the tab restore its own chat on retry", async () => {
  let failed = false;
  const saved = { chats: [historyChat("first"), historyChat("second")] };
  const h = await harness({ saved, scripting: { executeScript: async () => [{ result: null }] }, get: () => {
    if (failed) throw new Error("read failed");
    return saved;
  } });
  const first = { id: 1, url: "https://a.example" }, second = { id: 2, url: "https://b.example" };
  await h.tabActivated(first);
  h.state.currentChat = historyChat("first");
  await h.tabActivated(second);
  h.state.currentChat = historyChat("second");
  failed = true;
  await h.tabActivated(first);
  assert.equal(h.state.currentChat.id, "second");
  failed = false;
  await h.tabActivated(first);
  assert.equal(h.state.currentChat.id, "first");
});

test("Back up downloads every saved chat in a file Import can restore", async () => {
  const chats = [historyChat("one", 2), historyChat("two", 1)];
  const h = await harness({ saved: { chats } });
  h.document.getElementById("history-search").value = "one";
  h.state.currentChat = historyChat("unsaved");
  await h.document.getElementById("history-backup").onclick();
  assert.equal(h.downloads.length, 1);
  const [{ name, blob }] = h.downloads;
  assert.match(name, /^ai-side-panel-chats-\d{4}-\d{2}-\d{2}\.json$/);
  assert.equal(blob.type, "application/json");
  assert.deepEqual(JSON.parse(await blob.text()), chats);
  assert.equal(h.document.getElementById("history-note").textContent, "Backed up 2 chats.");
  const restored = await harness();
  await restored.importChats(blob);
  assert.deepEqual(chatsOf(restored.saved), chats);
  assert.equal(restored.document.getElementById("history-note").textContent, "Imported 2 of 2 chats.");
  h.saved.chatIndex.chats = [];
  await h.document.getElementById("history-backup").onclick();
  assert.equal(h.downloads.length, 1);
  assert.match(h.document.getElementById("history-note").textContent, /no chats to back up/i);
});

test("import reports a failed write and counts only new chats that survive pruning", async () => {
  const chats = Array.from({ length: 1000 }, (_, i) => historyChat(String(i), i + 1));
  const saved = { chats };
  let fail = true;
  const h = await harness({ saved, set: () => { if (fail) throw new Error("write failed"); } });
  const file = chatFile(historyChat("recent", 1001), historyChat("recent", 1001), historyChat("too old", 0));
  const note = h.document.getElementById("history-note");
  await h.importChats(file);
  assert.equal(saved.chats, chats);
  assert.equal(saved.chatIndex, undefined);
  assert.match(note.textContent, /could not import.*no chats changed/i);
  fail = false;
  await h.importChats(file);
  assert.equal(chatsOf(saved).length, 1000);
  assert.equal(chatsOf(saved).filter(c => c.id === "recent").length, 1);
  assert.equal(chatsOf(saved).some(c => c.id === "too old"), false);
  assert.equal(note.textContent, "Imported 1 of 3 chats.");
});

test("importing chats adds new ones, keeps existing ones, and skips anything that isn't a chat", async () => {
  const saved = { chats: [{ id: "a", provider: "claude", title: "mine", updatedAt: 3, messages: [{ role: "user", text: "kept" }] }] };
  const h = await harness({ saved });
  await h.importChats({ text: async () => JSON.stringify([
    { id: "a", provider: "claude", title: "clash", messages: [] },
    { id: "b", provider: "codex", remoteSessionId: "gone", docUrl: "javascript:alert(1)", updatedAt: 2, messages: [{ role: "assistant", text: "back" }] },
    { id: "c", provider: "nobody", messages: [] },
    { id: "d", provider: "claude", messages: [{ role: "system", text: "x" }] },
  ]) });
  const byId = Object.fromEntries(chatsOf(saved).map(c => [c.id, c]));
  assert.equal(byId.a.title, "mine");
  assert.equal(byId.b.messages[0].text, "back");
  assert.equal(byId.b.remoteSessionId, null);
  assert.equal(byId.b.docUrl, null);
  assert.ok(!byId.c && !byId.d);
  assert.equal(h.document.getElementById("history-note").textContent, "Imported 1 of 4 chats.");
});

test("a file that isn't a list of chats changes nothing and says so", async () => {
  const saved = { chats: [{ id: "a", provider: "claude", updatedAt: 3, messages: [] }] };
  const h = await harness({ saved });
  for (const body of ["not json", '{"chats":[]}']) {
    await h.importChats({ text: async () => body });
    assert.match(h.document.getElementById("history-note").textContent, /^Could not import that file/);
  }
  assert.ok(chatsOf(saved).some(c => c.id === "a"));
});

// Chrome's PDF viewer for the functions watchPdf injects: they run here, against this document and the frame given.
function pdfTab({ contentType = "application/pdf", protocol, attached = true } = {}) {
  const pdf = { contentType, protocol, attached, asked: [], calls: [] };
  const frame = { contentWindow: { postMessage: (m) => pdf.asked.push(m) } };
  pdf.scripting = { executeScript: async ({ target, world, func }) => { pdf.calls.push({ target, world }); return [{ frameId: 0, result: await func() }]; } };
  pdf.dom = { openOrClosedShadowRoot: () => (pdf.attached ? { querySelector: () => frame } : null) };
  return pdf;
}
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };
async function pdfHarness(pdf, tabsApi) {
  const h = await harness({ tabsApi, scripting: pdf.scripting, dom: pdf.dom, protocol: pdf.protocol });
  Object.assign(h.document, { contentType: pdf.contentType, body: { children: [{}] }, querySelector: () => null });
  h.state.chips.set(7, { id: 7, title: "Paper", url: "https://example.com/paper.pdf" });
  h.fire = async (ms) => { for (const [id, t] of [...h.timers]) if (t.ms === ms) { h.timers.delete(id); t.fn(); } await settle(); };
  h.answer = async (selectedText) => { for (const on of [...h.listeners]) on({ data: { selectedText } }); await settle(); };
  h.chip = () => h.document.getElementById("selection").textContent;
  return h;
}

test("a PDF viewer that answers too late leaves the selected text alone", async () => {
  const pdf = pdfTab();
  const h = await pdfHarness(pdf);
  h.watchPdf(7); await settle();
  await h.answer("picked in the viewer");
  assert.match(h.chip(), /picked in the viewer/);
  await h.fire(800); // the next look at the viewer
  assert.ok(pdf.asked.length >= 2);
  await h.fire(1000); // and no answer
  assert.match(h.chip(), /picked in the viewer/);
  assert.equal(h.state.selection?.text, "picked in the viewer");
});

test("a PDF whose viewer isn't attached yet is asked again; an ordinary page is asked once", async () => {
  const pdf = pdfTab({ attached: false });
  const h = await pdfHarness(pdf);
  h.watchPdf(7); await settle();
  pdf.attached = true;
  await h.fire(800);
  await h.answer("picked once it loaded");
  assert.match(h.chip(), /picked once it loaded/);

  const page = pdfTab({ contentType: "text/html" });
  const o = await pdfHarness(page);
  o.watchPdf(7); await settle();
  const asked = page.calls.length;
  await o.fire(800); await o.fire(800);
  assert.equal(page.calls.length, asked);
  assert.deepEqual(page.asked, []);
});

test("PDF frames inside a page are asked too", async () => {
  const pdf = pdfTab();
  const h = await pdfHarness(pdf);
  h.watchPdf(7); await settle();
  assert.equal(pdf.calls[0].target.allFrames, true);
});

test("a local PDF that was already open is not polled, and is reopened only when the user says so", async (t) => {
  globalThis.chrome = { runtime: { id: "test" } };
  t.after(() => { delete globalThis.chrome; });
  const pdf = pdfTab({ protocol: "file:" });
  const updates = [];
  const h = await pdfHarness(pdf, { get: async (id) => ({ id, url: "file:///C:/a%20b.pdf" }), update: async (id, props) => { updates.push([id, props.url]); } });
  h.watchPdf(7); await settle();
  await h.fire(1000);
  assert.deepEqual(pdf.asked, []);
  assert.equal([...h.timers.values()].filter(t => t.ms === 800).length, 0);
  assert.deepEqual(updates, []); // what they typed into it would be lost
  const button = h.document.getElementById("local-pdf").childNodes.find(n => n.onclick);
  assert.equal(button.textContent, "Reopen");
  button.onclick();
  assert.deepEqual(updates, [[7, "chrome-extension://test/local/a%20b.pdf?f=file%3A%2F%2F%2FC%3A%2Fa%2520b.pdf"]]);
});

const replyButton = (node) => (node.textContent === "Reply" && node.onclick ? node : node.childNodes.map(replyButton).find(Boolean));

test("Reply quotes a saved message, capped like a selection, and an unsent prompt gives back only what was typed", async () => {
  const h = await harness();
  await h.openChat({ id: "c1", provider: "claude", remoteSessionId: "r1", messages: [{ role: "assistant", text: "x".repeat(30_000) }] });
  replyButton(h.document.getElementById("messages")).onclick();
  assert.equal(h.state.selection.text.length, 20_000);
  assert.match(h.document.getElementById("selection").textContent, /^Replying to: /);
  const input = h.document.getElementById("input");
  input.value = "what about this?";
  await h.submit();
  assert.match(h.state.queued.text, /an earlier message in this chat:\n"""\nx/);
  assert.equal(h.state.queued.typed, "what about this?");
  assert.equal(h.state.selection, null);
  assert.equal(h.document.getElementById("selection").textContent, "");
  h.onMessage({ type: "sign_in_required", provider: "claude" });
  assert.equal(input.value, "what about this?");
});

test("passages and comments come back when the message can't be sent; a saved list stays one quote", async () => {
  const h = await harness();
  const list = "Steps:\n\n2. mix\n\n3. bake";
  await h.openChat({ id: "c1", provider: "claude", remoteSessionId: "r1", messages: [
    { role: "assistant", text: "first answer" },
    { role: "user", text: "why?", quote: list },
    { role: "user", text: "both", quote: "1. a\n\n2. b\n\n2. c", quoteLengths: [4, 10] },
  ] });
  const quotes = h.document.getElementById("messages").querySelectorAll(".msg-quote").map((q) => q.textContent);
  assert.deepEqual(quotes, ["“Steps: 2. mix 3. bake”", "“1. a”", "“2. b 2. c”"]);
  const add = (text, comment) => h.passagesUi.add({ text, comment, from: "an earlier message in this chat" }, { editing: false });
  add("first", "q1"); add("answer", "q2");
  const input = h.document.getElementById("input");
  input.value = "thanks";
  await h.submit();
  assert.equal(h.state.queued.typed, "1. q1\n2. q2\n\nthanks");
  add("later", "q3"); // picked while the first two wait
  h.onMessage({ type: "sign_in_required", provider: "claude" });
  assert.equal(input.value, "thanks");
  assert.deepEqual([...h.passagesUi.take()].map((p) => p.comment), ["q1", "q2", "q3"]);
});

test("an answer that just finished streaming can be replied to", async () => {
  const h = await harness();
  h.newChat();
  h.state.sessionId = "s1";
  h.onMessage({ type: "text_delta", sessionId: "s1", text: "fresh answer" });
  h.onMessage({ type: "turn_done", sessionId: "s1", stopReason: "end_turn" });
  replyButton(h.document.getElementById("messages")).onclick();
  assert.equal(h.state.selection.text, "fresh answer");
});

test("a page losing its selection does not drop a quoted message; a new or reopened chat does", async () => {
  const h = await harness();
  await h.openChat({ id: "c1", provider: "claude", remoteSessionId: "r1", messages: [{ role: "assistant", text: "kept" }] });
  replyButton(h.document.getElementById("messages")).onclick();
  h.state.chips.set(7, { id: 7, title: "Paper" });
  h.onMessage({ type: "page_selection", tabId: 7, text: "" });
  await settle();
  assert.equal(h.state.selection?.text, "kept");
  h.newChat();
  assert.equal(h.state.selection, null);
  assert.equal(h.document.getElementById("selection").textContent, "");

  await h.openChat({ id: "c2", provider: "claude", remoteSessionId: "r2", messages: [{ role: "assistant", text: "other" }] });
  replyButton(h.document.getElementById("messages")).onclick();
  await h.openChat({ id: "c3", provider: "claude", remoteSessionId: "r3", messages: [{ role: "user", text: "third" }] });
  assert.equal(h.state.selection, null);
  assert.equal(h.document.getElementById("selection").textContent, "");
});

test("a chat with messages but no agent session hands them to its new session", async () => {
  const h = await harness();
  await h.openChat({ id: "c1", provider: "claude", remoteSessionId: null, messages: [{ role: "user", text: "earlier" }, { role: "assistant", text: "reply" }] });
  assert.equal(h.sent.at(-1).type, "new_session");
  assert.match(h.state.currentChat.carry, /User: earlier/);
});

test("the outgoing line names the provider and the page, adds what a browser tool read, and hides when the turn ends", async () => {
  const h = await liveChat();
  const line = h.document.getElementById("outgoing");
  assert.equal(line.hidden, true);
  h.state.chips.set(7, { id: 7, title: "Example Domain", url: "https://example.test/" });
  h.document.getElementById("input").value = "summarize";
  await h.submit();
  assert.equal(line.hidden, false);
  assert.equal(line.textContent, 'Sending to Anthropic (Claude): your message, page text of "Example Domain"');
  h.onMessage({ type: "tool_status", sessionId: "s1", callId: "tc1", title: "aisp_browser: get_page_text", status: "running" });
  assert.equal(line.textContent, 'Sending to Anthropic (Claude): your message, page text of "Example Domain" + page text');
  h.onMessage({ type: "tool_status", sessionId: "s1", callId: "tc1", title: "aisp_browser: get_page_text", status: "done" });
  assert.equal(line.textContent, 'Sending to Anthropic (Claude): your message, page text of "Example Domain" + page text'); // once per call
  h.turnDone({ stopReason: "end_turn" });
  assert.equal(line.hidden, true);
});

test("the outgoing line counts every tab and says when site notes, memory and earlier messages go too", async () => {
  const h = await harness({ saved: { memory: { preferences: ["Answer in French"], recent: [] } }, sync: { memoryEnabled: true } });
  h.state.started = true;
  await h.openChat({ id: "c1", provider: "claude", remoteSessionId: "r1", messages: [] });
  h.onMessage({ type: "session_started", provider: "claude", sessionId: "s1", remoteSessionId: "r1", promptCapabilities: { image: true } });
  h.state.siteNotesLoaded = true;
  h.state.siteNotes = [{ host: "a.test", note: "Use metric units" }];
  for (let i = 1; i <= 5; i++) h.state.chips.set(i, { id: i, title: `Tab ${i}`, url: `https://${i === 1 ? "a" : "b"}.test/${i}` });
  const line = h.document.getElementById("outgoing"), input = h.document.getElementById("input");
  input.value = "compare";
  await h.submit();
  const sent = h.sent.at(-1);
  assert.equal(sent.contextTabIds.length, 5);
  assert.match(sent.text, /Answer in French/);
  assert.match(sent.text, /Use metric units/);
  assert.equal(line.textContent, 'Sending to Anthropic (Claude): your message, page text of 5 tabs ("Tab 1", "Tab 2" and 3 more), 1 site note, your saved memory');
  h.onMessage({ type: "turn_done", sessionId: "s1", stopReason: "end_turn" });

  h.state.chips.clear();
  h.state.currentChat.carry = "User: earlier";
  input.value = "go on";
  await h.submit();
  assert.match(h.sent.at(-1).text, /<earlier-conversation>/);
  assert.equal(line.textContent, "Sending to Anthropic (Claude): your message, the earlier conversation");
});

// A fake 2D canvas for the screen-frame path: every getImageData call yields one flat RGBA colour.
function fakeCanvas(color) {
  return {
    width: 0, height: 0,
    getContext: () => ({
      drawImage() {},
      getImageData: (_x, _y, w, h) => {
        const data = new Uint8ClampedArray(w * h * 4);
        for (let i = 0; i < w * h; i++) data.set([...color(), 255], i * 4);
        return { data };
      },
    }),
    toDataURL: () => "data:image/jpeg;base64,AAAA",
  };
}

test("a screen frame goes only when the shared screen changed, with a note when it did not, and after a reset it goes again", async () => {
  const h = await liveChat();
  const input = h.document.getElementById("input");
  const line = h.document.getElementById("outgoing");
  let color = [10, 10, 10];
  const create = h.document.createElement;
  h.document.createElement = (tag) => (tag === "canvas" ? fakeCanvas(() => color) : create(tag));
  h.setLocalVideo({ videoWidth: 640, videoHeight: 360 });
  h.setSharingScreenActive(true);

  input.value = "what is on my screen?";
  await h.submit();
  assert.equal(h.sent.at(-1).attachments.length, 1);
  assert.equal(h.sent.at(-1).attachments[0].name, "screen.jpg");
  assert.equal(line.textContent, "Sending to Anthropic (Claude): your message, 1 screen image");
  assert.equal(h.frameGate(), null);
  h.onMessage({ type: "turn_done", sessionId: "s1", stopReason: "end_turn", traceId: h.sent.at(-1).traceId }); // the helper echoes it
  assert.equal(h.frameGate().length, 576);

  // Same screen: no image, a note in the prompt instead.
  input.value = "and now?";
  await h.submit();
  assert.equal(h.sent.at(-1).attachments, undefined);
  assert.equal(h.sent.at(-1).text, "and now?\n\n(Shared screen unchanged since the last image.)");
  assert.equal(line.textContent, "Sending to Anthropic (Claude): your message, screen unchanged");
  h.onMessage({ type: "turn_done", sessionId: "s1", stopReason: "end_turn", traceId: h.sent.at(-1).traceId }); // the helper echoes it

  // The screen changed: attached again.
  color = [200, 200, 200];
  input.value = "and now?";
  await h.submit();
  assert.equal(h.sent.at(-1).attachments.length, 1);
  assert.equal(h.sent.at(-1).text, "and now?");
  h.onMessage({ type: "turn_done", sessionId: "s1", stopReason: "end_turn", traceId: h.sent.at(-1).traceId }); // the helper echoes it

  // Switching provider forgets the last frame.
  pill(h, "ChatGPT").onclick();
  h.onMessage(started("s2", "codex"));
  input.value = "same screen, new provider";
  await h.submit();
  assert.equal(h.sent.at(-1).attachments.length, 1);
  h.onMessage({ type: "turn_done", sessionId: "s2", stopReason: "end_turn", traceId: h.sent.at(-1).traceId }); // the helper echoes it

  // A new chat forgets it too.
  h.newChat();
  h.onMessage(started("s3", "codex"));
  input.value = "same screen, new chat";
  await h.submit();
  assert.equal(h.sent.at(-1).attachments.length, 1);
  h.onMessage({ type: "turn_done", sessionId: "s3", stopReason: "end_turn", traceId: h.sent.at(-1).traceId }); // the helper echoes it

  // Stopping and starting the share does as well.
  input.value = "screen before restart";
  await h.submit();
  assert.equal(h.sent.at(-1).attachments, undefined);
  h.onMessage({ type: "turn_done", sessionId: "s3", stopReason: "end_turn", traceId: h.sent.at(-1).traceId }); // the helper echoes it
  h.setSharingScreenActive(false);
  h.setSharingScreenActive(true);
  input.value = "screen after restart";
  await h.submit();
  assert.equal(h.sent.at(-1).attachments.length, 1);
  h.onMessage({ type: "turn_done", sessionId: "s3", stopReason: "end_turn", traceId: h.sent.at(-1).traceId }); // the helper echoes it
});

test("site notes show a chip, inject once per matching host, and can be skipped for one message", async () => {
  const h = await harness({
    sync: { "sitenote:example.edu": { host: "example.edu", note: "list due dates first" } },
  });
  h.newChat();
  h.state.sessionId = "s1";
  h.state.chips.set(1, { id: 1, title: "Canvas", url: "https://canvas.example.edu/courses" });
  h.state.chips.set(2, { id: 2, title: "Portal", url: "https://portal.example.edu/" });
  await h.refreshSiteNotes();
  h.renderChips();
  const chipsEl = h.document.getElementById("site-notes");
  assert.equal(chipsEl.children.length, 1);
  assert.match(chipsEl.children[0].textContent, /Site note: example\.edu/);

  const input = h.document.getElementById("input");
  input.value = "check my schedule";
  await h.submit();
  const first = h.sent.at(-1);
  assert.equal(first.text, "Notes from the user for example.edu:\nlist due dates first\n\ncheck my schedule");
  assert.equal(h.state.currentChat.messages[0].text, "check my schedule");
  h.turnDone({ stopReason: "end_turn" });

  // Dismiss for this message only
  chipsEl.children[0].children[1].onclick();
  assert.equal(chipsEl.children.length, 0);
  input.value = "second question";
  await h.submit();
  assert.equal(h.sent.at(-1).text, "second question");
  // Reappears for subsequent messages after the skipped one was sent
  assert.equal(chipsEl.children.length, 1);
});

test("memory prepends on the first prompt of a new chat only and records recent tasks when enabled", async () => {
  const saved = { memory: { preferences: ["Answer concisely"], recent: ["Previous task"] } };
  const h = await harness({ saved, sync: { memoryEnabled: true } });
  h.newChat();
  h.state.sessionId = "s1";
  const input = h.document.getElementById("input");
  input.value = "First chat task";
  await h.submit();
  const first = h.sent.at(-1);
  assert.equal(
    first.text,
    "What the user asked me to remember:\n- Answer concisely\n\nRecent tasks:\n- Previous task\n\nFirst chat task",
  );
  assert.equal(h.state.currentChat.messages[0].text, "First chat task");
  assert.deepEqual(saved.memory.recent, ["Previous task", "First chat task"]);
  h.turnDone({ stopReason: "end_turn" });

  input.value = "Follow up in same chat";
  await h.submit();
  assert.equal(h.sent.at(-1).text, "Follow up in same chat");
  assert.deepEqual(saved.memory.recent, ["Previous task", "First chat task"]);
});

test("external_read shows a notice during the call and hides it 5 seconds after completion", async () => {
  const h = await harness();
  const bar = h.document.getElementById("external-read");
  const textEl = h.document.getElementById("external-read-text");

  h.onMessage({ type: "external_read", tool: "get_page_text", phase: "start" });
  assert.equal(bar.hidden, false);
  assert.equal(textEl.textContent, "A coding agent read this tab (get_page_text)");

  h.onMessage({ type: "external_read", tool: "get_page_text", phase: "end" });
  assert.equal(bar.hidden, false);
  const hideTimer = [...h.timers.values()].find(t => t.ms === 5000);
  assert.ok(hideTimer, "expected 5-second hide timer");

  // A new external call before the 5s window expires cancels the hide and updates the tool name.
  h.onMessage({ type: "external_read", tool: "screenshot", phase: "start" });
  assert.equal([...h.timers.values()].filter(t => t.ms === 5000).length, 0);
  assert.equal(bar.hidden, false);
  assert.equal(textEl.textContent, "A coding agent read this tab (screenshot)");

  h.onMessage({ type: "external_read", tool: "screenshot", phase: "end" });
  const nextTimer = [...h.timers.values()].find(t => t.ms === 5000);
  assert.ok(nextTimer);
  nextTimer.fn();
  assert.equal(bar.hidden, true);
});

// ---- routines and site lessons (panel-routines.js runs outside the panel's sandbox, so it sees chrome through globalThis) ----
const findNode = (node, pred) => (pred(node) ? node : node.childNodes.map((c) => findNode(c, pred)).find(Boolean));
const byText = (node, text) => findNode(node, (n) => n.onclick && n.textContent === text); // a button
const PAGE = "https://mail.example.com/compose";
const turnThatActed = (h, text) => {
  h.newChat();
  h.state.sessionId = "s1";
  h.onMessage({ type: "tool_done", sessionId: "s1", tool: "get_accessibility_tree", args: {}, result: [{ ref: "1", role: "textbox", name: "Subject" }, { ref: "2", role: "button", name: "Send" }] });
  h.onMessage({ type: "tool_done", sessionId: "s1", tool: "type", args: { ref: "1", text: "Hi" }, result: { done: "Type", acted: { role: "textbox", name: "Subject", url: PAGE } } });
  h.onMessage({ type: "tool_done", sessionId: "s1", tool: "click", args: { ref: "2" }, result: { done: "Click", acted: { role: "button", name: "Send", url: PAGE } } });
  h.onMessage({ type: "tool_done", sessionId: "old", tool: "click", args: { ref: "9" }, result: { done: "Click", acted: { role: "button", name: "Other", url: PAGE } } });
  h.onMessage({ type: "text_delta", sessionId: "s1", text });
  h.onMessage({ type: "turn_done", sessionId: "s1", stopReason: "end_turn" });
};

test("a turn in which the AI acted offers to save its steps as a routine, which the / picker lists under its own heading", async () => {
  const h = await harness();
  globalThis.chrome = h.chrome;
  turnThatActed(h, "Sent.");
  await settle();
  const messages = h.document.getElementById("messages");
  byText(messages, "Save these steps as a routine").onclick();
  const form = messages.querySelector(".routine-form");
  assert.match(form.textContent, /Type "Hi" into the textbox "Subject" on mail\.example\.com\/compose.*Click the button "Send" on mail\.example\.com\/compose/);
  assert.doesNotMatch(form.textContent, /Other/, "a call from another chat's session is not recorded");
  form.querySelector(".remember-input").value = "Say hi";
  await byText(form, "Save").onclick();
  assert.deepEqual(h.saved.routines.map((r) => [r.name, r.steps.map((s) => s.tool)]), [["Say hi", ["type", "click"]]]);
  assert.match(messages.textContent, /Saved "Say hi"\. Type \/ to run it\./);

  const input = h.document.getElementById("input");
  input.setSelectionRange = () => {};
  input.value = "/say";
  input.selectionStart = 4;
  input.listeners.get("input")();
  await settle();
  const list = h.document.getElementById("mentions");
  assert.deepEqual(list.childNodes.map((li) => [li.textContent, li.attributes.get("role")]), [["Routines", "presentation"], ["Say hiRoutine · 2 steps", "option"]]);
  list.childNodes[1].onclick(); // not in Act mode: it says how to turn it on and does nothing
  await settle();
  assert.equal(input.value, "");
  assert.match(messages.textContent, /Routines run only in Act mode\. Turn on Act in the extension's options/);
});

test("a site-lessons block is kept out of the answer, its history and export, and offered as notes for the site", async () => {
  const sync = {};
  const h = await harness({ sync });
  globalThis.chrome = h.chrome;
  turnThatActed(h, "Sent.\n\n```site-lessons\nSend is under the Subject field.\nThe page reloads after sending.\n```\n");
  await settle();
  const messages = h.document.getElementById("messages");
  assert.doesNotMatch(messages.querySelector(".md").textContent, /site-lessons|reloads/);
  assert.equal(h.state.currentChat.messages.at(-1).text, "Sent.");
  assert.doesNotMatch(h.chatMarkdown(h.state.currentChat), /site-lessons/);
  const card = messages.querySelector(".lessons");
  assert.equal(card.attributes.get("aria-label"), "Save as notes for mail.example.com?");
  const boxes = [];
  findNode(card, (n) => { if (n.type === "checkbox") boxes.push(n); return false; });
  assert.deepEqual(boxes.map((b) => b.checked), [true, true]);
  boxes[1].checked = false;
  await byText(card, "Save").onclick();
  assert.deepEqual(sync["sitenote:mail.example.com"], { host: "mail.example.com", note: "Send is under the Subject field." });
  assert.match(card.textContent, /Saved as notes for mail\.example\.com\./);
});

test("replaying a routine runs each step through the gate; an irreversible one waits for a real click, and Stop ends it", async () => {
  const calls = [];
  const tools = async (tool, args) => {
    calls.push([tool, args]);
    if (tool === "get_accessibility_tree") return [{ ref: "7", role: "textbox", name: "Subject" }, { ref: "8", role: "button", name: "Send" }];
    if (tool === "describe_action") return args.tool === "click" ? { summary: 'Click "Send" on mail.example.com', risk: "irreversible", reason: "It submits a form." } : { summary: "Type", risk: "low" };
    return { done: tool };
  };
  const h = await harness({ sync: { agentMode: "act" }, tabs: [{ id: 5, url: `${PAGE}?x=1`, status: "complete" }], tools });
  globalThis.chrome = h.chrome;
  h.chrome.tabs.get = async (id) => ({ id, url: `${PAGE}?x=1`, status: "complete" });
  const routine = { name: "Say hi", steps: [
    { tool: "type", page: PAGE, target: { role: "textbox", name: "Subject" }, text: "Hi" },
    { tool: "click", page: PAGE, target: { role: "button", name: "Send" } },
  ] };
  const messages = h.document.getElementById("messages");
  let run = h.routinesUi.play(routine);
  await new Promise((r) => setTimeout(r, 1700));
  await settle();
  assert.deepEqual(calls.filter(([t]) => t === "type").map(([, a]) => a), [{ tabId: 5, ref: "7", expect: { role: "textbox", name: "Subject" }, text: "Hi", submit: false }]);
  assert.equal(h.state.running, true, "Stop shows while a routine runs");
  const card = findNode(messages, (n) => n.attributes?.get("aria-label") === "Permission request");
  assert.match(card.textContent, /Click "Send" on mail\.example\.com.*Can't be undone/);
  byText(card, "Allow").onclick({ isTrusted: false }); // a script's click does not allow
  byText(card, "Allow").onclick();
  await settle();
  assert.equal(calls.filter(([t]) => t === "click").length, 0);
  h.document.getElementById("stop").onclick();
  await run;
  assert.equal(calls.filter(([t]) => t === "click").length, 0);
  assert.equal(h.state.running, false);
  assert.match(messages.textContent, /Stopped\.$/);

  calls.length = 0;
  run = h.routinesUi.play(routine);
  await new Promise((r) => setTimeout(r, 1700));
  await settle();
  const cards = [];
  findNode(messages, (n) => { if (n.attributes?.get("aria-label") === "Permission request") cards.push(n); return false; });
  byText(cards.at(-1), "Allow").onclick({ isTrusted: true });
  await run;
  assert.deepEqual(calls.filter(([t]) => t === "click").map(([, a]) => a), [{ tabId: 5, ref: "8", expect: { role: "button", name: "Send" } }]);
  assert.match(messages.textContent, /Step 2 of 2: Click the button "Send".*Done\.$/);
});

test("a step whose element is gone hands the rest of the routine to the AI as a chat message", async () => {
  const tools = async (tool, args) => {
    if (tool === "get_accessibility_tree") return [{ ref: "7", role: "textbox", name: "Subject" }];
    if (tool === "describe_action") return { summary: args.tool, risk: "low" };
    return { done: tool };
  };
  const h = await harness({ sync: { agentMode: "act" }, tabs: [{ id: 5, url: PAGE, status: "complete" }], tools });
  globalThis.chrome = h.chrome;
  h.chrome.tabs.get = async (id) => ({ id, url: PAGE, status: "complete" });
  h.newChat();
  h.state.sessionId = "s1";
  h.state.sessionPending = false;
  await h.routinesUi.play({ name: "Say hi", steps: [
    { tool: "type", page: PAGE, target: { role: "textbox", name: "Subject" }, text: "Hi" },
    { tool: "click", page: PAGE, target: { role: "button", name: "Send" } },
  ] });
  await settle();
  const sent = h.sent.find((m) => m.type === "prompt")?.text ?? h.state.queued?.text;
  assert.match(sent, /^Continue this routine from step 2 of 2 on https:\/\/mail\.example\.com\/compose:\n2\. Click the button "Send" on mail\.example\.com\/compose\nStep 2 stopped here: the button "Send" was not found\.$/m);
  assert.match(h.document.getElementById("messages").textContent, /Step 2 could not be done: the button "Send" was not found\. The AI takes over from here\./);
});

const DOC_A = "a1b2c3d4e5f6" + "0".repeat(52);
const DOC_A_COLLIDE = "a1b2c3d4e5f6" + "1".repeat(52);
const DOC_B = "001122334455" + "2".repeat(52);
const DOC_C = "ffeeddccbbaa" + "3".repeat(52);
const ALIAS_A = `d-${DOC_A.slice(0, 12)}`;
const ALIAS_B = `d-${DOC_B.slice(0, 12)}`;
const ALIAS_C = `d-${DOC_C.slice(0, 12)}`;

test("multi-PDF citations snapshot per assistant message, keep attachments unlinked, and persist across reopen", async () => {
  const h = await harness();
  h.newChat();
  h.state.sessionId = "s1";

  // Turn 1: single PDF A (https) -> bare [p. 2] resolves to A.
  h.onMessage({ type: "document_ready", sessionId: "s1", docId: DOC_A, title: "Alpha PDF", pages: 10, source: "https://example.com/alpha.pdf" });
  h.onMessage({ type: "text_delta", sessionId: "s1", text: "First [p. 2]." });
  h.onMessage({ type: "turn_done", sessionId: "s1", stopReason: "end_turn" });

  // Turn 2: add PDF B (file://) and attachment C (filename must never link); refresh mid-stream.
  h.onMessage({ type: "text_delta", sessionId: "s1", text: `Compare [p. 2 | ${ALIAS_A}], [p. 2 | ${ALIAS_B}], [p. 2 | ${ALIAS_C}], and [p. 2].` });
  h.renderDirty();
  h.onMessage({ type: "document_ready", sessionId: "s1", docId: DOC_B, title: "Beta PDF", pages: 8, source: "file:///C:/docs/beta.pdf" });
  h.onMessage({ type: "document_ready", sessionId: "s1", docId: DOC_C, title: "Notes Attachment", pages: 4, source: "notes.pdf" });
  // Same docId A arriving later as an attachment name keeps its trusted URL.
  h.onMessage({ type: "document_ready", sessionId: "s1", docId: DOC_A, title: "alpha-copy.pdf", pages: 10, source: "alpha-copy.pdf" });
  h.onMessage({ type: "turn_done", sessionId: "s1", stopReason: "end_turn" });

  const chat = h.state.currentChat;
  assert.equal(Object.keys(chat.docSources).length, 3);
  assert.equal(chat.docSources[DOC_A].url, "https://example.com/alpha.pdf");
  assert.equal(chat.docSources[DOC_C].url, undefined);

  // Reopen the saved chat from a fresh harness copy.
  const reopened = await harness();
  await reopened.openChat(structuredClone(chat));
  const articles = reopened.document.getElementById("messages").querySelectorAll(".assistant");
  assert.equal(articles.length, 2);

  // Earlier unqualified [p. 2] stays bound to Alpha PDF instead of jumping or turning ambiguous.
  const t1Links = articles[0].querySelectorAll(".citation-link");
  assert.equal(t1Links.length, 1);
  assert.equal(t1Links[0].href, "https://example.com/alpha.pdf#page=2");

  // Multi-PDF turn links Alpha and Beta, leaves attachment C and bare [p. 2] unlinked.
  const t2Links = articles[1].querySelectorAll(".citation-link");
  assert.deepEqual(t2Links.map((a) => a.href), ["https://example.com/alpha.pdf#page=2", "file:///C:/docs/beta.pdf#page=2"]);
  const t2Badges = articles[1].querySelectorAll(".citation-badge");
  assert.equal(t2Badges.length, 2);
  assert.equal(t2Badges[0].dataset.source, ALIAS_C);
  assert.equal(t2Badges[0].attributes.get("title"), "Notes Attachment");
  assert.equal(t2Badges[1].attributes.get("title"), "Ambiguous citation");
});

test("12-hex docId prefix collision stays unresolved and prevents bare citations from hitting a third doc", async () => {
  const h = await harness();
  h.newChat();
  h.state.sessionId = "s1";
  h.onMessage({ type: "document_ready", sessionId: "s1", docId: DOC_A, title: "Alpha 1", pages: 5, source: "https://example.com/a1.pdf" });
  h.onMessage({ type: "document_ready", sessionId: "s1", docId: DOC_A_COLLIDE, title: "Alpha 2", pages: 5, source: "https://example.com/a2.pdf" });
  h.onMessage({ type: "document_ready", sessionId: "s1", docId: DOC_B, title: "Beta", pages: 5, source: "https://example.com/b.pdf" });
  h.onMessage({ type: "text_delta", sessionId: "s1", text: `[p. 2 | ${ALIAS_A}] [p. 2 | ${ALIAS_B}] [p. 2]` });
  h.onMessage({ type: "turn_done", sessionId: "s1", stopReason: "end_turn" });

  const links = h.document.getElementById("messages").querySelectorAll(".citation-link");
  assert.deepEqual(links.map((a) => a.href), ["https://example.com/b.pdf#page=2"]);
  const badges = h.document.getElementById("messages").querySelectorAll(".citation-badge");
  assert.equal(badges.length, 2);
  assert.equal(badges[0].textContent, `[p. 2 | ${ALIAS_A}]`);
  assert.equal(badges[0].attributes.get("title"), undefined);
  assert.equal(badges[1].textContent, "[p. 2]");
  assert.equal(badges[1].attributes.get("title"), "Ambiguous citation");
});

test("citations survive fork and provider switch, isolate chats, and drop late document_ready from old sessions", async () => {
  const h = await harness();
  h.newChat();
  h.state.sessionId = "s1";
  h.onMessage({ type: "document_ready", sessionId: "s1", docId: DOC_A, title: "Alpha", pages: 5, source: "https://example.com/a.pdf" });
  h.onMessage({ type: "text_delta", sessionId: "s1", text: "Turn 1 [p. 2]." });
  h.onMessage({ type: "turn_done", sessionId: "s1", stopReason: "end_turn" });
  const parentChat = h.state.currentChat;

  // Fork after Turn 1 and add Doc B only in the branch.
  h.forkChat(1);
  h.state.sessionId = "s2";
  // Late document_ready from parent session s1 must be ignored.
  h.onMessage({ type: "document_ready", sessionId: "s1", docId: DOC_C, title: "Stale", pages: 2, source: "https://example.com/stale.pdf" });
  assert.equal(h.state.docSources[DOC_C], undefined);

  h.onMessage({ type: "document_ready", sessionId: "s2", docId: DOC_B, title: "Beta", pages: 5, source: "https://example.com/b.pdf" });
  assert.equal(parentChat.docSources[DOC_B], undefined);

  // Switch provider inside the branch: sources and snapshots stay intact.
  pill(h, "Gemini").onclick();
  assert.ok(h.state.docSources[DOC_A] && h.state.docSources[DOC_B]);
  assert.equal(h.state.currentChat.messages[0].citationSources[ALIAS_B], undefined);
  assert.equal(h.state.currentChat.messages[0].citationSources[ALIAS_A].url, "https://example.com/a.pdf");

  // Starting a brand-new chat clears sources completely.
  h.newChat();
  assert.equal(Object.keys(h.state.docSources).length, 0);
  assert.equal(h.state.docUrl, null);
});

test("importChats sanitizes docSources, message citationSources, and message docUrl", async () => {
  const saved = { chats: [] };
  const h = await harness({ saved });
  await h.importChats({ text: async () => JSON.stringify([{
    id: "imp-1",
    provider: "claude",
    docUrl: "file:///C:/legacy.pdf",
    docSources: {
      [DOC_A]: { url: "https://example.com/a.pdf", title: " Alpha " },
      [DOC_B]: { url: "javascript:alert(1)", title: "Bad" },
      "short-key": { url: "https://evil.example/x.pdf", title: "Skip" },
    },
    messages: [
      {
        role: "assistant",
        text: "See [p. 2].",
        citationSources: {
          [ALIAS_A]: { url: "file:///C:/a.pdf", title: "A" },
          [ALIAS_B]: { url: "data:text/html,x", title: "B" },
          "d-AABBCCDDEEFF": { url: "https://evil.example/upper.pdf", title: "Upper" },
        },
      },
      { role: "assistant", text: "Empty [p. 2].", citationSources: {} },
      { role: "assistant", text: "Legacy [p. 2].", docUrl: "javascript:alert(1)" },
    ],
  }]) });
  const c = chatsOf(saved)[0];
  assert.equal(c.docUrl, null); // legacy docUrl import keeps safeUrl (http/https only)
  assert.deepEqual(plain(c.docSources), {
    [DOC_A]: { url: "https://example.com/a.pdf", title: "Alpha" },
    [DOC_B]: { title: "Bad" },
  });
  assert.deepEqual(plain(c.messages[0].citationSources), {
    [ALIAS_A]: { url: "file:///C:/a.pdf", title: "A" },
    [ALIAS_B]: { title: "B" },
  });
  assert.deepEqual(plain(c.messages[1].citationSources), {});
  assert.equal(c.messages[2].docUrl, null);
});

test("comparison_sources binds to active session only, refreshes stream, isolates turns, and survives reload and fork", async () => {
  const h = await harness();
  h.newChat();
  // Before session_started, missing sessionId, and wrong sessionId are ignored.
  h.onMessage({ type: "comparison_sources", sessionId: null, sources: { "w-42": { title: "Early", url: "https://early.example", status: "included" } } });
  assert.equal(h.state.webSources, null);
  h.state.sessionId = "s1";
  h.onMessage({ type: "comparison_sources", sources: { "w-42": { title: "Missing", url: "https://missing.example", status: "included" } } });
  assert.equal(h.state.webSources, null);
  h.onMessage({ type: "comparison_sources", sessionId: "other", sources: { "w-42": { title: "Other", url: "https://other.example", status: "included" } } });
  assert.equal(h.state.webSources, null);

  // Stream blocks ahead of comparison_sources, then verify refresh re-renders retained blocks.
  h.onMessage({ type: "text_delta", sessionId: "s1", text: "Acme $10 [w-42: ten-dollars] [w-43: nope]\n\nSecond\n\nThird\n\nFourth" });
  h.renderDirty();
  assert.equal(h.document.getElementById("messages").querySelectorAll(".web-citation").length, 0);

  h.onMessage({
    type: "comparison_sources",
    sessionId: "s1",
    sources: {
      "w-42": { title: "Acme", url: "https://acme.example/pricing", status: "included", text: "SECRET_PAGE_TEXT", pageText: "MORE_SECRET" },
      "w-43": { title: "Blocked", url: "https://blocked.example/p", status: "unavailable" },
      "w-44": { title: "Creds", url: "https://u:p@creds.example/", status: "included" },
      "w-45": { title: "Local", url: "file:///C:/local.html", status: "included" },
      "w-46": { title: "Bad", url: "https://bad.example/", status: "bogus" },
      "w-042": { title: "Pad", url: "https://pad.example/", status: "included" },
    },
  });
  const t1Links = h.document.getElementById("messages").querySelectorAll(".citation-link");
  assert.equal(t1Links.length, 1);
  assert.equal(t1Links[0].href, "https://acme.example/pricing#:~:text=ten%2Ddollars");
  const t1Badges = h.document.getElementById("messages").querySelectorAll(".citation-badge");
  assert.equal(t1Badges.length, 1);
  assert.equal(t1Badges[0].dataset.source, "w-43");

  h.onMessage({ type: "turn_done", sessionId: "s1", stopReason: "end_turn" });
  assert.equal(h.state.webSources, null);
  assert.deepEqual(plain(h.state.currentChat.messages[0].webSources), {
    "w-42": { title: "Acme", url: "https://acme.example/pricing", status: "included" },
    "w-43": { title: "Blocked", url: "https://blocked.example/p", status: "unavailable" },
    "w-44": { title: "Creds", status: "included" },
    "w-45": { title: "Local", status: "included" },
  });

  // Turn 2 without comparison_sources must not inherit Turn 1's webSources.
  h.onMessage({ type: "text_delta", sessionId: "s1", text: "Follow-up [w-42: ten-dollars]" });
  h.onMessage({ type: "turn_done", sessionId: "s1", stopReason: "end_turn" });
  assert.equal(h.state.currentChat.messages[1].webSources, undefined);
  assert.equal(h.document.getElementById("messages").querySelectorAll(".assistant")[1].querySelectorAll(".citation-link").length, 0);

  // Turn 3 mixes PDF and a fresh comparison_sources map without mutating Turn 1.
  h.onMessage({ type: "document_ready", sessionId: "s1", docId: DOC_A, title: "Alpha PDF", pages: 5, source: "https://example.com/a.pdf" });
  h.onMessage({ type: "comparison_sources", sessionId: "s1", sources: { "w-42": { title: "Acme New", url: "https://acme.example/new", status: "partial" } } });
  h.onMessage({ type: "text_delta", sessionId: "s1", text: `Mix [p. 2 | ${ALIAS_A}] and [w-42: new-price].` });
  h.onMessage({ type: "turn_done", sessionId: "s1", stopReason: "end_turn" });

  // Reload from saved copy preserves each turn's independent snapshot.
  const reopened = await harness();
  await reopened.openChat(structuredClone(h.state.currentChat));
  const articles = reopened.document.getElementById("messages").querySelectorAll(".assistant");
  assert.equal(articles.length, 3);
  assert.deepEqual(articles[0].querySelectorAll(".citation-link").map((a) => a.href), ["https://acme.example/pricing#:~:text=ten%2Ddollars"]);
  assert.equal(articles[1].querySelectorAll(".citation-link").length, 0);
  assert.deepEqual(articles[2].querySelectorAll(".citation-link").map((a) => a.href), [
    "https://example.com/a.pdf#page=2",
    "https://acme.example/new#:~:text=new%2Dprice",
  ]);

  // Fork clones message snapshots independently and starts without active webSources.
  const parentChat = reopened.state.currentChat;
  reopened.forkChat(1);
  assert.equal(reopened.state.webSources, null);
  reopened.state.currentChat.messages[0].webSources["w-42"].title = "Mutated";
  assert.equal(parentChat.messages[0].webSources["w-42"].title, "Acme");
  assert.deepEqual(reopened.document.getElementById("messages").querySelectorAll(".citation-link").map((a) => a.href), ["https://acme.example/pricing#:~:text=ten%2Ddollars"]);

  // Switching provider clears any in-flight webSources from the old session.
  reopened.state.sessionId = "s2";
  reopened.onMessage({ type: "comparison_sources", sessionId: "s2", sources: { "w-42": { title: "Temp", url: "https://temp.example", status: "included" } } });
  assert.ok(reopened.state.webSources["w-42"]);
  pill(reopened, "Gemini").onclick();
  assert.equal(reopened.state.webSources, null);
});

test("importChats strips root webSources and sanitizes message webSources", async () => {
  const saved = { chats: [] };
  const h = await harness({ saved });
  await h.importChats({ text: async () => JSON.stringify([{
    id: "imp-web-1",
    provider: "claude",
    webSources: { "w-42": { title: "Root", url: "https://root.example", status: "included" } },
    messages: [
      {
        role: "assistant",
        text: "Compare [w-42: ok].",
        webSources: {
          "w-42": { title: " Valid ", url: "https://valid.example/a", status: "included", text: "SECRET" },
          "w-43": { title: "Creds", url: "https://user:pass@evil.example/", status: "included" },
          "w-44": { title: "File", url: "file:///C:/x", status: "partial" },
          "w-45": { title: "BadStatus", url: "https://x.example", status: "ok" },
          "w-09": { title: "Pad", url: "https://pad.example", status: "included" },
        },
      },
      { role: "assistant", text: "Bad shape", webSources: ["not-an-object"] },
    ],
  }]) });
  const c = chatsOf(saved)[0];
  assert.equal(c.webSources, undefined);
  assert.deepEqual(plain(c.messages[0].webSources), {
    "w-42": { title: "Valid", url: "https://valid.example/a", status: "included" },
    "w-43": { title: "Creds", status: "included" },
    "w-44": { title: "File", status: "partial" },
  });
  assert.equal(c.messages[1].webSources, undefined);
});

test("an action the AI starts makes the chat a task and stays uncertain until the page reports back", async () => {
  const h = await liveChat();
  const chat = h.state.currentChat;
  h.setRunning(true);
  h.onMessage({ type: "tool_event", sessionId: "other", callId: "x", tool: "click", args: { tabId: 3, ref: 1 }, phase: "start" });
  assert.equal(chat.task, undefined); // another session's call is not this chat's
  h.onMessage({ type: "tool_event", sessionId: "s1", callId: "c1", tool: "click", args: { tabId: 3, ref: 7 }, phase: "start" });
  assert.equal(chat.task.steps[0].status, "uncertain");
  assert.equal(chat.task.inFlight, true);
  await new Promise(r => setTimeout(r, 0));
  assert.ok(h.writes.some(w => Object.values(w).some(v => v?.task?.steps?.[0]?.status === "uncertain"))); // saved before the outcome is known
  h.onMessage({ type: "tool_event", sessionId: "s1", callId: "c1", tool: "click", args: { tabId: 3, ref: 7 }, phase: "ok", acted: { role: "button", name: "Send" }, uncertain: true });
  assert.equal(chat.task.steps[0].status, "uncertain"); // dispatched, but the page could not confirm it
  assert.match(chat.task.steps[0].target, /button "Send"/);

  h.turnDone({ stopReason: "cancelled" });
  assert.equal(chat.task.inFlight, undefined);
  assert.equal(chat.task.interruption.reason, "stopped");
  const buttons = h.document.getElementById("messages").querySelectorAll(".msg-continue").map(b => b.textContent);
  assert.ok(buttons.includes("Resume task"));
  assert.ok(!buttons.includes("Continue")); // continuing the cut-off text could repeat the click

  const gemini = pill(h, "Gemini");
  gemini.onclick();
  assert.match(chat.carry, /## Task state/);
  assert.match(chat.carry, /Uncertain actions[^\n]*\n- click tab 3 button "Send"/);
});

test("a task turn the panel never saw finish is offered as Resume task when the chat reopens", async () => {
  const h = await harness();
  h.state.started = true;
  const task = { ...taskState.updateTaskFromMessages(null, [{ role: "user", text: "Compare the two plans" }]), inFlight: true };
  await h.openChat({ id: "c2", provider: "claude", remoteSessionId: "r2", title: "t", messages: [{ role: "user", text: "Compare the two plans" }], task });
  assert.equal(h.state.currentChat.task.interruption.reason, "restart");
  assert.equal(h.state.currentChat.task.inFlight, undefined);
  assert.match(shown(h), /This task was interrupted/);
  assert.match(shown(h), /Resume task/);
});

test("an ordinary stopped answer still offers Continue, not Resume task", async () => {
  const h = await liveChat();
  h.setRunning(true);
  h.appendDelta("text", "some text");
  h.turnDone({ stopReason: "cancelled" });
  const buttons = h.document.getElementById("messages").querySelectorAll(".msg-continue").map(b => b.textContent);
  assert.ok(buttons.includes("Continue"));
  assert.ok(!buttons.includes("Resume task"));
});

test("a dry-run click is not kept as a step, and a finished task drops its old next step", async () => {
  const h = await liveChat();
  const chat = h.state.currentChat;
  h.setRunning(true);
  h.onMessage({ type: "tool_event", sessionId: "s1", callId: "d1", tool: "click", args: { tabId: 3, ref: 7 }, phase: "start" });
  h.onMessage({ type: "tool_event", sessionId: "s1", callId: "d1", tool: "click", args: { tabId: 3, ref: 7 }, phase: "ok", dry: true });
  assert.equal(chat.task.steps.length, 0);
  h.appendDelta("text", "Read plan A.\n\n```task-progress\nnext: send the email\n```");
  h.turnDone({ stopReason: "cancelled" });
  assert.equal(chat.task.progress.next, "send the email");

  h.setRunning(true);
  chat.task.inFlight = true; // as submit() marks a task turn
  h.appendDelta("text", "Sent.");
  h.turnDone({ stopReason: "end_turn" });
  assert.deepEqual({ ...chat.task.progress }, { done: [], open: [], next: "" });
  assert.equal(chat.task.interruption, null);
});

test("a chat deleted in another window says so instead of coming back", async () => {
  const saved = { chats: [historyChat("gone", 1), historyChat("keep", 2)] };
  const h = await harness({ saved });
  h.state.currentChat = historyChat("gone", 3);
  await removeChat("gone", h.chrome.storage.local);
  await h.saveCurrentChat();
  assert.deepEqual(chatsOf(saved).map(c => c.id), ["keep"]);
  assert.match(h.document.getElementById("banner-text").textContent, /deleted in another window/);
});

const settled = () => new Promise(r => setTimeout(r, 0));
const answerChat = (id, extra) => ({ id, provider: "claude", remoteSessionId: `remote-${id}`, updatedAt: Date.now(), messages: [{ role: "assistant", text: `answer of ${id}` }], ...extra });
const acquired = h => h.sent.filter(m => m.type === "new_session" || m.type === "resume_session").map(m => m.remoteSessionId ?? m.type);
const request = (chatId, extra) => ({ openChatRequest: { chatId, windowId: 7, at: Date.now(), ...extra } });

test("a request from Settings wins over the automatic restore and starts one session", async () => {
  const session = request("scheduled");
  const saved = { chats: [answerChat("scheduled", { updatedAt: 0 }), answerChat("last")] };
  const h = await harness({ session, saved, local: { openChat: "last" } });
  await h.restoreOrNew();
  assert.equal(h.state.currentChat.id, "scheduled");
  assert.deepEqual(acquired(h), ["remote-scheduled"]);
  assert.equal(session.openChatRequest, undefined);
});

test("an open panel handles a request for its window only, and ignores an old one", async () => {
  const session = {};
  const h = await harness({ session, saved: { chats: [answerChat("scheduled")] } });
  h.state.started = true;
  h.newChat();
  const ask = async value => {
    Object.assign(session, value);
    h.emitSession({ openChatRequest: { newValue: value.openChatRequest } });
    await settled();
  };
  await ask(request("scheduled", { windowId: 8 }));
  assert.ok(session.openChatRequest, "another window's request stays for that window");
  await ask(request("scheduled", { at: Date.now() - 31_000 }));
  assert.notEqual(h.state.currentChat.id, "scheduled");
  h.document.getElementById("input").value = "draft";
  h.setRunning(true);
  await ask(request("scheduled"));
  assert.notEqual(h.state.currentChat.id, "scheduled", "an answer in progress is not cut off");
  assert.match(h.document.getElementById("banner-text").textContent, /^Wait for this answer/);
  h.setRunning(false);
  await ask(request("scheduled"));
  assert.equal(h.state.currentChat.id, "scheduled");
  assert.equal(h.document.getElementById("input").value, "draft");
  assert.equal(session.openChatRequest, undefined);
});

test("Open answer pressed while the panel is still connecting wins over the automatic restore", async () => {
  const saved = { scheduleNotice: { name: "News", chatId: "scheduled", ok: true, error: "", more: 0 }, chats: [answerChat("scheduled", { updatedAt: 0 }), answerChat("last")] };
  const h = await harness({ saved, local: { openChat: "last" } });
  await settled();
  h.state.started = false;
  h.document.getElementById("run-notice-open").onclick();
  await settled();
  await h.restoreOrNew();
  assert.equal(h.state.currentChat.id, "scheduled");
  assert.deepEqual(acquired(h), ["remote-scheduled"]);
});

test("a requested answer that is no longer saved says so and opens nothing", async () => {
  const session = {};
  const h = await harness({ session, saved: { chats: [] } });
  h.state.started = true;
  h.newChat();
  const before = h.state.currentChat;
  Object.assign(session, request("gone"));
  h.emitSession({ openChatRequest: { newValue: session.openChatRequest } });
  await settled();
  assert.equal(h.document.getElementById("banner-text").textContent, "This answer is no longer in History.");
  assert.equal(h.state.currentChat, before);

  // On start the panel still restores as usual, and the message survives that.
  const started = await harness({ session: request("gone"), saved: { chats: [] } });
  await started.restoreOrNew();
  assert.equal(started.document.getElementById("banner").hidden, false);
  assert.equal(started.document.getElementById("banner-text").textContent, "This answer is no longer in History.");
  assert.ok(started.state.currentChat);
});

test("the finished run notice shows names as text, and Open answer and Dismiss clear it", async () => {
  const notice = { name: "<img src=x onerror=alert(1)>", chatId: "scheduled", ok: true, error: "", more: 2 };
  const h = await harness({ saved: { scheduleNotice: notice, chats: [answerChat("scheduled")] } });
  await settled();
  const bar = h.document.getElementById("run-notice"), text = h.document.getElementById("run-notice-text");
  const open = h.document.getElementById("run-notice-open");
  assert.equal(bar.hidden, false);
  assert.equal(text.textContent, `${notice.name} has finished. (and 2 more in Settings)`);
  assert.equal(text.children.length, 0);
  assert.equal(open.hidden, false);
  h.state.started = true;
  h.setRunning(true);
  open.onclick();
  assert.equal(bar.hidden, false, "the notice stays while an answer is in progress");
  h.setRunning(false);
  open.onclick();
  await settled();
  assert.equal(bar.hidden, true);
  assert.equal(h.state.currentChat.id, "scheduled");
  assert.equal(h.saved.scheduleNotice, undefined);
  assert.equal(h.badges.at(-1), "");

  h.emitLocal({ scheduleNotice: { newValue: { name: "News", ok: false, error: "Sign in to Claude.", more: 0 } } });
  assert.equal(bar.hidden, false);
  assert.equal(text.textContent, "News did not finish: Sign in to Claude.");
  assert.equal(open.hidden, true);
  h.document.getElementById("run-notice-dismiss").onclick();
  assert.equal(bar.hidden, true);
  h.emitLocal({ scheduleNotice: { newValue: notice } });
  h.emitLocal({ scheduleNotice: { oldValue: notice } }); // dismissed in another panel
  assert.equal(bar.hidden, true);
});

const API_STATUSES = ["claude", "codex", "gemini", "nvidia", "openrouter"].map(id => ({ id, installed: true, signIn: "unknown" }));
const tabNames = h => h.document.getElementById("providers").children.map(b => serialize(b).match(/Claude|ChatGPT|Gemini|NVIDIA|OpenRouter/)?.[0]);

test("NVIDIA and OpenRouter have a tab only while their key is saved, also in an open panel", async () => {
  const h = await harness({ saved: { lastProvider: "openrouter" } });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(h.state.provider, "claude", "the last used AI is hidden, so the panel starts on another");
  h.onMessage({ type: "providers", providers: API_STATUSES }); // installed: the helper found a key in the environment
  assert.deepEqual(tabNames(h), ["Claude", "ChatGPT", "Gemini"]);
  h.emitLocal({ openrouterKey: { newValue: "sk-1" } });
  assert.deepEqual(tabNames(h), ["Claude", "ChatGPT", "Gemini", "OpenRouter"]);
  h.emitLocal({ openrouterKey: { oldValue: "sk-1" } });
  assert.deepEqual(tabNames(h), ["Claude", "ChatGPT", "Gemini"]);
});

test("a chat whose key was removed waits for a new key, and an empty one moves to another AI", async () => {
  const h = await harness({ saved: { openrouterKey: "sk-1" } });
  await new Promise(r => setTimeout(r, 0));
  h.onMessage({ type: "providers", providers: API_STATUSES });
  const opens = () => h.sent.filter(m => m.type === "resume_session").length;
  h.emitLocal({ openrouterKey: { oldValue: "sk-1" } });
  await h.openChat({ id: "c1", provider: "openrouter", remoteSessionId: "r1", messages: structuredClone(EXCHANGE) });
  assert.equal(opens(), 0);
  assert.equal(h.document.getElementById("signin").hidden, false);
  assert.equal(h.document.getElementById("signin-text").textContent, "OpenRouter needs an API key.");
  assert.equal(h.document.getElementById("signin-btn").textContent, "Open Settings");
  h.document.getElementById("input").value = "hello";
  await h.submit();
  assert.equal(h.sent.some(m => m.type === "prompt"), false);
  h.emitLocal({ openrouterKey: { newValue: "sk-2" } });
  assert.equal(opens(), 0, "not before the helper has the key");
  h.onMessage({ type: "providers", providers: API_STATUSES });
  assert.equal(opens(), 1);
  assert.equal(h.document.getElementById("signin").hidden, true);
  h.emitLocal({ openrouterKey: { oldValue: "sk-2" } });
  h.newChat();
  assert.equal(h.state.provider, "claude");
});
