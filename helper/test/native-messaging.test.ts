import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { onMessage } from "../src/nm.js";

function frame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}

function receiver() {
  const input = new PassThrough();
  const messages: unknown[] = [];
  const errors: Error[] = [];
  // The optional stream keeps these protocol tests independent of the test runner's stdin.
  onMessage(message => messages.push(message), error => errors.push(error), input);
  return { input, messages, errors };
}

test("native framing accepts split headers, Unicode bytes and several frames per chunk", () => {
  const r = receiver();
  const expected = [{ text: "中文 👩🏽‍💻", type: "prompt" }, { type: "hello", version: 1 }];
  const bytes = Buffer.concat(expected.map(frame));
  for (const byte of bytes) r.input.write(Buffer.from([byte]));
  assert.deepEqual(r.messages, expected);
  assert.deepEqual(r.errors, []);
  r.input.end();

  const together = receiver();
  together.input.end(bytes);
  assert.deepEqual(together.messages, expected);
});

test("fragmented attachments copy each body at most once instead of the accumulated prefix", () => {
  const expected = { type: "prompt", data: "x".repeat(4 * 1024 * 1024) };
  const bytes = frame(expected);
  const r = receiver();
  const concat = Buffer.concat;
  let copiedBytes = 0;
  Buffer.concat = ((list: readonly Uint8Array[], length?: number) => {
    copiedBytes += length ?? list.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    return concat(list, length);
  }) as typeof Buffer.concat;
  try {
    for (let offset = 0; offset < bytes.length; offset += 64 * 1024) r.input.write(bytes.subarray(offset, offset + 64 * 1024));
  } finally { Buffer.concat = concat; r.input.end(); }
  assert.deepEqual(r.messages, [expected]);
  assert.ok(copiedBytes <= bytes.length, `${copiedBytes} bytes copied for a ${bytes.length}-byte message`);
});

test("invalid JSON reports one error and leaves the following frame readable", () => {
  const r = receiver();
  const bad = Buffer.from([1, 0, 0, 0, 123]);
  r.input.end(Buffer.concat([bad, frame({ type: "hello", version: 1 })]));
  assert.equal(r.errors.length, 1);
  assert.deepEqual(r.messages, [{ type: "hello", version: 1 }]);
});

test("oversized incoming frame is rejected from the header without allocating its body", () => {
  const r = receiver();
  const header = Buffer.alloc(4);
  header.writeUInt32LE(300 * 1024 * 1024 + 1);
  r.input.write(header);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0].message, /exceeds 300 MB/);
  assert.equal(r.input.destroyed, true);
  assert.deepEqual(r.messages, []);
});
