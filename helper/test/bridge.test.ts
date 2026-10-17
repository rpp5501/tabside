import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { BrowserBridge } from "../src/browser-mcp.js";
import type { HelperToPanel } from "../../shared/protocol.js";

function post(env: Record<string, string>, body: unknown, token = env.AI_SIDE_PANEL_TOKEN): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: "127.0.0.1", port: Number(env.AI_SIDE_PANEL_PORT), path: "/call", method: "POST", headers: { Authorization: `Bearer ${token}` } }, res => {
      let body = ""; res.setEncoding("utf8"); res.on("data", chunk => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode!, body })); res.on("error", reject);
    });
    req.on("error", reject); req.end(JSON.stringify(body));
  });
}

test("bridge rejects invalid tokens, sessions and arguments", async t => {
  const messages: HelperToPanel[] = [];
  const bridge = new BrowserBridge(msg => messages.push(msg), id => id === "session");
  await bridge.start(); t.after(() => bridge.close());
  const env = Object.fromEntries(bridge.env("session").map(e => [e.name, e.value]));
  const call = { sessionId: "session", tool: "get_page_text", args: { tabId: 1 } };
  assert.equal((await post(env, call, "invalid")).status, 403);
  assert.equal((await post(env, { ...call, sessionId: "other" })).status, 400);
  assert.equal((await post(env, { ...call, args: { tabId: "1" } })).status, 400);
  assert.equal((await post(env, { ...call, tool: "navigate" })).status, 400);
  assert.equal(messages.length, 0);
});

test("bridge tool timeout is 60 seconds", async t => {
  let wake!: () => void;
  const sent = new Promise<void>(resolve => { wake = resolve; });
  const bridge = new BrowserBridge(() => wake(), () => true);
  await bridge.start(); t.after(() => bridge.close());
  const env = Object.fromEntries(bridge.env("session").map(e => [e.name, e.value]));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const reply = post(env, { sessionId: "session", tool: "list_tabs", args: {} });
  await sent;
  t.mock.timers.tick(60_000);
  assert.match(JSON.parse((await reply).body).error, /timed out after 60 seconds/);
});
