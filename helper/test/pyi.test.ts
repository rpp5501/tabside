import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, writeFile, rm, readdir, readFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MEI_MARKER, cacheKey, cachedHome, extractCArchive, readCArchive, harvest, harvestSync, isPyInstallerOnefile, makeStaging, pyiEnv, sweepStages, sweepStaleMei } from "../src/pyi.js";
import { DEFAULT_IDLE_SECONDS, idleSecondsFor } from "../src/acp.js";
import { loadConfig } from "../src/providers.js";

// Every test works inside its own fake temp root under the OS temp dir; none touches the real temp dir's _MEI entries.
const fake = () => mkdtemp(join(tmpdir(), "pyi-test-"));
async function mei(root: string, name: string, marker = true) {
  await mkdir(join(root, name), { recursive: true });
  await writeFile(join(root, name, marker ? MEI_MARKER : "other.txt"), "x");
  await writeFile(join(root, name, "python314.dll"), "x");
}
const HOUR_AHEAD = () => Date.now() + 2 * 3_600_000;

test("sweepStaleMei removes only old, marked _MEI dirs", async () => {
  const root = await fake();
  try {
    await mei(root, "_MEI000000001");
    await mei(root, "_MEI000000002", false); // someone else's PyInstaller app
    await mei(root, "not_MEI000000003");
    await mei(root, "_MEI000000004.sweep"); // half-deleted by an earlier sweep
    assert.deepEqual((await sweepStaleMei(root, { now: Date.now() })).sort(), [], "fresh dirs are kept");
    assert.deepEqual((await sweepStaleMei(root, { now: HOUR_AHEAD() })).sort(), ["_MEI000000001", "_MEI000000004.sweep"]);
    assert.deepEqual((await readdir(root)).sort(), ["_MEI000000002", "not_MEI000000003"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("sweepStaleMei refuses the real temp directory when run under the test runner", async () => {
  await assert.rejects(sweepStaleMei(tmpdir()), /real temp/);
});

test("harvest keeps the first unpacked dir as the cache and deletes later ones", async () => {
  const root = await fake();
  try {
    const exe = join(root, "adapter.exe");
    await writeFile(exe, "stub _PYI_APPLICATION_HOME_DIR stub");
    assert.equal(isPyInstallerOnefile(exe), true);
    await writeFile(join(root, "plain.exe"), "nothing");
    assert.equal(isPyInstallerOnefile(join(root, "plain.exe")), false);

    const key = cacheKey(exe), cache = join(root, "cache");
    assert.equal(cachedHome(key, cache), undefined);
    const first = await makeStaging(cache);
    await mei(first, "_MEI000000010");
    await harvest(first, key, cache);
    const home = cachedHome(key, cache)!;
    assert.match(home, /_MEI\d+$/);
    assert.ok(existsSync(join(home, "python314.dll")));
    assert.equal(existsSync(first), false);
    assert.match(pyiEnv(exe, home)._PYI_APPLICATION_HOME_DIR, /_MEI\d+$/);

    const second = await makeStaging(cache);
    await mei(second, "_MEI000000011");
    await harvest(second, key, cache);
    assert.equal(existsSync(second), false);
    assert.equal(cachedHome(key, cache), home, "the existing cache is untouched");

    // A changed exe gets a new key and drops the old cache.
    await writeFile(exe, "a different build _PYI_APPLICATION_HOME_DIR");
    const key2 = cacheKey(exe);
    assert.notEqual(key2, key);
    const third = await makeStaging(cache);
    await mei(third, "_MEI000000012");
    await harvest(third, key2, cache);
    assert.ok(cachedHome(key2, cache));
    assert.equal(existsSync(join(cache, key)), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("harvest without a marker file deletes the staging dir and caches nothing", async () => {
  const root = await fake();
  try {
    const stage = await makeStaging(root);
    await mei(stage, "_MEI000000020", false);
    await harvest(stage, "k", root);
    assert.equal(existsSync(stage), false);
    assert.equal(cachedHome("k", root), undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("harvestSync (process exit hook) caches or removes like harvest", async () => {
  const root = await fake();
  try {
    const stage = await makeStaging(root);
    await mei(stage, "_MEI000000030");
    harvestSync(stage, "k", root);
    assert.ok(cachedHome("k", root));
    assert.equal(existsSync(stage), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("sweepStages cleans abandoned staging dirs", async () => {
  const root = await fake();
  try {
    await mkdir(join(root, "stage-1-1"));
    await mei(join(root, "stage-1-1"), "_MEI000000040");
    await mkdir(join(root, "k")); // a cache dir is not a staging dir
    await sweepStages(root, -1000); // allow NTFS timestamp rounding slightly ahead of Date.now()
    assert.deepEqual((await readdir(root)).sort(), ["k"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("slow-start providers idle out later; config.idleSeconds always wins", () => {
  assert.equal(idleSecondsFor("claude"), DEFAULT_IDLE_SECONDS);
  assert.ok(idleSecondsFor("gemini") > DEFAULT_IDLE_SECONDS);
  assert.equal(idleSecondsFor("gemini", 2), 2);
  assert.equal(idleSecondsFor("gemini", 0), 0);
});

test("the cache and sweep flags are booleans and default to unset (sweep off)", async () => {
  const dir = await fake();
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  try {
    await mkdir(join(dir, "ai-side-panel"));
    assert.equal((await loadConfig()).sweepStaleMei, undefined);
    await writeFile(join(dir, "ai-side-panel/config.json"), JSON.stringify({ sweepStaleMei: "yes" }));
    await assert.rejects(loadConfig(), /sweepStaleMei must be a boolean/);
    await writeFile(join(dir, "ai-side-panel/config.json"), JSON.stringify({ pyiCache: false, sweepStaleMei: true }));
    assert.equal((await loadConfig()).pyiCache, false);
  } finally {
    if (previous === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

// Minimal signed one-file executable: only b/x/Z are extracted; Python code stays in the archive.
function archive(extra: { name: string; data?: string; type?: string; compressed?: boolean; size?: number }[] = []) {
  const prefix = Buffer.from("MZ stub _PYI_APPLICATION_HOME_DIR"), payload: Buffer[] = [], toc: Buffer[] = [];
  let offset = 0;
  for (const e of [{ name: MEI_MARKER, data: "licenses", compressed: true }, { name: "python314.dll", data: "dll" }, ...extra]) {
    const raw = Buffer.from(e.data ?? "content"), data = e.compressed ? deflateSync(raw) : raw;
    const name = Buffer.from(e.name + "\0"), entry = Buffer.alloc(Math.ceil((18 + name.length) / 16) * 16);
    entry.writeUInt32BE(entry.length, 0); entry.writeUInt32BE(offset, 4); entry.writeUInt32BE(data.length, 8); entry.writeUInt32BE(e.size ?? raw.length, 12);
    entry[16] = e.compressed ? 1 : 0; entry[17] = (e.type ?? "b").charCodeAt(0); name.copy(entry, 18);
    payload.push(data); toc.push(entry); offset += data.length;
  }
  const table = Buffer.concat(toc), cookie = Buffer.alloc(88);
  Buffer.from("4d45490c0b0a0b0e", "hex").copy(cookie); cookie.writeUInt32BE(offset + table.length + 88, 8);
  cookie.writeUInt32BE(offset, 12); cookie.writeUInt32BE(table.length, 16); cookie.writeUInt32BE(314, 20); cookie.write("python314.dll", 24);
  return Buffer.concat([prefix, ...payload, table, cookie, Buffer.from("Authenticode trailer")]);
}

test("CArchive extracts compressed and raw files with bootloader layout, atomically", async () => {
  const root = await fake(), exe = join(root, "adapter.exe"), cache = join(root, "cache");
  try {
    await writeFile(exe, archive([{ name: "pkg\\file.bin", data: "binary", compressed: true, type: "x" }, { name: "base_library.zip", type: "Z" }, { name: "PYZ.pyz", type: "z" }, { name: "main", type: "s" }]));
    const key = cacheKey(exe), entries = await readCArchive(exe);
    assert.deepEqual(entries.map(e => e.name), [MEI_MARKER, "python314.dll", "pkg/file.bin", "base_library.zip"]);
    let checkpoints = 0;
    await extractCArchive(exe, key, cache, async () => {
      checkpoints++;
      assert.equal(cachedHome(key, cache), undefined, "even a stage containing the marker is never used");
    });
    assert.ok(checkpoints > entries.length);
    const home = cachedHome(key, cache)!;
    assert.equal(await readFile(join(home, "pkg/file.bin"), "utf8"), "binary");
    assert.equal(existsSync(join(home, "PYZ.pyz")), false);
    assert.deepEqual(await readdir(cache), [key]);
    await rm(join(cache, key, ".ready"));
    assert.equal(cachedHome(key, cache), undefined, "marker alone does not make a cache ready");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("CArchive rejects malformed TOCs, unsupported types and Windows path escapes", async () => {
  const root = await fake(), exe = join(root, "adapter.exe");
  try {
    for (const name of ["../escape", "pkg\\..\\escape", "/absolute", "C:\\escape", "file:stream", "pkg/NUL.txt", "pkg/file.", "pkg//file", "python314.DLL"]) {
      await writeFile(exe, archive([{ name }]));
      await assert.rejects(readCArchive(exe), /Unsafe/);
    }
    await writeFile(exe, archive([{ name: "link", type: "n" }]));
    await assert.rejects(readCArchive(exe), /Unsupported/);
    for (const mutate of [(b: Buffer) => b.fill(0, b.indexOf(Buffer.from("licenses")), b.length), (b: Buffer) => b.writeUInt32BE(0, b.lastIndexOf(Buffer.from("4d45490c0b0a0b0e", "hex")) + 16)]) {
      const b = archive(); mutate(b); await writeFile(exe, b); await assert.rejects(readCArchive(exe));
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("failed or interrupted extraction never publishes .ready and can be retried", async () => {
  const root = await fake(), exe = join(root, "adapter.exe"), cache = join(root, "cache");
  try {
    await writeFile(exe, archive([{ name: "bad", compressed: true, size: 1 }]));
    let key = cacheKey(exe);
    await assert.rejects(extractCArchive(exe, key, cache));
    assert.equal(cachedHome(key, cache), undefined); assert.deepEqual(await readdir(cache), []);
    await writeFile(exe, archive()); key = cacheKey(exe);
    let checkpoints = 0;
    await assert.rejects(extractCArchive(exe, key, cache, async () => { if (++checkpoints === 3) throw new Error("interrupted"); }), /interrupted/);
    assert.equal(cachedHome(key, cache), undefined); assert.deepEqual(await readdir(cache), []);
    await extractCArchive(exe, key, cache); assert.ok(cachedHome(key, cache));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("preparation worker respects opt-out, pauses before extraction and stops on disconnect", { skip: process.platform !== "win32" }, async () => {
  const root = await fake(), dir = join(root, "ai-side-panel"), exe = join(root, "adapter.exe");
  const workers: ReturnType<typeof fork>[] = [];
  const start = async () => {
    const child = fork(fileURLToPath(new URL("../src/index.js", import.meta.url)), ["--prepare-gemini", "--background"], { env: { ...process.env, LOCALAPPDATA: root }, stdio: ["ignore", "ignore", "pipe", "ipc"] });
    workers.push(child);
    const exited = new Promise<void>((resolve, reject) => { child.once("error", reject); child.once("exit", code => code === 0 ? resolve() : reject(new Error(`worker exited ${code}`))); });
    await new Promise<void>(r => child.once("message", () => r()));
    return { child, exited };
  };
  try {
    await mkdir(dir); await writeFile(exe, archive());
    await writeFile(join(dir, "config.json"), JSON.stringify({ geminiAcpPath: exe, pyiCache: false }));
    const optedOut = await start(); await optedOut.exited;
    assert.equal(existsSync(join(dir, "pyi-cache")), false);
    await writeFile(join(dir, "config.json"), JSON.stringify({ geminiAcpPath: exe }));
    const paused = await start();
    await new Promise(r => setTimeout(r, 100));
    assert.equal(cachedHome(cacheKey(exe), join(dir, "pyi-cache")), undefined);
    paused.child.disconnect(); await paused.exited;
    const cache = join(dir, "pyi-cache"), lock = join(cache, "stage-prepare.lock");
    await writeFile(lock, String(process.pid));
    const contender = await start(); contender.child.send("resume"); await contender.exited;
    assert.equal(cachedHome(cacheKey(exe), cache), undefined, "another live preparer owns the cache root");
    assert.equal(await readFile(lock, "utf8"), String(process.pid));
    await rm(lock);
    const resumed = await start(); resumed.child.send("resume"); await resumed.exited;
    assert.ok(cachedHome(cacheKey(exe), join(dir, "pyi-cache")));
  } finally {
    for (const worker of workers) if (worker.connected) worker.disconnect();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
