import { access, readFile, stat } from "node:fs/promises";
import { constants, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { ProviderId, ProviderStatus, SignInState } from "../../shared/protocol.js";

export const PROVIDER_IDS: ProviderId[] = ["claude", "codex", "gemini", "nvidia"];
export interface Command { command: string; args: string[] }
export interface Config { pcAccess?: boolean; geminiAcpPath?: string; idleSeconds?: number; pyiCache?: boolean; sweepStaleMei?: boolean; contextChars?: Partial<Record<ProviderId, number>>; providers?: Partial<Record<ProviderId, Command>> }

// Characters of page/PDF text inlined per turn: Claude's window is 1M tokens, Codex's about 258k usable.
const DEFAULT_CONTEXT_CHARS: Record<ProviderId, number> = { claude: 400_000, codex: 300_000, gemini: 400_000, nvidia: 100_000 };
export function contextBudget(config: Config, provider: ProviderId): number { return config.contextChars?.[provider] ?? DEFAULT_CONTEXT_CHARS[provider]; }

export async function loadConfig(): Promise<Config> {
  const path = join(process.env.LOCALAPPDATA ?? "", "ai-side-panel", "config.json");
  try {
    const config = JSON.parse(await readFile(path, "utf8"));
    if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("expected an object");
    if (config.geminiAcpPath !== undefined && typeof config.geminiAcpPath !== "string") throw new Error("geminiAcpPath must be a path");
    if (config.pcAccess !== undefined && typeof config.pcAccess !== "boolean") throw new Error("pcAccess must be a boolean");
    for (const flag of ["pyiCache", "sweepStaleMei"]) if (config[flag] !== undefined && typeof config[flag] !== "boolean") throw new Error(`${flag} must be a boolean`);
    if (config.idleSeconds !== undefined && (typeof config.idleSeconds !== "number" || !Number.isFinite(config.idleSeconds) || config.idleSeconds < 0 || config.idleSeconds * 1000 > 2_147_483_647)) {
      throw new Error("idleSeconds must be a nonnegative number no greater than 2147483.647");
    }
    if (config.contextChars !== undefined && (!config.contextChars || typeof config.contextChars !== "object" || Array.isArray(config.contextChars))) throw new Error("contextChars must be an object");
    for (const id of PROVIDER_IDS) {
      const n = config.contextChars?.[id];
      if (n !== undefined && (typeof n !== "number" || !Number.isInteger(n) || n < 0)) throw new Error(`contextChars.${id} must be a nonnegative integer`);
      const c = config.providers?.[id];
      if (c !== undefined && (!c || typeof c.command !== "string" || !c.command || !Array.isArray(c.args) || !c.args.every((a: unknown) => typeof a === "string"))) {
        throw new Error(`providers.${id} must contain command and args`);
      }
    }
    return config;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`Cannot read ${path}: ${(error as Error).message}`);
  }
}

const NIM_URL = "https://integrate.api.nvidia.com/v1/chat/completions", NIM_MODEL = "stepfun-ai/step-5-preview";
// The key from the environment, or (Windows) from the user's registry environment, so `setx` works without restarting Chrome.
export function nvidiaKey(): string | undefined {
  if (process.env.NVIDIA_API_KEY) return process.env.NVIDIA_API_KEY;
  if (process.platform !== "win32") return undefined;
  try { return /NVIDIA_API_KEY\s+REG_\w+\s+(\S+)/.exec(execFileSync("reg", ["query", "HKCU\\Environment", "/v", "NVIDIA_API_KEY"], { encoding: "utf8", windowsHide: true }))?.[1]; }
  catch { return undefined; }
}

export function providerCommand(id: ProviderId, config: Config): Command | undefined {
  if (config.providers?.[id]) return config.providers[id];
  if (id === "gemini") return config.geminiAcpPath ? { command: config.geminiAcpPath, args: [] } : undefined;
  // Comparison provider: NVIDIA NIM's OpenAI-compatible API, offered only when the user has set NVIDIA_API_KEY.
  if (id === "nvidia") return nvidiaKey() ? { command: process.execPath, args: [fileURLToPath(new URL("./openai-acp.js", import.meta.url)), NIM_URL, NIM_MODEL, "NVIDIA_API_KEY"] } : undefined;
  const name = id === "claude" ? "claude-agent-acp" : "codex-acp";
  const manifest = createRequire(import.meta.url).resolve(`@agentclientprotocol/${name}/package.json`);
  const pkg = JSON.parse(readFileSync(manifest, "utf8"));
  const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.[name];
  if (typeof bin !== "string") throw new Error(`Missing bin script for ${name}; reinstall helper dependencies.`);
  return { command: process.execPath, args: [resolve(dirname(manifest), bin)] };
}

export async function resolveCommand(command: string): Promise<string | undefined> {
  const paths = isAbsolute(command) || command.includes("/") || command.includes("\\") ? [command] :
    (process.env.PATH ?? "").split(delimiter).map(p => join(p.replace(/^"|"$/g, ""), command));
  const extensions = process.platform === "win32" ? ["", ...(process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";")] : [""];
  for (const path of paths) for (const ext of extensions) {
    try {
      await access(path + ext, process.platform === "win32" ? constants.F_OK : constants.X_OK);
      if ((await stat(path + ext)).isFile()) return path + ext;
    } catch { /* try next PATH entry */ }
  }
  return undefined;
}

export async function providerStatuses(states: Map<ProviderId, SignInState>): Promise<ProviderStatus[]> {
  const config = await loadConfig();
  return Promise.all(PROVIDER_IDS.map(async id => {
    const cmd = providerCommand(id, config);
    return { id, installed: !!cmd && !!await resolveCommand(cmd.command), signIn: states.get(id) ?? "unknown" };
  }));
}

// Only runtime and OS paths are inherited; provider credentials belong to the adapters.
export function adapterEnvironment(pcAccess = true, provider?: ProviderId): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "PATHEXT", "SystemRoot", "WINDIR", "COMSPEC", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "LOCALAPPDATA", "APPDATA", "TEMP", "TMP", "TMPDIR", "LANG"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  if (provider === "claude") env.ENABLE_TOOL_SEARCH = "false";
  if (provider === "nvidia") env.NVIDIA_API_KEY = nvidiaKey();
  if (!pcAccess && provider === "codex") {
    env.INITIAL_AGENT_MODE = "read-only";
    env.CODEX_CONFIG = JSON.stringify({
      approval_policy: "never",
      sandbox_mode: "read-only",
      mcp_servers: {},
      features: { plugins: false, shell_tool: false, unified_exec: false },
    });
  }
  return env;
}
