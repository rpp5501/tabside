import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanValue, providerStatus } from "../options-providers.js";

test("each AI's status says only what is known", () => {
  const reply = (id, installed, signIn = "unknown") => ({ providers: [{ id, installed, signIn }] });
  assert.equal(providerStatus({ id: "claude" }, null)[0], "Checking…");
  assert.equal(providerStatus({ id: "claude" }, {})[0], "Helper not running");
  assert.equal(providerStatus({ id: "claude" }, { error: "bad config.json" })[0], "Could not check");
  assert.equal(providerStatus({ id: "claude" }, reply("claude", true))[0], "Installed");
  assert.equal(providerStatus({ id: "claude" }, reply("claude", true, "signed_in"))[0], "Ready");
  assert.equal(providerStatus({ id: "codex" }, reply("codex", false))[0], "Not installed");
  assert.equal(providerStatus({ id: "gemini" }, reply("gemini", false))[0], "Not found");
  assert.equal(providerStatus({ id: "claude" }, reply("claude", true), true)[0], "Using your API key");
  assert.equal(providerStatus({ id: "claude" }, reply("claude", true, "signed_out"), true)[0], "Key not accepted");
  // A key in the environment (installed) does not count: the tab follows the saved key.
  assert.equal(providerStatus({ id: "openrouter", keyOnly: true }, reply("openrouter", true), false)[0], "No key");
  assert.equal(providerStatus({ id: "openrouter", keyOnly: true }, null, true)[0], "Key saved");
});

test("keys are trimmed and checked, and a copied path loses its quotes", () => {
  assert.equal(cleanValue("openrouterKey", " sk-or-1 \n"), "sk-or-1");
  assert.throws(() => cleanValue("openrouterKey", "sk or"), /no spaces/);
  assert.equal(cleanValue("geminiPath", '"C:\\a b\\agy.exe"'), "C:\\a b\\agy.exe");
});
