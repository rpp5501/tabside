// Native messaging framing: 4-byte little-endian length + UTF-8 JSON, over stdin/stdout.
import type { HelperToPanel, PanelToHelper } from "../../shared/protocol.js";

export function send(msg: HelperToPanel): void {
  const body = Buffer.from(JSON.stringify(msg), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([header, body]));
}

export function onMessage(handler: (msg: PanelToHelper) => void): void {
  let buf = Buffer.alloc(0);
  process.stdin.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0);
      if (buf.length < 4 + len) return;
      const json = buf.subarray(4, 4 + len).toString("utf8");
      buf = buf.subarray(4 + len);
      handler(JSON.parse(json) as PanelToHelper);
    }
  });
}
