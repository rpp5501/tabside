import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { EXTERNAL_TOOLS, type HelperToPanel } from "../../shared/protocol.js";
import { BrowserBridge } from "../src/browser-mcp.js";
import {
  EXTERNAL_UNAVAILABLE_ERROR,
  createExternalMcpServer,
  externalMcpDiscoveryPath,
  formatMcpToolResult,
  forwardExternal,
  readDiscoveryFile,
} from "../src/external-mcp.js";
import { Helper } from "../src/helper.js";

async function withTempLocalAppData(t: { after: (fn: () => void | Promise<void>) => void }): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "aisp-ext-mcp-"));
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

function postExternal(port: number, path: string, body: unknown, token?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token !== undefined) headers.Authorization = `Bearer ${token}`;
    const req = request({ hostname: "127.0.0.1", port, path, method: "POST", headers }, res => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { data += chunk; });
      res.on("end", () => resolve({ status: res.statusCode!, body: data }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

type ToolReply = { content: { type: string; text?: string; mimeType?: string; data?: string }[]; isError?: boolean };
const callExternalTool = async (client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolReply> =>
  (await client.callTool({ name, arguments: args })) as ToolReply;

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore", windowsHide: true });
  const pid = child.pid!;
  await new Promise<void>(resolve => child.once("exit", () => resolve()));
  return pid;
}

test("discovery file is written when enabled and removed when disabled or closed", async t => {
  await withTempLocalAppData(t);
  const path = externalMcpDiscoveryPath();
  const bridge = new BrowserBridge(() => {}, id => id === "s1");
  await bridge.start();
  t.after(() => bridge.close());

  assert.equal(existsSync(path), false);
  await bridge.setExternalEnabled(true);
  assert.equal(existsSync(path), true);

  const info = JSON.parse(await readFile(path, "utf8"));
  const perChatToken = bridge.env("s1").find(e => e.name === "AI_SIDE_PANEL_TOKEN")!.value;
  assert.equal(info.pid, process.pid);
  assert.ok(Number.isInteger(info.port) && info.port > 0);
  assert.equal(typeof info.token, "string");
  assert.notEqual(info.token, perChatToken);

  await bridge.setExternalEnabled(false);
  assert.equal(existsSync(path), false);

  await bridge.setExternalEnabled(true);
  assert.equal(existsSync(path), true);
  await bridge.close();
  assert.equal(existsSync(path), false);
});

test("Helper manages discovery file via settings, reports helperPath on hello_ack, and cleans up on close", async t => {
  await withTempLocalAppData(t);
  const path = externalMcpDiscoveryPath();
  const messages: HelperToPanel[] = [];
  const helper = new Helper(msg => messages.push(msg));
  t.after(() => helper.close());

  await helper.handle({ type: "hello", version: 1 });
  const ack = messages.find(m => m.type === "hello_ack");
  assert.ok(ack && ack.type === "hello_ack");
  assert.match(ack.helperPath ?? "", /index\.js$/);

  await helper.handle({ type: "settings", pcAccess: false, autoAllowReadTools: true, externalMcp: true });
  assert.equal(existsSync(path), true);

  await helper.handle({ type: "settings", pcAccess: false, autoAllowReadTools: true, externalMcp: false });
  assert.equal(existsSync(path), false);

  await helper.handle({ type: "settings", pcAccess: false, autoAllowReadTools: true, externalMcp: true });
  assert.equal(existsSync(path), true);
  await helper.close();
  assert.equal(existsSync(path), false);

  const invalidMessages: HelperToPanel[] = [];
  const helper2 = new Helper(msg => invalidMessages.push(msg));
  t.after(() => helper2.close());
  await helper2.handle({ type: "settings", pcAccess: false, autoAllowReadTools: true, externalMcp: "yes" });
  assert.equal(invalidMessages[0]?.type, "error");
});

test("external MCP tool list excludes list_tabs, search_history, highlight_elements, fetch_document and mutating tools", async t => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = await createExternalMcpServer(async () => ({ ok: true }));
  const client = new Client({ name: "test-external-client", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  t.after(async () => { await client.close(); await server.close(); });

  const { tools } = await client.listTools();
  const names: string[] = tools.map(tool => tool.name);
  assert.deepEqual(names, EXTERNAL_TOOLS.map(tool => tool.name));
  assert.deepEqual(names, [
    "get_current_tab",
    "get_page_text",
    "get_selection",
    "get_accessibility_tree",
    "screenshot",
    "doc_outline",
    "doc_search",
    "doc_read",
  ]);
  const nameSet = new Set<string>(names);
  for (const forbidden of ["list_tabs", "search_history", "highlight_elements", "fetch_document", "navigate", "click", "type", "scroll"]) {
    assert.equal(nameSet.has(forbidden), false, `${forbidden} must not be exposed`);
  }
  for (const docTool of tools.filter(tool => tool.name.startsWith("doc_"))) {
    assert.equal("docId" in (docTool.inputSchema.properties ?? {}), false);
  }
});

test("external bridge enforces setting, separate token, active-tab scoping, and emits external_read notices", async t => {
  await withTempLocalAppData(t);
  const messages: HelperToPanel[] = [];
  const tabs = [
    { id: 10, focused: true, title: "Active Tab", url: "https://example.test/active" },
    { id: 20, focused: false, title: "Other Tab", url: "https://example.test/other" },
  ];
  const bridge: BrowserBridge = new BrowserBridge(msg => {
    messages.push(msg);
    if (msg.type === "tool_call") {
      queueMicrotask(() => {
        if (msg.tool === "list_tabs") {
          bridge.result(msg.callId, true, tabs);
        } else if (msg.tool === "screenshot") {
          bridge.result(msg.callId, true, {
            tabId: msg.args.tabId,
            url: "https://example.test/active",
            width: 800,
            height: 600,
            mimeType: "image/png",
            data: Buffer.from("png").toString("base64"),
          });
        } else {
          bridge.result(msg.callId, true, { text: `content:${msg.args.tabId}` });
        }
      });
    }
  }, id => id === "s1");
  await bridge.start();
  t.after(() => bridge.close());

  const perChatEnv = Object.fromEntries(bridge.env("s1").map(e => [e.name, e.value]));
  const port = Number(perChatEnv.AI_SIDE_PANEL_PORT);
  const perChatToken = perChatEnv.AI_SIDE_PANEL_TOKEN;

  // Enable briefly to capture the external token, then turn it off to verify off-mode rejection.
  await bridge.setExternalEnabled(true);
  const discovery = await readDiscoveryFile();
  await bridge.setExternalEnabled(false);

  const badAuth = await postExternal(port, "/external/call", { tool: "get_current_tab", args: {} }, "wrong-token");
  assert.equal(badAuth.status, 403);
  assert.match(JSON.parse(badAuth.body).error, /Unauthorized/i);

  const crossTokenToExt = await postExternal(port, "/external/call", { tool: "get_current_tab", args: {} }, perChatToken);
  assert.equal(crossTokenToExt.status, 403);
  assert.match(JSON.parse(crossTokenToExt.body).error, /Unauthorized/i);

  const crossTokenToChat = await postExternal(port, "/call", { sessionId: "s1", tool: "list_tabs", args: {} }, discovery.token);
  assert.equal(crossTokenToChat.status, 403);

  const whenOff = await postExternal(port, "/external/call", { tool: "get_current_tab", args: {} }, discovery.token);
  assert.equal(whenOff.status, 403);
  assert.equal(JSON.parse(whenOff.body).error, EXTERNAL_UNAVAILABLE_ERROR);

  // Re-enable and connect an external MCP server + client over InMemoryTransport using forwardExternal.
  await bridge.setExternalEnabled(true);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = await createExternalMcpServer();
  const client = new Client({ name: "test-external-client", version: "1.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  t.after(async () => { await client.close(); await server.close(); });

  const current = await callExternalTool(client, "get_current_tab");
  assert.equal(current.isError, undefined);
  assert.deepEqual(JSON.parse(current.content[0].text!), {
    tabId: 10,
    title: "Active Tab",
    url: "https://example.test/active",
  });

  messages.length = 0;
  const activeRead = await callExternalTool(client, "get_page_text");
  assert.equal(activeRead.isError, undefined);
  assert.deepEqual(JSON.parse(activeRead.content[0].text!), { text: "content:10" });
  assert.deepEqual(
    messages.filter(m => m.type === "external_read"),
    [
      { type: "external_read", tool: "get_page_text", phase: "start" },
      { type: "external_read", tool: "get_page_text", phase: "end" },
    ],
  );
  const toolCall = messages.find(
    (m): m is Extract<HelperToPanel, { type: "tool_call" }> => m.type === "tool_call" && m.tool === "get_page_text",
  );
  assert.ok(toolCall);
  assert.equal(toolCall.sessionId, undefined);

  const matchingTab = await callExternalTool(client, "get_page_text", { tabId: 10 });
  assert.equal(matchingTab.isError, undefined);

  messages.length = 0;
  const wrongTab = await callExternalTool(client, "get_page_text", { tabId: 20 });
  assert.equal(wrongTab.isError, true);
  assert.match(wrongTab.content[0].text!, /Tab 20 is not the active tab/);
  assert.equal(messages.some(m => m.type === "external_read"), false);
  assert.equal(messages.some(m => m.type === "tool_call" && m.tool === "get_page_text"), false);

  const wrongDocTab = await callExternalTool(client, "doc_search", { tabId: 20, query: "hello" });
  assert.equal(wrongDocTab.isError, true);
  assert.match(wrongDocTab.content[0].text!, /Tab 20 is not the active tab/);

  const docIdRejected = await callExternalTool(client, "doc_search", { docId: "abc", query: "hello" });
  assert.equal(docIdRejected.isError, true);
  assert.match(docIdRejected.content[0].text!, /Invalid tool argument: docId/);

  for (const disallowed of ["list_tabs", "search_history", "highlight_elements", "fetch_document", "navigate"]) {
    const res = await callExternalTool(client, disallowed);
    assert.equal(res.isError, true);
    assert.match(res.content[0].text!, /Unknown or disallowed external browser tool/);
  }

  const shot = await callExternalTool(client, "screenshot");
  assert.equal(shot.isError, undefined);
  assert.equal(shot.content[1]?.type, "image");
  assert.equal(shot.content[1]?.mimeType, "image/png");

  await bridge.setExternalEnabled(false);
  const afterDisable = await callExternalTool(client, "get_page_text");
  assert.equal(afterDisable.isError, true);
  assert.equal(afterDisable.content[0].text, EXTERNAL_UNAVAILABLE_ERROR);
});

test("missing, stale-pid, and connection-refused discovery errors read clearly", async t => {
  await withTempLocalAppData(t);
  const path = externalMcpDiscoveryPath();

  await assert.rejects(forwardExternal("get_current_tab", {}), err => (err as Error).message === EXTERNAL_UNAVAILABLE_ERROR);

  await mkdir(join(process.env.LOCALAPPDATA!, "ai-side-panel"), { recursive: true });
  await writeFile(path, "{not-json", "utf8");
  await assert.rejects(forwardExternal("get_current_tab", {}), err => (err as Error).message === EXTERNAL_UNAVAILABLE_ERROR);

  const gonePid = await deadPid();
  await writeFile(path, JSON.stringify({ port: 45123, token: "abc", pid: gonePid }), "utf8");
  await assert.rejects(forwardExternal("get_current_tab", {}), err => (err as Error).message === EXTERNAL_UNAVAILABLE_ERROR);

  // Live PID, closed port -> connection refused returns the clear unavailable message.
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const closedPort = (server.address() as AddressInfo).port;
  await new Promise<void>(resolve => server.close(() => resolve()));
  await writeFile(path, JSON.stringify({ port: closedPort, token: "abc", pid: process.pid }), "utf8");
  await assert.rejects(forwardExternal("get_current_tab", {}), err => (err as Error).message === EXTERNAL_UNAVAILABLE_ERROR);
});

test("the accessibility tree reaches the model as one line per element; empty non-controls are left out", () => {
  const tree = [
    { ref: "1", role: "heading", name: "Checkout", state: { level: 1 } },
    { ref: "2", role: "textbox", name: "Email", value: "sam@example.test", state: { required: true } },
    { ref: "3", role: "textbox", name: "Card number", value: "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022" },
    { ref: "4", role: "checkbox", name: "Keep me \"signed\" in", value: "on", state: { checked: false, disabled: true } },
    { ref: "5", role: "button", name: "", state: { expanded: false } },
    { ref: "6", role: "img", name: "" },
    { ref: "7", role: "main", name: "" },
    { ref: "8", role: "navigation", name: "Site" },
  ];
  const result = formatMcpToolResult("get_accessibility_tree", tree);
  assert.equal(result.content.length, 1);
  const [header, ...lines] = (result.content[0] as { text: string }).text.split("\n");
  assert.match(header, /ref/);
  assert.deepEqual(lines, [
    '1 heading(1) "Checkout"',
    '2 textbox "Email" value="sam@example.test" required',
    '3 textbox "Card number" value="\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022"',
    '4 checkbox "Keep me \\"signed\\" in" value="on" unchecked disabled',
    "5 button collapsed",
    '8 navigation "Site"',
  ]);
  // Other tools keep their JSON.
  assert.deepEqual(JSON.parse((formatMcpToolResult("get_page_text", { text: "x" }).content[0] as { text: string }).text), { text: "x" });
});
