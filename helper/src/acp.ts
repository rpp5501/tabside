import { execFile, spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { Readable, Writable } from "node:stream";
import { rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ClientApp, ndJsonStream, type AgentCapabilities, type ClientConnection, type RequestPermissionRequest, type RequestPermissionResponse, type SessionNotification } from "@agentclientprotocol/sdk";
import type { PromptCapabilities, ProviderId } from "../../shared/protocol.js";
import { adapterEnvironment, bundledOnly, GEMINI_AGENT, geminiModelEnv, geminiStartsPlain, installedCliEnv, loadConfig, ownKey, PROVIDER_LABELS, providerCommand, resolveCommand } from "./providers.js";
import { since, timing } from "./timing.js";
import { cacheKey, cachedHome, harvest, harvestSync, invalidateCache, isPyInstallerOnefile, makeStaging, pyiCacheRoot, pyiEnv, sweepStages } from "./pyi.js";

export function adapterInitTimeout(provider: ProviderId): number {
  return provider === "gemini" ? 180_000 : 60_000;
}

// Adapters whose cold start is tens of seconds stay alive longer when idle; config.idleSeconds still overrides.
export const SLOW_START_IDLE_SECONDS: Partial<Record<ProviderId, number>> = { gemini: 600 };
export const DEFAULT_IDLE_SECONDS = 60;
export const idleSecondsFor = (provider: ProviderId, configured?: number) => configured ?? SLOW_START_IDLE_SECONDS[provider] ?? DEFAULT_IDLE_SECONDS;

/** Settings of Gemini's own program that open its chats sooner: the user's model from the start, and gemini-engine.ts in place of its engine. */
async function geminiFastStart(executable: string): Promise<NodeJS.ProcessEnv> {
  const engine = ["localharness_external.exe", "localharness.exe"].map(name => join(dirname(executable), name)).find(existsSync); // where Gemini looks for it
  return { ...await geminiModelEnv(), ...(engine ? {
    ANTIGRAVITY_HARNESS_PATH: fileURLToPath(new URL("../../../helper/gemini-engine.cmd", import.meta.url)), AISP_GEMINI_ENGINE: engine, AISP_NODE: process.execPath,
  } : {}) };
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
  /** config.json set idleSeconds, so the panel's "keep ready" choice does not stretch it. */
  idleFixed = false;
  takesAgentFile = false; // the program takes its tools from the agent file helper.ts writes (lockDownFiles)
  private stderrLine = "";
  private seenUrls = new Set<string>();
  private urlTimer?: NodeJS.Timeout;
  private killing = false;
  private treeStopped?: Promise<void>;
  /** Runs the user's own newer Claude Code or Codex instead of the bundled one, or Gemini with geminiFastStart. */
  installedCli = false;
  /** Called synchronously from the process exit hook, after the process tree is killed. */
  onExit?: () => void;

  constructor(readonly provider: ProviderId, private child: ChildProcessWithoutNullStreams, hooks: {
    update: (params: SessionNotification) => void;
    permission: (params: RequestPermissionRequest) => Promise<RequestPermissionResponse>;
    url: (url: string) => void;
    dead: () => void;
  }, readonly pcAccess: boolean) {
    Adapter.activeAdapters.add(this);
    if (!Adapter.exitHookRegistered) {
      Adapter.exitHookRegistered = true;
      process.on("exit", () => {
        for (const adapter of Adapter.activeAdapters) {
          adapter.kill(true);
          adapter.onExit?.();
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

  static async launch(provider: ProviderId, hooks: ConstructorParameters<typeof Adapter>[2], signal: AbortSignal, runtimePcAccess?: boolean): Promise<Adapter> {
    const started = performance.now();
    const config = await loadConfig();
    const pcAccess = runtimePcAccess ?? config.pcAccess ?? false; // the Options switch wins over config.json
    const command = providerCommand(provider, config);
    const executable = command && await resolveCommand(command.command);
    signal.throwIfAborted();
    if (!command || !executable) throw new Error(provider === "gemini" ?
      "Gemini was not found on this computer. Install Google's Antigravity CLI (antigravity.google/download), or set its location in Settings." :
      !command ? `${PROVIDER_LABELS[provider]} needs an API key. Add one in Settings.` :
      `${provider === "codex" ? "Codex" : provider === "claude" ? "Claude" : provider} adapter not found: install Node 22+ or configure a provider command.`);
    // Windows cannot execute .cmd files directly. Quote every argument and reject shell metacharacters.
    const shell = process.platform === "win32" && /\.(cmd|bat)$/i.test(executable);
    const quote = (value: string) => {
      if (/["\r\n%\^&|<>!]/.test(value)) throw new Error("Unsafe Windows command argument; use an executable command override.");
      return `"${value}"`;
    };
    const spawnAdapter = (env: NodeJS.ProcessEnv) => shell ? spawn([executable, ...command.args].map(quote).join(" "), [], { shell: true, windowsHide: true, env, stdio: "pipe" }) :
      spawn(executable, command.args, { windowsHide: true, env, stdio: "pipe" });
    const baseEnv = adapterEnvironment(pcAccess, provider, config.assistantPrompt !== "off");
    const idleMs = idleSecondsFor(provider, config.idleSeconds) * 1000;
    const start = (child: ChildProcessWithoutNullStreams, initTimeout: number, attach?: (adapter: Adapter) => void) => Adapter.handshake(provider, pcAccess, child, hooks, signal, idleMs, initTimeout, started, adapter => {
      adapter.takesAgentFile = command.args.includes(`--agent=${GEMINI_AGENT}`);
      adapter.idleFixed = config.idleSeconds !== undefined;
      attach?.(adapter);
    });

    // PyInstaller one-file adapter: reuse an unpacked copy, or unpack into a private TEMP we can harvest or delete.
    let key: string | undefined;
    const root = pyiCacheRoot();
    try { if (provider === "gemini" && process.platform === "win32" && !shell && config.pyiCache !== false && isPyInstallerOnefile(executable)) key = cacheKey(executable); } catch { /* normal launch */ }
    const cli = config.providers?.[provider] || bundledOnly.has(provider) ? undefined : await installedCliEnv(provider);
    signal.throwIfAborted();
    if (cli) {
      try {
        const adapter = await start(spawnAdapter({ ...baseEnv, ...cli }), adapterInitTimeout(provider));
        adapter.installedCli = true;
        timing(`${provider} runs the installed CLI ${Object.values(cli)[0]}`);
        return adapter;
      } catch (error) { signal.throwIfAborted(); bundledOnly.add(provider); timing(`${provider} installed CLI failed (${(error as Error).message}); using the bundled one`); }
    }
    if (!key) return start(spawnAdapter(baseEnv), adapterInitTimeout(provider));
    const home = cachedHome(key, root);
    if (home) {
      try {
        const fast = bundledOnly.has(provider) || await geminiStartsPlain() ? undefined : await geminiFastStart(executable);
        const adapter = await start(spawnAdapter({ ...baseEnv, ...fast, ...pyiEnv(executable, home) }), 30_000);
        adapter.installedCli = !!fast;
        return adapter;
      }
      catch (error) { signal.throwIfAborted(); timing(`gemini cached launch failed (${(error as Error).message}); falling back`); await invalidateCache(key, root); }
    }
    let stage: string | undefined;
    try { await sweepStages(root); stage = await makeStaging(root); } catch { /* unpack into the real TEMP as before */ }
    const child = spawnAdapter(stage ? { ...baseEnv, TEMP: stage, TMP: stage } : baseEnv);
    let initialized = false;
    const adapter = await start(child, adapterInitTimeout(provider), stage ? (adapter => {
      adapter.onExit = () => { if (initialized) harvestSync(stage, key, root); };
      void adapter.stopped.then(() => initialized ? harvest(stage, key, root) : rm(stage, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => {}));
    }) : undefined);
    initialized = true; // cancellation during bootloader extraction must never publish a partial cache
    return adapter;
  }

  private static async handshake(provider: ProviderId, pcAccess: boolean, child: ChildProcessWithoutNullStreams, hooks: ConstructorParameters<typeof Adapter>[2],
    signal: AbortSignal, idleMs: number, initTimeout: number, started: number, attach?: (adapter: Adapter) => void): Promise<Adapter> {
    const adapter = new Adapter(provider, child, hooks, pcAccess);
    attach?.(adapter);
    adapter.idleMs = idleMs;
    const abort = () => adapter.close(new Error("Helper disconnected"));
    signal.addEventListener("abort", abort, { once: true });
    void adapter.connection.closed.then(() => signal.removeEventListener("abort", abort));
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
      // Gemini keeps using the last sign-in unless it is told to use the key.
      if (provider === "gemini" && ownKey(provider)) {
        try { await adapter.connection.agent.request("authenticate", { methodId: "gemini-api-key" }); }
        catch (error) { throw new Error(`Gemini did not accept your API key (${(error as Error).message}). Check it in Settings.`); }
      }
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
