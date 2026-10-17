// Deliberately raw ACP JSON-RPC: exercises the helper SDK against an independent peer.
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { isAbsolute } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { McpServerStdio } from "@agentclientprotocol/sdk";

const mode = process.argv[2];
let authenticated = mode !== "auth";
let sequence = 100;
const sessions = new Map<string, McpServerStdio>();
const pending = new Map<number, (result: any) => void>();
const cancelled = new Map<string, () => void>();
const clients = new Set<Client>();
function send(message: unknown): void { process.stdout.write(JSON.stringify(message) + "\n"); }
function update(sessionId: string, update: unknown): void { send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } }); }
function call(method: string, params: unknown): Promise<any> {
  const id = sequence++;
  return new Promise(resolve => { pending.set(id, resolve); send({ jsonrpc: "2.0", id, method, params }); });
}

async function handle(m: any): Promise<void> {
  if (!m.method) { pending.get(m.id)?.(m.result); pending.delete(m.id); return; }
  if (m.method === "session/cancel") { cancelled.get(m.params.sessionId)?.(); return; }
  let result: unknown = {};
  switch (m.method) {
    case "initialize":
      assert.equal(m.params.protocolVersion, 1);
      assert.deepEqual(m.params.clientCapabilities, { fs: { readTextFile: false, writeTextFile: false }, terminal: false });
      assert.equal(process.env.OPENAI_API_KEY, undefined);
      result = { protocolVersion: 1, agentCapabilities: {}, authMethods: [{ id: "chat-gpt", name: "ChatGPT" }, { id: "oauth-personal", name: "Google" }] }; break;
    case "authenticate":
      assert.ok(["chat-gpt", "oauth-personal"].includes(m.params.methodId));
      process.stderr.write("Sign in: https://accounts.google.com/");
      await new Promise(resolve => setTimeout(resolve, 20));
      process.stderr.write("o/oauth2/auth?test=1\n");
      authenticated = true; break;
    case "session/new": {
      if (!authenticated) { send({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "Authentication required" } }); return; }
      assert.ok(isAbsolute(m.params.cwd));
      assert.equal(m.params.mcpServers.length, 1);
      assert.equal(m.params.mcpServers[0].name, "aisp_browser");
      const sessionId = randomUUID(); sessions.set(sessionId, m.params.mcpServers[0]); result = { sessionId }; break;
    }
    case "session/prompt": {
      const sessionId = m.params.sessionId;
      assert.ok(sessions.has(sessionId));
      const text = m.params.prompt[0].text as string;
      if (text === "die") process.exit(3);
      if (text === "wait") {
        update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "waiting" } });
        await new Promise<void>(resolve => cancelled.set(sessionId, resolve));
        cancelled.delete(sessionId); result = { stopReason: "cancelled" }; break;
      }
      if (text.startsWith("permission")) {
        const options = text === "permission-always" ? [{ optionId: "always", kind: "allow_always", name: "Always" }] : [
          { optionId: "always", kind: "allow_always", name: "Always" }, { optionId: "once", kind: "allow_once", name: "Once" },
        ];
        const permission = await call("session/request_permission", { sessionId, toolCall: { toolCallId: "p1", title: "Read tabs" }, options });
        update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(permission.outcome) } });
      } else if (text.startsWith("mcp")) {
        const spec = sessions.get(sessionId)!;
        const client = new Client({ name: "stub-agent", version: "1.0.0" });
        clients.add(client);
        try {
          await client.connect(new StdioClientTransport({ command: spec.command, args: spec.args, env: Object.fromEntries(spec.env.map(e => [e.name, e.value])), stderr: "pipe" }));
          const listing = await client.listTools();
          assert.deepEqual(listing.tools.map(t => t.name), ["list_tabs", "get_page_text", "get_selection", "get_accessibility_tree", "search_history"]);
          const reply = await client.callTool({ name: text === "mcp-invalid" ? "navigate" : "get_page_text", arguments: { tabId: 42 } });
          update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(reply) } });
        } finally { await client.close(); clients.delete(client); }
      } else {
        update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } });
        update(sessionId, { sessionUpdate: "tool_call", toolCallId: "t1", title: "Read page", status: "in_progress" });
        update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" });
        update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: text === "big" ? '\"\\\n😀'.repeat(200_000) : "echo:" + text } });
        update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "!" } });
      }
      result = { stopReason: "end_turn" }; break;
    }
    default: send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Unknown method" } }); return;
  }
  send({ jsonrpc: "2.0", id: m.id, result });
}

const input = createInterface({ input: process.stdin });
input.on("line", line => { void handle(JSON.parse(line)).catch(error => { process.stderr.write(String(error)); process.exit(2); }); });
async function close(): Promise<void> { await Promise.all([...clients].map(c => c.close())); process.exit(0); }
input.on("close", () => { void close(); });
process.on("SIGTERM", () => { void close(); });
