import { unlinkSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { EXTERNAL_TOOLS, type ToolSpec } from "../../shared/protocol.js";

export const EXTERNAL_UNAVAILABLE_ERROR =
  'The AI Side Panel isn\'t running or external access is off. Open the side panel in Chrome and turn on "Let coding agents on this computer read your current tab (MCP)" in Settings.';

export interface ExternalDiscoveryInfo {
  port: number;
  token: string;
  pid: number;
}

export function externalMcpDiscoveryPath(): string {
  return join(process.env.LOCALAPPDATA || tmpdir(), "ai-side-panel", "external-mcp.json");
}

export function validateToolArgs(inputSchema: ToolSpec["inputSchema"], args: unknown): asserts args is Record<string, unknown> {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("Tool arguments must be an object");
  const values = args as Record<string, unknown>;
  for (const key of inputSchema.required ?? []) if (!(key in values)) throw new Error(`Missing tool argument: ${key}`);
  for (const [key, value] of Object.entries(values)) {
    if (key === "dryRun" && value === true) continue; // added by the helper in dry-run mode; a caller can only make a call safer with it
    const spec = inputSchema.properties[key] as { type: string; items?: { type?: string } } | undefined;
    const valid = spec?.type === "integer"
      ? Number.isSafeInteger(value)
      : spec?.type === "array"
        ? Array.isArray(value) && value.every(v => spec.items?.type === "integer" ? Number.isSafeInteger(v) : typeof v === "string")
        : spec?.type === "object"
          ? !!value && typeof value === "object" && !Array.isArray(value)
          : spec !== undefined && typeof value === spec.type;
    if (!valid) throw new Error(`Invalid tool argument: ${key}`);
  }
}

export function validateExternalTool(name: string, args: unknown): asserts args is Record<string, unknown> {
  const tool = EXTERNAL_TOOLS.find(t => t.name === name);
  if (!tool) throw new Error(`Unknown or disallowed external browser tool: ${name}`);
  validateToolArgs(tool.inputSchema, args);
}

type TreeElement = { ref: string; role: string; name?: string; value?: string; state?: Record<string, boolean | number> };
// Roles kept even without a name or value; any other role says nothing without one.
const KEEP_ROLES = new Set(["button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "listbox", "option", "slider", "spinbutton",
  "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "treeitem", "focusable", "heading"]);

// One line per element instead of JSON (after browser-use): 12 button "Send", 15 textbox "Email" value="a@b.c" required, 3 heading(2) "Title".
function treeText(elements: TreeElement[]): string {
  const lines = elements.filter(e => KEEP_ROLES.has(e.role) || e.name || e.value).map(({ ref, role, name, value, state = {} }) => [
    `${ref !== undefined ? `${ref} ` : ""}${role}${state.level ? `(${state.level})` : ""}`,
    name ? JSON.stringify(name) : "",
    value ? `value=${JSON.stringify(value)}` : "",
    ...Object.entries(state).map(([k, v]) => v === true ? k.toLowerCase() : k === "checked" ? "unchecked" : k === "expanded" ? "collapsed" : ""),
  ].filter(Boolean).join(" "));
  return ["Page elements, one per line: ref role \"name\" value states. Pass the ref (the number at the start) to tools that take one.", ...lines].join("\n");
}

export function formatMcpToolResult(name: string, result: unknown) {
  if (name === "get_accessibility_tree" && Array.isArray(result)) {
    return { content: [{ type: "text" as const, text: treeText(result as TreeElement[]) }] };
  }
  if (name === "screenshot") {
    // Pixels go to the model as an MCP image block, not as base64 inside JSON text.
    const shot = result as { tabId?: number; url?: string; width?: number; height?: number; mimeType?: string; data?: unknown };
    if (typeof shot?.data !== "string" || !/^image\/(png|jpeg)$/.test(shot.mimeType ?? "")) {
      throw new Error("The browser returned no screenshot.");
    }
    return {
      content: [
        { type: "text" as const, text: `Screenshot of tab ${shot.tabId} (${shot.url}), viewport ${shot.width}x${shot.height}.` },
        { type: "image" as const, data: shot.data, mimeType: shot.mimeType! },
      ],
    };
  }
  if (name === "get_page_images") {
    const { url, images } = result as { url?: string; images?: { number: number; alt?: string; mimeType?: string; data?: unknown; error?: string }[] };
    if (!Array.isArray(images)) throw new Error("The browser returned no pictures.");
    return {
      content: [{ type: "text" as const, text: `Pictures on ${url}` }, ...images.flatMap(i => typeof i.data === "string" && /^image\/(png|jpeg)$/.test(i.mimeType ?? "")
        ? [{ type: "text" as const, text: `Image ${i.number}${i.alt ? `: ${i.alt}` : ""}` }, { type: "image" as const, data: i.data, mimeType: i.mimeType! }]
        : [{ type: "text" as const, text: `Image ${i.number}: ${i.error ?? "not available"}` }])],
    };
  }
  return {
    content: [{ type: "text" as const, text: typeof result === "string" ? result : (JSON.stringify(result) ?? "null") }],
  };
}

function isPidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export class ExternalDiscovery {
  private writtenPath?: string;
  private queue = Promise.resolve();
  private enabled = false;
  private closed = false;
  private onExit = () => { this.removeSync(); };

  set(enabled: boolean, port: number, token: string): Promise<void> {
    this.enabled = enabled;
    const run = this.queue.then(async () => {
      if (this.closed || !this.enabled) {
        await this.removeAsync();
        return;
      }
      const path = this.writtenPath ?? externalMcpDiscoveryPath();
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, JSON.stringify({ port, token, pid: process.pid }), { encoding: "utf8", mode: 0o600 });
      if (this.closed || !this.enabled) {
        await rm(path, { force: true }).catch(() => {});
        this.writtenPath = undefined;
        process.off("exit", this.onExit);
        return;
      }
      if (!this.writtenPath) {
        this.writtenPath = path;
        process.once("exit", this.onExit);
      }
    });
    this.queue = run.catch(() => {});
    return run;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.enabled = false;
    await this.queue.catch(() => {});
    await this.removeAsync();
  }

  private async removeAsync(): Promise<void> {
    process.off("exit", this.onExit);
    const path = this.writtenPath;
    this.writtenPath = undefined;
    if (path) await rm(path, { force: true }).catch(() => {});
  }

  private removeSync(): void {
    process.off("exit", this.onExit);
    const path = this.writtenPath;
    this.writtenPath = undefined;
    if (!path) return;
    try { unlinkSync(path); } catch { /* already gone */ }
  }
}

export async function readDiscoveryFile(path = externalMcpDiscoveryPath()): Promise<ExternalDiscoveryInfo> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    throw new Error(EXTERNAL_UNAVAILABLE_ERROR);
  }
  let parsed: Partial<ExternalDiscoveryInfo>;
  try {
    parsed = JSON.parse(raw) as Partial<ExternalDiscoveryInfo>;
  } catch {
    throw new Error(EXTERNAL_UNAVAILABLE_ERROR);
  }
  const { port, token, pid } = parsed;
  if (!Number.isInteger(port) || port! < 1 || port! > 65535 || typeof token !== "string" || !token || !isPidAlive(pid ?? -1)) {
    throw new Error(EXTERNAL_UNAVAILABLE_ERROR);
  }
  return { port: port!, token, pid: pid! };
}

export async function forwardExternal(
  tool: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
  discoveryPath = externalMcpDiscoveryPath(),
): Promise<unknown> {
  signal?.throwIfAborted();
  const { port, token } = await readDiscoveryFile(discoveryPath);
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: "127.0.0.1",
        port,
        path: "/external/call",
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      },
      res => {
        let body = "", size = 0;
        res.setEncoding("utf8");
        res.on("data", chunk => {
          body += chunk;
          if ((size += Buffer.byteLength(chunk)) > 16 * 1024 * 1024) res.destroy(new Error("Browser result exceeds 16 MB"));
        });
        res.on("error", reject);
        res.on("end", () => {
          signal?.removeEventListener("abort", onAbort);
          try {
            const reply = JSON.parse(body) as { ok?: boolean; result?: unknown; error?: string };
            if (reply.ok) resolve(reply.result);
            else reject(new Error(reply.error || EXTERNAL_UNAVAILABLE_ERROR));
          } catch (error) {
            if (res.statusCode === 403) reject(new Error(EXTERNAL_UNAVAILABLE_ERROR));
            else reject(error);
          }
        });
      },
    );
    const onAbort = () => req.destroy(new Error("Browser request aborted"));
    signal?.addEventListener("abort", onAbort, { once: true });
    req.setTimeout(65_000, () => req.destroy(new Error("Browser bridge timed out")));
    req.on("error", error => {
      signal?.removeEventListener("abort", onAbort);
      const code = (error as NodeJS.ErrnoException).code;
      if (!signal?.aborted && (code === "ECONNREFUSED" || code === "ECONNRESET" || code === "ENOTFOUND" || code === "EPIPE")) {
        reject(new Error(EXTERNAL_UNAVAILABLE_ERROR));
      } else {
        reject(error);
      }
    });
    req.end(JSON.stringify({ tool, args }));
  });
}

export async function createExternalMcpServer(
  call: (tool: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown> = (t, a, s) => forwardExternal(t, a, s),
): Promise<Server> {
  const [{ Server }, { CallToolRequestSchema, ListToolsRequestSchema }] = await Promise.all([
    import("@modelcontextprotocol/sdk/server/index.js"),
    import("@modelcontextprotocol/sdk/types.js"),
  ]);
  const server = new Server({ name: "aisp_browser", version: "1.0.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: EXTERNAL_TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    try {
      const args = req.params.arguments ?? {};
      validateExternalTool(req.params.name, args);
      const result = await call(req.params.name, args, extra.signal);
      return formatMcpToolResult(req.params.name, result);
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: (error as Error).message }] };
    }
  });
  return server;
}

export async function runExternalMcp(): Promise<void> {
  const server = await createExternalMcpServer();
  const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
  await server.connect(new StdioServerTransport());
}
