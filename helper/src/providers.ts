import { access, readFile, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import type { ProviderId, ProviderStatus, SignInState } from "../../shared/protocol.js";

export const PROVIDER_IDS: ProviderId[] = ["claude", "codex", "gemini"];
export interface Command { command: string; args: string[] }
interface Config { geminiAcpPath?: string; providers?: Partial<Record<ProviderId, Command>> }

export async function loadConfig(): Promise<Config> {
  const path = join(process.env.LOCALAPPDATA ?? "", "ai-side-panel", "config.json");
  try {
    const config = JSON.parse(await readFile(path, "utf8"));
    if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("expected an object");
    if (config.geminiAcpPath !== undefined && typeof config.geminiAcpPath !== "string") throw new Error("geminiAcpPath must be a path");
    for (const id of PROVIDER_IDS) {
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

export function providerCommand(id: ProviderId, config: Config): Command | undefined {
  if (config.providers?.[id]) return config.providers[id];
  if (id === "gemini") return config.geminiAcpPath ? { command: config.geminiAcpPath, args: [] } : undefined;
  const pkg = id === "claude" ? "@agentclientprotocol/claude-agent-acp@0.93.0" : "@agentclientprotocol/codex-acp@2.2.2";
  return { command: process.platform === "win32" ? "npx.cmd" : "npx", args: ["-y", pkg] };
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
export function adapterEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "PATHEXT", "SystemRoot", "WINDIR", "COMSPEC", "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "TEMP", "TMP", "TMPDIR", "LANG"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}
