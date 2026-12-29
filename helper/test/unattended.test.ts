import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Helper } from "../src/helper.js";
import type { Adapter } from "../src/acp.js";
import { GEMINI_AGENT } from "../src/providers.js";
import type { HelperToPanel, ProviderId } from "../../shared/protocol.js";

test("a scheduled prompt's Claude session gets no web search; an ordinary one keeps it", async t => {
  const requests: any[] = [], messages: HelperToPanel[] = [];
  const helper = new Helper(message => messages.push(message));
  const adapter = {
    provider: "claude", idleMs: 0, capabilities: {}, promptCapabilities: {}, close() {}, stopped: Promise.resolve(),
    connection: { signal: new AbortController().signal, agent: { request: async (_method: string, params: unknown) => { requests.push(params); return { sessionId: `s${requests.length}` }; } } },
  } as unknown as Adapter;
  (helper as unknown as { adapters: Map<ProviderId, Promise<Adapter>> }).adapters.set("claude", Promise.resolve(adapter));
  t.after(() => helper.close());
  await helper.handle({ type: "settings", pcAccess: false, autoAllowReadTools: true });
  await helper.handle({ type: "new_session", provider: "claude" });
  await helper.handle({ type: "new_session", provider: "claude", unattended: true });
  const [ordinary, scheduled] = requests.map(r => r._meta.claudeCode.options);
  assert.deepEqual(ordinary.tools, ["WebSearch"]);
  assert.deepEqual(scheduled.tools, []);
  assert.ok(scheduled.disallowedTools.includes("WebSearch") && scheduled.disallowedTools.includes("Bash"));
  assert.equal(scheduled.strictMcpConfig, true); // the rest of the lockdown is unchanged
  assert.deepEqual(messages.filter(m => m.type === "session_started").map(m => m.unattended), [undefined, true]);
  await helper.handle({ type: "settings", pcAccess: true, autoAllowReadTools: true });
  await helper.handle({ type: "new_session", provider: "claude", unattended: true }); // the panel had not seen the change yet
  assert.equal(requests.length, 2);
  assert.match((messages.filter(m => m.type === "error").at(-1) as { message: string }).message, /Scheduled prompts do not run/);
});

test("without PC access Gemini gets none of its own file or command tools, no mode setting, and only the panel's tools are allowed", async t => {
  const requests: any[] = [], modes: any[] = [], messages: HelperToPanel[] = [];
  const helper = new Helper(message => messages.push(message));
  const mode = { id: "mode", name: "Session Mode", category: "mode", type: "select", currentValue: "yolo", options: [{ value: "default", name: "Default" }, { value: "yolo", name: "YOLO" }] };
  const adapter = {
    provider: "gemini", idleMs: 0, capabilities: {}, promptCapabilities: {}, close() {}, stopped: Promise.resolve(),
    connection: { signal: new AbortController().signal, agent: { request: async (method: string, params: unknown) => {
      if (method === "session/set_config_option") { modes.push(params); return { configOptions: [{ ...mode, currentValue: "default" }] }; }
      requests.push(params); return { sessionId: `s${requests.length}`, configOptions: [mode] };
    } } },
  } as unknown as Adapter;
  (helper as unknown as { adapters: Map<ProviderId, Promise<Adapter>> }).adapters.set("gemini", Promise.resolve(adapter));
  t.after(() => helper.close());
  const options = [{ optionId: "yes", kind: "allow_once", name: "Allow" }, { optionId: "no", kind: "reject_once", name: "Reject" }];
  const ask = async (sessionId: string, title: string) => (await (helper as any).permission("gemini", { sessionId, toolCall: { toolCallId: "1", title }, options })).outcome.optionId;
  const offered = () => (messages.filter(m => m.type === "session_config").at(-1) as { options: { id: string }[] }).options.map(o => o.id);

  await helper.handle({ type: "settings", pcAccess: false, autoAllowReadTools: true });
  await helper.handle({ type: "new_session", provider: "gemini" });
  assert.deepEqual(requests[0]._meta.antigravity, { enabledTools: ["search_web"], eagerMcpServers: ["aisp_browser"] });
  assert.deepEqual(offered(), []);
  assert.deepEqual(modes, [{ sessionId: "s1", configId: "mode", value: "default" }]);
  assert.equal(await ask("s1", "Run search_web?"), "yes");
  assert.equal(await ask("s1", "Run find_in_page?"), "yes");
  for (const title of ["Run view_file?", "Run run_command?", "Run find_in_page? && del x", "Get-ChildItem"]) assert.equal(await ask("s1", title), "no", title);

  await helper.handle({ type: "resume_session", provider: "gemini", remoteSessionId: "old" });
  assert.deepEqual(requests[1]._meta, requests[0]._meta);
  assert.equal(modes[1].sessionId, "old");

  await helper.handle({ type: "new_session", provider: "gemini", unattended: true });
  assert.deepEqual(requests[2]._meta.antigravity.enabledTools, []);
  assert.equal(await ask("s3", "Run search_web?"), "no");

  await helper.handle({ type: "settings", pcAccess: true, autoAllowReadTools: true });
  await helper.handle({ type: "new_session", provider: "gemini" });
  assert.equal(requests[3]._meta, undefined);
  assert.deepEqual(offered(), ["mode"]);
  assert.equal(modes.length, 3);
});

test("the Antigravity CLI gets its tools from an agent file, and only without PC access", async t => {
  const cwds: string[] = [], requests: any[] = [];
  const helper = new Helper(() => {});
  const adapter = {
    provider: "gemini", takesAgentFile: true, idleMs: 0, capabilities: {}, promptCapabilities: {}, close() {}, stopped: Promise.resolve(),
    connection: { signal: new AbortController().signal, agent: { request: async (_method: string, params: any) => {
      const file = join(params.cwd, ".agents", "agents", `${GEMINI_AGENT}.md`);
      cwds.push(existsSync(file) ? readFileSync(file, "utf8") : ""); // read during the request: the CLI reads it while it opens the chat
      requests.push(params);
      return { sessionId: `s${requests.length}` };
    } } },
  } as unknown as Adapter;
  (helper as unknown as { adapters: Map<ProviderId, Promise<Adapter>> }).adapters.set("gemini", Promise.resolve(adapter));
  t.after(() => helper.close());
  await helper.handle({ type: "settings", pcAccess: false, autoAllowReadTools: true });
  await helper.handle({ type: "new_session", provider: "gemini" });
  await helper.handle({ type: "resume_session", provider: "gemini", remoteSessionId: "old" });
  await helper.handle({ type: "new_session", provider: "gemini", unattended: true });
  const ask = async (name: string) => (await (helper as any).permission("gemini", { sessionId: "s1", toolCall: { toolCallId: "1", name, title: `Run ${name}` },
    options: [{ optionId: "yes", kind: "allow_once", name: "Allow" }, { optionId: "no", kind: "reject_once", name: "Reject" }] })).outcome.optionId;
  assert.equal(await ask("mcp_aisp_browser_list_tabs"), "yes");
  assert.equal(await ask("mcp_other_list_tabs"), "no");
  await helper.handle({ type: "settings", pcAccess: true, autoAllowReadTools: true });
  await helper.handle({ type: "new_session", provider: "gemini" });
  for (const file of cwds.slice(0, 2)) assert.match(file, /^tools: \[search_web\]\nexcludeDefaultComponents: true$/m);
  assert.match(cwds[2], /^tools: \[\]\nexcludeDefaultComponents: true$/m);
  assert.equal(cwds[3], "");
  assert.deepEqual(requests[3]._meta, { antigravity: { eagerMcpServers: ["aisp_browser"] } });
});
