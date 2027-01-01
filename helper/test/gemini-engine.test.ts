import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { lookup } from "node:dns/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { bindToIPv6 } from "../src/gemini-engine.js";

test("the engine's first message gets the address ::1, and what follows stays as it is", () => {
  const input = Buffer.from([2, 0, 0, 0, 0x08, 0x01, 0xaa, 0xbb]);
  assert.deepEqual([...bindToIPv6(input)!], [7, 0, 0, 0, 0x08, 0x01, 0x1a, 3, 0x3a, 0x3a, 0x31, 0xaa, 0xbb]);
  assert.equal(bindToIPv6(input.subarray(0, 3)), undefined);
  assert.equal(bindToIPv6(input.subarray(0, 5)), undefined);
});

test("Gemini's engine gets its input and stops with it", { skip: process.platform === "win32", timeout: 20_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "gemini-engine-")), engine = join(dir, "engine");
  await writeFile(engine, `#!${process.execPath}\nprocess.stdin.on("data", d => process.stdout.write(d.toString("hex"))).on("end", () => { process.exitCode = 3; });\n`);
  await chmod(engine, 0o755);
  const child = spawn(process.execPath, [fileURLToPath(new URL("../src/index.js", import.meta.url)), "--gemini-engine"], { env: { ...process.env, AISP_GEMINI_ENGINE: engine }, stdio: ["pipe", "pipe", "inherit"] });
  try {
    let out = "";
    child.stdout.setEncoding("utf8").on("data", d => { out += d; });
    const code = new Promise(resolve => child.once("close", resolve));
    child.stdin.write(Buffer.from([1, 0]));
    await new Promise(r => setTimeout(r, 100));
    child.stdin.end(Buffer.from([0, 0, 0x08, 0xaa]));
    assert.equal(await code, 3);
    const ipv6 = (await lookup("localhost", { all: true, verbatim: true }))[0].address === "::1";
    assert.equal(out, ipv6 ? "06000000081a033a3a31aa" : "0100000008aa");
  } finally { child.kill(); await rm(dir, { recursive: true, force: true }); }
});
