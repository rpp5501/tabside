import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { chmod, mkdtemp, mkdir, readFile, realpath, writeFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { adapterEnvironment, codexServerNames, geminiModelEnv, geminiStartsPlain, installedClis, installedCliEnv, loadConfig, newerCli, newestCli, providerCommand, providerStatuses, saveGeminiModel, saveGeminiPlain, setProviderSetup } from "../src/providers.js";
import { GUIDE } from "../src/guide.js";
import { DOC_TOOLS, browserToolsForMode } from "../../shared/protocol.js";
import { adapterInitTimeout } from "../src/acp.js";
import { isAispBrowserToolCall, isReadOnlyAispBrowserToolCall, READ_ONLY_AISP_TOOLS } from "../src/helper.js";

test("bundled adapters launch Node with the package bin script, without npx", () => {
  const require = createRequire(import.meta.url);
  for (const [id, name] of [["claude", "claude-agent-acp"], ["codex", "codex-acp"]] as const) {
    const manifest = require.resolve(`@agentclientprotocol/${name}/package.json`);
    const pkg = JSON.parse(readFileSync(manifest, "utf8"));
    const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin[name];
    const command = providerCommand(id, {});
    assert.deepEqual(command, { command: process.execPath, args: [resolve(dirname(manifest), bin)] });
    assert.ok(existsSync(command!.args[0]));
    const override = { command: "custom.exe", args: ["--test"] };
    assert.deepEqual(providerCommand(id, { providers: { [id]: override } }), override);
  }
});

test("pcAccess defaults to false and accepts an explicit boolean", async () => {
  const dir = await mkdtemp(resolve(tmpdir(), "pc-access-test-"));
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  try {
    await mkdir(resolve(dir, "ai-side-panel"));
    assert.equal((await loadConfig()).pcAccess, undefined);
    await writeFile(resolve(dir, "ai-side-panel/config.json"), JSON.stringify({ pcAccess: true }));
    assert.equal((await loadConfig()).pcAccess, true);
    await writeFile(resolve(dir, "ai-side-panel/config.json"), JSON.stringify({ pcAccess: "yes" }));
    await assert.rejects(loadConfig(), /pcAccess must be a boolean/);
    await writeFile(resolve(dir, "ai-side-panel/config.json"), JSON.stringify({ assistantPrompt: "on" })); // a typo would silently run the default
    await assert.rejects(loadConfig(), /assistantPrompt must be "off", "append" or "replace"/);
  } finally {
    if (previous === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

test("ACP permission requests are allowlisted only for aisp_browser", () => {
  assert.equal(isAispBrowserToolCall({ title: "aisp_browser.get_page_text" }), true);
  assert.equal(isAispBrowserToolCall({ title: "Bash", rawInput: { command: "whoami" } }), false);
  assert.equal(isAispBrowserToolCall({ title: "Read" }), false);
});

test("adapterEnvironment disables codex shell tools when pcAccess is false", () => {
  const env = adapterEnvironment(false, "codex");
  assert.equal(env.INITIAL_AGENT_MODE, "read-only");
  assert.ok(env.CODEX_CONFIG);
  const config = JSON.parse(env.CODEX_CONFIG);
  assert.equal(config.sandbox_mode, "read-only");
  assert.equal(config.approval_policy, "never");
  assert.equal(config.features?.shell_tool, false);
  assert.equal(config.features?.unified_exec, false);
  assert.equal(config.features?.plugins, false);
  assert.equal(config.features?.apps, false, "the user's ChatGPT connectors stay out of the panel");
  assert.deepEqual(config.skills, { include_instructions: false, bundled: { enabled: false } });
  assert.equal(config.developer_instructions, GUIDE);

  const envWithAccess = adapterEnvironment(true, "codex");
  assert.equal(envWithAccess.INITIAL_AGENT_MODE, undefined);
  assert.deepEqual(JSON.parse(envWithAccess.CODEX_CONFIG!), { developer_instructions: GUIDE }, "PC access keeps the user's own Codex config apart from the panel guide");
  // The bench's A/B baseline (assistantPrompt "off"): no guide, but the skills stay out.
  const off = JSON.parse(adapterEnvironment(false, "codex", false).CODEX_CONFIG!);
  assert.equal(off.developer_instructions, undefined);
  assert.equal(off.skills.include_instructions, false);
});

test("codexServerNames finds every MCP server in the user's Codex config, so each can be turned off", async () => {
  const dir = await mkdtemp(resolve(tmpdir(), "codex-config-test-"));
  try {
    assert.deepEqual(codexServerNames(resolve(dir, "missing.toml")), []);
    await writeFile(resolve(dir, "config.toml"), '[mcp_servers.node_repl]\r\ncommand = "x"\r\n[mcp_servers.node_repl.env]\r\n [ mcp_servers."my server" ]\r\n[mcp_servers.a-b]\r\n# [mcp_servers.off]\r\n[plugins."p"]\r\n');
    assert.deepEqual(codexServerNames(resolve(dir, "config.toml")), ["node_repl", "my server", "a-b"]);
    await writeFile(resolve(dir, "config.toml"), 'model = "x"\nmcp_servers.top = { command = "a" }\nmcp_servers."q q".command = "b"\n[mcp_servers]\ninline = { command = "c" }\n[profiles.p]\nother = 1\n[[list]]\nname = "n"\n');
    assert.deepEqual(codexServerNames(resolve(dir, "config.toml")), ["top", "q q", "inline"]);
    await writeFile(resolve(dir, "config.toml"), 'model = "x"\nmcp_servers = { one = { command = "a, b = {", args = ["x", "y"] }, "t w".command = "c", # three = 1\n  \'four\' = { env = { K = "v", L = "w" } } }\nother = { no = 1 }\n[p]\nmcp_servers = { not_top = {} }\n');
    assert.deepEqual(codexServerNames(resolve(dir, "config.toml")), ["one", "t w", "four"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("newerCli takes the user's own CLI only when it is newer within the same major version", () => {
  assert.equal(newerCli("2.1.360 (Claude Code)", "2.1.355"), true);
  assert.equal(newerCli("codex-cli 0.180.0", "0.179.5"), true);
  assert.equal(newerCli("2.1.353 (Claude Code)", "2.1.355"), false);
  assert.equal(newerCli("2.1.355", "2.1.355"), false);
  assert.equal(newerCli("3.0.0", "2.1.355"), false);
  assert.equal(newerCli("unknown", "2.1.355"), false);
});

test("newestCli picks the newest copy, or none when the bundled one is as new", () => {
  const npm = { path: "npm", version: "codex-cli 0.179.0" }, app = { path: "app", version: "codex-cli 0.180.0-alpha.5" }, broken = { path: "broken", version: "" };
  assert.equal(newestCli([npm, app, broken], "0.178.0"), "app");
  assert.equal(newestCli([app, npm], "0.178.0"), "app");
  assert.equal(newestCli([npm, broken], "0.179.0"), undefined);
  assert.equal(newestCli([], "0.179.0"), undefined);
});

test("the chosen CLI is remembered while its file is unchanged, and checked again afterwards", { skip: process.platform === "win32" }, async () => {
  const dir = await mkdtemp(resolve(tmpdir(), "cli-choice-")), previous = process.env.LOCALAPPDATA;
  const cli = async (name: string, version: string) => { const path = resolve(dir, name); await writeFile(path, `#!/bin/sh\necho ${version}\n`); await chmod(path, 0o755); return path; };
  let searches = 0, copies: string[] = [];
  const chosen = async (recheckMs = 1e6) => (await installedCliEnv("claude", async () => { searches++; return copies; }, recheckMs))?.CLAUDE_CODE_EXECUTABLE;
  try {
    process.env.LOCALAPPDATA = dir;
    const own = await cli("own", "2.9000.0");
    copies = [own];
    assert.equal(await chosen(), own);
    assert.equal(await chosen(), own);
    assert.equal(searches, 1, "the second start does not search");

    const newer = await cli("newer", "2.9001.10");
    copies = [own, newer];
    assert.equal(await chosen(0), own, "a newer copy elsewhere does not hold up this start");
    for (let i = 0; i < 100 && await chosen() !== newer; i++) await new Promise(r => setTimeout(r, 20));
    assert.equal(await chosen(), newer, "the next start runs it");

    await cli("newer", "2.1.0 older now");
    assert.equal(await chosen(), own, "a changed file is asked again at once");
    await rm(own); await rm(newer); copies = [];
    assert.equal(await chosen(), undefined, "a removed one too: the bundled copy runs");

    assert.deepEqual(await geminiModelEnv(), {});
    await saveGeminiModel("gemini-x-low");
    assert.deepEqual(await geminiModelEnv(), { AGY_ACP_DEFAULT_MODEL: "gemini-x-low" });
    assert.equal(await geminiStartsPlain(), false);
    await saveGeminiPlain();
    await saveGeminiModel("gemini-x-high");
    assert.equal(await geminiStartsPlain(), true, "a new model does not clear the failed start");
    assert.deepEqual(await geminiModelEnv(), { AGY_ACP_DEFAULT_MODEL: "gemini-x-high" });
    const saved = join(dir, "ai-side-panel/cli-choice.json"), old = JSON.parse(await readFile(saved, "utf8"));
    old.gemini.stamp = new Date(Date.now() - 90_000_000).toISOString();
    await writeFile(saved, JSON.stringify(old));
    assert.equal(await geminiStartsPlain(), false, "tried again after a day");
    setProviderSetup({ geminiKey: "k" });
    assert.deepEqual(await geminiModelEnv(), {}, "not with an API key: Gemini would accept a model that is gone");
    setProviderSetup({});
  } finally {
    if (previous === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

test("Claude loads MCP tools directly without ToolSearch in either access mode", () => {
  assert.equal(adapterEnvironment(false, "claude").ENABLE_TOOL_SEARCH, "false");
  assert.equal(adapterEnvironment(true, "claude").ENABLE_TOOL_SEARCH, "false");
  assert.equal(adapterEnvironment(false, "codex").ENABLE_TOOL_SEARCH, undefined);
});

test("adapterInitTimeout allocates 180 s for gemini and 60 s for other providers", () => {
  assert.equal(adapterInitTimeout("gemini"), 180_000);
  assert.equal(adapterInitTimeout("claude"), 60_000);
  assert.equal(adapterInitTimeout("codex"), 60_000);
});

test("every tool offered to an AI is recognised as ours, or the helper would refuse it as PC access", () => {
  for (const { name } of [...browserToolsForMode("act"), ...DOC_TOOLS]) assert.ok(isAispBrowserToolCall({ title: `aisp_browser_${name}` }), name);
});

test("isReadOnlyAispBrowserToolCall allowlists all read tools (screenshot included) and rejects mutating tools", () => {
  assert.ok(READ_ONLY_AISP_TOOLS.includes("screenshot"));
  for (const tool of READ_ONLY_AISP_TOOLS) {
    assert.equal(isReadOnlyAispBrowserToolCall({ title: `aisp_browser.${tool}` }), true);
    // rawInput is the model's own arguments and must never grant a permission
    assert.equal(isReadOnlyAispBrowserToolCall({ title: "aisp_browser", rawInput: { tool } }), false);
    assert.equal(isReadOnlyAispBrowserToolCall({ title: "mcp__aisp_browser__navigate", rawInput: { name: tool } }), false);
    assert.equal(isAispBrowserToolCall({ title: `Bash echo mcp__aisp_browser__${tool}`, rawInput: { server: "aisp_browser" } }), false);
    assert.equal(isReadOnlyAispBrowserToolCall({ name: tool, _meta: { claudeCode: { mcpServer: { name: "aisp_browser" } } } }), true);
  }
  assert.equal(isReadOnlyAispBrowserToolCall({ title: "aisp_browser.navigate" }), false);
  assert.equal(isReadOnlyAispBrowserToolCall({ title: "aisp_browser.click" }), false);
  assert.equal(isReadOnlyAispBrowserToolCall({ title: "aisp_browser.type_text" }), false);
  assert.equal(isReadOnlyAispBrowserToolCall({ title: "Bash" }), false);
  assert.equal(isReadOnlyAispBrowserToolCall({ title: "get_page_text" }), false);
});

test("isReadOnlyAispBrowserToolCall handles names as agents report them: Claude, Codex and plain", () => {
  // Claude style (mcp__aisp_browser__tool)
  assert.equal(isReadOnlyAispBrowserToolCall({ name: "mcp__aisp_browser__doc_read" }), true);
  assert.equal(isReadOnlyAispBrowserToolCall({ name: "mcp__aisp_browser__doc_outline" }), true);
  assert.equal(isReadOnlyAispBrowserToolCall({ name: "mcp__aisp_browser__doc_search" }), true);
  assert.equal(isReadOnlyAispBrowserToolCall({ name: "mcp__aisp_browser__get_page_text" }), true);
  assert.equal(isReadOnlyAispBrowserToolCall({ name: "mcp__aisp_browser__list_tabs" }), true);

  // Codex style (mcp.aisp_browser.tool)
  assert.equal(isReadOnlyAispBrowserToolCall({ name: "mcp.aisp_browser.doc_read" }), true);
  assert.equal(isReadOnlyAispBrowserToolCall({ name: "mcp.aisp_browser.doc_outline" }), true);
  assert.equal(isReadOnlyAispBrowserToolCall({ name: "mcp.aisp_browser.doc_search" }), true);
  assert.equal(isReadOnlyAispBrowserToolCall({ name: "mcp.aisp_browser.get_page_text" }), true);

  // Gemini style (aisp_browser_tool)
  assert.equal(isReadOnlyAispBrowserToolCall({ title: "aisp_browser_doc_read" }), true);
  assert.equal(isAispBrowserToolCall({ title: "aisp_browser_get_page_text" }), true);
  assert.equal(isReadOnlyAispBrowserToolCall({ title: "aisp_browser_navigate" }), false);
  assert.equal(isAispBrowserToolCall({ title: "aisp_browser_run_shell" }), false);

  // Plain tool name
  assert.equal(isReadOnlyAispBrowserToolCall({ name: "doc_read" }), true);
  assert.equal(isReadOnlyAispBrowserToolCall({ name: "doc_outline" }), true);
  assert.equal(isReadOnlyAispBrowserToolCall({ name: "doc_search" }), true);
  assert.equal(isReadOnlyAispBrowserToolCall({ name: "get_page_text" }), true);

  // Mutating tools should still be rejected regardless of prefix
  assert.equal(isReadOnlyAispBrowserToolCall({ name: "mcp__aisp_browser__navigate" }), false);
  assert.equal(isReadOnlyAispBrowserToolCall({ name: "mcp.aisp_browser.click" }), false);
  assert.equal(isReadOnlyAispBrowserToolCall({ name: "mcp__aisp_browser__type" }), false);
  assert.equal(isReadOnlyAispBrowserToolCall({ name: "navigate" }), false);

  // Non-aisp tools should be rejected
  assert.equal(isReadOnlyAispBrowserToolCall({ name: "Bash" }), false);
  assert.equal(isReadOnlyAispBrowserToolCall({ name: "ReadFile" }), false);
});


test("the guide's Skills section names every built-in panel skill, so the model can apply it unasked", async () => {
  // Plain JS outside the TypeScript project, so it is imported by URL (from dist/helper/test).
  const { BUILTIN_SKILLS } = await import(new URL("../../../extension/skills.js", import.meta.url).href);
  // Covered by the guide's general rules instead of a method of their own; a new built-in must go in one list or the other.
  const general = new Set(["summarize", "key-points", "explain-simply", "translate", "compare-tabs", "dates", "flashcards", "extract-table", "adhd"]);
  const skills = GUIDE.slice(GUIDE.indexOf("\nSkills\n"), GUIDE.indexOf("\nFurther reading\n"));
  assert.ok(skills.length > 100, "the guide has a Skills section before Further reading");
  for (const s of BUILTIN_SKILLS as { id: string; name: string }[])
    if (!general.has(s.id)) assert.ok(skills.includes(`- ${s.name} (`), `${s.name} is in the guide's Skills section`);
  assert.match(skills, /ADHD-friendly answer style only when the user picks it/);
  assert.match(GUIDE, /search term/, "sources without a known-good link come with a search term");
});

test("the key and Gemini location from Options win, and only changes are reported", async t => {
  const previous = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "from-env";
  t.after(() => { setProviderSetup({}); if (previous === undefined) delete process.env.OPENROUTER_API_KEY; else process.env.OPENROUTER_API_KEY = previous; });
  assert.deepEqual(setProviderSetup({}), []);
  assert.equal(adapterEnvironment(false, "openrouter").OPENROUTER_API_KEY, "from-env");
  assert.deepEqual(setProviderSetup({ openrouterKey: "from-options", geminiPath: "C:\\agy.exe" }), ["openrouter", "gemini"]);
  assert.equal(adapterEnvironment(false, "openrouter").OPENROUTER_API_KEY, "from-options");
  assert.equal(adapterEnvironment(false, "nvidia").OPENROUTER_API_KEY, undefined);
  assert.equal((await loadConfig()).geminiAcpPath, "C:\\agy.exe");
  assert.deepEqual(setProviderSetup({ openrouterKey: "from-options", geminiPath: "C:\\agy.exe" }), []);
});

test("an API key from Options replaces the sign-in of Claude, ChatGPT or Gemini, and only there", async t => {
  const previous = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = "from-env";
  t.after(() => { setProviderSetup({}); if (previous === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = previous; });
  setProviderSetup({});
  assert.equal(adapterEnvironment(false, "claude").ANTHROPIC_API_KEY, undefined, "a key in the environment does not replace the sign-in");
  assert.equal(JSON.parse(adapterEnvironment(false, "codex").CODEX_CONFIG!).model_provider, undefined);
  assert.deepEqual(setProviderSetup({ claudeKey: "a", codexKey: "o", geminiKey: "g", geminiPath: "agy" }), ["claude", "codex", "gemini"]);
  const env = (id: "claude" | "codex" | "gemini") => adapterEnvironment(false, id);
  assert.equal(env("claude").ANTHROPIC_API_KEY, "a");
  assert.equal(env("codex").OPENAI_API_KEY, "o");
  assert.equal(env("gemini").GEMINI_API_KEY, "g");
  for (const id of ["claude", "codex", "gemini"] as const) assert.equal(["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY"].filter(k => env(id)[k]).length, 1, `${id} gets one key`);
  const config = JSON.parse(env("codex").CODEX_CONFIG!);
  assert.equal(config.model_providers[config.model_provider].env_key, "OPENAI_API_KEY");
  assert.equal(config.sandbox_mode, "read-only", "the lockdown stays");
  assert.deepEqual(setProviderSetup({ geminiPath: "agy" }), ["claude", "codex", "gemini"]);
  assert.equal(env("claude").ANTHROPIC_API_KEY, undefined);
});

test("the AI programs are found wherever their installers put them, without a setting", async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "aisp Zoë 李-"))), exe = process.platform === "win32" ? ".exe" : "";
  const saved = { ...process.env };
  t.after(async () => { for (const k of ["PATH", "LOCALAPPDATA", "APPDATA", "HOME", "USERPROFILE"]) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; await rm(home, { recursive: true, force: true }); });
  Object.assign(process.env, { PATH: join(home, "bin"), HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, "local"), APPDATA: join(home, "roaming") });
  const put = async (...path: string[]) => { const file = join(home, ...path); await mkdir(dirname(file), { recursive: true }); await writeFile(file, "{}", { mode: 0o755 }); return file; };
  setProviderSetup({});

  assert.equal(providerCommand("gemini", await loadConfig()), undefined);
  // Each later one wins over those before it.
  const links = await put("local", "Microsoft", "WinGet", "Links", "agy" + exe);
  assert.deepEqual(providerCommand("gemini", await loadConfig()), { command: links, args: ["acp", "--agent=tabside-panel"] });
  const own = await put("local", "agy", "bin", "agy" + exe);
  assert.equal((await loadConfig()).geminiAcpPath, own);
  const onPath = await put("bin", "agy" + exe);
  assert.equal((await loadConfig()).geminiAcpPath, onPath);
  const old = await put("local", "ai-side-panel", "agy-acp", "agy_acp_server.exe");
  assert.deepEqual(providerCommand("gemini", await loadConfig()), { command: old, args: [] }, "the older program takes no arguments");
  assert.deepEqual(providerCommand("gemini", { geminiAcpPath: "C:\\Down loads\\cli_windows_arm64.exe" })?.args, ["acp", "--agent=tabside-panel"]);

  const ide = await put("ide", "agy" + exe); await rm(old); await rm(onPath); await rm(own); await rm(links); // the Antigravity IDE's copy
  await mkdir(join(home, ".gemini", "bin"), { recursive: true }); await rename(ide, join(home, ".gemini", "bin", "agy" + exe));
  assert.equal((await loadConfig()).geminiAcpPath, join(home, ".gemini", "bin", "agy" + exe));

  assert.deepEqual(await installedClis("claude"), []);
  const native = await put(".local", "bin", "claude" + exe);
  assert.deepEqual(await installedClis("claude"), [native]);
  const codex = await put("local", "Programs", "OpenAI", "Codex", "bin", "codex" + exe);
  assert.deepEqual(await installedClis("codex"), [codex]);
  if (process.platform !== "win32") return;
  // npm 12 leaves a placeholder in the main package, so the program comes from the package for the processor.
  const claudePackage = async (...modules: string[]) => { await put(...modules, "@anthropic-ai", "claude-code", "bin", "claude.exe"); await put(...modules, "@anthropic-ai", "claude-code-win32-x64", "package.json"); return put(...modules, "@anthropic-ai", "claude-code-win32-x64", "claude.exe"); };
  const npm = await claudePackage("roaming", "npm", "node_modules");
  const linked = await put("local", "Microsoft", "WinGet", "Links", "claude.exe");
  assert.deepEqual(await installedClis("claude"), [native, linked, npm]);
  const editor = await put(".cursor", "extensions", "anthropic.claude-code-2.1.358-win32-x64", "resources", "native-binary", "claude.exe");
  const pnpm = await claudePackage("pnpm", "global", "v11", "1", "node_modules");
  await writeFile(await put("bin", "claude.cmd"), '@IF NOT DEFINED NODE_PATH (@SET "NODE_PATH=C:\\x\\node_modules")\r\n@"%~dp0\\..\\pnpm\\global\\v11\\1\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe" %*');
  assert.deepEqual(await installedClis("claude"), [native, linked, pnpm, npm, editor]);
  await put("roaming", "npm", "node_modules", "@openai", "codex", "package.json");
  await put("roaming", "npm", "node_modules", "@openai", "codex", "node_modules", "@openai", "codex-win32-arm64", "package.json");
  const arm = await put("roaming", "npm", "node_modules", "@openai", "codex", "node_modules", "@openai", "codex-win32-arm64", "vendor", "aarch64-pc-windows-msvc", "bin", "codex.exe");
  assert.deepEqual((await installedClis("codex")).slice(0, 2), [codex, arm]);
  const app = await put("local", "OpenAI", "Codex", "bin", "9691020b546a15b2", "codex.exe"); await put("local", "OpenAI", "Codex", "bin", ".staging-1", "codex.exe");
  assert.equal((await installedClis("codex")).at(-1), app);
});

test("a Claude or ChatGPT program chosen in Settings runs whatever its version, and a wrong one does not", { skip: process.platform === "win32" }, async t => {
  const folder = await mkdtemp(join(tmpdir(), "aisp chosen-"));
  t.after(async () => { setProviderSetup({}); await rm(folder, { recursive: true, force: true }); });
  const put = async (name: string, says: string) => { await writeFile(join(folder, name), `#!/bin/sh\necho "${says}"\n`, { mode: 0o755 }); return join(folder, name); };
  const old = await put("claude", "1.0.0 (Claude Code)"), other = await put("other", "hello");
  const status = async () => (await providerStatuses(new Map())).find(p => p.id === "claude");
  assert.deepEqual(setProviderSetup({ claudePath: old }), ["claude"]);
  assert.deepEqual(await installedCliEnv("claude", async () => []), { CLAUDE_CODE_EXECUTABLE: old });
  assert.equal((await status())?.path, old);
  setProviderSetup({ claudePath: other });
  assert.equal(await installedCliEnv("claude", async () => []), undefined);
  assert.deepEqual([(await status())?.path, (await status())?.installed], [undefined, true], "the bundled one still runs");
});
