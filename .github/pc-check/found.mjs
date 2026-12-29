import { installedClis, installedCliEnv, loadConfig, providerCommand } from "../../dist/helper/src/providers.js";
import { execFileSync } from "node:child_process";
const v = (p) => { try { return execFileSync(p, ["--version"], { timeout: 60000 }).toString().trim().split("\n")[0]; } catch (e) { return "FAILED " + e.message.split("\n")[0]; } };
console.log("==", process.argv[2], process.arch);
for (const id of ["claude", "codex"]) { for (const p of await installedClis(id)) console.log(id, p, "|", v(p)); console.log(id, "chosen:", JSON.stringify(await installedCliEnv(id)) ?? "bundled"); }
const g = providerCommand("gemini", await loadConfig()); console.log("gemini", JSON.stringify(g), g ? v(g.command) : "");
