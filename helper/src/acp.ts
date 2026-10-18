import { execFile, spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { Readable, Writable } from "node:stream";
import { ClientApp, ndJsonStream, type AgentCapabilities, type ClientConnection, type RequestPermissionRequest, type RequestPermissionResponse, type SessionNotification } from "@agentclientprotocol/sdk";
import type { PromptCapabilities, ProviderId } from "../../shared/protocol.js";
import { adapterEnvironment, loadConfig, providerCommand, resolveCommand } from "./providers.js";
import { since, timing } from "./timing.js";

export function adapterInitTimeout(provider: ProviderId): number {
  return provider === "gemini" ? 180_000 : 60_000;
}

export class Adapter {
  private static activeAdapters = new Set<Adapter>();
  private static exitHookRegistered = false;

  readonly connection: ClientConnection;
  readonly stopped: Promise<void>;
  promptCapabilities: PromptCapabilities = { image: false, audio: false, embeddedContext: false };
  authenticating = false;
  capabilities: AgentCapabilities = {};
  idleMs = 60_000;
  private stderrLine = "";
  private seenUrls = new Set<string>();
  private urlTimer?: NodeJS.Timeout;
  private killing = false;
  private treeStopped?: Promise<void>;

  constructor(readonly provider: ProviderId, private child: ChildProcessWithoutNullStreams, hooks: {
    update: (params: SessionNotification) => void;
    permission: (params: RequestPermissionRequest) => Promise<RequestPermissionResponse>;
    url: (url: string) => void;
    dead: () => void;
  }) {
    Adapter.activeAdapters.add(this);
    if (!Adapter.exitHookRegistered) {
      Adapter.exitHookRegistered = true;
      process.on("exit", () => {
        for (const adapter of Adapter.activeAdapters) {
          adapter.kill(true);
        }
      });
    }
    this.stopped = new Promise<void>(resolve => child.once("close", resolve)).then(async () => {
      await this.treeStopped;
      Adapter.activeAdapters.delete(this);
    });
    const app = new ClientApp({ name: "ai-side-panel" });
    app.onNotification("session/update", ({ params }) => hooks.update(params));
    app.onRequest("session/request_permission", ({ params }) => hooks.permission(params));
    this.connection = app.connect(ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>));
    child.on("error", error => this.connection.close(error));
    child.stdin.on("error", error => this.connection.close(error));
    child.stdout.on("error", error => this.connection.close(error));
    child.stderr.on("error", () => {});
    child.on("exit", () => this.connection.close(new Error(`${provider} adapter exited; start a new session.`)));
    void this.connection.closed.then(() => { this.kill(); hooks.dead(); });
    const scanUrls = (includeEnd = false) => {
      const pattern = includeEnd ? /https:\/\/[^\s<>"'\x1b]+/g : /https:\/\/[^\s<>"'\x1b]+(?=[\s<>"'\x1b])/g;
      for (const match of this.stderrLine.matchAll(pattern)) {
        const url = match[0];
        if (!this.seenUrls.has(url)) { this.seenUrls.add(url); hooks.url(url); }
      }
    };
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      for (const line of chunk.match(/\[session\/\w+\][^\r\n]*/g) ?? []) timing(`${provider} ${line}`); // Claude adapter phase timings
      if (!this.authenticating) { this.stderrLine = ""; return; }
      this.stderrLine = (this.stderrLine + chunk).slice(-16_384);
      scanUrls();
      clearTimeout(this.urlTimer);
      // Some adapters print the URL without a newline; wait for stderr to settle.
      this.urlTimer = setTimeout(() => scanUrls(true), 100);
    });
  }

  static async launch(provider: ProviderId, hooks: ConstructorParameters<typeof Adapter>[2], signal: AbortSignal): Promise<Adapter> {
    const started = performance.now();
    const config = await loadConfig();
    const command = providerCommand(provider, config);
    const executable = command && await resolveCommand(command.command);
    signal.throwIfAborted();
    if (!command || !executable) throw new Error(provider === "gemini" ?
      "Gemini adapter not found: set geminiAcpPath in %LOCALAPPDATA%\\ai-side-panel\\config.json." :
      `${provider === "codex" ? "Codex" : "Claude"} adapter not found: install Node 20+ or configure a provider command.`);
    // Windows cannot execute .cmd files directly. Quote every argument and reject shell metacharacters.
    const shell = process.platform === "win32" && /\.(cmd|bat)$/i.test(executable);
    const quote = (value: string) => {
      if (/["\r\n%\^&|<>!]/.test(value)) throw new Error("Unsafe Windows command argument; use an executable command override.");
      return `"${value}"`;
    };
    const child = shell ? spawn([executable, ...command.args].map(quote).join(" "), [], { shell: true, windowsHide: true, env: adapterEnvironment(config.pcAccess ?? false, provider), stdio: "pipe" }) :
      spawn(executable, command.args, { windowsHide: true, env: adapterEnvironment(config.pcAccess ?? false, provider), stdio: "pipe" });
    const adapter = new Adapter(provider, child, hooks);
    adapter.idleMs = (config.idleSeconds ?? 60) * 1000;
    const abort = () => adapter.close(new Error("Helper disconnected"));
    signal.addEventListener("abort", abort, { once: true });
    void adapter.connection.closed.then(() => signal.removeEventListener("abort", abort));
    const initTimeout = adapterInitTimeout(provider);
    const timer = setTimeout(() => adapter.close(new Error("Adapter initialization timed out; check the adapter installation and start a new session.")), initTimeout);
    try {
      const reply = await adapter.connection.agent.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "ai-side-panel", version: "1.0.0" },
      });
      if (reply.protocolVersion !== 1) throw new Error("Adapter does not support ACP protocol version 1");
      adapter.capabilities = reply.agentCapabilities ?? {};
      const capabilities = reply.agentCapabilities?.promptCapabilities;
      adapter.promptCapabilities = {
        image: capabilities?.image ?? false,
        audio: capabilities?.audio ?? false,
        embeddedContext: capabilities?.embeddedContext ?? false,
      };
      timing(`${provider} adapter launch+initialize ${since(started)}`);
      return adapter;
    } catch (error) { adapter.close(error); await adapter.stopped; throw error; } finally { clearTimeout(timer); }
  }

  async authenticate(): Promise<void> {
    if (this.provider === "claude") return;
    if (this.authenticating) throw new Error("Sign-in is already running; finish the vendor sign-in page.");
    this.authenticating = true; this.seenUrls.clear();
    try { await this.connection.agent.request("authenticate", { methodId: this.provider === "gemini" ? "oauth-personal" : "chat-gpt" }); }
    finally { this.authenticating = false; clearTimeout(this.urlTimer); this.stderrLine = ""; this.seenUrls.clear(); }
  }

  private kill(exiting = false): void {
    clearTimeout(this.urlTimer);
    if (this.killing && !exiting) return;
    this.killing = true;
    const pid = this.child.pid;
    const killChild = () => {
      try { this.child.kill(); } catch { /* already dead */ }
    };
    if (process.platform === "win32" && pid) {
      const args = ["/PID", String(pid), "/T", "/F"];
      if (exiting) {
        // Async work cannot complete in the process exit hook.
        try { spawnSync("taskkill.exe", args, { windowsHide: true, stdio: "ignore" }); } catch { /* already dead */ }
      } else {
        this.treeStopped = new Promise(resolve => {
          execFile("taskkill.exe", args, { windowsHide: true, timeout: 5000 }, () => { killChild(); resolve(); });
        });
        return;
      }
    }
    killChild();
  }

  close(error?: unknown): void { this.connection.close(error); this.kill(); }
}
