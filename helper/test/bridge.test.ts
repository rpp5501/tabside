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

test("agent tab reads are limited to tabs attached to the chat", async () => {
  const tabs = [{ id: 1, focused: true }, { id: 2 }, { id: 3 }];
  const bridge: BrowserBridge = new BrowserBridge(msg => { if (msg.type === "tool_call") queueMicrotask(() => bridge.result(msg.callId, true, msg.tool === "list_tabs" ? tabs : { text: `tab ${msg.args.tabId}` })); }, () => true);
  const call = (tool: string, args: object, session = "s") => (bridge as any).call(session, tool, args);
  await assert.rejects(call("get_page_text", { tabId: 2 }), /not attached.*@/s);
  await assert.rejects(call("get_page_text", {}), /active tab is not attached/);
  bridge.attachTabs("s", [2, 1]);
  assert.deepEqual(await call("get_page_text", { tabId: 2 }), { text: "tab 2" });
  assert.deepEqual(await call("get_page_text", {}), { text: "tab 1" }); // active tab resolved, then checked
  await assert.rejects(call("get_selection", { tabId: 3 }), /Tab 3 is not attached/);
  await assert.rejects(call("doc_outline", { tabId: 3 }), /Tab 3 is not attached/);
  await assert.rejects(call("screenshot", { tabId: 3 }), /Tab 3 is not attached/);
  await assert.rejects(call("get_page_images", { tabId: 3, images: [1] }), /Tab 3 is not attached/);
  await assert.rejects(call("get_page_html", { tabId: 3 }), /Tab 3 is not attached/);
  await assert.rejects(call("inspect_page", { tabId: 3 }), /Tab 3 is not attached/);
  await assert.rejects(call("get_page_images", { tabId: 3, images: ["1"] }), /Invalid tool argument: images/);
  await assert.rejects(call("highlight_elements", { tabId: 3, refs: ["1"] }), /Tab 3 is not attached/); // drawing is gated like reading
  assert.deepEqual(await call("list_tabs", {}), [{ id: 1, focused: true }, { id: 2 }]);
  await assert.rejects(call("get_page_text", { tabId: 2 }, "other"), /not attached/); // attachments are per chat
  bridge.attachTabs("away", [2]);
  assert.deepEqual(await call("get_page_text", {}, "away"), { text: "tab 2" }); // the user went to another tab: the chat's only tab is meant
  bridge.attachTabs("away", [3]);
  await assert.rejects(call("get_page_text", {}, "away"), /active tab is not attached.*list_tabs/); // two to choose from: the AI has to say which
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

test("the mode decides which browser tools are listed and callable", async () => {
  const { browserToolsForMode } = await import("../../shared/protocol.js");
  const names = (mode: "read" | "guide" | "dryrun" | "act") => browserToolsForMode(mode).map(t => t.name as string);
  const reads = ["list_tabs", "get_page_text", "find_in_page", "get_selection", "get_accessibility_tree", "search_history", "screenshot", "get_page_images", "get_page_html", "inspect_page"];
  const actions = ["navigate", "click", "type", "scroll"];
  assert.deepEqual(names("read"), reads);
  assert.deepEqual(names("guide"), [...reads, "highlight_elements"]);
  for (const mode of ["dryrun", "act"] as const) assert.deepEqual(names(mode).filter(n => actions.includes(n)).sort(), [...actions].sort());
  for (const mode of ["read", "guide", "dryrun", "act"] as const) for (const hidden of ["fetch_document", "describe_action"]) assert.ok(!names(mode).includes(hidden));
  assert.ok(!names("guide").some(n => actions.includes(n)));
  assert.ok(!names("read").includes("highlight_elements"));
});

test("a tool the mode does not allow is rejected before it reaches the browser", async t => {
  const sent: HelperToPanel[] = [];
  const bridge = new BrowserBridge(msg => sent.push(msg), id => id === "session");
  await bridge.start(); t.after(() => bridge.close());
  const env = Object.fromEntries(bridge.env("session").map(e => [e.name, e.value]));
  const click = { sessionId: "session", tool: "click", args: { ref: "1", tabId: 5 } };
  for (const mode of ["read", "guide"] as const) {
    bridge.mode = mode;
    assert.equal((await post(env, click)).status, 400, mode); // HTTP bridge
    await assert.rejects((bridge as any).call("session", "click", click.args), /not available/, mode); // MCP path
  }
  bridge.mode = "read";
  assert.equal((await post(env, { sessionId: "session", tool: "highlight_elements", args: { refs: [] } })).status, 400);
  assert.equal(sent.length, 0);
});

test("act mode needs an Allow for each mutating call; dry run needs none and never asks the page to act", async () => {
  const calls: Record<string, unknown>[] = [];
  const bridge: BrowserBridge = new BrowserBridge(msg => { if (msg.type === "tool_call") { calls.push({ tool: msg.tool, ...msg.args }); queueMicrotask(() => bridge.result(msg.callId, true, { ok: 1 })); } }, () => true);
  const call = (tool: string, args: object) => (bridge as any).call("s", tool, args);
  bridge.attachTabs("s", [7]);
  bridge.mode = "act";
  await assert.rejects(call("click", { ref: "3", tabId: 7 }), /not approved/);
  bridge.grant("s", "click", { ref: "3", tabId: 7 });
  await assert.rejects(call("click", { ref: "4", tabId: 7 }), /not approved/); // an Allow covers the call the card showed
  assert.deepEqual(await call("click", { ref: "3", tabId: 7 }), { ok: 1 });
  await assert.rejects(call("click", { ref: "3", tabId: 7 }), /not approved/); // used up: no "always"
  bridge.grant("s", "type"); // an adapter that did not say what it asks about
  assert.deepEqual(await call("type", { ref: "1", text: "x", tabId: 7 }), { ok: 1 });
  await assert.rejects(call("click", { ref: "3", tabId: 9 }), /not attached/);
  assert.deepEqual(await call("scroll", { direction: "down", tabId: 7 }), { ok: 1 }); // not mutating
  bridge.cancelSession("s"); bridge.grant("s", "click");
  bridge.cancelSession("s"); // a stopped turn forgets its Allows
  await assert.rejects(call("click", { ref: "3", tabId: 7 }), /not approved/);

  bridge.mode = "dryrun"; calls.length = 0;
  await call("click", { ref: "3", tabId: 7 });
  assert.equal(calls.length, 1); assert.equal(calls[0].dryRun, true);
});

test("an action nobody asked about waits for its card, and a late Allow counts for the same call made again", async t => {
  const alive = setInterval(() => {}, 1_000); t.after(() => clearInterval(alive)); // the wait does not keep a process up by itself
  let acted = 0, cards = 0, answer!: (ok: boolean) => void;
  const bridge: BrowserBridge = new BrowserBridge(msg => { if (msg.type === "tool_call") { acted++; queueMicrotask(() => bridge.result(msg.callId, true, { ok: 1 })); } }, () => true);
  const click = () => (bridge as any).call("s", "click", { ref: "3", tabId: 7 });
  bridge.attachTabs("s", [7]);
  bridge.mode = "act"; bridge.askWaitMs = 20;
  bridge.askToAct = () => { cards++; return new Promise(resolve => { answer = resolve; }); };
  await assert.rejects(click(), /still on the user's screen/);
  await assert.rejects(click(), /still on the user's screen/);
  assert.deepEqual([cards, acted], [1, 0]); // the same card, not a second one
  answer(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(await click(), { ok: 1 });
  bridge.askWaitMs = 5_000;
  const denied = click(); await new Promise(resolve => setImmediate(resolve)); answer(false);
  await assert.rejects(denied, /not approved/);
  const switched = click(); await new Promise(resolve => setImmediate(resolve)); bridge.mode = "guide"; answer(true);
  await assert.rejects(switched, /not approved/); // Act was turned off while the card waited
  assert.equal(acted, 1);
});

test("a tab the agent opens is attached to the chat", async () => {
  const bridge: BrowserBridge = new BrowserBridge(msg => { if (msg.type === "tool_call") queueMicrotask(() => bridge.result(msg.callId, true, msg.tool === "navigate" ? { tabId: 41 } : { text: "ok" })); }, () => true);
  const call = (tool: string, args: object) => (bridge as any).call("s", tool, args);
  bridge.mode = "act";
  await assert.rejects(call("get_page_text", { tabId: 41 }), /not attached/);
  bridge.grant("s", "navigate");
  assert.deepEqual(await call("navigate", { url: "https://a.test/" }), { tabId: 41 }); // no tabId: opens a new tab
  assert.deepEqual(await call("get_page_text", { tabId: 41 }), { text: "ok" });
  bridge.grant("s", "navigate");
  await assert.rejects(call("navigate", { url: "https://a.test/", tabId: 99 }), /not attached/); // loading into a tab needs it attached
});
