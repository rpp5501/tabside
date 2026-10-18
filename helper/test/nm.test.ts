import assert from "node:assert/strict";
import { test } from "node:test";
import { nativeMessageReader } from "../src/nm.js";

function frame(value: unknown) {
  const body = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4); header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}

test("native reader assembles fragmented headers, large bodies and consecutive frames", () => {
  const messages: unknown[] = [], errors: Error[] = [];
  const read = nativeMessageReader(m => messages.push(m), e => errors.push(e));
  const large = { text: "x".repeat(2_000_000) };
  const bytes = Buffer.concat([frame({ hello: true }), frame(large), frame({ done: true })]);
  for (let i = 0; i < 5; i++) read(bytes.subarray(i, i + 1));
  for (let i = 5; i < bytes.length; i += 8192) read(bytes.subarray(i, i + 8192));
  assert.deepEqual(messages, [{ hello: true }, large, { done: true }]);
  assert.deepEqual(errors, []);
});

test("native reader rejects oversize frames before allocation and reports malformed JSON", () => {
  const errors: Error[] = [], messages: unknown[] = [];
  const read = nativeMessageReader(m => messages.push(m), e => errors.push(e));
  const bad = Buffer.from([1, 0, 0, 0, 123]);
  read(Buffer.concat([bad, frame({ ok: true })]));
  assert.equal(errors.length, 1);
  assert.deepEqual(messages, [{ ok: true }]);
  const oversized = Buffer.alloc(4); oversized.writeUInt32LE(300 * 1024 * 1024 + 1);
  read(oversized);
  assert.match(errors[1].message, /exceeds 300 MB/);
  read(frame({ ignored: true }));
  assert.equal(messages.length, 1);
});
