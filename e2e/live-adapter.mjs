// Live checks only (E2E_LIVE=1): runs the real Claude or Codex adapter with the user's home, which the e2e harness
// hides, so the adapter finds the user's sign-in. Usage: node live-adapter.mjs <claude|codex> <home>
import { spawn } from "node:child_process";
import { join } from "node:path";
import { providerCommand } from "../dist/helper/src/providers.js";

const [, , provider, home] = process.argv;
const { command, args } = providerCommand(provider, {});
const child = spawn(command, args, { stdio: "inherit", env: { ...process.env, USERPROFILE: home, HOME: home, APPDATA: join(home, "AppData", "Roaming") } });
child.on("exit", code => process.exit(code ?? 1));
