import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { LoopGuard } from "../src/loop-guard.js";
import { BrowserBridge } from "../src/browser-mcp.js";
import type { HelperToPanel } from "../../shared/protocol.js";

function post(env: Record<string, string>, body: unknown, token = env.AI_SIDE_PANEL_TOKEN): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: "127.0.0.1", port: Number(env.AI_SIDE_PANEL_PORT), path: "/call", method: "POST", headers: { Authorization: `Bearer ${token}` } }, res => {
      let data = ""; res.setEncoding("utf8"); res.on("data", chunk => { data += chunk; });
      res.on("end", () => resolve({ status: res.statusCode!, body: data })); res.on("error", reject);
    });
    req.on("error", reject); req.end(JSON.stringify(body));
  });
}

test("repeated equivalent calls hint once on the third identical result and ignore key order", () => {
  const guard = new LoopGuard();
  const res = { ok: true as const, result: { text: "unchanged", meta: { a: 1, b: 2 } } };
  assert.equal(guard.observe("s", "get_page_text", { tabId: 1, offset: 0 }, res), undefined);
  assert.equal(guard.observe("s", "get_page_text", { offset: 0, tabId: 1 }, { ok: true, result: { meta: { b: 2, a: 1 }, text: "unchanged" } }), undefined);
  const hint = guard.observe("s", "get_page_text", { tabId: 1, offset: 0 }, res);
  assert.ok(hint);
  assert.match(hint, /3 times/);
  assert.match(hint, /different source, query, range, or method/i);
  assert.equal(guard.observe("s", "get_page_text", { tabId: 1, offset: 0 }, res), undefined);
  // Another session has an independent ledger.
  assert.equal(guard.observe("other", "get_page_text", { tabId: 1, offset: 0 }, res), undefined);
});

test("pagination with increasing offsets never triggers", () => {
  const guard = new LoopGuard();
  for (let i = 0; i < 10; i++) {
    assert.equal(guard.observe("s", "get_page_text", { tabId: 1, offset: i * 1000 }, { ok: true, result: { text: "same" } }), undefined);
  }
});

test("changing results reset the repeat counter", () => {
  const guard = new LoopGuard();
  const args = { tabId: 1 };
  assert.equal(guard.observe("s", "get_page_text", args, { ok: true, result: { text: "v1" } }), undefined);
  assert.equal(guard.observe("s", "get_page_text", args, { ok: true, result: { text: "v1" } }), undefined);
  assert.equal(guard.observe("s", "get_page_text", args, { ok: true, result: { text: "v2" } }), undefined);
  assert.equal(guard.observe("s", "get_page_text", args, { ok: true, result: { text: "v2" } }), undefined);
  const hint = guard.observe("s", "get_page_text", args, { ok: true, result: { text: "v2" } });
  assert.ok(hint);
  assert.match(hint, /3 times/);
});

test("identical calls across different turns never trigger", () => {
  const guard = new LoopGuard();
  for (let turn = 0; turn < 5; turn++) {
    guard.beginTurn("s");
    assert.equal(guard.observe("s", "get_page_text", { tabId: 1 }, { ok: true, result: { text: "same" } }), undefined);
  }
});

test("endSession clears the session ledger", () => {
  const guard = new LoopGuard();
  const args = { tabId: 1 };
  const res = { ok: true as const, result: { text: "same" } };
  assert.equal(guard.observe("s", "get_page_text", args, res), undefined);
  assert.equal(guard.observe("s", "get_page_text", args, res), undefined);
  guard.endSession("s");
  assert.equal(guard.observe("s", "get_page_text", args, res), undefined);
  assert.equal(guard.observe("s", "get_page_text", args, res), undefined);
  assert.ok(guard.observe("s", "get_page_text", args, res));
});

test("empty searches hint after three zero-match results across search tools", () => {
  const guard = new LoopGuard();
  assert.equal(guard.observe("s", "find_in_page", { tabId: 1, query: "alpha" }, { ok: true, result: { tabId: 1, matches: [{ offset: 1 }], coverage: { status: "complete" } } }), undefined);
  assert.equal(guard.observe("s", "doc_search", { query: "hit" }, { ok: true, result: [{ page: 1, snippet: "hit" }] }), undefined);
  assert.equal(guard.observe("s", "search_history", { query: "hit" }, { ok: true, result: [{ title: "A", url: "https://a.test", lastVisitTime: 1 }] }), undefined);
  assert.equal(guard.observe("s", "find_in_page", { tabId: 1, query: "one" }, { ok: true, result: { tabId: 1, matches: [], coverage: { status: "partial", complete: false } } }), undefined);
  assert.equal(guard.observe("s", "doc_search", { query: "two" }, { ok: true, result: [] }), undefined);
  const hint = guard.observe("s", "search_history", { query: "three" }, { ok: true, result: [] });
  assert.ok(hint);
  assert.match(hint, /partial coverage/i);
  assert.match(hint, /not found in what was searched/i);
  assert.equal(guard.observe("s", "doc_search", { query: "four" }, { ok: true, result: [] }), undefined);
});

test("repeated identical empty search escalates to repeat hint only on the fourth call", () => {
  const guard = new LoopGuard();
  const args = { query: "missing" };
  const res = { ok: true as const, result: [] };
  assert.equal(guard.observe("s", "doc_search", args, res), undefined);
  assert.equal(guard.observe("s", "doc_search", args, res), undefined);
  const emptyHint = guard.observe("s", "doc_search", args, res);
  assert.ok(emptyHint);
  assert.match(emptyHint, /coverage/i);
  const repeatHint = guard.observe("s", "doc_search", args, res);
  assert.ok(repeatHint);
  assert.match(repeatHint, /4 times/);
  assert.equal(guard.observe("s", "doc_search", args, res), undefined);
});

test("navigation failures hint at two failures for the same host or three total", () => {
  const sameHost = new LoopGuard();
  assert.equal(sameHost.observe("s", "navigate", { url: "https://Example.COM/a" }, { ok: false, error: "net::ERR_FAILED" }), undefined);
  const hostHint = sameHost.observe("s", "navigate", { url: "https://example.com/b" }, { ok: false, error: "net::ERR_FAILED" });
  assert.ok(hostHint);
  assert.match(hostHint, /Stop retrying that page/i);
  // Third failure on the same host does not double-fire.
  assert.equal(sameHost.observe("s", "navigate", { url: "https://example.com/c" }, { ok: false, error: "net::ERR_FAILED" }), undefined);
  // A failure on a different host reaches three total failures in the turn.
  const totalAfterHost = sameHost.observe("s", "navigate", { url: "https://other.test/" }, { ok: false, error: "net::ERR_FAILED" });
  assert.ok(totalAfterHost);
  assert.match(totalAfterHost, /Stop retrying that page/i);

  const distinct = new LoopGuard();
  assert.equal(distinct.observe("s", "navigate", { url: "https://a.test/" }, { ok: false, error: "timeout" }), undefined);
  assert.equal(distinct.observe("s", "navigate", { url: "https://b.test/" }, { ok: false, error: "timeout" }), undefined);
  const totalHint = distinct.observe("s", "navigate", { url: "https://c.test/" }, { ok: false, error: "timeout" });
  assert.ok(totalHint);
  assert.match(totalHint, /3 navigation attempts failed/i);
  assert.equal(distinct.observe("s", "navigate", { url: "https://d.test/" }, { ok: false, error: "timeout" }), undefined);
});

test("stale element reference errors hint once after two occurrences", () => {
  const guard = new LoopGuard();
  const messages = [
    "Element 4 is no longer on the page, so nothing was done. The page changed: call get_accessibility_tree again for current refs.",
    'Element 4 changed: it was "Save", now it is "Delete". Nothing was done; call get_accessibility_tree again.',
    "Element 4 was never shown by get_accessibility_tree. Read the tree first and use a ref from it.",
    "Read the page with get_accessibility_tree first; refs come from it (and are lost when the page reloads).",
  ];
  assert.equal(guard.observe("s", "click", { ref: "4" }, { ok: false, error: messages[0] }), undefined);
  const hint = guard.observe("s", "type", { ref: "4", text: "x" }, { ok: false, error: messages[1] });
  assert.ok(hint);
  assert.match(hint, /get_accessibility_tree/);
  assert.match(hint, /ask the user/i);
  assert.equal(guard.observe("s", "scroll", { ref: "4" }, { ok: false, error: messages[2] }), undefined);
  assert.equal(guard.observe("s", "click", { ref: "4" }, { ok: false, error: messages[3] }), undefined);
});

test("unavailable tools hint once per tool per turn", () => {
  const guard = new LoopGuard();
  const modeErr = 'The tool "click" is not available: the user\'s mode is Guide, and acting on pages needs Dry run or Act mode. Tell the user what you would do instead; don\'t try another way to do it.';
  const clickHint = guard.observe("s", "click", { ref: "1" }, { ok: false, error: modeErr });
  assert.ok(clickHint);
  assert.match(clickHint, /do not retry/i);
  assert.match(clickHint, /turn on/i);
  assert.doesNotMatch(clickHint, /another permitted tool/i);
  assert.equal(guard.observe("s", "click", { ref: "2" }, { ok: false, error: modeErr }), undefined);

  const shotHint = guard.observe("s", "screenshot", { tabId: 1 }, { ok: false, error: "screenshot is not available: this model does not take images." });
  assert.ok(shotHint);
  assert.match(shotHint, /do not retry/i);
  assert.equal(guard.observe("s", "screenshot", { tabId: 1 }, { ok: false, error: "screenshot is not available: this model does not take images." }), undefined);

  const findHint = guard.observe("s", "find_in_page", { tabId: 1, query: "x" }, { ok: false, error: "find_in_page is not available in the loaded browser extension." });
  assert.ok(findHint);
  assert.match(findHint, /unavailable/i);
  assert.equal(guard.observe("s", "find_in_page", { tabId: 1, query: "y" }, { ok: false, error: "find_in_page is not available in the loaded browser extension." }), undefined);
});

test("user refusals and takeover errors only emit stop-and-ask and never suggest retrying", () => {
  const errors = [
    ["click", "The user has not approved this action. Each click, entry and page load needs their Allow; ask in words what you want to do, then wait for their answer."],
    ["type", "The user took over this tab; ask them before continuing."],
    ["navigate", "The user doesn't allow the AI to act on bank.example."],
    ["scroll", "User refused the action."],
  ] as const;
  const guard = new LoopGuard();
  for (const [tool, error] of errors) {
    const hint = guard.observe("s", tool, { url: "https://bank.example/pay" }, { ok: false, error });
    assert.ok(hint, tool);
    assert.match(hint, /stop and ask the user/i);
    assert.doesNotMatch(hint, /try again|retry|different|another/i);
    assert.equal(guard.observe("s", tool, { url: "https://bank.example/pay" }, { ok: false, error }), undefined);
  }
  // Refusal did not count as a navigation failure.
  assert.equal(guard.observe("s", "navigate", { url: "https://bank.example/pay" }, { ok: false, error: "net::ERR_FAILED" }), undefined);
});

test("highlight_elements and internal helper tools are ignored", () => {
  const guard = new LoopGuard();
  for (const tool of ["highlight_elements", "fetch_document", "describe_action"]) {
    for (let i = 0; i < 4; i++) {
      assert.equal(guard.observe("s", tool, { refs: ["1"] }, { ok: true, result: { ok: true } }), undefined);
    }
    assert.equal(guard.observe("s", tool, { refs: ["1"] }, { ok: false, error: `The tool "${tool}" is not available in Look only mode.` }), undefined);
  }
});

test("ledger stays bounded at 200 entries and stores no raw args, URLs or page text", () => {
  const guard = new LoopGuard();
  const secretArg = "SECRET_ARG_VALUE_987";
  const secretUrl = "https://private-host-987.example/secret-path";
  const secretText = "CONFIDENTIAL_PAGE_TEXT_987";

  guard.observe("s", "get_page_text", { tabId: 0, note: secretArg }, { ok: true, result: { text: secretText } });
  guard.observe("s", "get_page_text", { tabId: 0, note: secretArg }, { ok: true, result: { text: secretText } });
  guard.observe("s", "navigate", { url: secretUrl }, { ok: false, error: "net::ERR_FAILED" });

  const dump = JSON.stringify((guard as any).sessions, (_k, v) =>
    v instanceof Map ? [...v.entries()] : v instanceof Set ? [...v.values()] : v);
  assert.ok(!dump.includes(secretArg));
  assert.ok(!dump.includes("private-host-987"));
  assert.ok(!dump.includes(secretText));

  // Add 200 more distinct entries so tabId: 0 is evicted from the 200-entry cap.
  for (let i = 1; i <= 200; i++) {
    assert.equal(guard.observe("s", "get_page_text", { tabId: i }, { ok: true, result: { text: `p${i}` } }), undefined);
  }
  assert.equal(guard.observe("s", "get_page_text", { tabId: 0, note: secretArg }, { ok: true, result: { text: secretText } }), undefined);
  assert.equal(guard.observe("s", "get_page_text", { tabId: 0, note: secretArg }, { ok: true, result: { text: secretText } }), undefined);
  assert.ok(guard.observe("s", "get_page_text", { tabId: 0, note: secretArg }, { ok: true, result: { text: secretText } }));
});

test("bridge /call returns unchanged results until third identical get_page_text call", async t => {
  const sent: HelperToPanel[] = [];
  const bridge: BrowserBridge = new BrowserBridge(msg => {
    sent.push(msg);
    if (msg.type === "tool_call") {
      const value = msg.tool === "search_history" ? [] : { text: "same page" };
      queueMicrotask(() => bridge.result(msg.callId, true, value));
    }
  }, id => id === "session");
  bridge.attachTabs("session", [1]);
  await bridge.start();
  t.after(() => bridge.close());
  const env = Object.fromEntries(bridge.env("session").map(e => [e.name, e.value]));

  const pageCall = { sessionId: "session", tool: "get_page_text", args: { tabId: 1 } };
  const r1 = JSON.parse((await post(env, pageCall)).body);
  const r2 = JSON.parse((await post(env, pageCall)).body);
  const r3 = JSON.parse((await post(env, pageCall)).body);
  const r4 = JSON.parse((await post(env, pageCall)).body);
  assert.deepEqual(r1, { ok: true, result: { text: "same page" } });
  assert.deepEqual(r2, { ok: true, result: { text: "same page" } });
  assert.equal(r3.ok, true);
  assert.equal(r3.result.text, "same page");
  assert.match(r3.result.loopHint, /3 times/);
  assert.deepEqual(r4, { ok: true, result: { text: "same page" } });

  // beginTurn resets the ledger for the next turn.
  bridge.beginTurn("session");
  assert.deepEqual(JSON.parse((await post(env, pageCall)).body), { ok: true, result: { text: "same page" } });
  assert.deepEqual(JSON.parse((await post(env, pageCall)).body), { ok: true, result: { text: "same page" } });

  // Array results wrap as { items, loopHint } only when a hint fires.
  bridge.beginTurn("session");
  const search = (query: string) => post(env, { sessionId: "session", tool: "search_history", args: { query } });
  assert.deepEqual(JSON.parse((await search("one")).body), { ok: true, result: [] });
  assert.deepEqual(JSON.parse((await search("two")).body), { ok: true, result: [] });
  const s3 = JSON.parse((await search("three")).body);
  assert.equal(s3.ok, true);
  assert.deepEqual(s3.result.items, []);
  assert.match(s3.result.loopHint, /coverage/i);

  // Pre-guarded mode rejection on /call attaches Pattern 5 hint once per tool per turn.
  bridge.mode = "guide";
  const click = { sessionId: "session", tool: "click", args: { ref: "1", tabId: 1 } };
  const c1 = await post(env, click);
  const c2 = await post(env, click);
  assert.equal(c1.status, 400);
  assert.equal(c2.status, 400);
  assert.match(JSON.parse(c1.body).error, /Loop guard:/);
  assert.doesNotMatch(JSON.parse(c2.body).error, /Loop guard:/);
  assert.ok(sent.every(m => m.type === "tool_call" && m.tool !== "click"));
});

test("bridge out-of-band hint keeps original result shape and cancelSession(ended) clears ledger", async () => {
  const bridge: BrowserBridge = new BrowserBridge(msg => {
    if (msg.type === "tool_call") queueMicrotask(() => bridge.result(msg.callId, true, { text: "ok" }));
  }, () => true);
  bridge.attachTabs("s", [1]);
  const hints: string[] = [];
  const call = () => (bridge as any).call("s", "get_page_text", { tabId: 1 }, undefined, (h: string) => hints.push(h));
  assert.deepEqual(await call(), { text: "ok" });
  assert.deepEqual(await call(), { text: "ok" });
  assert.equal(hints.length, 0);
  assert.deepEqual(await call(), { text: "ok" });
  assert.equal(hints.length, 1);
  assert.match(hints[0], /3 times/);

  bridge.cancelSession("s", true);
  bridge.attachTabs("s", [1]); // ending the session also detaches its tabs
  hints.length = 0;
  assert.deepEqual(await call(), { text: "ok" });
  assert.deepEqual(await call(), { text: "ok" });
  assert.equal(hints.length, 0);
});

test("clicking Next or Load more repeatedly is not a loop, even when each result looks the same", () => {
  const guard = new LoopGuard();
  const same = { ok: true as const, result: { done: 'Clicked button "Load more"', effect: { verified: false, changes: [] } } };
  for (let i = 0; i < 6; i += 1) assert.equal(guard.observe("s", "click", { tabId: 1, ref: "7" }, same), undefined);
  for (let i = 0; i < 4; i += 1) assert.equal(guard.observe("s", "type", { tabId: 1, ref: "3", text: "a" }, same), undefined);
});
