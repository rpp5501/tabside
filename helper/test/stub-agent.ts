// Deliberately raw ACP JSON-RPC: exercises the helper SDK against an independent peer.
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { isAbsolute, join } from "node:path";
import { appendFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { McpServer, SessionConfigOption } from "@agentclientprotocol/sdk";

const mode = process.argv[2];
const log = process.argv[3];
if (log) appendFileSync(log, JSON.stringify({ method: "launch", pid: process.pid, codexConfig: process.env.CODEX_CONFIG, agentMode: process.env.INITIAL_AGENT_MODE }) + "\n");
if (mode === "process-tree") {
  const descendant = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
  if (log) appendFileSync(log, JSON.stringify({ method: "descendant", pid: descendant.pid }) + "\n");
}
let authenticated = mode !== "auth";
let sequence = 100;
const sessions = new Map<string, McpServer>();
const directories = new Map<string, string>();
const configs = new Map<string, SessionConfigOption[]>();
function configOptions(): SessionConfigOption[] {
  return [
    { id: "model", name: "Model", category: "model", type: "select", description: "Drop this", currentValue: "small", options: [
      { value: "small", name: "Small", description: "Drop this too" }, { value: "large", name: "Large" }, { value: "unavailable", name: "Unavailable" },
    ] },
    { id: "effort", name: "Reasoning effort", type: "select", currentValue: "low", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
    { id: "toggle", name: "Toggle", type: "boolean", currentValue: false },
    // codex-acp: the sandbox preset, which starts from INITIAL_AGENT_MODE.
    ...(mode === "codex-mode" ? [{ id: "mode", name: "Mode", category: "mode", type: "select" as const, currentValue: process.env.INITIAL_AGENT_MODE ?? "agent",
      options: [{ value: "read-only", name: "Read-only" }, { value: "agent", name: "Agent" }] }] : []),
  ];
}
const pending = new Map<number, (result: any) => void>();
const cancelled = new Map<string, () => void>();
const clients = new Set<Client>();
function send(message: unknown): void { process.stdout.write(JSON.stringify(message) + "\n"); }
// The ACP rule: a client sends systemPrompt only to an agent that advertises it, and then on new, resume and load alike.
function assertSystemPrompt(params: any): void {
  // guide-off / guide-replace: the helper runs with config assistantPrompt "off" / "replace" (the quality bench's A/B arms).
  if (mode === "load" || mode === "no-resume" || mode === "guide-off") { assert.equal(params.systemPrompt, undefined); return; }
  assert.equal(params.systemPrompt?.mode, mode === "guide-replace" ? "override" : "append");
  assert.equal(params.systemPrompt.content.length, 1);
  assert.match(params.systemPrompt.content[0].text, /^You are the assistant in a browser side panel\./);
}
function update(sessionId: string, update: unknown): void { send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } }); }
function call(method: string, params: unknown): Promise<any> {
  const id = sequence++;
  return new Promise(resolve => { pending.set(id, resolve); send({ jsonrpc: "2.0", id, method, params }); });
}

async function handle(m: any): Promise<void> {
  if (log && m.method) appendFileSync(log, JSON.stringify({ method: m.method, params: m.params, pid: process.pid }) + "\n");
  if (!m.method) { pending.get(m.id)?.(m.result); pending.delete(m.id); return; }
  if (m.method === "session/cancel") { cancelled.get(m.params.sessionId)?.(); return; }
  let result: unknown = {};
  switch (m.method) {
    case "initialize":
      assert.equal(m.params.protocolVersion, 1);
      assert.deepEqual(m.params.clientCapabilities, { fs: { readTextFile: false, writeTextFile: false }, terminal: false });
      assert.equal(process.env.OPENAI_API_KEY, undefined);
      result = { protocolVersion: 1, agentCapabilities: {
        mcpCapabilities: mode === "stdio" || mode === "no-capabilities" ? undefined : { http: true, sse: false },
        loadSession: mode !== "no-resume", sessionCapabilities: mode === "load" || mode === "no-resume" ? {} : { resume: {}, close: {}, systemPrompt: {} },
        promptCapabilities: mode === "no-capabilities" ? undefined : {
        image: mode !== "no-image", audio: mode === "audio" ? true : undefined, embeddedContext: mode !== "no-context",
      } }, authMethods: [{ id: "chat-gpt", name: "ChatGPT" }, { id: "oauth-personal", name: "Google" }] }; break;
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
      assertSystemPrompt(m.params);
      const sessionId = randomUUID(); sessions.set(sessionId, m.params.mcpServers[0]);
      configs.set(sessionId, configOptions());
      directories.set(sessionId, m.params.cwd);
      await writeFile(join(m.params.cwd, sessionId + ".json"), JSON.stringify(configs.get(sessionId)));
      result = { sessionId, configOptions: mode === "no-capabilities" ? undefined : configs.get(sessionId),
        models: { currentModelId: "legacy", availableModels: [{ modelId: "legacy", name: "Ignore legacy model" }] },
        modes: { currentModeId: "legacy", availableModes: [{ id: "legacy", name: "Ignore legacy mode" }] },
      }; break;
    }
    case "session/close":
      assert.ok(sessions.delete(m.params.sessionId)); cancelled.get(m.params.sessionId)?.(); break;
    case "session/resume": case "session/load": {
      assert.equal(m.method, mode === "load" ? "session/load" : "session/resume");
      assert.deepEqual(Object.keys(m.params).filter(k => k !== "systemPrompt" && k !== "_meta").sort(), ["cwd", "mcpServers", "sessionId"]);
      assertSystemPrompt(m.params);
      if (mode === "resume-fail" || mode === "codex-mode") {
        send({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "Session unavailable" } }); return;
      }
      const sessionId = m.params.sessionId;
      if (mode === "slow-resume") await new Promise(resolve => setTimeout(resolve, 300));
      const dir = directories.get(sessionId) ?? m.params.cwd;
      const options = mode === "resume-missing" || mode === "resume-corrupt"
        ? await readFile(join(dir, sessionId + ".json"), "utf8").then(s => JSON.parse(s), () => configOptions())
        : JSON.parse(await readFile(join(dir, sessionId + ".json"), "utf8"));
      sessions.set(sessionId, m.params.mcpServers[0]); configs.set(sessionId, options);
      directories.set(sessionId, m.params.cwd);
      if (dir !== m.params.cwd) await writeFile(join(m.params.cwd, sessionId + ".json"), JSON.stringify(options));
      if (mode === "resume-config") options.find((o: SessionConfigOption) => o.id === "effort").currentValue = "high";
      if (m.method === "session/load") update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "old history" } });
      result = {
        configOptions: options, models: { currentModelId: "large-low", availableModels: [] },
        ...(mode === "resume-missing" || mode === "resume-corrupt"
          ? { _meta: { historyLost: true, reason: mode === "resume-missing" ? "missing" : "corrupt" } }
          : {}),
      }; break;
    }
    case "session/set_config_option": {
      assert.deepEqual(Object.keys(m.params).sort(), ["configId", "sessionId", "value"]);
      const options = configs.get(m.params.sessionId)!;
      assert.ok(options);
      const option = options.find(o => o.id === m.params.configId)!;
      assert.ok(option && option.type === "select" && option.options.some(o => "value" in o && o.value === m.params.value));
      if (m.params.value === "unavailable") {
        send({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "Model unavailable; choose another model" } }); return;
      }
      option.currentValue = m.params.value;
      // A model change can change other settings too. The helper must use the full response.
      if (m.params.configId === "model") options.find(o => o.id === "effort")!.currentValue = "high";
      await writeFile(join(directories.get(m.params.sessionId)!, m.params.sessionId + ".json"), JSON.stringify(options));
      result = { configOptions: options }; break;
    }
    case "session/prompt": {
      const sessionId = m.params.sessionId;
      assert.ok(sessions.has(sessionId));
      const text = m.params.prompt.filter((b: any) => b.type === "text").at(-1).text as string; // the question is the last text block
      if (text.startsWith("coalesce-")) {
        const chunk = (kind: string, value: string) => update(sessionId, { sessionUpdate: kind, content: { type: "text", text: value } });
        for (let i = 0; i < 640; i++) chunk("agent_message_chunk", `${i}:😀\n`);
        if (text !== "coalesce-turn") {
          // The cancel record proves exactly which prefix the helper must retain.
          if (log) appendFileSync(log, JSON.stringify({ method: "chunks-sent", count: 640 }) + "\n");
          await new Promise<void>(resolve => cancelled.set(sessionId, resolve));
          cancelled.delete(sessionId); result = { stopReason: "cancelled" }; break;
        }
        update(sessionId, { sessionUpdate: "tool_call", toolCallId: "batch", title: "Between chunks", status: "in_progress" });
        for (let i = 0; i < 300; i++) chunk("agent_thought_chunk", `think${i} `);
        for (let i = 0; i < 640; i++) chunk("agent_message_chunk", `tail${i} `);
        result = { stopReason: "end_turn" }; break;
      }
      if (text === "attachment-size") {
        update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: String(Buffer.from(m.params.prompt[1].resource.blob, "base64").length) } });
        result = { stopReason: "end_turn" }; break;
      }
      if (text.includes("inspect-cancel")) {
        update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(m.params.prompt) } });
        await new Promise<void>(resolve => cancelled.set(sessionId, resolve));
        cancelled.delete(sessionId); result = { stopReason: "cancelled" }; break;
      }
      if (text.includes("inspect-error")) {
        update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(m.params.prompt) } });
        send({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "Prompt failed" } }); return;
      }
      if (text.includes("inspect-max-tokens")) {
        update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(m.params.prompt) } });
        result = { stopReason: "max_tokens" }; break;
      }
      if (text.includes("inspect-content")) {
        update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(m.params.prompt) } });
        result = { stopReason: "end_turn" }; break;
      }
      if (text === "push-config") {
        const options = configs.get(sessionId)!;
        options.find(o => o.id === "effort")!.currentValue = "high";
        update(sessionId, { sessionUpdate: "config_option_update", configOptions: options });
        result = { stopReason: "end_turn" }; break;
      }
      if (text === "two-messages") { // a progress note, then the answer, as Codex sends them
        for (const [messageId, value] of [["m1", "Checking the page."], ["m1", " Done."], ["m2", "The answer is 4."]]) {
          update(sessionId, { sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text: value } });
        }
        result = { stopReason: "end_turn" }; break;
      }
      if (text === "die") process.exit(3);
      if (text === "inspect-mcp") {
        update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(sessions.get(sessionId)) } });
        result = { stopReason: "end_turn" }; break;
      }
      if (text === "wait") {
        update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "waiting" } });
        await new Promise<void>(resolve => cancelled.set(sessionId, resolve));
        cancelled.delete(sessionId); result = { stopReason: "cancelled" }; break;
      }
      if (text.startsWith("permission-read-tool")) {
        const toolName = text.includes(":") ? text.split(":")[1] : "get_page_text";
        const options = [
          { optionId: "always", kind: "allow_always", name: "Always" }, { optionId: "once", kind: "allow_once", name: "Once" },
        ];
        const permission = await call("session/request_permission", { sessionId, toolCall: { toolCallId: "p1", title: `aisp_browser: ${toolName}`, name: toolName }, options });
        update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(permission.outcome) } });
      } else if (text.startsWith("permission-mutating-tool")) {
        const toolName = text.includes(":") ? text.split(":")[1] : "navigate";
        const options = [
          { optionId: "allow", kind: "allow_once", name: "Allow" },
          { optionId: "deny", kind: "reject_once", name: "Reject" },
        ];
        const permission = await call("session/request_permission", { sessionId, toolCall: { toolCallId: "p1", title: `aisp_browser: ${toolName}`, name: toolName }, options });
        update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(permission.outcome) } });
      } else if (text.startsWith("permission-announced")) {
        // codex-acp: the tool_call is announced first, then approval is asked with only its id.
        const [, toolName, announced] = text.split(":");
        const toolCallId = announced === "unannounced" ? "p3" : "p2";
        if (announced !== "unannounced") update(sessionId, { sessionUpdate: "tool_call", toolCallId, title: `mcp.aisp_browser.${toolName}`, kind: "execute", status: "pending" });
        const options = [{ optionId: "allow", kind: "allow_once", name: "Allow" }, { optionId: "cancel", kind: "reject_once", name: "Cancel" }];
        const permission = await call("session/request_permission", { sessionId, toolCall: { toolCallId, kind: "execute", status: "pending" }, options });
        update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(permission.outcome) } });
      } else if (text === "permission-non-browser" || text === "late-permission-non-browser") {
        if (text.startsWith("late")) {
          update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "working" } });
          await new Promise(resolve => setTimeout(resolve, 500));
        }
        const options = [
          { optionId: "allow", kind: "allow_once", name: "Allow" },
          { optionId: "deny", kind: "reject_once", name: "Reject" },
        ];
        const permission = await call("session/request_permission", { sessionId, toolCall: { toolCallId: "p1", title: "Run bash command" }, options });
        update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(permission.outcome) } });
      } else if (text.startsWith("permission")) {
        const options = text === "permission-always" ? [{ optionId: "always", kind: "allow_always", name: "Always" }] : [
          { optionId: "always", kind: "allow_always", name: "Always" }, { optionId: "once", kind: "allow_once", name: "Once" },
        ];
        const permission = await call("session/request_permission", { sessionId, toolCall: { toolCallId: "p1", title: "mcp__aisp_browser__navigate" }, options });
        update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: JSON.stringify(permission.outcome) } });
      } else if (text.startsWith("mcp")) {
        const spec = sessions.get(sessionId)!;
        const client = new Client({ name: "stub-agent", version: "1.0.0" });
        clients.add(client);
        try {
          if ("command" in spec) await client.connect(new StdioClientTransport({ command: spec.command, args: spec.args, env: Object.fromEntries(spec.env.map(e => [e.name, e.value])), stderr: "pipe" }));
          else if (spec.type === "http") await client.connect(new StreamableHTTPClientTransport(new URL(spec.url), { requestInit: { headers: Object.fromEntries(spec.headers.map(h => [h.name, h.value])) } }));
          else throw new Error("Unexpected SSE transport");
          const listing = await client.listTools();
          assert.deepEqual(listing.tools.map(t => t.name), ["list_tabs", "get_page_text", "find_in_page", "get_selection", "get_accessibility_tree", "search_history",
            ...(mode === "no-image" ? [] : ["screenshot", "get_page_images"]), "get_page_html", "inspect_page", "highlight_elements", "doc_outline", "doc_search", "doc_read"]);
          const name = text === "mcp-invalid" ? "navigate" : text === "mcp-screenshot" ? "screenshot" : text === "mcp-pictures" ? "get_page_images" : "get_page_text";
          const reply = await client.callTool({ name, arguments: { tabId: 42, ...(name === "get_page_images" ? { images: [3, 5, 9] } : {}) } });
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
input.on("line", line => { void handle(JSON.parse(line)).catch(error => {
  if (log) appendFileSync(log, JSON.stringify({ method: "stub-error", error: String(error), stack: (error as Error).stack }) + "\n");
  process.stderr.write(String(error)); process.exit(2);
}); });
async function close(): Promise<void> { await Promise.all([...clients].map(c => c.close())); process.exit(0); }
input.on("close", () => { void close(); });
process.on("SIGTERM", () => { void close(); });
