// Native messaging framing: 4-byte little-endian length + UTF-8 JSON, over stdin/stdout.
import type { HelperToPanel } from "../../shared/protocol.js";

export function send(msg: HelperToPanel): void {
  for (const part of splitMessage(msg)) {
    const body = Buffer.from(JSON.stringify(part), "utf8");
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length);
    process.stdout.write(Buffer.concat([header, body]));
  }
}

export const MAX_NATIVE_BYTES = 900 * 1024;

export function splitMessage(msg: HelperToPanel): HelperToPanel[] {
  if (Buffer.byteLength(JSON.stringify(msg)) <= MAX_NATIVE_BYTES) return [msg];
  if (msg.type !== "text_delta" && msg.type !== "thought_delta") {
    return [{ type: "error", message: "Adapter message exceeds the native messaging limit; request a smaller result." }];
  }
  const parts: HelperToPanel[] = [];
  let text = "";
  let bytes = Buffer.byteLength(JSON.stringify({ ...msg, text: "" }));
  for (const character of msg.text) {
    const size = Buffer.byteLength(JSON.stringify(character)) - 2;
    if (bytes + size > MAX_NATIVE_BYTES) {
      parts.push({ ...msg, text }); text = "";
      bytes = Buffer.byteLength(JSON.stringify({ ...msg, text: "" }));
    }
    text += character; bytes += size;
  }
  if (text) parts.push({ ...msg, text });
  return parts;
}

export function onMessage(handler: (msg: unknown) => void, onError: (error: Error) => void): void {
  let buf = Buffer.alloc(0);
  process.stdin.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0);
      // Allow ten 20 MB attachments with base64 expansion and JSON overhead.
      if (len > 300 * 1024 * 1024) {
        onError(new Error("Native message exceeds 300 MB; send fewer or smaller attachments and reconnect the panel."));
        process.stdin.destroy(); return;
      }
      if (buf.length < 4 + len) return;
      const json = buf.subarray(4, 4 + len).toString("utf8");
      buf = buf.subarray(4 + len);
      try { handler(JSON.parse(json)); } catch (error) { onError(error as Error); }
    }
  });
}
