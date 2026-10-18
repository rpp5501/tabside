import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { createDocument, serialize } from "./dom-harness.js";
import { renderMarkdown, safeUrl } from "../markdown.js";

const source = (await readFile(new URL("../panel.js", import.meta.url), "utf8")).replace(/^import .*$/m, "");
async function harness({ saved = {}, get } = {}) {
  const document = createDocument();
  globalThis.document = document;
  const sent = [], reads = [], writes = [], timers = new Map();
  let timerId = 0;
  const port = { postMessage: msg => sent.push(msg), onMessage: { addListener() {} }, onDisconnect: { addListener() {} } };
  const chrome = {
    runtime: { connect: () => port },
    tabs: { query: async () => [] },
    storage: { local: {
      get: async keys => { reads.push(keys); return get ? get(keys) : saved; },
      set: async values => { writes.push(values); Object.assign(saved, values); },
    } },
  };
  const api = await vm.runInNewContext(`(async () => { ${source}\nreturn { state, onMessage, appendDelta, renderDirty, turnDone, newChat, flushConfig: () => configQueue }; })()`, {
    chrome, document, console, renderMarkdown, safeUrl, URLSearchParams,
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
  assert.deepEqual(h.sent.map(m => m.type), ["list_providers"]);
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
  let resolve;
  const h = await harness({ get: () => new Promise(r => { resolve = r; }) });
  h.state.sessionId = "old";
  h.onMessage(config("old")); await Promise.resolve();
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
