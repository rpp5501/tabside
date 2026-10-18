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

export function nativeMessageReader(handler: (msg: unknown) => void, onError: (error: Error) => void): (chunk: Buffer) => void {
  const header = Buffer.alloc(4);
  let headerBytes = 0, body: Buffer | undefined, bodyBytes = 0, failed = false;
  return chunk => {
    if (failed) return;
    let offset = 0;
    while (offset < chunk.length) {
      if (!body) {
        const count = Math.min(4 - headerBytes, chunk.length - offset);
        chunk.copy(header, headerBytes, offset, offset + count);
        headerBytes += count; offset += count;
        if (headerBytes < 4) continue;
        const length = header.readUInt32LE(0);
        if (length > 300 * 1024 * 1024) {
          failed = true;
          onError(new RangeError("Native message exceeds 300 MB; send fewer or smaller attachments and reconnect the panel."));
          return;
        }
        // Allocate once: repeated concatenation made large PDF attachments quadratic.
        body = Buffer.allocUnsafe(length); bodyBytes = 0;
      }
      const count = Math.min(body.length - bodyBytes, chunk.length - offset);
      chunk.copy(body, bodyBytes, offset, offset + count);
      bodyBytes += count; offset += count;
      if (bodyBytes < body.length) continue;
      const json = body.toString("utf8");
      body = undefined; headerBytes = 0;
      try { handler(JSON.parse(json)); } catch (error) { onError(error as Error); }
    }
  };
}

export function onMessage(handler: (msg: unknown) => void, onError: (error: Error) => void): void {
  process.stdin.on("data", nativeMessageReader(handler, error => {
    onError(error);
    if (error instanceof RangeError) process.stdin.destroy();
  }));
}
