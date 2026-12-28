// Fake ACP agent for the e2e suite (raw JSON-RPC over stdio, same wire format as helper/test/stub-agent.ts).
// Usage (set per provider in config.json): node stub-agent.mjs <provider> <log.jsonl> [flag[=value],...]
//   flags: auth (session/new needs authenticate first), delay-init=ms, delay-new=ms, delay-resume=ms,
//          no-image, no-context, load (session/load instead of session/resume), stdio (no HTTP MCP),
//          exit-on-new, signin-url=URL, delay-set=ms, no-close (do not advertise session/close), delay-prompt=ms (before the first reply chunk),
//          replies=FILE (canned answers, for the store pictures), model=NAME (shown for the first model),
//          no-system-prompt (do not advertise ACP systemPrompt: the helper then puts its guide in the first turn)
// The prompt text selects behaviour (see the `switch` in session/prompt). Everything the agent receives is appended
// to <log.jsonl> so tests can assert on what actually reached the model.
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const [, , provider = "claude", log, flagArg = ""] = process.argv;
const flags = Object.fromEntries(flagArg.split(",").filter(Boolean).map(f => { const [k, ...v] = f.split("="); return [k, v.join("=") || true]; }));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const record = rec => log && appendFileSync(log, JSON.stringify({ ...rec, t: Date.now(), pid: process.pid, provider }) + "\n");
record({ method: "launch" });

const sessionDir = join(dirname(log), `sessions-${provider}`);
mkdirSync(sessionDir, { recursive: true });
const sessions = new Map(); // sessionId -> { mcp, options }
const cancelled = new Set();
const pending = new Map();
let seq = 1000;
let authenticated = !flags.auth;
let expired = false; // #expire: the sign-in runs out mid-chat, until authenticate (or a new process)

const send = m => process.stdout.write(JSON.stringify(m) + "\n");
const update = (sessionId, u) => send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: u } });
const text = (sessionId, t) => update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: t } });
const call = (method, params) => new Promise(resolve => { const id = seq++; pending.set(id, resolve); send({ jsonrpc: "2.0", id, method, params }); });

const initialOptions = () => [
  { id: "model", name: "Model", category: "model", type: "select", currentValue: `${provider}-small`,
    options: [{ value: `${provider}-small`, name: flags.model || `${provider} small` }, { value: `${provider}-large`, name: `${provider} large` }] },
  { id: "effort", name: "Effort", category: "thought_level", type: "select", currentValue: "low",
    options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] },
  { id: "fast", name: "Fast mode", category: "model_config", type: "select", currentValue: "off",
    options: [{ value: "on", name: "On" }, { value: "off", name: "Off" }] },
];
const persist = (id) => writeFileSync(join(sessionDir, id + ".json"), JSON.stringify(sessions.get(id).options));

// Streams chunks with a delay; stops early (returns false) when the helper sent session/cancel.
async function stream(sessionId, chunks, delay = 0) {
  for (const chunk of chunks) {
    if (cancelled.has(sessionId)) return false;
    text(sessionId, chunk);
    if (delay) await sleep(delay);
  }
  return !cancelled.has(sessionId);
}
const chunked = (s, n) => s.match(new RegExp(`[\\s\\S]{1,${n}}`, "g")) ?? [];

const MARKDOWN = [
  "# Heading One", "", "Some **bold** text, *italic* text and `inline code`.", "",
  "- first item", "- second item", "", "```js", "const answer = 42;", "```", "",
  "Inline math $a^2+b^2=c^2$ and display math:", "", "$$\\int_0^1 x\\,dx = \\tfrac{1}{2}$$", "", "A [link](https://example.com/x) ends it.",
].join("\n");

async function mcpCall(sessionId, tool, args) {
  const spec = sessions.get(sessionId).mcp;
  const client = new Client({ name: "e2e-stub", version: "1.0.0" });
  try {
    if ("command" in spec) await client.connect(new StdioClientTransport({ command: spec.command, args: spec.args, env: Object.fromEntries(spec.env.map(e => [e.name, e.value])), stderr: "pipe" }));
    else await client.connect(new StreamableHTTPClientTransport(new URL(spec.url), { requestInit: { headers: Object.fromEntries(spec.headers.map(h => [h.name, h.value])) } }));
    const listing = await client.listTools();
    record({ method: "mcp/tools", tools: listing.tools.map(t => t.name) });
    return await client.callTool({ name: tool, arguments: args });
  } finally { await client.close(); }
}

async function prompt(sessionId, blocks) {
  let body = blocks.filter(b => b.type === "text").map(b => b.text).join("\n");
  cancelled.delete(sessionId);
  if (flags.replies) { // [[question, answer or #command], ...]; read per prompt because a command can need a ref from the page
    const reply = JSON.parse(readFileSync(flags.replies, "utf8")).findLast(([question]) => body.includes(question))?.[1];
    if (reply?.startsWith("#")) body = reply;
    else if (reply) { text(sessionId, reply); return "end_turn"; }
  }
  if (flags["delay-prompt"]) await sleep(Number(flags["delay-prompt"]));
  if (body.includes("#stream-perf")) {
    const start = Date.now();
    let sent = 0;
    while (sent < 320) {
      if (cancelled.has(sessionId)) return "cancelled";
      // Windows timers can wake every ~15 ms; catch up to keep the requested chunk rate.
      while (sent < 320 && sent * 1000 / 150 <= Date.now() - start) {
        text(sessionId, "0123456789abcdef".repeat(4)); sent++;
      }
      if (sent < 320) await sleep(1);
    }
    record({ method: "stream-end", chunks: 320, bytes: 20480, elapsed: Date.now() - start });
    return "end_turn";
  }
  let m;
  if (body.includes("#die")) process.exit(3);
  if (body.includes("[Watch check]")) { text(sessionId, /Grade: \d+/.test(body) ? "MET: the grade is posted" : "NOT MET"); return "end_turn"; } // watch-tab: met once the page shows a numeric grade
  // #bulk:<kind>:<KB>: one very large answer, 2 KB at a time, about 400 KB/s. #steps:<n>: a turn with that many tool steps.
  if ((m = /#bulk:(\w+):(\d+)/.exec(body))) {
    const piece = { prose: "Some **bold** words with `code` and $x_1^2$ in an ordinary paragraph that wraps.\n\n", paragraph: "one endless paragraph without a break ", code: "const value = compute(1, 2); // a line\n", table: "| cell | another cell | $x^2$ |\n", list: "- item with **bold**\n" }[m[1]];
    const head = { code: "```js\n", table: "| A | B | C |\n|---|---|---|\n" }[m[1]] ?? "", size = m[2] * 1024;
    const full = head + piece.repeat(Math.ceil(size / piece.length)) + (m[1] === "code" ? "```\n" : "\n") + "\nEND-OF-BULK";
    return (await stream(sessionId, chunked(full, 2048), 5)) ? "end_turn" : "cancelled";
  }
  if ((m = /#steps:(\d+)/.exec(body))) {
    for (let i = 1; i <= m[1]; i++) {
      update(sessionId, { sessionUpdate: "tool_call", toolCallId: `step-${i}`, title: `Step ${i}`, status: "in_progress", kind: "read" });
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: `step-${i}`, status: "completed" });
      text(sessionId, `Step ${i} is done. `);
      if (i % 10 === 0) await sleep(5);
    }
    text(sessionId, "END-OF-STEPS");
    return "end_turn";
  }
  if (body.includes("#slow")) {
    update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "pondering" } });
    return (await stream(sessionId, Array.from({ length: 50 }, (_, i) => `tick${i} `), 100)) ? "end_turn" : "cancelled";
  }
  // #progress: a step of a multi-step task, ending with the task-progress note the guide asks for (task-state.js strips it).
  if (body.includes("#progress")) { text(sessionId, "Read plan A.\n\n```task-progress\ndone: read plan A\nopen: plan B\nnext: read plan B pricing\n```"); return "end_turn"; }
  if (body.includes("#table")) { text(sessionId, "| Task | Due | Notes |\n|---|---|---|\n| Essay, part 1 | March 5, 2027 | 5%, \"final\" |\n| =Quiz | 2027-03-09 | $x^2$ |\n| Lab | 03/04/2027 | skipped |\n\nPlain:\n\n| Name | Score |\n|---|---|\n| Ana | 9 |"); return "end_turn"; }
  if (body.includes("#md")) return (await stream(sessionId, chunked(MARKDOWN, 11), 15)) ? "end_turn" : "cancelled";
  if (body.includes("#xss")) { text(sessionId, 'x <img src=x onerror="window.__pwn=1"> <script>window.__pwn=2</script> [bad](javascript:window.__pwn=3) $\\href{javascript:window.__pwn=4}{y}$ $\\includegraphics{http://127.0.0.1:1/x.png}$ end'); return "end_turn"; }
  if (body.includes("#cite-two-docs")) {
    const docIds = [...new Set(
      blocks
        .filter(b => b.type === "resource" && typeof b.resource?.uri === "string")
        .map(b => /^file:\/\/\/documents\/([0-9a-f]{64})(?:\/|$)/i.exec(b.resource.uri)?.[1])
        .filter(Boolean)
    )];
    if (docIds.length < 2) {
      text(sessionId, `expected at least 2 document resource URIs, got ${docIds.length}`);
      return "end_turn";
    }
    const [first, second] = docIds;
    text(sessionId, `First doc [p. 2 | d-${first.slice(0, 12)}]; second doc [p. 2 | d-${second.slice(0, 12)}]; bare ambiguity control [p. 2].`);
    return "end_turn";
  }
  if (body.includes("#compare-evidence")) {
    const pages = [...body.matchAll(/<page\s+tabId="(\d+)"([^>]*)>([\s\S]*?)<\/page>/g)].map(match => ({
      tabId: match[1],
      attrs: match[2],
      content: match[3],
    }));
    const alpha = pages.find(p => /alpha\.html/i.test(p.attrs) || p.content.includes("E2E-MARKER-ALPHA"));
    const beta = pages.find(p => /beta\.html/i.test(p.attrs) || p.content.includes("E2E-MARKER-BETA"));
    const docId = blocks
      .filter(b => b.type === "resource" && typeof b.resource?.uri === "string")
      .map(b => /^file:\/\/\/documents\/([0-9a-f]{64})(?:\/|$)/i.exec(b.resource.uri)?.[1])
      .find(Boolean);
    if (!alpha || !beta) {
      text(sessionId, `expected alpha and beta <page> blocks, got ${pages.map(p => p.tabId).join(",") || "none"}`);
      return "end_turn";
    }
    const alphaAlias = `w-${alpha.tabId}`;
    const betaAlias = `w-${beta.tabId}`;
    const unknownAlias = `w-${pages.reduce((max, p) => Math.max(max, Number(p.tabId)), 999998) + 1}`;
    const rows = [
      "| Aspect | Alpha | Beta | Unknown |",
      "|---|---|---|---|",
      `| Evidence | [${alphaAlias}: quick brown fox] | [${betaAlias}: five dozen liquor jugs] | [${unknownAlias}: phantom phrase] |`,
    ];
    if (docId) rows.push("| PDF | Convex sets [p. 3] | SVM [p. 4] | — |");
    text(sessionId, rows.join("\n"));
    return "end_turn";
  }
  if (body.includes("#cite")) { text(sessionId, "Convex sets are defined on [p. 3]; the SVM margin is on [p. 4]."); return "end_turn"; }
  if (body.includes("#attach")) {
    text(sessionId, "attachments: " + JSON.stringify(blocks.slice(1).map(b => b.type === "image" ? { type: "image", mime: b.mimeType, bytes: Buffer.from(b.data, "base64").length } :
      b.type === "resource" ? { type: "resource", mime: b.resource.mimeType, uri: b.resource.uri, text: b.resource.text?.slice(0, 200), bytes: b.resource.blob ? Buffer.from(b.resource.blob, "base64").length : undefined } : { type: b.type })));
    return "end_turn";
  }
  // #calls:<tool>:[{json},...]: one turn calling the tool once per argument object, in order; reports which results carried a loop-guard hint.
  if ((m = /#calls:(\w+):(\[.*\])/.exec(body))) {
    const hints = [];
    for (const [i, args] of JSON.parse(m[2]).entries()) {
      update(sessionId, { sessionUpdate: "tool_call", toolCallId: `c${i}`, title: `aisp_browser: ${m[1]}`, status: "in_progress" });
      let out;
      try { out = (await mcpCall(sessionId, m[1], args)).content.map(c => c.text ?? "").join("\n"); } catch (e) { out = e.message; }
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: `c${i}`, status: "completed" });
      if (out.includes("Loop guard")) hints.push(i + 1);
    }
    text(sessionId, `calls-done; loop-guard hints on calls: ${hints.join(",") || "none"}`);
    return "end_turn";
  }
  // #run:[[tool, {json}],...]|answer: several browser tools in one turn, then the answer (for the store pictures).
  if ((m = /#run:(\[\[.*?\]\])\|([\s\S]*)$/.exec(body))) {
    for (const [i, [tool, args]] of JSON.parse(m[1]).entries()) {
      update(sessionId, { sessionUpdate: "tool_call", toolCallId: `r${i}`, title: `mcp__aisp_browser__${tool}`, status: "in_progress" });
      const out = await mcpCall(sessionId, tool, args);
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: `r${i}`, status: out.isError ? "failed" : "completed" });
    }
    text(sessionId, m[2]);
    return "end_turn";
  }
  // #act:<tool>:{json}: like #mcp, but asks permission first (with the call's arguments, as a real adapter does) and acts only if allowed.
  if ((m = /#(mcp|act):(\w+):(\{.*\})/.exec(body))) {
    m.splice(1, 1);
    if (/#act:/.test(body)) {
      const reply = await call("session/request_permission", { sessionId, toolCall: { toolCallId: "tc1", title: `mcp__aisp_browser__${m[1]}`, rawInput: JSON.parse(m[2]) }, options: [
        { optionId: "allow", kind: "allow_once", name: "Allow" }, { optionId: "deny", kind: "reject_once", name: "Reject" }] });
      if (!(reply.outcome.outcome === "selected" && reply.outcome.optionId === "allow")) {
        text(sessionId, "perm-outcome: " + (reply.outcome.outcome === "selected" ? reply.outcome.optionId : reply.outcome.outcome));
        return "end_turn";
      }
    }
    update(sessionId, { sessionUpdate: "tool_call", toolCallId: "tc1", title: `aisp_browser: ${m[1]}`, status: "in_progress" });
    let out;
    try {
      const reply = await mcpCall(sessionId, m[1], JSON.parse(m[2]));
      for (const c of reply.content) if (c.type === "image") record({ method: "mcp/image", mimeType: c.mimeType, data: c.data });
      out = (reply.isError ? "mcp-error: " : "mcp-result: ") + reply.content.map(c => c.type === "image" ? `[image ${c.mimeType}]` : c.text).join("\n");
    } catch (e) { out = "mcp-failure: " + e.message; }
    update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "tc1", status: out.startsWith("mcp-result") ? "completed" : "failed" });
    text(sessionId, out);
    return "end_turn";
  }
  if ((m = /#perm:(\w+):(aisp|bash)/.exec(body))) {
    const toolCall = m[2] === "aisp" ? { toolCallId: "p1", title: `mcp__aisp_browser__${m[1]}` } : { toolCallId: "p1", title: "Run bash command" };
    const reply = await call("session/request_permission", { sessionId, toolCall, options: [
      { optionId: "allow", kind: "allow_once", name: "Allow" }, { optionId: "deny", kind: "reject_once", name: "Reject" }] });
    text(sessionId, "perm-outcome: " + (reply.outcome.outcome === "selected" ? reply.outcome.optionId : reply.outcome.outcome));
    return "end_turn";
  }
  // Default: a thought + tool line + echo of the whole prompt text, in two chunks.
  update(sessionId, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } });
  update(sessionId, { sessionUpdate: "tool_call", toolCallId: "t1", title: "Read page", status: "in_progress" });
  update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" });
  const opt = id => sessions.get(sessionId).options.find(o => o.id === id)?.currentValue;
  text(sessionId, `echo(${provider} ${opt("model")} ${opt("effort")}): ` + body); text(sessionId, " [done]");
  return "end_turn";
}

async function handle(m) {
  if (m.method) record({ method: m.method, params: m.params });
  if (!m.method) { pending.get(m.id)?.(m.result); pending.delete(m.id); return; }
  if (m.method === "session/cancel") { cancelled.add(m.params.sessionId); return; }
  let result = {};
  switch (m.method) {
    case "initialize":
      if (flags["delay-init"]) await sleep(Number(flags["delay-init"]));
      result = { protocolVersion: 1, authMethods: [{ id: "chat-gpt", name: "ChatGPT" }, { id: "oauth-personal", name: "Google" }], agentCapabilities: {
        mcpCapabilities: flags.stdio ? undefined : { http: true, sse: false }, loadSession: true,
        sessionCapabilities: { ...(flags.load ? {} : { resume: {} }), ...(flags["no-close"] ? {} : { close: {} }), ...(flags["no-system-prompt"] ? {} : { systemPrompt: {} }) },
        promptCapabilities: { image: !flags["no-image"], audio: false, embeddedContext: !flags["no-context"] } } };
      break;
    case "authenticate":
      process.stderr.write(`Sign in: ${flags["signin-url"] || "https://signin.example.test/auth?x=1"}\n`);
      await sleep(150);
      authenticated = true; expired = false; break;
    case "session/new": {
      if (flags["delay-new"]) await sleep(Number(flags["delay-new"]));
      if (flags["exit-on-new"]) process.exit(4);
      if (!authenticated || expired) { send({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "Authentication required" } }); return; }
      const sessionId = randomUUID();
      sessions.set(sessionId, { mcp: m.params.mcpServers[0], options: initialOptions() });
      persist(sessionId);
      result = { sessionId, configOptions: sessions.get(sessionId).options }; break;
    }
    case "session/resume": case "session/load": {
      if (flags["delay-resume"]) await sleep(Number(flags["delay-resume"]));
      const id = m.params.sessionId;
      const file = join(sessionDir, id + ".json");
      if (!existsSync(file)) { send({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: "Unknown session" } }); return; }
      sessions.set(id, { mcp: m.params.mcpServers[0], options: JSON.parse(readFileSync(file, "utf8")) });
      result = { configOptions: sessions.get(id).options }; break;
    }
    case "session/close":
      sessions.delete(m.params.sessionId); break;
    case "session/set_config_option": {
      if (flags["delay-set"]) await sleep(Number(flags["delay-set"]));
      const s = sessions.get(m.params.sessionId);
      s.options.find(o => o.id === m.params.configId).currentValue = m.params.value;
      persist(m.params.sessionId);
      result = { configOptions: s.options }; break;
    }
    case "session/prompt":
      if (m.params.prompt.some(b => b.text?.endsWith("#expire"))) expired = true;
      if (expired) { send({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "Authentication required" } }); return; }
      result = { stopReason: await prompt(m.params.sessionId, m.params.prompt) }; break;
    default:
      send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "Unknown method" } }); return;
  }
  send({ jsonrpc: "2.0", id: m.id, result });
}

const input = createInterface({ input: process.stdin });
input.on("line", line => { void handle(JSON.parse(line)).catch(e => { process.stderr.write(String(e?.stack ?? e)); process.exit(2); }); });
input.on("close", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
