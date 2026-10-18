// Native messaging framing: 4-byte little-endian length + UTF-8 JSON, over stdin/stdout.
import type { HelperToPanel } from "../../shared/protocol.js";
import type { Readable } from "node:stream";

function writeFrame(json: string): void {
  const length = Buffer.byteLength(json, "utf8");
  const frame = Buffer.allocUnsafe(length + 4);
  frame.writeUInt32LE(length);
  frame.write(json, 4, "utf8");
  process.stdout.write(frame);
}

export function send(msg: HelperToPanel): void {
  const json = JSON.stringify(msg);
  if (Buffer.byteLength(json, "utf8") <= MAX_NATIVE_BYTES) {
    writeFrame(json);
    return;
  }
  for (const part of splitMessage(msg)) {
    writeFrame(JSON.stringify(part));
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
  let headerBytes = 0;
  let length: number | undefined;
  let received = 0;
  let chunks: Buffer[] = [];
  let failed = false;
  return (chunk: Buffer) => {
    if (failed) return;
    let offset = 0;
    while (offset < chunk.length) {
      if (length === undefined) {
        const count = Math.min(4 - headerBytes, chunk.length - offset);
        chunk.copy(header, headerBytes, offset, offset + count);
        headerBytes += count; offset += count;
        if (headerBytes !== 4) continue;
        length = header.readUInt32LE(0);
        headerBytes = 0;
        // Allow ten 20 MB attachments with base64 expansion and JSON overhead.
        if (length > 300 * 1024 * 1024) {
          failed = true;
          onError(new RangeError("Native message exceeds 300 MB; send fewer or smaller attachments and reconnect the panel."));
          return;
        }
      }
      const count = Math.min(length - received, chunk.length - offset);
      if (count) chunks.push(chunk.subarray(offset, offset + count));
      received += count; offset += count;
      if (received !== length) continue;
      // Keep fragments until complete, then copy once. Repeatedly concatenating
      // the accumulated prefix makes large attachment messages quadratic.
      const body = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, length);
      const json = body.toString("utf8");
      length = undefined; received = 0; chunks = [];
      try { handler(JSON.parse(json)); } catch (error) { onError(error as Error); }
    }
  };
}

export function onMessage(handler: (msg: unknown) => void, onError: (error: Error) => void, input: Readable = process.stdin): void {
  input.on("data", nativeMessageReader(handler, error => {
    onError(error);
    if (error instanceof RangeError) input.destroy();
  }));
}
