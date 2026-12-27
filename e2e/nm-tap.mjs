// Preloaded into the helper (node --import) so the suite can see every native-messaging frame, in both directions.
// Writes {t, dir: "in" (browser -> helper) | "out" (helper -> browser), msg} lines to $AISP_TRACE. Long strings are shortened and API keys left out: with real accounts these are the person's own. A test value (with "test" in it) stays.
import { appendFileSync } from "node:fs";

const file = process.env.AISP_TRACE;
if (file) {
  const shorten = (k, v) => /^(claude|codex|gemini|nvidia|openrouter)Key$/.test(k) && v && !/test/.test(v) ? "<key>" : (typeof v === "string" && v.length > 1500 ? `<${v.length} chars: ${v.slice(0, 200)}>` : v);
  const decoder = dir => {
    let buf = Buffer.alloc(0);
    return chunk => {
      buf = Buffer.concat([buf, Buffer.from(chunk)]);
      while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
        const n = buf.readUInt32LE(0);
        try { appendFileSync(file, JSON.stringify({ t: Date.now(), dir, msg: JSON.parse(buf.subarray(4, 4 + n).toString()) }, shorten) + "\n"); } catch { /* not JSON */ }
        buf = buf.subarray(4 + n);
      }
    };
  };
  // Patch emit/write rather than adding a "data" listener: that would start the stream before the helper is ready.
  const decodeIn = decoder("in"), emit = process.stdin.emit;
  process.stdin.emit = function (event, chunk, ...rest) { if (event === "data") decodeIn(chunk); return emit.call(this, event, chunk, ...rest); };
  const decodeOut = decoder("out"), write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...rest) => { decodeOut(chunk); return write(chunk, ...rest); };
  appendFileSync(file, JSON.stringify({ t: Date.now(), dir: "launch", msg: { type: "helper_launch", pid: process.pid } }) + "\n");
}
