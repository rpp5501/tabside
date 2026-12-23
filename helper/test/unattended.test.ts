import { test } from "node:test";
import assert from "node:assert/strict";
import { Helper } from "../src/helper.js";
import type { Adapter } from "../src/acp.js";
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
