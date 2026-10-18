// PyInstaller one-file adapters (the Gemini ACP server) unpack ~320 MB into %TEMP%\_MEI<digits> on every launch
// (30-60 s) and never delete it when killed. We unpack once into a private cache and reuse it through the
// bootloader's child-process env vars; everything here is best effort and falls back to a normal launch.
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { mkdir, readdir, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const MEI_MARKER = "agy_acp_licenses.txt"; // present in this adapter's bundle only
const MEI = /^_MEI[0-9a-f]+$/i; // the bootloader names them with hex digits, e.g. _MEI0000118c2
const SWEEP = /^_MEI[0-9a-f]+(\.sweep)?$/i; // ".sweep" = renamed by an earlier sweep whose delete did not finish
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export function pyiCacheRoot(): string { return join(process.env.LOCALAPPDATA ?? tmpdir(), "ai-side-panel", "pyi-cache"); }

/** True when the exe's bootloader (first 4 MB) knows the one-file child env vars we rely on. */
export function isPyInstallerOnefile(exe: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(exe, "r");
    const buf = Buffer.alloc(4 << 20);
    return buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).includes("_PYI_APPLICATION_HOME_DIR");
  } catch { return false; } finally { if (fd !== undefined) closeSync(fd); }
}

export function cacheKey(exe: string): string {
  const s = statSync(exe);
  return createHash("sha1").update(`${resolve(exe).toLowerCase()}|${s.size}|${s.mtimeMs}`).digest("hex").slice(0, 12);
}
// The bootloader rejects home directories that are not named like _MEI<digits>.
const homeName = (key: string) => "_MEI" + String(parseInt(key.slice(0, 7), 16) % 1e9).padStart(9, "0");

export function cachedHome(key: string, root: string): string | undefined {
  const dir = join(root, key, homeName(key));
  return existsSync(join(root, key, ".ready")) && existsSync(join(dir, MEI_MARKER)) ? dir : undefined;
}

export const pyiEnv = (exe: string, home: string) =>
  ({ _PYI_ARCHIVE_FILE: exe, _PYI_APPLICATION_HOME_DIR: home, _PYI_PARENT_PROCESS_LEVEL: "1" });

export const invalidateCache = (key: string, root: string) => rm(join(root, key), { recursive: true, force: true }).catch(() => {});

/** A private TEMP for one uncached launch, so the _MEI dir it creates is identifiable. */
export async function makeStaging(root: string): Promise<string> {
  const dir = join(root, `stage-${process.pid}-${Date.now()}`);
  await mkdir(dir, { recursive: true });
  return dir;
}

/** After the adapter has exited: keep its unpacked dir as the cache if there is none, else delete it; then drop the staging dir. */
export async function harvest(stage: string, key: string, root: string): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      const mei = (await readdir(stage)).find(n => MEI.test(n));
      if (mei && !cachedHome(key, root) && existsSync(join(stage, mei, MEI_MARKER))) {
        await invalidateCache(key, root); // drop a half-written earlier attempt
        await mkdir(join(root, key), { recursive: true });
        await rename(join(stage, mei), join(root, key, homeName(key)));
        await writeFile(join(root, key, ".ready"), "");
        for (const other of await readdir(root)) if (other !== key && !other.startsWith("stage-")) await invalidateCache(other, root);
      }
      await rm(stage, { recursive: true, force: true });
      return;
    } catch { await sleep(300); } // files of the killed process tree can stay locked for a moment
  }
}

/** Exit-hook variant: no retries, no waiting. */
export function harvestSync(stage: string, key: string, root: string): void {
  try {
    const mei = readdirSync(stage).find(n => MEI.test(n));
    if (mei && !cachedHome(key, root) && existsSync(join(stage, mei, MEI_MARKER))) {
      rmSync(join(root, key), { recursive: true, force: true });
      mkdirSync(join(root, key), { recursive: true });
      renameSync(join(stage, mei), join(root, key, homeName(key)));
      writeFileSync(join(root, key, ".ready"), "");
    }
  } catch { /* leave it for the next sweep */ }
  try { rmSync(stage, { recursive: true, force: true }); } catch { /* same */ }
}

/**
 * Remove stale _MEI dirs under `root` that belong to this adapter. A dir qualifies only if it contains MEI_MARKER,
 * was last modified over `minAgeMs` ago, and can be renamed (Windows refuses to rename a directory with open files
 * or a loaded DLL inside, so a running adapter is never touched). `root` is explicit on purpose: callers decide
 * whether the real %TEMP% is ever swept.
 */
export async function sweepStaleMei(root: string, opts: { now?: number; minAgeMs?: number } = {}): Promise<string[]> {
  if (process.env.NODE_TEST_CONTEXT && resolve(root).toLowerCase() === resolve(tmpdir()).toLowerCase()) {
    throw new Error("Refusing to sweep the real temp directory from a test.");
  }
  const { now = Date.now(), minAgeMs = 3_600_000 } = opts;
  const removed: string[] = [];
  for (const name of await readdir(root).catch(() => [] as string[])) {
    if (!SWEEP.test(name)) continue;
    const dir = join(root, name);
    try {
      if (now - (await stat(dir)).mtimeMs < minAgeMs) continue;
      await stat(join(dir, MEI_MARKER));
      const claimed = name.endsWith(".sweep") ? dir : `${dir}.sweep`;
      if (claimed !== dir) await rename(dir, claimed); // throws when in use
      removed.push(name);
      await rm(claimed, { recursive: true, force: true });
    } catch { /* in use, foreign, or already gone */ }
  }
  return removed;
}

/** Staging dirs left by crashed helpers: sweep their _MEI dirs (same rules), then remove them once empty and old. */
export async function sweepStages(root: string, minAgeMs = 3_600_000): Promise<void> {
  for (const name of await readdir(root).catch(() => [] as string[])) {
    if (!name.startsWith("stage-")) continue;
    const dir = join(root, name);
    await sweepStaleMei(dir, { minAgeMs });
    try { if (Date.now() - (await stat(dir)).mtimeMs >= minAgeMs) await rmdir(dir); } catch { /* not empty or in use */ }
  }
}
