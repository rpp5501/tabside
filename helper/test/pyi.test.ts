import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, writeFile, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MEI_MARKER, cacheKey, cachedHome, harvest, harvestSync, isPyInstallerOnefile, makeStaging, pyiEnv, sweepStages, sweepStaleMei } from "../src/pyi.js";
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
    // minAge -1: everything counts as old. Antivirus can hold just-written files for a moment, which the sweep
    // rightly treats as "in use"; a later sweep then gets it, as the next helper start would.
    for (let i = 0; i < 5 && (await readdir(root)).length > 1; i++) { await sweepStages(root, -1); if ((await readdir(root)).length > 1) await new Promise(r => setTimeout(r, 200)); }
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
