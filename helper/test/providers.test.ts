import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { providerCommand } from "../src/providers.js";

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
