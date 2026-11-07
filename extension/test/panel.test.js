import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { createDocument, serialize } from "./dom-harness.js";
import { renderMarkdown, safeUrl, mathReady } from "../markdown.js";
await mathReady;

const source = (await readFile(new URL("../panel.js", import.meta.url), "utf8")).replace(/^import .*$/gm, "");
async function harness({ saved = {}, get, set, render = renderMarkdown, post, query, tabs = [], scripting, dom, protocol = "https:" } = {}) {
  const document = createDocument();
  globalThis.document = document;
  const sent = [], reads = [], writes = [], timers = new Map(), listeners = new Set();
  let timerId = 0;
  const port = { postMessage: msg => { post?.(msg); sent.push(msg); }, onMessage: { addListener() {} }, onDisconnect: { addListener() {} } };
  const chrome = {
    runtime: { connect: () => port },
    scripting, dom,
    tabs: { query: async q => { query?.(q); return tabs; } },
    storage: { local: {
      get: async keys => {
        if (keys[0] === "lastProvider") return { lastProvider: saved.lastProvider }; // panel startup; not a settings read
        if (keys[0] === "controlsCollapsed") return {}; // panel startup (collapsed header); not a settings read
        if (keys[0] === "panelZoom") return {}; // panel startup (saved zoom); not a settings read
        reads.push(keys); return get ? get(keys) : saved;
      },
      set: async values => { writes.push(values); if (set) await set(values); Object.assign(saved, values); },
    } },
  };
  const api = await vm.runInNewContext(`(async () => { ${source}\nreturn { state, onMessage, appendDelta, renderDirty, turnDone, newChat, openChat, prewarm, flushQueued, handleDocumentReady, watchPdf, submit, saveConfigs, getSavedConfigs, flushConfig: () => configQueue }; })()`, {
    chrome, document, console, renderMarkdown: render, safeUrl, mathReady, tabShowsVisualMedia: async () => false, URLSearchParams, Blob,
    addEventListener: (type, fn) => { if (type === "message") listeners.add(fn); }, removeEventListener: (_type, fn) => listeners.delete(fn),
    getSelection: () => ({ anchorNode: null, focusNode: null, toString: () => "" }),
    location: { search: "", protocol }, window: { addEventListener() {} },
    setTimeout: (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; },
    clearTimeout: id => timers.delete(id),
  });
  return { ...api, document, sent, reads, writes, timers, listeners };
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
  assert.equal(h.timers.size, 1);
  h.newChat();
  assert.equal(h.timers.size, 0);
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
  assert.equal(h.timers.size, 0);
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

// Chrome's PDF viewer for the functions watchPdf injects: they run here, against this document and the frame given.
function pdfTab({ contentType = "application/pdf", protocol, attached = true } = {}) {
  const pdf = { contentType, protocol, attached, asked: [], calls: [] };
  const frame = { contentWindow: { postMessage: (m) => pdf.asked.push(m) } };
  pdf.scripting = { executeScript: async ({ target, world, func }) => { pdf.calls.push({ target, world }); return [{ frameId: 0, result: await func() }]; } };
  pdf.dom = { openOrClosedShadowRoot: () => (pdf.attached ? { querySelector: () => frame } : null) };
  return pdf;
}
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };
async function pdfHarness(pdf) {
  const h = await harness({ scripting: pdf.scripting, dom: pdf.dom, protocol: pdf.protocol });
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

test("a local PDF is not polled, because the viewer's answer can't reach it, and the user is told once", async () => {
  const pdf = pdfTab({ protocol: "file:" });
  const h = await pdfHarness(pdf);
  h.watchPdf(7); await settle();
  assert.deepEqual(pdf.asked, []);
  assert.match(h.document.getElementById("banner-text").textContent, /right-click/);
  assert.equal([...h.timers.values()].filter(t => t.ms === 800).length, 0);
  h.document.getElementById("banner-text").textContent = "";
  h.watchPdf(7); await settle();
  assert.equal(h.document.getElementById("banner-text").textContent, "");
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
