import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { NewSessionRequest, RequestPermissionRequest, RequestPermissionResponse, SessionNotification } from "@agentclientprotocol/sdk";
import { PROTOCOL_VERSION, type PanelToHelper, type HelperToPanel, type ProviderId, type SignInState } from "../../shared/protocol.js";
import { Adapter } from "./acp.js";
import { BrowserBridge } from "./browser-mcp.js";
import { PROVIDER_IDS, providerStatuses } from "./providers.js";

interface Session { adapter: Adapter; remoteId: string; cwd: string; busy: boolean; cancelled: boolean; titles: Map<string, string> }
function validateMessage(value: unknown): asserts value is PanelToHelper {
  if (!value || typeof value !== "object") throw new Error("Panel message must be an object");
  const m = value as Record<string, unknown>;
  const string = (key: string) => typeof m[key] === "string" && (m[key] as string).length > 0;
  let valid = false;
  switch (m.type) {
    case "hello": valid = Number.isInteger(m.version); break;
    case "list_providers": valid = true; break;
    case "sign_in": case "new_session": valid = PROVIDER_IDS.includes(m.provider as ProviderId); break;
    case "prompt": valid = string("sessionId") && typeof m.text === "string" && (m.contextTabIds === undefined || (Array.isArray(m.contextTabIds) && m.contextTabIds.every(Number.isSafeInteger))); break;
    case "cancel": valid = string("sessionId"); break;
    case "permission_response": valid = string("requestId") && typeof m.allow === "boolean"; break;
    case "tool_result": valid = string("callId") && (m.ok === true || (m.ok === false && typeof m.error === "string")); break;
  }
  if (!valid) throw new Error("Invalid panel message; check its type and required fields.");
}

export class Helper {
  private adapters = new Map<ProviderId, Promise<Adapter>>();
  private sessions = new Map<string, Session>();
  private states = new Map<ProviderId, SignInState>();
  private permissions = new Map<string, { sessionId: string; finish: (allow: boolean) => void }>();
  private bridge: BrowserBridge;
  private bridgeReady?: Promise<void>;
  private closing = false;
  private lifetime = new AbortController();

  constructor(private send: (msg: HelperToPanel) => void) {
    this.bridge = new BrowserBridge(send, id => this.sessions.has(id));
  }

  async handle(value: unknown): Promise<void> {
    if (this.closing) return;
    let sessionId: string | undefined;
    try {
      validateMessage(value);
      if ("sessionId" in value) sessionId = value.sessionId;
      switch (value.type) {
        case "hello": this.send({ type: "hello_ack", version: PROTOCOL_VERSION }); break;
        case "list_providers": await this.providers(); break;
        case "new_session": await this.newSession(value.provider); break;
        case "sign_in": {
          const adapter = await this.adapter(value.provider);
          await adapter.authenticate();
          // Claude's existing login can only be confirmed by session/new.
          if (value.provider !== "claude") this.states.set(value.provider, "signed_in");
          else if (this.states.get("claude") === "signed_out") this.send({ type: "error", message: "Sign in with the installed Claude Code CLI, then start a new session." });
          await this.providers(); break;
        }
        case "prompt": await this.prompt(value); break;
        case "cancel": {
          const session = this.session(value.sessionId);
          session.cancelled = true;
          this.cancelPending(value.sessionId);
          await session.adapter.connection.agent.notify("session/cancel", { sessionId: session.remoteId }); break;
        }
        case "permission_response": this.permissions.get(value.requestId)?.finish(value.allow); break;
        case "tool_result": this.bridge.result(value.callId, value.ok, value.ok ? value.result : value.error); break;
      }
    } catch (error) { this.send({ type: "error", ...(sessionId ? { sessionId } : {}), message: (error as Error).message || "Adapter failed; start a new session." }); }
  }

  private async providers(): Promise<void> { this.send({ type: "providers", providers: await providerStatuses(this.states) }); }
  private session(id: string): Session {
    const session = this.sessions.get(id);
    if (!session) throw new Error("Session not found or adapter disconnected; start a new session.");
    return session;
  }

  private adapter(provider: ProviderId): Promise<Adapter> {
    let pending = this.adapters.get(provider);
    if (!pending) {
      pending = Adapter.launch(provider, {
        update: params => this.update(provider, params),
        permission: params => this.permission(provider, params),
        url: url => this.send({ type: "sign_in_required", provider, url }),
        dead: () => {
          this.adapters.delete(provider);
          this.states.set(provider, "unknown");
          for (const [id, session] of this.sessions) if (session.adapter.provider === provider) {
            this.cancelPending(id); this.sessions.delete(id);
            void rm(session.cwd, { recursive: true, force: true }).catch(() => {});
            if (!this.closing && !session.busy) this.send({ type: "error", sessionId: id, message: `${provider} adapter disconnected; start a new session.` });
          }
        },
      }, this.lifetime.signal);
      this.adapters.set(provider, pending);
      void pending.catch(() => this.adapters.delete(provider));
    }
    return pending;
  }

  private async newSession(provider: ProviderId): Promise<void> {
    const adapter = await this.adapter(provider);
    await (this.bridgeReady ??= this.bridge.start());
    const id = randomUUID();
    const cwd = await mkdtemp(join(tmpdir(), "ai-side-panel-"));
    const session: Session = { adapter, remoteId: "", cwd, busy: false, cancelled: false, titles: new Map() };
    this.sessions.set(id, session);
    try {
      const request: NewSessionRequest = { cwd, mcpServers: [{
        // Not "browser": Codex ships its own browser plugin, which shadows an MCP server of that name.
        name: "aisp_browser", command: process.execPath, args: [fileURLToPath(new URL("./index.js", import.meta.url)), "--mcp"], env: this.bridge.env(id),
      }] };
      const reply = await adapter.connection.agent.request("session/new", request);
      if (this.closing || adapter.connection.signal.aborted) throw new Error("Adapter disconnected; start a new session.");
      session.remoteId = reply.sessionId;
      this.states.set(provider, "signed_in");
      this.send({ type: "session_started", sessionId: id, provider });
    } catch (error) {
      this.sessions.delete(id); this.cancelPending(id); await rm(cwd, { recursive: true, force: true });
      if ((error as { code?: number }).code === -32000) {
        this.states.set(provider, "signed_out"); this.send({ type: "sign_in_required", provider });
      } else throw error;
    }
  }

  private async prompt(msg: Extract<PanelToHelper, { type: "prompt" }>): Promise<void> {
    const session = this.session(msg.sessionId);
    if (session.busy) throw new Error("A turn is already running; wait or press Stop.");
    session.busy = true; session.cancelled = false;
    try {
      const context = msg.contextTabIds?.length ? `The user attached browser tab ids: ${msg.contextTabIds.join(", ")}. Read them with the get_page_text tool of the aisp_browser MCP server; these ids are tabs in the user's own browser, which no other browser tool can see.\n\n` : "";
      const result = await session.adapter.connection.agent.request("session/prompt", { sessionId: session.remoteId, prompt: [{ type: "text", text: context + msg.text }] });
      this.send({ type: "turn_done", sessionId: msg.sessionId, stopReason: result.stopReason === "cancelled" ? "cancelled" : "end_turn" });
    } catch (error) {
      this.send({ type: "error", sessionId: msg.sessionId, message: `${session.adapter.provider} prompt failed: ${(error as Error).message}. Start a new session if the adapter disconnected.` });
      this.send({ type: "turn_done", sessionId: msg.sessionId, stopReason: "error" });
    } finally { session.busy = false; this.cancelPending(msg.sessionId); }
  }

  private findSession(provider: ProviderId, remoteId: string): [string, Session] | undefined {
    return [...this.sessions].find(([, s]) => s.adapter.provider === provider && s.remoteId === remoteId);
  }

  private update(provider: ProviderId, params: SessionNotification): void {
    const found = this.findSession(provider, params.sessionId);
    if (!found) return;
    const [sessionId, session] = found;
    const u = params.update;
    if ((u.sessionUpdate === "agent_message_chunk" || u.sessionUpdate === "agent_thought_chunk") && u.content.type === "text") {
      this.send({ type: u.sessionUpdate === "agent_message_chunk" ? "text_delta" : "thought_delta", sessionId, text: u.content.text });
    } else if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
      const title = u.title ?? session.titles.get(u.toolCallId) ?? "Browser tool";
      session.titles.set(u.toolCallId, title);
      this.send({ type: "tool_status", sessionId, callId: u.toolCallId, title, status: u.status === "completed" ? "done" : u.status === "failed" ? "failed" : "running" });
    }
  }

  private async permission(provider: ProviderId, params: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    const found = this.findSession(provider, params.sessionId);
    if (!found || found[1].cancelled) return { outcome: { outcome: "cancelled" } };
    const [sessionId] = found;
    const requestId = randomUUID();
    return new Promise(resolve => {
      this.permissions.set(requestId, { sessionId, finish: allow => {
        this.permissions.delete(requestId);
        const option = params.options.find(o => o.kind === "allow_once") ?? params.options.find(o => o.kind === "allow_always");
        resolve({ outcome: allow && option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" } });
      } });
      this.send({ type: "permission_request", sessionId, requestId, title: params.toolCall.title ?? "Allow agent tool?" });
    });
  }

  private cancelPending(id: string): void {
    for (const permission of this.permissions.values()) if (permission.sessionId === id) permission.finish(false);
    this.bridge.cancelSession(id);
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    this.lifetime.abort();
    this.bridge.close();
    for (const permission of this.permissions.values()) permission.finish(false);
    await Promise.all([...this.adapters.values()].map(async adapter => {
      try { const a = await adapter; a.close(); await a.stopped; } catch { /* failed launch already stops its child */ }
    }));
    await Promise.all([...this.sessions.values()].map(s => rm(s.cwd, { recursive: true, force: true }).catch(() => {})));
  }
}
