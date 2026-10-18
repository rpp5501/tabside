if (process.argv.includes("--mcp")) {
  // The stdio MCP child (agents without HTTP MCP) needs only the browser bridge, not the helper and ACP SDK.
  await (await import("./browser-mcp.js")).runMcp();
} else {
  const { onMessage, send } = await import("./nm.js");
  const { Helper } = await import("./helper.js");
  const helper = new Helper(send);
  onMessage(msg => { void helper.handle(msg); }, error => send({ type: "error", message: error.message }));
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    void helper.close().finally(() => process.exit(0));
  };
  process.stdin.on("end", close);
  process.stdin.on("close", close);
  process.on("SIGTERM", close);
  process.on("SIGINT", close);
  process.stdout.on("error", close);
}
