import { test } from "node:test";
import assert from "node:assert/strict";
import { formatMcpCommands, initExternalMcpOptions } from "../external-mcp-options.js";
import { createExternalReadNotice } from "../external-notice.js";

test("formatMcpCommands builds Claude Code and Codex registration commands", () => {
  const cmds = formatMcpCommands("C:\\repo\\dist\\helper\\src\\index.js");
  assert.equal(cmds.claude, 'claude mcp add aisp-browser -- node "C:\\repo\\dist\\helper\\src\\index.js" --external-mcp');
  assert.equal(cmds.codex, 'codex mcp add aisp-browser -- node "C:\\repo\\dist\\helper\\src\\index.js" --external-mcp');
});

test("createExternalReadNotice handles overlapping calls before starting the hide timer", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const bar = { hidden: true };
  const textEl = { textContent: "" };
  const settingsBtn = { hidden: true, onclick: null };
  let opened = 0;

  const notice = createExternalReadNotice({ bar, textEl, settingsBtn, openSettings: () => { opened++; } });
  assert.equal(settingsBtn.hidden, false);
  settingsBtn.onclick();
  assert.equal(opened, 1);

  notice.handle({ type: "external_read", tool: "get_page_text", phase: "start" });
  notice.handle({ type: "external_read", tool: "doc_search", phase: "start" });
  notice.handle({ type: "external_read", tool: "get_page_text", phase: "end" });
  t.mock.timers.tick(6000);
  assert.equal(bar.hidden, false, "still visible while the second call is running");

  notice.handle({ type: "external_read", tool: "doc_search", phase: "end" });
  t.mock.timers.tick(4999);
  assert.equal(bar.hidden, false);
  t.mock.timers.tick(1);
  assert.equal(bar.hidden, true);
});

test("Options asks for the helper path (which starts the helper) only once external access is turned on", async () => {
  const listeners = {};
  const el = (id) => ({ id, textContent: "", checked: false, addEventListener: (type, fn) => { listeners[`${id}:${type}`] = fn; } });
  const els = Object.fromEntries(["claude-mcp-cmd", "codex-mcp-cmd", "copy-claude-mcp", "copy-codex-mcp", "externalMcp"].map(id => [id, el(id)]));
  const sent = [];
  globalThis.document = { getElementById: (id) => els[id] ?? null };
  globalThis.chrome = {
    storage: { local: { get: async () => ({}) }, sync: { get: async () => ({ externalMcp: false }) }, onChanged: { addListener() {} } },
    runtime: { sendMessage: async (msg) => { sent.push(msg); return { helperPath: "C:\\x\\index.js" }; } },
  };
  try {
    await initExternalMcpOptions();
    assert.deepEqual(sent, []);
    els.externalMcp.checked = true;
    listeners["externalMcp:change"]();
    await new Promise(r => setTimeout(r, 0));
    assert.deepEqual(sent, [{ type: "get_helper_path" }]);
    assert.match(els["claude-mcp-cmd"].textContent, /node "C:\\x\\index.js" --external-mcp/);
  } finally {
    delete globalThis.document;
    delete globalThis.chrome;
  }
});
