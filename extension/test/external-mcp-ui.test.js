import { test } from "node:test";
import assert from "node:assert/strict";
import { formatMcpCommands } from "../external-mcp-options.js";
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
