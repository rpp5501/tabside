import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { createDocument, serialize } from "./dom-harness.js";
import { renderMarkdown, safeUrl, mathReady } from "../markdown.js";
await mathReady;

const source = (await readFile(new URL("../panel.js", import.meta.url), "utf8")).replace(/^import .*$/m, "");
async function harness({ saved = {}, get, set } = {}) {
  const document = createDocument();
  globalThis.document = document;
  const sent = [], reads = [], writes = [], timers = new Map();
  let timerId = 0;
  const port = { postMessage: msg => sent.push(msg), onMessage: { addListener() {} }, onDisconnect: { addListener() {} } };
  const chrome = {
    runtime: { connect: () => port },
    tabs: { query: async () => [] },
    storage: { local: {
      get: async keys => {
        if (keys[0] === "lastProvider") return { lastProvider: saved.lastProvider }; // panel startup; not a settings read
        if (keys[0] === "controlsCollapsed") return {}; // panel startup (collapsed header); not a settings read
        reads.push(keys); return get ? get(keys) : saved;
      },
      set: async values => { writes.push(values); if (set) await set(values); Object.assign(saved, values); },
    } },
  };
  const api = await vm.runInNewContext(`(async () => { ${source}\nreturn { state, onMessage, appendDelta, renderDirty, turnDone, newChat, openChat, prewarm, flushQueued, handleDocumentReady, saveConfigs, getSavedConfigs, flushConfig: () => configQueue }; })()`, {
    chrome, document, console, renderMarkdown, safeUrl, mathReady, URLSearchParams, Blob,
    addEventListener() {},
    location: { search: "" }, window: { addEventListener() {} },
    setTimeout: (fn, ms) => { timers.set(++timerId, { fn, ms }); return timerId; },
    clearTimeout: id => timers.delete(id),
  });
  return { ...api, document, sent, reads, writes, timers };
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
