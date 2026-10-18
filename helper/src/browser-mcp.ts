import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { BROWSER_TOOLS, type BrowserToolName, type HelperToPanel } from "../../shared/protocol.js";

const tools = BROWSER_TOOLS.filter(t => t.phase === 1);
export function validateTool(name: string, args: unknown): asserts args is Record<string, unknown> {
  const tool = tools.find(t => t.name === name);
  if (!tool) throw new Error(`Unknown Phase-1 browser tool: ${name}`);
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Tool arguments must be an object");
  const values = args as Record<string, unknown>;
  for (const key of tool.inputSchema.required ?? []) if (!(key in values)) throw new Error(`Missing tool argument: ${key}`);
  for (const [key, value] of Object.entries(values)) {
    const spec = tool.inputSchema.properties[key] as { type: string } | undefined;
    if (!spec || (spec.type === "integer" ? !Number.isSafeInteger(value) : typeof value !== spec.type)) throw new Error(`Invalid tool argument: ${key}`);
  }
}

export class BrowserBridge {
  private token = randomBytes(32).toString("hex");
  private pending = new Map<string, { sessionId: string; finish: (ok: boolean, value: unknown) => void }>();
  private mcpRequests = new Set<Server>();
  private server = createServer((req, response) => {
    const supplied = Buffer.from(req.headers.authorization ?? "");
    const expected = Buffer.from(`Bearer ${this.token}`);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      response.writeHead(403).end(); req.resume(); return;
    }
    const sessionId = req.url?.match(/^\/mcp\/([^/]+)$/)?.[1];
    if (sessionId) {
      if (!this.hasSession(sessionId)) { response.writeHead(404).end(); req.resume(); return; }
      void this.handleMcp(sessionId, req, response); return;
    }
    if (req.method !== "POST" || req.url !== "/call") { response.writeHead(403).end(); req.resume(); return; }
    let body = "";
    req.setEncoding("utf8");
    req.on("data", chunk => {
      body += chunk;
      if (Buffer.byteLength(body) > 800 * 1024) { response.writeHead(413).end(); req.destroy(); }
    });
    req.on("error", () => response.destroy());
    req.on("end", () => {
      if (response.writableEnded) return;
      try {
        const call = JSON.parse(body);
        if (typeof call.sessionId !== "string" || !this.hasSession(call.sessionId)) throw new Error("Browser session is no longer available");
        validateTool(call.tool, call.args);
        const abort = new AbortController();
        response.once("close", () => abort.abort());
        void this.call(call.sessionId, call.tool, call.args, abort.signal).then(
          result => ({ ok: true, result }), error => ({ ok: false, error: (error as Error).message }),
        ).then(reply => { response.setHeader("Content-Type", "application/json"); response.end(JSON.stringify(reply)); });
      } catch (error) { response.writeHead(400).end(JSON.stringify({ ok: false, error: (error as Error).message })); }
    });
  });

  constructor(private send: (msg: HelperToPanel) => void, private hasSession: (id: string) => boolean) {
    this.server.requestTimeout = 65_000;
    this.server.headersTimeout = 10_000;
  }

  private async handleMcp(sessionId: string, req: IncomingMessage, response: ServerResponse): Promise<void> {
    // Stateless transports must be fresh for each request (including concurrent clients).
    const server = browserServer((tool, args, signal) => this.call(sessionId, tool, args, signal));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    this.mcpRequests.add(server);
    response.once("close", () => { this.mcpRequests.delete(server); void server.close(); });
    try { await server.connect(transport); await transport.handleRequest(req, response); }
    catch { if (!response.headersSent) response.writeHead(500); response.end(); }
  }

  private call(sessionId: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    validateTool(tool, args);
    if (!this.hasSession(sessionId)) throw new Error("Browser session is no longer available");
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const callId = randomUUID();
      const abort = () => this.result(callId, false, "Browser request disconnected");
      const timer = setTimeout(() => this.result(callId, false, "Browser tool timed out after 60 seconds; reconnect the panel."), 60_000);
      this.pending.set(callId, { sessionId, finish: (ok, value) => {
        clearTimeout(timer); signal?.removeEventListener("abort", abort); this.pending.delete(callId);
        if (ok) resolve(value); else reject(new Error(String(value)));
      } });
      signal?.addEventListener("abort", abort, { once: true });
      this.send({ type: "tool_call", sessionId, callId, tool: tool as BrowserToolName, args });
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => { this.server.off("error", reject); resolve(); });
    });
  }

  env(sessionId: string): { name: string; value: string }[] {
    return [
      { name: "AI_SIDE_PANEL_PORT", value: String((this.server.address() as AddressInfo).port) },
      { name: "AI_SIDE_PANEL_TOKEN", value: this.token },
      { name: "AI_SIDE_PANEL_SESSION", value: sessionId },
    ];
  }

  http(sessionId: string): { type: "http"; name: string; url: string; headers: { name: string; value: string }[] } {
    return { type: "http", name: "aisp_browser", url: `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/mcp/${sessionId}`,
      headers: [{ name: "Authorization", value: `Bearer ${this.token}` }] };
  }

  result(callId: string, ok: boolean, value: unknown): string | undefined {
    const pending = this.pending.get(callId);
    if (!pending) return;
    pending.finish(ok, value);
    return pending.sessionId;
  }

  cancelSession(sessionId: string): void {
    for (const [id, pending] of this.pending) if (pending.sessionId === sessionId) this.result(id, false, "Session cancelled or adapter disconnected");
  }

  close(): void {
    for (const id of this.pending.keys()) this.result(id, false, "Helper disconnected");
    for (const server of this.mcpRequests) void server.close();
    this.mcpRequests.clear();
    this.server.close(); this.server.closeAllConnections();
  }
}

function forward(tool: string, args: Record<string, unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const port = Number(process.env.AI_SIDE_PANEL_PORT);
    const token = process.env.AI_SIDE_PANEL_TOKEN;
    const sessionId = process.env.AI_SIDE_PANEL_SESSION;
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !token || !sessionId) { reject(new Error("Browser MCP must be launched by the helper")); return; }
    const req = request({ hostname: "127.0.0.1", port, path: "/call", method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } }, res => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { body += chunk; if (Buffer.byteLength(body) > 16 * 1024 * 1024) res.destroy(new Error("Browser result exceeds 16 MB")); });
      res.on("error", reject);
      res.on("end", () => {
        try {
          const reply = JSON.parse(body);
          if (reply.ok) resolve(reply.result); else reject(new Error(reply.error ?? "Browser bridge rejected the call"));
        } catch (error) { reject(error); }
      });
    });
    req.setTimeout(65_000, () => req.destroy(new Error("Browser bridge timed out")));
    req.on("error", reject);
    req.end(JSON.stringify({ sessionId, tool, args }));
  });
}

function browserServer(call: (tool: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>): Server {
  const server = new Server({ name: "aisp_browser", version: "1.0.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) }));
  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    try {
      const args = req.params.arguments ?? {};
      validateTool(req.params.name, args);
      const result = await call(req.params.name, args, extra.signal);
      return { content: [{ type: "text", text: JSON.stringify(result) ?? "null" }] };
    } catch (error) { return { isError: true, content: [{ type: "text", text: (error as Error).message }] }; }
  });
  return server;
}

export async function runMcp(): Promise<void> {
  const server = browserServer(forward);
  await server.connect(new StdioServerTransport());
}
