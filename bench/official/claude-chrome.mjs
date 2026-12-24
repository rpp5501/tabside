// Runs the tasks in Claude in Chrome through Claude Code: node bench/official/claude-chrome.mjs <browser deviceId> [task,task]
// Claude starts in an empty folder with only the browser tools, so it can't find the right answers here.
// The model and effort are the panel's defaults, and the person's plugins and hooks are left out.
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TASKS, score } from "./tasks.mjs";

const OUT = join(fileURLToPath(new URL(".", import.meta.url)), "../../work/official"), [browser, tasks] = process.argv.slice(2), only = tasks?.split(",");
if (!/^[0-9a-f-]{36}$/.test(browser ?? "")) throw new Error("Give the deviceId of the browser the person picked");
const cwd = mkdtempSync(join(tmpdir(), "claude-chrome-"));
mkdirSync(OUT, { recursive: true });
for (const t of TASKS.filter((x) => !only || only.includes(x.id))) {
  const input = `Use Claude in Chrome for this, in new tabs. I have picked the browser with deviceId ${browser}: select it without asking. Open ${t.urls.join(" and ")} first.\n\n${t.prompt}\n\nClose the tabs you opened when you are done.`;
  const start = Date.now();
  const r = spawnSync("claude", ["-p", "--chrome", "--model", "claude-sonnet-5-6", "--setting-sources", "local", "--effort", "medium", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--strict-mcp-config",
    "--allowedTools", "mcp__claude-in-chrome", "--disallowedTools", "Bash,PowerShell,WebFetch,WebSearch,Read,Edit,Write,Glob,Grep,Agent"], { cwd, input, encoding: "utf8", shell: process.platform === "win32", timeout: 600_000, maxBuffer: 1e9, windowsHide: true });
  const ms = Date.now() - start;
  const events = (r.stdout ?? "").split("\n").flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  const end = events.find((e) => e.type === "result"), answer = String(end?.result ?? "");
  const tools = events.filter((e) => e.type === "assistant").flatMap((e) => e.message.content.filter((c) => c.type === "tool_use").map((c) => c.name.replace("mcp__claude-in-chrome__", "")));
  const model = events.find((e) => e.subtype === "init")?.model;
  const rec = { product: "claude-in-chrome", id: t.id, ...score(t.id, answer), ms, apiMs: end?.duration_ms, model, denied: end?.permission_denials, tools, answer, error: end?.is_error || !end ? (r.stderr || r.error?.message || "no result").slice(0, 500) : "", at: new Date().toISOString() };
  appendFileSync(join(OUT, "claude-chrome.jsonl"), JSON.stringify(rec) + "\n");
  console.log("[official] claude-in-chrome", t.id, rec.pass ? "pass" : `FAIL missing ${rec.missing} wrong ${rec.wrong}`, Math.round(ms / 1000), "s", tools.join(","), rec.error);
}
