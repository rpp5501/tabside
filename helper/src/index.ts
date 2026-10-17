import { onMessage, send } from "./nm.js";
import { Helper } from "./helper.js";
import { runMcp } from "./browser-mcp.js";

if (process.argv.includes("--mcp")) {
  await runMcp();
} else {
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
