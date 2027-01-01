if (process.argv.includes("--prepare-gemini")) {
  const { prepareGemini } = await import("./prepare-gemini.js");
  try { await prepareGemini(process.argv.includes("--background")); }
  catch (error) { if (!process.argv.includes("--background")) { console.error(`Gemini preparation skipped: ${(error as Error).message}`); process.exitCode = 1; } }
  if (process.connected) process.disconnect();
} else if (process.argv.includes("--gemini-engine")) {
  const { runGeminiEngine } = await import("./gemini-engine.js");
  await runGeminiEngine(process.env.AISP_GEMINI_ENGINE!);
} else if (process.argv.includes("--mcp")) {
  const { runMcp } = await import("./browser-mcp.js");
  await runMcp();
} else if (process.argv.includes("--external-mcp")) {
  const { runExternalMcp } = await import("./external-mcp.js");
  await runExternalMcp();
} else {
  const [{ onMessage, send }, { Helper }] = await Promise.all([import("./nm.js"), import("./helper.js")]);
  const helper = new Helper(send);
  onMessage(msg => { void helper.handle(msg); }, error => send({ type: "error", message: error.message }));
  // Opt-in (config.sweepStaleMei, default off): delete this adapter's leaked PyInstaller dirs from the real temp folder.
  void Promise.all([import("./providers.js"), import("./pyi.js"), import("node:os")]).then(async ([{ loadConfig }, { sweepStaleMei }, { tmpdir }]) => {
    if ((await loadConfig()).sweepStaleMei === true) await sweepStaleMei(tmpdir());
  }).catch(() => {});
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
