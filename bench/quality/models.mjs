// Model calls shared by grade.mjs (judges) and mutate.mjs (rewrites). API keys come from the user's environment (providers.ts).
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { apiKey } from "../../dist/helper/src/providers.js";

export const JUDGES = { // judge APIs, called directly (not through the extension)
  openrouter: { url: "https://openrouter.ai/api/v1/chat/completions", key: "OPENROUTER_API_KEY", family: "deepseek", body: { model: "deepseek/deepseek-v4.1-flash-1017", provider: { only: ["relace"], allow_fallbacks: false }, reasoning: { effort: "low" } } },
  nvidia: { url: "https://integrate.api.nvidia.com/v1/chat/completions", key: "NVIDIA_API_KEY", family: "stepfun", body: { model: "stepfun-ai/step-5-preview" } },
  gpt: { cli: "codex", family: "openai", body: { model: "gpt-6.1-sol" }, effort: "medium" }, // through the codex CLI (ChatGPT sign-in, no API key)
};
export const judgeReady = (spec) => !!(spec.cli || apiKey(spec.key));
/** One model call; returns the reply text or "" after 3 failed attempts. Reasoning tokens count toward max_tokens. */
export async function callModel(spec, content, maxTokens = 3000) {
  if (spec.cli) return callCodex(spec, content);
  const token = apiKey(spec.key);
  if (!token) throw new Error(`${spec.key} is not set`);
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(spec.url, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ...spec.body, temperature: 0, max_tokens: maxTokens, messages: [{ role: "user", content }] }), signal: AbortSignal.timeout(600_000) }).catch(() => null); // a hung call would stall its whole batch; Step 5 can take 4+ minutes
    if (res?.ok) { const text = (await res.json()).choices?.[0]?.message?.content ?? ""; if (text.trim()) return text; }
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
  }
  return "";
}
/** GPT through `codex exec`: read-only sandbox in an empty temp folder, prompt on stdin, last message from -o. */
async function callCodex(spec, content) {
  const dir = mkdtempSync(join(tmpdir(), "bench-judge-")), out = join(dir, "out.txt");
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const code = await new Promise((done) => {
        const p = spawn("codex", ["exec", "-m", spec.body.model, "-s", "read-only", "--skip-git-repo-check", "--ephemeral", "-c", `model_reasoning_effort="${spec.effort}"`, "-o", out, "-"],
          { cwd: dir, shell: process.platform === "win32", stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
        const timer = setTimeout(() => p.kill(), 300_000);
        p.on("error", () => done(-1)); p.on("close", (c) => { clearTimeout(timer); done(c); });
        p.stdin.end(content);
      });
      if (code === 0 && existsSync(out)) { const text = readFileSync(out, "utf8"); if (text.trim()) return text; }
    }
    return "";
  } finally { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch {} } // codex may still hold the folder briefly
}
