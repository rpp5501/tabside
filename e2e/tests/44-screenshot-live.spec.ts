// Live check, skipped unless E2E_LIVE=1: the real Claude and Codex adapters, signed in as the user, must read a code that
// exists only as canvas pixels. That needs the screenshot tool's image to reach the model; a stub cannot show this.
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { test, expect } from "../fixtures";

const shim = fileURLToPath(new URL("../live-adapter.mjs", import.meta.url));
const live = (p: string) => ({ command: process.execPath, args: [shim, p, homedir()] });
test.skip(process.env.E2E_LIVE !== "1", "set E2E_LIVE=1 to run the real, signed-in adapters");
test.use({ setup: { flags: {}, config: { providers: { claude: live("claude"), codex: live("codex") } }, sync: {}, noHost: false, args: [] } });

for (const provider of ["claude", "codex"] as const) test(`live ${provider}: reads a code drawn only on a canvas`, async ({ ext }) => {
  test.setTimeout(360_000);
  const canvas = await ext.openTab("/site/canvas.html");
  const code: string = await canvas.evaluate(() => (window as any).__code);
  const panel = await ext.openPanel({ over: canvas });
  if (provider !== "claude") await panel.press(panel.provider(provider));
  await panel.ready(120_000);
  const reply = await panel.askTimed("What code is drawn in the picture on this page? Reply with the code only.", 300_000);
  const calls = ext.nm("tool_call", "out").filter(r => r.msg.tool === "screenshot").map(r => r.msg.callId);
  // The trace shortens long strings to "<N chars: ...>".
  const results = ext.nm("tool_result", "in").filter(r => calls.includes(r.msg.callId)).map(r => r.msg.ok ? `ok ${r.msg.result.mimeType} ${/^<(\d+) chars/.exec(r.msg.result.data)?.[1] ?? r.msg.result.data.length} b64 chars` : `error ${r.msg.error}`);
  console.log(`[live] ${provider}: code=${code} reply=${JSON.stringify(reply.text)} screenshot results=${JSON.stringify(results)} done in ${reply.done} ms`);
  expect(results.some(r => r.startsWith("ok")), "the model never got a screenshot").toBe(true);
  expect(reply.text).toContain(code);
});
