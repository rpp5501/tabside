// Compare the committed decoder with the current one using identical fragments.
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const baseline = process.argv[2];
const files = [baseline, "dist/helper/src/nm.js"].filter(Boolean);
const payload = { type: "prompt", data: "x".repeat(4 * 1024 * 1024) };
const json = Buffer.from(JSON.stringify(payload));
const frame = Buffer.allocUnsafe(json.length + 4);
frame.writeUInt32LE(json.length);
json.copy(frame, 4);
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const results = [];
for (const file of files) {
  const { onMessage } = await import(pathToFileURL(resolve(file)).href);
  const samples = [];
  for (let run = 0; run < 9; run++) {
    const input = new PassThrough();
    const originalStdin = Object.getOwnPropertyDescriptor(process, "stdin");
    let received = 0;
    // Allows the baseline's original two-argument API to consume the test stream.
    Object.defineProperty(process, "stdin", { configurable: true, value: input });
    try {
      onMessage(message => {
        if (message.data.length !== payload.data.length) throw new Error("Incomplete message");
        received++;
      }, error => { throw error; }, input);
    } finally { Object.defineProperty(process, "stdin", originalStdin); }
    const concat = Buffer.concat;
    let copiedBytes = 0;
    Buffer.concat = (chunks, length) => {
      copiedBytes += length ?? chunks.reduce((sum, chunk) => sum + chunk.length, 0);
      return concat(chunks, length);
    };
    const started = performance.now();
    try {
      for (let offset = 0; offset < frame.length; offset += 65536) input.write(frame.subarray(offset, offset + 65536));
    } finally { Buffer.concat = concat; input.end(); }
    if (received !== 1) throw new Error("Expected exactly one decoded message");
    samples.push({ ms: performance.now() - started, copiedBytes });
  }
  results.push({ file, payloadBytes: frame.length, fragmentBytes: 65536, runs: samples.length, medianMs: +median(samples.map(s => s.ms)).toFixed(2), copiedMiB: +(median(samples.map(s => s.copiedBytes)) / 1048576).toFixed(2) });
}
console.log(JSON.stringify(results, null, 2));
