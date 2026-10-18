if (process.argv.includes("--mcp")) {
  const { runMcp } = await import("./browser-mcp.js");
  await runMcp();
} else {
  const [{ onMessage, send }, { Helper }] = await Promise.all([import("./nm.js"), import("./helper.js")]);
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
