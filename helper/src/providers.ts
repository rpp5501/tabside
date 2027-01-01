import { access, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { constants, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import type { ProviderId, ProviderSetup, ProviderStatus, SignInState } from "../../shared/protocol.js";
import { GUIDE } from "./guide.js";

export const PROVIDER_IDS: ProviderId[] = ["claude", "codex", "gemini", "nvidia", "openrouter"];
/** What the user knows each provider by (panel.js PROVIDERS), for messages shown in the panel. */
export const PROVIDER_LABELS: Record<ProviderId, string> = { claude: "Claude", codex: "ChatGPT", gemini: "Gemini", nvidia: "NVIDIA", openrouter: "OpenRouter" };
export interface Command { command: string; args: string[] }
export interface Config { pcAccess?: boolean; geminiAcpPath?: string; idleSeconds?: number; pyiCache?: boolean; sweepStaleMei?: boolean; contextChars?: Partial<Record<ProviderId, number>>; providers?: Partial<Record<ProviderId, Command>>;
  assistantPrompt?: "off" | "append" | "replace" } // the panel guide; "off" is the quality bench's A/B baseline

// Characters of page/PDF text inlined per turn: Claude's window is 1M tokens, Codex's about 258k usable.
// Gemini's adapter drops everything after about 180,000 bytes of a message (measured 2026-12-24), so its pages stop well before that.
export const GEMINI_MESSAGE_BYTES = 175_000;
const DEFAULT_CONTEXT_CHARS: Record<ProviderId, number> = { claude: 400_000, codex: 300_000, gemini: 160_000, nvidia: 100_000, openrouter: 100_000 };
export function contextBudget(config: Config, provider: ProviderId): number { return config.contextChars?.[provider] ?? DEFAULT_CONTEXT_CHARS[provider]; }

let setup: ProviderSetup = {};
const SETUP_OWNER: Record<keyof ProviderSetup, ProviderId> = { claudeKey: "claude", codexKey: "codex", geminiKey: "gemini", nvidiaKey: "nvidia", openrouterKey: "openrouter", claudePath: "claude", codexPath: "codex", geminiPath: "gemini" };
/** Takes the Options page's keys and program locations. Returns the providers whose running adapter now has an old value. */
export function setProviderSetup(next: ProviderSetup): ProviderId[] {
  const old = setup, fields = Object.keys(SETUP_OWNER) as (keyof ProviderSetup)[];
  setup = Object.fromEntries(fields.map(field => [field, next[field] || undefined]));
  const changed = [...new Set(fields.filter(field => old[field] !== setup[field]).map(field => SETUP_OWNER[field]))];
  for (const id of changed) bundledOnly.delete(id); // a program chosen now gets its own try
  return changed;
}

/** The user's own API key for an AI that otherwise uses its sign-in. */
export const ownKey = (provider: ProviderId): string | undefined =>
  provider === "claude" ? setup.claudeKey : provider === "codex" ? setup.codexKey : provider === "gemini" ? setup.geminiKey : undefined;

export async function loadConfig(): Promise<Config> {
  const config = await readConfig();
  const geminiAcpPath = setup.geminiPath || config.geminiAcpPath || await installedGemini();
  return geminiAcpPath ? { ...config, geminiAcpPath } : config;
}

const EXE = process.platform === "win32" ? ".exe" : "";
const localAppData = (...path: string[]) => join(process.env.LOCALAPPDATA ?? "", ...path);
// winget's folder for programs.
const winget = (name: string) => localAppData("Microsoft", "WinGet", "Links", name + EXE);

/** The folders on the PATH that a program started now would get. Chrome keeps the one it started with, which misses what was installed since. */
async function newPath(): Promise<string[]> {
  if (process.platform !== "win32") return [];
  // Exported, because `reg query` garbles folders under a user name outside the PC's code page.
  const variables = async (key: string): Promise<[string, string][]> => {
    const folder = await mkdtemp(join(tmpdir(), "aisp-path-"));
    try {
      await run("reg", ["export", key, join(folder, "env.reg")]);
      const text = (await readFile(join(folder, "env.reg"), "utf16le")).replace(/\\\r?\n\s*/g, "");
      return [...text.matchAll(/^"([^"]+)"=(?:"(.*)"|hex\(2\):(.*?))\r?$/gm)].map(([, name, plain, hex]) =>
        [name.toUpperCase(), hex === undefined ? plain.replace(/\\(.)/g, "$1") : Buffer.from(hex.replaceAll(",", ""), "hex").toString("utf16le").replace(/\0+$/, "")]);
    } catch { return []; } finally { await rm(folder, { recursive: true, force: true }).catch(() => {}); }
  };
  const all = (await Promise.all(["HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment", "HKCU\\Environment"].map(variables))).flat();
  const values = Object.fromEntries(all); // such as NVM_SYMLINK, which Path names and Chrome may not have either
  return all.filter(([name]) => name === "PATH").flatMap(([, value]) => value.split(";")).filter(Boolean)
    .map(folder => folder.replace(/%([^%]+)%/g, (whole, name) => process.env[name] ?? values[name.toUpperCase()] ?? whole));
}
async function onPath(file: string, folders: string[]): Promise<string | undefined> {
  for (const path of [file, ...folders.map(folder => join(folder, file))]) { const found = await resolveCommand(path); if (found) return found; }
  return undefined;
}

/** Google's program for Gemini where its installer, winget, the Antigravity IDE or the user's PATH has it. The first one is the older separate program. */
async function installedGemini(): Promise<string | undefined> {
  for (const path of [localAppData("ai-side-panel", "agy-acp", "agy_acp_server.exe"), "agy" + EXE, localAppData("agy", "bin", "agy" + EXE), winget("agy"), join(homedir(), ".gemini", "bin", "agy" + EXE)]) {
    const found = await resolveCommand(path);
    if (found) return found;
  }
  return onPath("agy" + EXE, await newPath());
}

/** The agent file (helper.ts lockDownFiles) that `agy acp` runs a chat with. A chat folder without it gets Gemini's usual agent. */
export const GEMINI_AGENT = "tabside-panel";
// Google's Antigravity CLI by its own names: from the installer, Scoop, the archive and the ACP registry. Anything else is an ACP program of its own.
const geminiArgs = (path: string) => /(?:^|[\\/])(?:agy|antigravity(?:-cli)?|cli_windows_\w+)(?:\.exe)?$/i.test(path) ? ["acp", `--agent=${GEMINI_AGENT}`] : [];

async function readConfig(): Promise<Config> {
  const path = join(process.env.LOCALAPPDATA ?? "", "ai-side-panel", "config.json");
  try {
    const config = JSON.parse(await readFile(path, "utf8"));
    if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("expected an object");
    if (config.geminiAcpPath !== undefined && typeof config.geminiAcpPath !== "string") throw new Error("geminiAcpPath must be a path");
    if (config.pcAccess !== undefined && typeof config.pcAccess !== "boolean") throw new Error("pcAccess must be a boolean");
    if (config.assistantPrompt !== undefined && !["off", "append", "replace"].includes(config.assistantPrompt)) throw new Error('assistantPrompt must be "off", "append" or "replace"');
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

// Comparison providers on OpenAI-compatible APIs (helper/src/openai-acp.ts), offered only when the user has set the key.
const API_PROVIDERS: Partial<Record<ProviderId, { url: string; model: string; key: string; setting: "nvidiaKey" | "openrouterKey"; options: string; extra?: object }>> = {
  nvidia: { url: "https://integrate.api.nvidia.com/v1/chat/completions", model: "stepfun-ai/step-5-preview", key: "NVIDIA_API_KEY", setting: "nvidiaKey", options: "images" },
  // DeepSeek V4.1 Flash through OpenRouter, pinned to the Relace endpoint (no fallbacks); reasoning on and handed back each turn.
  openrouter: { url: "https://openrouter.ai/api/v1/chat/completions", model: "deepseek/deepseek-v4.1-flash-1017", key: "OPENROUTER_API_KEY", setting: "openrouterKey", options: "reasoning",
    extra: { provider: { only: ["relace"], allow_fallbacks: false } } },
};
// The key from Options, else from the environment, or (Windows) from the user's registry environment, so `setx` works without restarting Chrome.
export function apiKey(name: string): string | undefined {
  const setting = Object.values(API_PROVIDERS).find(api => api.key === name)?.setting;
  if (setting && setup[setting]) return setup[setting];
  if (process.env[name]) return process.env[name];
  if (process.platform !== "win32") return undefined;
  try { return registryKey(userEnvironment ?? execFileSync("reg", REG_ENVIRONMENT, { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }), name); }
  catch { return undefined; }
}
const REG_ENVIRONMENT = ["query", "HKCU\\Environment"];
const registryKey = (text: string, name: string) => new RegExp(`^\\s*${name}\\s+REG_\\w+\\s+(\\S+)`, "m").exec(text)?.[1];
let userEnvironment: string | undefined;
/** Reads it once for all keys and without blocking: the provider list is asked for while the first AI is starting. */
async function readUserEnvironment(): Promise<void> {
  if (process.platform !== "win32" || Object.values(API_PROVIDERS).every(api => setup[api.setting] || process.env[api.key])) return;
  userEnvironment = await run("reg", REG_ENVIRONMENT).catch(() => "");
}

export function providerCommand(id: ProviderId, config: Config): Command | undefined {
  if (config.providers?.[id]) return config.providers[id];
  if (id === "gemini") return config.geminiAcpPath ? { command: config.geminiAcpPath, args: geminiArgs(config.geminiAcpPath) } : undefined;
  const api = API_PROVIDERS[id];
  if (api) return apiKey(api.key) ? { command: process.execPath, args: [fileURLToPath(new URL("./openai-acp.js", import.meta.url)), api.url, api.model, api.key, api.options] } : undefined;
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
  const [config] = await Promise.all([loadConfig(), readUserEnvironment()]);
  return Promise.all(PROVIDER_IDS.map(async id => {
    const cmd = providerCommand(id, config);
    const path = id === "gemini" ? config.geminiAcpPath : (id === "claude" || id === "codex") && await chosenCli(id) ? chosenPath(id) : undefined;
    return { id, installed: !!cmd && !!await resolveCommand(cmd.command), signIn: states.get(id) ?? "unknown", ...(path ? { path } : {}) };
  }));
}

// The MCP servers in the user's ~/.codex/config.toml: [mcp_servers.name], [mcp_servers."a name"] and their sub-tables, and the
// same servers written as keys: mcp_servers.name = {...} at the top, name = {...} under [mcp_servers], or one inline table for
// all of them: mcp_servers = { name = {...} }.
export function codexServerNames(path = join(homedir(), ".codex", "config.toml")): string[] {
  let toml: string;
  try { toml = readFileSync(path, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const name = `(?:"([^"]+)"|'([^']+)'|([\\w-]+))`;
  const header = new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*${name}`), topKey = new RegExp(`^\\s*mcp_servers\\s*\\.\\s*${name}\\s*[.=]`), ownKey = new RegExp(`^\\s*${name}\\s*[.=]`);
  const names = new Set<string>();
  let table: string | undefined = "", at = 0;
  for (const line of toml.split("\n")) {
    const inline = table === "" ? /^\s*(?:mcp_servers|"mcp_servers"|'mcp_servers')\s*=\s*\{/.exec(line) : null;
    if (inline) for (const key of inlineTableKeys(toml, at + inline[0].length)) names.add(key);
    at += line.length + 1;
    const inTable = /^\s*\[\s*([^\[\]]+?)\s*\]/.exec(line)?.[1];
    const m = header.exec(line) ?? (inTable !== undefined ? null : table === "" ? topKey.exec(line) : table === "mcp_servers" ? ownKey.exec(line) : null);
    if (m) names.add(m[1] ?? m[2] ?? m[3]);
    if (inTable !== undefined || /^\s*\[/.test(line)) table = inTable ?? undefined;
  }
  return [...names];
}

// The keys of the TOML inline table whose "{" ends at `from`. Strings, comments and nested values are skipped.
function inlineTableKeys(toml: string, from: number): string[] {
  const keys: string[] = [];
  const token = /"((?:[^"\\\n]|\\.)*)"|'([^'\n]*)'|#[^\n]*|([\w-]+)|[{}\[\],]/g;
  token.lastIndex = from;
  let depth = 1, key = true; // key: at the start of an entry of this table
  for (let m; depth > 0 && (m = token.exec(toml));) {
    if (m[0].startsWith("#")) continue;
    const word = m[1] ?? m[2] ?? m[3];
    if (word !== undefined) { if (key) keys.push(word); key = false; }
    else if (m[0] === ",") key = depth === 1;
    else depth += m[0] === "{" || m[0] === "[" ? 1 : -1;
  }
  return keys;
}

const versionParts = (text: string) => /(\d+)\.(\d+)\.(\d+)/.exec(text)?.slice(1).map(Number);
// Newer, but the same major version: the adapter was not written for the next one.
export function newerCli(installed: string, bundled: string): boolean {
  const a = versionParts(installed), b = versionParts(bundled);
  if (!a || !b || a[0] !== b[0]) return false;
  return a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2];
}

export function newestCli(found: { path: string; version: string }[], bundled: string): string | undefined {
  let best: { path?: string; version: string } = { version: bundled };
  for (const cli of found) if (newerCli(cli.version, best.version)) best = cli;
  return best.path;
}

const run = async (file: string, args: string[]) => (await promisify(execFile)(file, args, { windowsHide: true, timeout: 5000 })).stdout;

// The Codex inside the ChatGPT desktop app, which the Microsoft Store keeps up to date. Windows records where the current version is.
async function storeCodex(): Promise<string | undefined> {
  const packages = "HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages";
  try {
    const key = /^HKEY_.*\\OpenAI\.Codex_\S+/m.exec(await run("reg", ["query", packages]))?.[0];
    const root = key && /PackageRootFolder\s+REG_SZ\s+(.+?)\s*$/m.exec(await run("reg", ["query", key, "/v", "PackageRootFolder"]))?.[1];
    return root ? join(root, "app", "resources", "codex.exe") : undefined;
  } catch { return undefined; } // reg exits 1 when the app is not installed
}

const below = async (folder: string, name: RegExp, ...path: string[]) => (await readdir(folder).catch(() => [])).filter(entry => name.test(entry)).map(entry => join(folder, entry, ...path));

const NPM = { claude: "@anthropic-ai/claude-code", codex: "@openai/codex" };
/** The program in a node_modules folder. It is in a package of its own for each processor; the main package only finds it, or copies it if npm may run its install script. */
async function packagedCli(provider: "claude" | "codex", modules: string): Promise<string | undefined> {
  const name = NPM[provider];
  for (const [cpu, target] of [["x64", "x86_64"], ["arm64", "aarch64"]]) {
    try {
      const own = createRequire(join(await realpath(join(modules, name)), "package.json")).resolve(`${name}-win32-${cpu}/package.json`);
      return join(dirname(own), provider === "claude" ? "claude.exe" : `vendor/${target}-pc-windows-msvc/bin/codex.exe`);
    } catch { /* not here, or for the other processor */ }
  }
  return undefined;
}
/** The program that a .cmd file of npm, pnpm or Yarn starts. The file names the node_modules folder. */
async function behindShim(provider: "claude" | "codex", shim: string): Promise<string | undefined> {
  const modules = /"(?:%~?dp0%?\\|(?=[a-z]:))([^"]*?node_modules)\\(?:@|\.bin\\)/i.exec(await readFile(shim, "utf8").catch(() => ""))?.[1];
  return modules && packagedCli(provider, resolve(dirname(shim), modules));
}

// Every copy of the provider's program on this computer.
export async function installedClis(provider: "claude" | "codex"): Promise<string[]> {
  const home = homedir(), exe = provider + EXE;
  const paths: (string | undefined)[] = [exe];
  if (provider === "claude") paths.push(join(home, ".local", "bin", exe)); // Claude Code's own installer
  else paths.push(
    join(home, ".codex/packages/app-server-daemon/current/bin", exe), // Codex's background service updates this copy itself
    localAppData("Programs", "OpenAI", "Codex", "bin", exe)); // Codex's own installer
  if (process.platform === "win32") {
    const folders = await newPath();
    // nvm 2 starts a program through its own launcher, which refuses until the user trusts it in nvm. Do not go around that.
    paths.push(winget(provider), await onPath(exe, folders), localAppData("Author Software", "nvm", ".shim", exe));
    const shim = await onPath(provider + ".cmd", folders);
    if (shim) paths.push(await behindShim(provider, shim));
    paths.push(...await Promise.all([
      join(process.env.APPDATA ?? "", "npm", "node_modules"),
      localAppData("Volta", "tools", "image", "packages", NPM[provider], "node_modules"),
      join(process.env.APPDATA ?? "", "fnm", "aliases", "default", "node_modules"), // fnm changes PATH only inside a terminal
      join(home, ".bun", "install", "global", "node_modules"),
    ].map(modules => packagedCli(provider, modules))));
    for (const editor of [".vscode", ".vscode-insiders", ".cursor", ".windsurf"]) {
      const extensions = join(home, editor, "extensions");
      if (provider === "claude") paths.push(...await below(extensions, /^anthropic\.claude-code-/, "resources", "native-binary", exe));
      else for (const bin of await below(extensions, /^openai\.chatgpt-/, "bin")) paths.push(...await below(bin, /^windows-/, exe));
    }
    // The ChatGPT app. It runs a copy outside its own folder, because some PCs do not let other programs start the one inside.
    if (provider === "codex") paths.push(await storeCodex(), localAppData("OpenAI", "Codex", "bin", exe), ...await below(localAppData("OpenAI", "Codex", "bin"), /^\w+$/, exe));
  }
  const found = await Promise.all(paths.map(path => path && resolveCommand(path)));
  return [...new Set(found.filter((path): path is string => !!path))];
}

const chosenPath = (provider: "claude" | "codex") => provider === "claude" ? setup.claudePath : setup.codexPath;
/** The program the user chose in Settings, if it is there and says its version. */
async function chosenCli(provider: "claude" | "codex"): Promise<string | undefined> {
  const setting = chosenPath(provider), file = setting && await resolveCommand(setting);
  const path = file && /\.cmd$/i.test(file) ? await behindShim(provider, file) : file;
  return path && versionParts(await run(path, ["--version"]).catch(() => "")) ? path : undefined;
}

/** Providers whose installed copy, or for Gemini its faster start, failed: they start the plain way until the helper restarts. */
export const bundledOnly = new Set<ProviderId>();

// The model list comes from the Claude Code or Codex program the adapter runs. The user's own copies update more often than
// this package, so the adapter runs the newest one and new models appear without a panel update.
export async function installedCliEnv(provider: ProviderId, find = installedClis, recheckMs = 15_000): Promise<NodeJS.ProcessEnv | undefined> {
  if (provider !== "claude" && provider !== "codex") return undefined;
  const setting = provider === "claude" ? "CLAUDE_CODE_EXECUTABLE" : "CODEX_PATH", chosen = await chosenCli(provider);
  if (chosen) return { [setting]: chosen };
  try {
    const require = createRequire(import.meta.url);
    const manifest = (name: string) => JSON.parse(readFileSync(join(dirname(require.resolve("@agentclientprotocol/claude-agent-acp/package.json")), "..", "..", name, "package.json"), "utf8"));
    const bundled: string = provider === "claude" ? manifest("@anthropic-ai/claude-agent-sdk").claudeCodeVersion : manifest("@openai/codex").version;
    const choose = async () => {
      const found = await Promise.all((await find(provider)).map(async path => ({ path, version: await run(path, ["--version"]).catch(() => "") })));
      const path = newestCli(found, bundled) ?? "";
      await saveCli(provider, { path, stamp: await fileStamp(path), bundled });
      return path;
    };
    // Asking every copy for its version holds up each start, so the last choice runs at once while its file is unchanged.
    // It is checked again once the chat is up: a newer copy elsewhere is used from the next start on.
    const last = (await savedClis())[provider];
    let path: string;
    if (last && last.bundled === bundled && last.stamp === await fileStamp(last.path)) {
      path = last.path;
      setTimeout(() => { void choose().catch(() => {}); }, recheckMs).unref();
    } else path = await choose();
    return path ? { [setting]: path } : undefined;
  } catch { return undefined; } // no usable copy: the bundled one runs
}

/** The id of the Gemini model the user chose last, with its thinking level. Its program can open chats on it, instead of on its default and then again. */
export const saveGeminiModel = async (id: string) => saveCli("gemini", { bundled: "", stamp: "", ...(await savedClis()).gemini, path: id });
/** Gemini opened a chat only the plain way: later helpers do not try the faster start for a day, because a failed try costs seconds. */
export const saveGeminiPlain = async () => saveCli("gemini", { bundled: "", path: "", ...(await savedClis()).gemini, stamp: new Date().toISOString() });
export const geminiStartsPlain = async () => Date.now() - Date.parse((await savedClis()).gemini?.stamp ?? "") < 86_400_000;
// Only with a Google sign-in: with an API key, Gemini takes an id it no longer offers for a model of the user's own.
export async function geminiModelEnv(): Promise<NodeJS.ProcessEnv> {
  const id = ownKey("gemini") ? undefined : (await savedClis()).gemini?.path;
  return id ? { AGY_ACP_DEFAULT_MODEL: id } : {};
}

interface CliChoice { path: string; stamp: string; bundled: string } // path "": the bundled copy
const cliChoicePath = () => join(process.env.LOCALAPPDATA ?? tmpdir(), "ai-side-panel", "cli-choice.json");
const savedClis = async (): Promise<Record<string, CliChoice | undefined>> => { try { return JSON.parse(await readFile(cliChoicePath(), "utf8")) ?? {}; } catch { return {}; } };
async function saveCli(provider: ProviderId, choice: CliChoice): Promise<void> {
  try {
    await mkdir(dirname(cliChoicePath()), { recursive: true });
    await writeFile(cliChoicePath(), JSON.stringify({ ...await savedClis(), [provider]: choice }));
  } catch { /* only costs the next start its shortcut */ }
}
const fileStamp = async (path: string) => { if (!path) return ""; try { const s = await stat(path); return `${s.size}|${s.mtimeMs}`; } catch { return "gone"; } };

// Only runtime and OS paths are inherited; provider credentials belong to the adapters.
export function adapterEnvironment(pcAccess = true, provider?: ProviderId, guide = true): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "PATHEXT", "SystemRoot", "WINDIR", "COMSPEC", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "LOCALAPPDATA", "APPDATA", "TEMP", "TMP", "TMPDIR", "LANG",
    "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "NODE_EXTRA_CA_CERTS"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  const key = provider && ownKey(provider); // from Settings only: a key in the environment must not replace a sign-in unasked
  if (provider === "claude") {
    env.ENABLE_TOOL_SEARCH = "false";
    if (key) env.ANTHROPIC_API_KEY = key;
  }
  if (provider === "gemini" && key) env.GEMINI_API_KEY = key;
  const api = provider && API_PROVIDERS[provider];
  if (api) env[api.key] = apiKey(api.key); // only that provider's own key
  if (api?.extra) env.AISP_API_EXTRA = JSON.stringify(api.extra); // extra request fields (e.g. OpenRouter provider routing)
  if (api && process.env.AISP_PRUNE_AUTO_IMAGES_EVERY) env.AISP_PRUNE_AUTO_IMAGES_EVERY = process.env.AISP_PRUNE_AUTO_IMAGES_EVERY; // experiment, off unless set
  if (provider === "codex") {
    // Codex has no ACP systemPrompt; developer instructions are its equivalent channel.
    // A provider entry rather than Codex's own API key sign-in, which would replace the user's ChatGPT sign-in on this computer.
    if (key) env.OPENAI_API_KEY = key;
    const panel = {
      ...(guide ? { developer_instructions: GUIDE } : {}),
      ...(key ? { model_provider: "openai_api_key", model_providers: { openai_api_key: { name: "OpenAI API key", base_url: "https://api.openai.com/v1", env_key: "OPENAI_API_KEY", wire_api: "responses" } } } : {}),
    };
    env.CODEX_CONFIG = JSON.stringify(pcAccess ? panel : {
      ...panel,
      approval_policy: "never",
      sandbox_mode: "read-only",
      // Codex merges this with the user's config.toml, so each of their servers has to be turned off by name.
      mcp_servers: Object.fromEntries(codexServerNames().map(name => [name, { enabled: false }])),
      features: { apps: false, plugins: false, shell_tool: false, unified_exec: false },
      // Without this every panel chat lists the user's coding skills (~30k characters), and Codex announces using them.
      skills: { include_instructions: false, bundled: { enabled: false } },
    });
    if (!pcAccess) env.INITIAL_AGENT_MODE = "read-only";
  }
  return env;
}
