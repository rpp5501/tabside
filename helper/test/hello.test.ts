// Spawns the built helper and checks one native-messaging round trip (4-byte LE length + JSON).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const helper = fileURLToPath(new URL("../src/index.js", import.meta.url));

test("hello -> hello_ack", async () => {
  const p = spawn(process.execPath, [helper]);
  const body = Buffer.from(JSON.stringify({ type: "hello", version: 1 }));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  const reply = await new Promise<Buffer>((resolve, reject) => {
    let buf = Buffer.alloc(0);
    p.stdout.on("data", (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) resolve(buf);
    });
    p.on("error", reject);
    p.stdin.write(Buffer.concat([header, body]));
  });
  p.kill();
  const ack = JSON.parse(reply.subarray(4, 4 + reply.readUInt32LE(0)).toString());
  assert.equal(ack.type, "hello_ack");
  assert.equal(ack.version, 1);
  assert.equal(typeof ack.helperPath, "string");
  assert.match(ack.helperPath, /index\.js$/);
});
