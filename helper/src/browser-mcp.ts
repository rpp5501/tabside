import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { BROWSER_TOOLS, DOC_TOOLS, IMAGE_TOOLS, browserToolsForMode, type AgentMode, type BrowserToolName, type ExternalToolName, type HelperToPanel } from "../../shared/protocol.js";
import { DocumentEngine } from "./docs/engine.js";
import { EXTERNAL_UNAVAILABLE_ERROR, ExternalDiscovery, formatMcpToolResult, validateExternalTool, validateToolArgs } from "./external-mcp.js";
import { LoopGuard } from "./loop-guard.js";

// Loaded on first use: the MCP SDK costs ~150 ms of helper start-up and is needed only once an agent connects.
let sdk: Promise<{
  Server: typeof import("@modelcontextprotocol/sdk/server/index.js").Server;
  StreamableHTTPServerTransport: typeof import("@modelcontextprotocol/sdk/server/streamableHttp.js").StreamableHTTPServerTransport;
  types: typeof import("@modelcontextprotocol/sdk/types.js");
}> | undefined;
const mcpSdk = () => sdk ??= Promise.all([
  import("@modelcontextprotocol/sdk/server/index.js"),
  import("@modelcontextprotocol/sdk/server/streamableHttp.js"),
  import("@modelcontextprotocol/sdk/types.js"),
]).then(([server, http, types]) => ({ Server: server.Server, StreamableHTTPServerTransport: http.StreamableHTTPServerTransport, types }));

const allTools = [...BROWSER_TOOLS, ...DOC_TOOLS];
const agentTools = (mode: AgentMode) => [...browserToolsForMode(mode), ...DOC_TOOLS];
const browserSpec = (name: string) => BROWSER_TOOLS.find(t => t.name === name);
const MODE_NAMES: Record<AgentMode, string> = { read: "Look only", guide: "Guide", dryrun: "Dry run", act: "Act" };

// The mode decides which tools an agent may call. The same rule filters the tool list and rejects calls to a tool outside it.
export function assertToolAllowed(mode: AgentMode, name: string): void {
  if (agentTools(mode).some(t => t.name === name)) return;
  if (!allTools.some(t => t.name === name)) throw new Error(`Unknown browser tool: ${name}`);
  const action = browserSpec(name)?.phase === 2;
  throw new Error(action
    ? `The tool "${name}" is not available: the user's mode is ${MODE_NAMES[mode]}, and acting on pages needs Dry run or Act mode. Tell the user what you would do instead; don't try another way to do it.`
    : `The tool "${name}" is not available in ${MODE_NAMES[mode]} mode.`);
}

const FIND_IN_PAGE_MAX_QUERY_CHARS = 512;
const FIND_IN_PAGE_MAX_CONTEXT_CHARS = 400;
const FIND_IN_PAGE_MAX_MATCHES = 25;
const FIND_IN_PAGE_MAX_SCAN_CHARS = 10_000_000;
const FIND_IN_PAGE_UNAVAILABLE_ERROR =
  "find_in_page is not available in the loaded browser extension. Reload or update the extension, or use get_page_text on the attached tab instead.";

function normalizeFindInPageArgs(args: Record<string, unknown>): Record<string, unknown> {
  const tabId = args.tabId;
  if (typeof tabId !== "number" || !Number.isSafeInteger(tabId) || tabId < 0) {
    throw new Error("Invalid tool argument: tabId must be an explicit non-negative integer");
  }
  const rawQuery = args.query;
  if (typeof rawQuery !== "string") {
    throw new Error("Invalid tool argument: query must be a non-empty string");
  }
  if (rawQuery.length > FIND_IN_PAGE_MAX_QUERY_CHARS) {
    throw new Error(`Invalid tool argument: query must be at most ${FIND_IN_PAGE_MAX_QUERY_CHARS} characters`);
  }
  const query = rawQuery.trim();
  if (query.length === 0) {
    throw new Error("Invalid tool argument: query must be a non-empty string");
  }
  const boundInt = (key: string, min: number, max: number): number | undefined => {
    const value = args[key];
    if (value === undefined) return undefined;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) {
      throw new Error(`Invalid tool argument: ${key} must be an integer >= ${min}`);
    }
    return Math.min(value, max);
  };
  const contextChars = boundInt("contextChars", 0, FIND_IN_PAGE_MAX_CONTEXT_CHARS);
  const maxMatches = boundInt("maxMatches", 1, FIND_IN_PAGE_MAX_MATCHES);
  const maxScannedChars = boundInt("maxScannedChars", 0, FIND_IN_PAGE_MAX_SCAN_CHARS);
  return {
    tabId,
    query,
    ...(args.caseSensitive !== undefined ? { caseSensitive: args.caseSensitive } : {}),
    ...(contextChars !== undefined ? { contextChars } : {}),
    ...(maxMatches !== undefined ? { maxMatches } : {}),
    ...(maxScannedChars !== undefined ? { maxScannedChars } : {}),
  };
}

function isFindInPageResult(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return typeof v.tabId === "number" &&
    Array.isArray(v.matches) &&
    !!v.coverage && typeof v.coverage === "object" && !Array.isArray(v.coverage);
}

function isFindInPageUnavailableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /unknown tool/i.test(msg) && /find_in_page/i.test(msg);
}

export function validateTool(name: string, args: unknown): asserts args is Record<string, unknown> {
  const tool = allTools.find(t => t.name === name);
  if (!tool) throw new Error(`Unknown browser tool: ${name}`);
  validateToolArgs(tool.inputSchema, args);
  if (name === "find_in_page") normalizeFindInPageArgs(args);
}

function readJsonBody(req: IncomingMessage, response: ServerResponse): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    let body = "", size = 0;
    req.setEncoding("utf8");
    req.on("data", chunk => {
      body += chunk;
      if ((size += Buffer.byteLength(chunk)) > 800 * 1024) {
        if (!response.writableEnded && !response.destroyed) response.writeHead(413).end();
        req.destroy();
        resolve(undefined);
      }
    });
    req.on("error", err => {
      response.destroy();
      reject(err);
    });
    req.on("end", () => resolve(response.writableEnded || response.destroyed ? undefined : body));
  });
}

const SLOW_PDF_MS = 15_000; // with the extension's own limit this stays under a minute
// A PDF too large for Chrome's 64 MiB native-message limit, or one the site sent the browser too slowly, downloaded by the helper (without the browser's cookies).
async function downloadPdf(url: string, signal?: AbortSignal, slow = false): Promise<Uint8Array> {
  const limit = slow ? AbortSignal.timeout(SLOW_PDF_MS) : undefined;
  if (limit) signal = signal ? AbortSignal.any([signal, limit]) : limit;
  const failed = (why: string) => new Error(`Couldn't download this ${why}; save the PDF and open it from disk, or attach it.`);
  const tooSlow = () => new Error("The website is sending this PDF too slowly to read it now. Try again later, or save the PDF and attach it.");
  const response = await fetch(url, { signal }).catch(() => { throw limit?.aborted ? tooSlow() : failed("large PDF"); });
  if (!response.ok) throw failed(`large PDF (HTTP ${response.status}; it may need your browser sign-in)`);
  const bytes = new Uint8Array(await response.arrayBuffer().catch(err => { throw limit?.aborted ? tooSlow() : err; }));
  if (bytes.length > 300 * 1024 * 1024) throw failed("PDF: it is over 300 MB");
  if (Buffer.from(bytes.subarray(0, 1024)).indexOf("%PDF") < 0) throw failed("large PDF: the server did not return a PDF (sign-in page?)");
  return bytes;
}

const grantKey = (tool: string, args?: Record<string, unknown>) =>
  `${tool}|${args ? JSON.stringify(Object.keys(args).filter(k => k !== "dryRun" && args[k] !== undefined).sort().map(k => [k, args[k]])) : "*"}`;

type McpContentBlock =
  | { type: "text"; text: string }
  | ImageBlock;
type ImageBlock = { type: "image"; data: string; mimeType: string };
const HELD_IMAGE_NOTE = "The picture is ready, but this program shows you pictures only at the start of a message. End your reply now: write nothing more and open no file. The next message brings the picture, and you go on from there.";

const asArgs = (args: unknown): Record<string, unknown> =>
  args && typeof args === "object" && !Array.isArray(args) ? args as Record<string, unknown> : {};

// HTTP MCP delivers hints out-of-band as an extra text block; /call (and direct call) adds loopHint only when a hint fires.
function attachLoopHint(result: unknown, hint: string): unknown {
  if (result && typeof result === "object") {
    return Array.isArray(result) ? { items: result, loopHint: hint } : { ...(result as Record<string, unknown>), loopHint: hint };
  }
  return { value: result, loopHint: hint };
}

export class BrowserBridge {
  private token = randomBytes(32).toString("hex");
  private externalToken = randomBytes(32).toString("hex");
  private externalEnabled = false;
  private discovery = new ExternalDiscovery();
  private startedPort?: number;
  private pending = new Map<string, { sessionId?: string; finish: (ok: boolean, value: unknown) => void }>();
  private mcpRequests = new Set<Server>();
  private inFlightTabs = new Map<string, Promise<string>>();
  private docsByUrl = new Map<string, { docId: string; validator?: string }>(); // http URL or "path|mtime|size", most recent last
  private sentDocs = new Set<string>(); // `${sessionId}:${docId}` already announced with document_ready
  private attached = new Map<string, Set<number>>(); // sessionId -> tabs the agent may read
  private grants = new Map<string, Map<string, number>>(); // sessionId -> action tool -> Allows the user gave and the agent has not used yet
  private loops = new LoopGuard();
  private asking = new Map<string, Promise<void>>(); // session and action -> the Allow card on screen for it
  // Shows an Allow card and says what the user answered; the helper sets it.
  askToAct?: (sessionId: string, tool: string, args: Record<string, unknown>) => Promise<boolean>;
  // Takes a picture the agent's program would not show to its model; the helper sets it and sends the picture itself.
  holdImage?: (sessionId: string, image: ImageBlock) => boolean;
  askWaitMs = 45_000; // agents give up on a tool call after about a minute
  mode: AgentMode = "guide"; // the user's setting (Options); the helper sets it from the panel's settings message
  private server = createServer((req, response) => {
    if (req.url === "/external/call") {
      void this.handleExternalCall(req, response);
      return;
    }
    const supplied = Buffer.from(req.headers.authorization ?? "");
    const expected = Buffer.from(`Bearer ${this.token}`);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      response.writeHead(403).end(); req.resume(); return;
    }
    const [, sessionId, images] = req.url?.match(/^\/mcp\/([^/]+)(\/images)?$/) ?? [];
    if (sessionId) {
      if (!this.hasSession(sessionId)) { response.writeHead(404).end(); req.resume(); return; }
      void this.handleMcp(sessionId, !!images, req, response); return;
    }
    if (req.method !== "POST" || req.url !== "/call") { response.writeHead(403).end(); req.resume(); return; }
    void readJsonBody(req, response).then(body => {
      if (body === undefined || response.writableEnded || response.destroyed) return;
      let parsedSessionId: string | undefined;
      let parsedTool: string | undefined;
      let parsedArgs: Record<string, unknown> = {};
      try {
        const call = JSON.parse(body);
        if (call && typeof call === "object") {
          if (typeof call.sessionId === "string" && this.hasSession(call.sessionId)) parsedSessionId = call.sessionId;
          if (typeof call.tool === "string") parsedTool = call.tool;
          parsedArgs = asArgs(call.args);
        }
        if (!parsedSessionId) throw new Error("Browser session is no longer available");
        assertToolAllowed(this.mode, call.tool);
        validateTool(call.tool, call.args);
        const abort = new AbortController();
        response.once("close", () => abort.abort());
        void this.call(parsedSessionId, call.tool, call.args, abort.signal).then(
          result => ({ ok: true, result }), error => ({ ok: false, error: (error as Error).message }),
        ).then(reply => {
          if (response.writableEnded || response.destroyed) return;
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify(reply));
        });
      } catch (error) {
        let message = (error as Error).message;
        if (parsedSessionId && parsedTool) {
          const hint = this.loops.observe(parsedSessionId, parsedTool, parsedArgs, { ok: false, error: message });
          if (hint) message = `${message}\n\n${hint}`;
        }
        if (!response.writableEnded && !response.destroyed) {
          response.writeHead(400).end(JSON.stringify({ ok: false, error: message }));
        }
      }
    }, () => {});
  });

  constructor(
    private send: (msg: HelperToPanel) => void,
    private hasSession: (id: string) => boolean,
    private docEngine: DocumentEngine = new DocumentEngine(),
  ) {
    this.server.requestTimeout = 65_000;
    this.server.headersTimeout = 10_000;
  }

  // Tabs the user attached to this chat (chips on a prompt).
  // shortcut: only grows for the session; a chip removed after sending is not reported to the helper, so that tab stays readable until the chat ends. Upgrade by having the panel send its chip set on every change.
  attachTabs(sessionId: string, tabIds: Iterable<number>): void {
    const set = this.attached.get(sessionId) ?? new Set<number>();
    for (const id of tabIds) set.add(id);
    this.attached.set(sessionId, set);
  }

  beginTurn(sessionId: string): void {
    this.loops.beginTurn(sessionId);
  }

  // The user pressed Allow on an action's card: the agent may make that one call. args: what the card showed (the adapter's rawInput);
  // without them (an adapter that does not say) the Allow covers the next call of that tool.
  grant(sessionId: string, tool: string, args?: Record<string, unknown>): void {
    const tools = this.grants.get(sessionId) ?? new Map<string, number>();
    const key = grantKey(tool, args);
    tools.set(key, (tools.get(key) ?? 0) + 1);
    this.grants.set(sessionId, tools);
  }

  private useGrant(sessionId: string, tool: string, args: Record<string, unknown>): boolean {
    const tools = this.grants.get(sessionId);
    for (const key of [grantKey(tool, args), grantKey(tool)]) {
      const n = tools?.get(key) ?? 0;
      if (n > 0) { tools!.set(key, n - 1); return true; }
    }
    return false;
  }

  // An agent that approves its own tools (Claude's auto mode) calls an action no card was shown for: ask now, before anything happens.
  private async approved(sessionId: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<void> {
    if (this.useGrant(sessionId, tool, args)) return;
    if (this.askToAct) {
      const key = `${sessionId}|${grantKey(tool, args)}`;
      let card = this.asking.get(key);
      if (!card) {
        card = this.askToAct(sessionId, tool, args).then(ok => { if (ok) this.grant(sessionId, tool, args); }).finally(() => this.asking.delete(key));
        this.asking.set(key, card);
      }
      // The card stays: an Allow pressed after this wait counts for the same call made again in this turn.
      if (await Promise.race([card, delay(this.askWaitMs, "waiting", { signal, ref: false })]) === "waiting") {
        throw new Error(`The Allow card for this action is still on the user's screen, unanswered, and nothing was done. Call ${tool} again with the same arguments to keep waiting. After three tries, stop and tell the user it is waiting for them.`);
      }
      if (this.mode === "act" && this.useGrant(sessionId, tool, args)) return;
    }
    throw new Error("The user has not approved this action. Each click, entry and page load needs their Allow; ask in words what you want to do, then wait for their answer.");
  }

  // What an action would do, for its Allow card; undefined when the extension cannot say. Gated like the action itself.
  async describeAction(sessionId: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ summary: string; risk: "low" | "irreversible"; reason?: string; refusal?: string }> {
    try { return await this.guarded(sessionId, "describe_action", { ...args, tool }, signal) as { summary: string; risk: "low" | "irreversible"; reason?: string; refusal?: string }; }
    catch (error) { return { summary: tool, risk: "irreversible", refusal: (error as Error).message }; }
  }

  getDocEngine(): DocumentEngine {
    return this.docEngine;
  }

  private async handleMcp(sessionId: string, images: boolean, req: IncomingMessage, response: ServerResponse): Promise<void> {
    // Stateless transports must be fresh for each request (including concurrent clients).
    try {
      const { StreamableHTTPServerTransport } = await mcpSdk();
      const server = await browserServer(
        (tool, args, signal, onHint) => this.call(sessionId, tool, args, signal, onHint),
        images,
        () => this.mode,
        (tool, args, error) => this.loops.observe(sessionId, tool, asArgs(args), { ok: false, error }),
        image => this.holdImage?.(sessionId, image) ?? false,
      );
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      this.mcpRequests.add(server);
      response.once("close", () => { this.mcpRequests.delete(server); void server.close(); });
      await server.connect(transport); await transport.handleRequest(req, response);
    }
    catch { if (!response.headersSent) response.writeHead(500); response.end(); }
  }

  // A tab's document, converted once per helper: http(s) PDFs by URL + validator (checked by the extension),
  // local files by path + modification time + size (no re-read or re-hash). document_ready goes once per session.
  async tabDocId(sessionId: string | undefined, tabId: unknown, signal?: AbortSignal): Promise<string> {
    const tabKey = `${sessionId ?? "__external__"}:${tabId !== undefined ? String(tabId) : "active"}`;
    let pending = this.inFlightTabs.get(tabKey);
    if (!pending) {
      pending = (async () => {
        const cachedUrls = [...this.docsByUrl.keys()].filter(k => /^https?:/.test(k)).slice(-50);
        const cachedValidators = Object.fromEntries(cachedUrls.flatMap(url => {
          const validator = this.docsByUrl.get(url)?.validator;
          return validator ? [[url, validator]] : [];
        }));
        const result = (await this.callBrowserTool(sessionId, "fetch_document", {
          ...(tabId !== undefined ? { tabId } : {}), ...(cachedUrls.length ? { cachedUrls } : {}),
          ...(Object.keys(cachedValidators).length ? { cachedValidators } : {}),
        }, signal) ?? {}) as { url?: string; title?: string; filePath?: string; data?: string; cached?: boolean; tooLarge?: boolean; slow?: boolean; downloadUrl?: string; validator?: string };
        let key = result.url, docId = result.cached && key ? this.docsByUrl.get(key)?.docId : undefined;
        if (!docId) {
          let bytes: Uint8Array;
          if (typeof result.filePath === "string") {
            const path = result.filePath.startsWith("file://") ? fileURLToPath(result.filePath) : result.filePath;
            const info = await stat(path);
            key = `${path}|${info.mtimeMs}|${info.size}`;
            docId = this.docsByUrl.get(key)?.docId;
            bytes = docId ? new Uint8Array() : await readFile(path);
          } else if (typeof result.data === "string") bytes = Buffer.from(result.data, "base64");
          else if (result.tooLarge && /^https?:/.test(result.downloadUrl ?? result.url ?? "")) bytes = await downloadPdf((result.downloadUrl ?? result.url)!, signal, result.slow);
          else throw new Error("fetch_document did not return filePath or data");
          if (!docId) {
            const title = result.title || (result.url ? result.url.split("/").pop() : undefined);
            docId = (await this.docEngine.getOrConvert(bytes, title)).metadata.docId;
          }
          if (key) { this.docsByUrl.delete(key); this.docsByUrl.set(key, { docId, validator: result.validator }); }
        }
        if (sessionId !== undefined && !this.sentDocs.has(`${sessionId}:${docId}`)) {
          this.sentDocs.add(`${sessionId}:${docId}`);
          const { metadata } = await this.docEngine.get(docId);
          this.send({ type: "document_ready", sessionId, docId, title: metadata.title, pages: metadata.pages, source: result.url ?? result.filePath ?? "tab" });
        }
        return docId;
      })();
      this.inFlightTabs.set(tabKey, pending);
      const clear = () => { this.inFlightTabs.delete(tabKey); };
      void pending.then(clear, clear); // not finally(): its derived promise would reject unhandled
    }
    return await pending;
  }

  // Text of an ordinary web page tab, read up front so the agent needs no get_page_text round trip.
  // Sends an internal maxChars limit so current extensions return one bounded extraction across frames;
  // older extensions that ignore maxChars still page via nextOffset only up to the budget (capped at 3M).
  async pageText(
    sessionId: string,
    tabId: number,
    signal?: AbortSignal,
    maxChars?: number,
    whole = false,
  ): Promise<{ title?: string; url?: string; text?: string; truncated?: boolean; totalChars?: number; nextOffset?: number; incomplete?: boolean }> {
    const MAX_PAGE_TEXT = 3_000_000;
    const budget = maxChars === undefined
      ? MAX_PAGE_TEXT
      : typeof maxChars !== "number" || Number.isNaN(maxChars) || maxChars <= 0
        ? 0
        : !Number.isFinite(maxChars)
          ? MAX_PAGE_TEXT
          : Math.min(MAX_PAGE_TEXT, Math.floor(maxChars));
    if (budget === 0) {
      signal?.throwIfAborted();
      return { text: "", truncated: false };
    }
    type Page = { title?: string; url?: string; text?: string; truncated?: boolean; totalChars?: number; nextOffset?: number; incomplete?: boolean };
    const first = await this.callBrowserTool(sessionId, "get_page_text", { tabId, ...(whole && { whole }) }, signal, { maxChars: budget }) as Page;
    const firstText = first.text ?? "";
    let text = firstText.slice(0, budget);
    let next = first.nextOffset;
    let totalChars = typeof first.totalChars === "number" ? first.totalChars : undefined;
    if (firstText.length > budget) {
      // An older extension ignores maxChars and returns everything in one untruncated reply: its length is the exact total.
      if (totalChars === undefined && !first.truncated && next === undefined) totalChars = firstText.length;
      return {
        title: first.title,
        url: first.url,
        text,
        truncated: true,
        ...(totalChars !== undefined ? { totalChars } : {}),
        nextOffset: budget,
      };
    }
    let truncated = Boolean(first.truncated || next !== undefined);
    let lastOffset = 0;
    if (!text && next !== undefined) {
      truncated = true;
      next = undefined;
    }
    while (next !== undefined && text.length < budget) {
      if (!Number.isSafeInteger(next) || next <= lastOffset || next < text.length) {
        truncated = true;
        next = undefined;
        break;
      }
      const remaining = budget - text.length;
      const more = await this.callBrowserTool(sessionId, "get_page_text", { tabId, offset: next }, signal, { maxChars: remaining }) as Page;
      if (first.url !== undefined && more.url !== undefined && more.url !== first.url) {
        truncated = true;
        next = undefined;
        break;
      }
      if (typeof more.totalChars === "number") totalChars = more.totalChars;
      const chunk = more.text ?? "";
      if (!chunk) {
        truncated = Boolean(more.truncated);
        next = undefined;
        break;
      }
      const take = chunk.slice(0, remaining);
      text += take;
      lastOffset = next;
      if (chunk.length > remaining) {
        if (totalChars === undefined && !more.truncated && more.nextOffset === undefined) totalChars = lastOffset + chunk.length;
        next = lastOffset + take.length;
        truncated = true;
        break;
      }
      next = more.nextOffset;
      truncated = Boolean(more.truncated || next !== undefined);
    }
    if (next !== undefined && (!Number.isSafeInteger(next) || next <= 0 || next < text.length)) {
      truncated = true;
      next = undefined;
    }
    return {
      title: first.title,
      url: first.url,
      text,
      truncated,
      ...(totalChars !== undefined ? { totalChars } : {}),
      ...(next !== undefined ? { nextOffset: next } : {}),
      ...(first.incomplete ? { incomplete: true } : {}),
    };
  }

  private async handleDocTool(
    sessionId: string | undefined,
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const docId = typeof args.docId === "string" ? args.docId : await this.tabDocId(sessionId, args.tabId, signal);

    if (tool === "doc_outline") {
      return await this.docEngine.outline(docId);
    }
    if (tool === "doc_search") {
      const query = String(args.query);
      const limit = typeof args.limit === "number" ? args.limit : 10;
      return await this.docEngine.search(docId, query, limit);
    }
    if (tool === "doc_read") {
      const section = typeof args.section === "string" ? args.section : undefined;
      const fromPage = typeof args.fromPage === "number" ? args.fromPage : undefined;
      const toPage = typeof args.toPage === "number" ? args.toPage : undefined;
      return await this.docEngine.read(docId, { section, fromPage, toPage });
    }

    throw new Error(`Unhandled doc tool: ${tool}`);
  }

  private callBrowserTool(
    sessionId: string | undefined,
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    internalArgs?: Record<string, unknown>,
  ): Promise<unknown> {
    validateTool(tool, args);
    if (sessionId !== undefined && !this.hasSession(sessionId)) throw new Error("Browser session is no longer available");
    signal?.throwIfAborted();
    const normalizedArgs = tool === "find_in_page" ? normalizeFindInPageArgs(args) : args;
    const wireArgs = internalArgs ? { ...normalizedArgs, ...internalArgs } : normalizedArgs;
    const promise = new Promise((resolve, reject) => {
      const callId = randomUUID();
      const abort = () => this.result(callId, false, "Browser request disconnected");
      const timer = setTimeout(() => this.result(callId, false, "Browser tool timed out after 60 seconds; reconnect the panel."), 60_000);
      this.pending.set(callId, { sessionId, finish: (ok, value) => {
        clearTimeout(timer); signal?.removeEventListener("abort", abort); this.pending.delete(callId);
        if (ok) resolve(value); else reject(new Error(String(value)));
      } });
      signal?.addEventListener("abort", abort, { once: true });
      this.send({ type: "tool_call", ...(sessionId !== undefined ? { sessionId } : {}), callId, tool: tool as BrowserToolName, args: wireArgs });
    });
    if (tool !== "find_in_page") return promise;
    return promise.then(
      value => {
        if (!isFindInPageResult(value)) throw new Error(FIND_IN_PAGE_UNAVAILABLE_ERROR);
        return value;
      },
      err => {
        if (isFindInPageUnavailableError(err)) throw new Error(FIND_IN_PAGE_UNAVAILABLE_ERROR);
        throw err;
      },
    );
  }

  async setExternalEnabled(enabled: boolean): Promise<void> {
    this.externalEnabled = enabled;
    if (enabled && this.startedPort !== undefined) {
      await this.discovery.set(true, this.startedPort, this.externalToken);
    } else {
      await this.discovery.set(false, 0, "");
    }
  }

  private async handleExternalCall(req: IncomingMessage, response: ServerResponse): Promise<void> {
    const sendJson = (status: number, payload: unknown) => {
      if (response.writableEnded || response.destroyed) return;
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(payload));
    };
    const supplied = Buffer.from(req.headers.authorization ?? "");
    const expected = Buffer.from(`Bearer ${this.externalToken}`);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      req.resume();
      sendJson(403, { ok: false, error: "Unauthorized: invalid or missing external MCP token." });
      return;
    }
    if (!this.externalEnabled) {
      req.resume();
      sendJson(403, { ok: false, error: EXTERNAL_UNAVAILABLE_ERROR });
      return;
    }
    if (req.method !== "POST") {
      req.resume();
      sendJson(405, { ok: false, error: "Method not allowed" });
      return;
    }
    try {
      const body = await readJsonBody(req, response);
      if (body === undefined) return;
      const call = JSON.parse(body);
      validateExternalTool(call.tool, call.args);
      const abort = new AbortController();
      response.once("close", () => abort.abort());
      const result = await this.callExternal(call.tool, call.args, abort.signal);
      sendJson(200, { ok: true, result });
    } catch (error) {
      sendJson(400, { ok: false, error: (error as Error).message });
    }
  }

  async callExternal(tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    validateExternalTool(tool, args);
    if (!this.externalEnabled) throw new Error(EXTERNAL_UNAVAILABLE_ERROR);
    const tabs = (await this.callBrowserTool(undefined, "list_tabs", {}, signal)) as { id: number; title?: string; url?: string; focused?: boolean }[];
    const active = tabs.find(t => t.focused);
    if (!active) throw new Error("No active tab found in the last focused window.");
    if (args.tabId !== undefined && args.tabId !== active.id) {
      throw new Error(`Tab ${args.tabId} is not the active tab (current tab is ${active.id}). External tools can only read the active tab.`);
    }
    if (!this.externalEnabled) throw new Error(EXTERNAL_UNAVAILABLE_ERROR);
    this.send({ type: "external_read", tool: tool as ExternalToolName, phase: "start" });
    try {
      if (tool === "get_current_tab") {
        return { tabId: active.id, title: active.title ?? "", url: active.url ?? "" };
      }
      const tabArgs = { ...args, tabId: active.id };
      return DOC_TOOLS.some(t => t.name === tool)
        ? await this.handleDocTool(undefined, tool, tabArgs, signal)
        : await this.callBrowserTool(undefined, tool, tabArgs, signal);
    } finally {
      this.send({ type: "external_read", tool: tool as ExternalToolName, phase: "end" });
    }
  }

  private async call(
    sessionId: string,
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    onHint?: (hint: string) => void,
  ): Promise<unknown> {
    const safeArgs = asArgs(args);
    try {
      assertToolAllowed(this.mode, tool);
      validateTool(tool, args);
      if (!this.hasSession(sessionId)) throw new Error("Browser session is no longer available");
      const result = await this.guarded(sessionId, tool, args, signal);
      const hint = this.loops.observe(sessionId, tool, safeArgs, { ok: true, result });
      if (!hint) return result;
      if (onHint) { onHint(hint); return result; }
      return attachLoopHint(result, hint);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const hint = !signal?.aborted && this.hasSession(sessionId)
        ? this.loops.observe(sessionId, tool, safeArgs, { ok: false, error: message })
        : undefined;
      if (hint) throw new Error(`${message}\n\n${hint}`);
      throw error;
    }
  }

  // The one gate for agent calls (MCP and /call both end here): tab-reading tools only touch tabs attached to this chat.
  // The helper's own reads (tabDocId, pageText) use callBrowserTool directly and are for attached tabs by construction.
  private async guarded(sessionId: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const allowed = this.attached.get(sessionId) ?? new Set<number>();
    const asked = args;
    // Dry run never changes a page and needs no Allow; act needs an Allow card answered for each mutating call (see Helper.permission and approved()).
    const gate = async () => {
      if (browserSpec(tool)?.phase !== 2) return;
      if (this.mode === "dryrun") args = { ...args, dryRun: true };
      else if (browserSpec(tool)?.mutating) await this.approved(sessionId, tool, asked, signal);
    };
    const run = () => DOC_TOOLS.some(t => t.name === tool) ? this.handleDocTool(sessionId, tool, args, signal) : this.callBrowserTool(sessionId, tool, args, signal);
    if (tool === "list_tabs") {
      const tabs = (await run()) as { id: number }[];
      return tabs.filter(t => allowed.has(t.id));
    }
    const readsTab = typeof args.docId !== "string" && "tabId" in (allTools.find(t => t.name === tool)?.inputSchema.properties ?? {});
    const opensNewTab = (tool === "navigate" || (tool === "describe_action" && args.tool === "navigate")) && args.tabId === undefined;
    if (!readsTab || opensNewTab) {
      await gate();
      const result = await run();
      // A tab the agent opened is attached to the chat, so it can read and act in it from now on.
      const opened = tool === "navigate" && (result as { tabId?: unknown } | null)?.tabId;
      if (typeof opened === "number") this.attachTabs(sessionId, [opened]);
      return result;
    }
    if (tool === "find_in_page" && (typeof args.tabId !== "number" || !Number.isSafeInteger(args.tabId) || args.tabId < 0)) {
      throw new Error("Invalid tool argument: tabId must be an explicit non-negative integer");
    }
    let tabId = args.tabId;
    if (tabId === undefined) { // the active tab of the focused window, as the extension resolves it
      const tabs = (await this.callBrowserTool(sessionId, "list_tabs", {}, signal)) as { id: number; focused?: boolean }[];
      tabId = tabs.find(t => t.focused)?.id;
      if (!allowed.has(tabId as number) && allowed.size === 1) [tabId] = allowed; // the user went to another tab during the task: it stays in its own
    }
    if (typeof tabId !== "number" || !allowed.has(tabId)) {
      throw new Error(`${args.tabId === undefined ? "The active tab is" : `Tab ${tabId} is`} not attached to this chat, so it cannot be read. ${args.tabId === undefined && allowed.size ? "Give the tabId of a tab from list_tabs, or ask" : "Ask"} the user to attach it by typing @ in the message box and choosing the tab, then try again.`);
    }
    await gate();
    args = { ...args, tabId };
    return run();
  }

  async start(): Promise<void> {
    void mcpSdk(); // load while the agent session starts
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => { this.server.off("error", reject); resolve(); });
    });
    this.startedPort = (this.server.address() as AddressInfo).port;
    if (this.externalEnabled) await this.discovery.set(true, this.startedPort, this.externalToken);
  }

  // images: the adapter's model takes images, so the server offers the tools that give pictures.
  env(sessionId: string, images = false): { name: string; value: string }[] {
    return [
      { name: "AI_SIDE_PANEL_MODE", value: this.mode },
      { name: "AI_SIDE_PANEL_PORT", value: String((this.server.address() as AddressInfo).port) },
      { name: "AI_SIDE_PANEL_TOKEN", value: this.token },
      { name: "AI_SIDE_PANEL_SESSION", value: sessionId },
      { name: "AI_SIDE_PANEL_IMAGES", value: images ? "1" : "0" },
    ];
  }

  http(sessionId: string, images = false): { type: "http"; name: string; url: string; headers: { name: string; value: string }[] } {
    return { type: "http", name: "aisp_browser", url: `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/mcp/${sessionId}${images ? "/images" : ""}`,
      headers: [{ name: "Authorization", value: `Bearer ${this.token}` }] };
  }

  result(callId: string, ok: boolean, value: unknown): string | undefined {
    const pending = this.pending.get(callId);
    if (!pending) return;
    pending.finish(ok, value);
    return pending.sessionId;
  }

  cancelSession(sessionId: string, ended = false): void {
    for (const [id, pending] of this.pending) if (pending.sessionId === sessionId) this.result(id, false, "Session cancelled or adapter disconnected");
    for (const key of this.inFlightTabs.keys()) if (key.startsWith(`${sessionId}:`)) this.inFlightTabs.delete(key);
    this.grants.delete(sessionId);
    if (ended) {
      this.attached.delete(sessionId);
      this.loops.endSession(sessionId);
      for (const key of this.sentDocs) if (key.startsWith(`${sessionId}:`)) this.sentDocs.delete(key);
    }
  }

  async close(): Promise<void> {
    this.externalEnabled = false;
    for (const id of this.pending.keys()) this.result(id, false, "Helper disconnected");
    for (const server of this.mcpRequests) void server.close();
    this.mcpRequests.clear();
    this.inFlightTabs.clear();
    this.sentDocs.clear();
    this.server.close(); this.server.closeAllConnections();
    await this.discovery.close();
  }
}

function forward(tool: string, args: Record<string, unknown>, _signal?: AbortSignal, onHint?: (hint: string) => void): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const port = Number(process.env.AI_SIDE_PANEL_PORT);
    const token = process.env.AI_SIDE_PANEL_TOKEN;
    const sessionId = process.env.AI_SIDE_PANEL_SESSION;
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !token || !sessionId) { reject(new Error("Browser MCP must be launched by the helper")); return; }
    const req = request({ hostname: "127.0.0.1", port, path: "/call", method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } }, res => {
      let body = "", size = 0;
      res.setEncoding("utf8");
      res.on("data", chunk => { body += chunk; if ((size += Buffer.byteLength(chunk)) > 16 * 1024 * 1024) res.destroy(new Error("Browser result exceeds 16 MB")); });
      res.on("error", reject);
      res.on("end", () => {
        try {
          const reply = JSON.parse(body);
          if (reply.ok) {
            const raw = reply.result;
            if (onHint && raw && typeof raw === "object" && !Array.isArray(raw) && typeof (raw as { loopHint?: unknown }).loopHint === "string") {
              const obj = raw as Record<string, unknown>;
              onHint(obj.loopHint as string);
              const keys = Object.keys(obj);
              if (keys.length === 2 && Array.isArray(obj.items)) { resolve(obj.items); return; }
              if (keys.length === 2 && "value" in obj) { resolve(obj.value); return; }
              const { loopHint: _, ...rest } = obj;
              resolve(rest);
              return;
            }
            resolve(raw);
          } else reject(new Error(reply.error ?? "Browser bridge rejected the call"));
        } catch (error) { reject(error); }
      });
    });
    req.setTimeout(65_000, () => req.destroy(new Error("Browser bridge timed out")));
    req.on("error", reject);
    req.end(JSON.stringify({ sessionId, tool, args }));
  });
}

async function browserServer(
  call: (tool: string, args: Record<string, unknown>, signal: AbortSignal, onHint?: (hint: string) => void) => Promise<unknown>,
  images: boolean,
  mode: () => AgentMode,
  onError?: (tool: string, args: unknown, error: string) => string | undefined,
  holdImage?: (image: ImageBlock) => boolean,
): Promise<Server> {
  const { Server, types: { CallToolRequestSchema, ListToolsRequestSchema } } = await mcpSdk();
  const server = new Server({ name: "aisp_browser", version: "1.0.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: agentTools(mode()).filter(t => images || !IMAGE_TOOLS.includes(t.name)).map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    let hint: string | undefined;
    let enteredCall = false;
    try {
      const args = req.params.arguments ?? {};
      assertToolAllowed(mode(), req.params.name);
      validateTool(req.params.name, args);
      if (IMAGE_TOOLS.includes(req.params.name) && !images) throw new Error(`${req.params.name} is not available: this model does not take images.`);
      enteredCall = true;
      const result = await call(req.params.name, args, extra.signal, h => { hint = h; });
      const formatted = formatMcpToolResult(req.params.name, result);
      formatted.content = (formatted.content as McpContentBlock[]).map(b => b.type === "image" && holdImage?.(b) ? { type: "text", text: HELD_IMAGE_NOTE } : b) as typeof formatted.content;
      if (!hint) return formatted;
      const content: McpContentBlock[] = [...(formatted.content as McpContentBlock[]), { type: "text", text: hint }];
      return { ...formatted, content };
    } catch (error) {
      let message = error instanceof Error ? error.message : String(error);
      if (!enteredCall) {
        const extraHint = onError?.(req.params.name, req.params.arguments, message);
        if (extraHint) message = `${message}\n\n${extraHint}`;
      }
      return { isError: true, content: [{ type: "text", text: message }] };
    }
  });
  return server;
}

export async function runMcp(): Promise<void> {
  // shortcut: the stdio fallback lists tools for the mode at launch; the helper still rejects calls the current mode does not allow.
  const mode = (["read", "guide", "dryrun", "act"].includes(process.env.AI_SIDE_PANEL_MODE ?? "") ? process.env.AI_SIDE_PANEL_MODE : "guide") as AgentMode;
  const server = await browserServer(forward, process.env.AI_SIDE_PANEL_IMAGES === "1", () => mode);
  const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
  await server.connect(new StdioServerTransport());
}
