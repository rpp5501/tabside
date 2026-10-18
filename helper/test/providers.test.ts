import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { providerCommand } from "../src/providers.js";
import { loadConfig } from "../src/providers.js";
import { isAispBrowserToolCall } from "../src/helper.js";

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
