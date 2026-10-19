import { fork, type ChildProcess } from "node:child_process";
import { mkdir, open, readFile, rm, stat } from "node:fs/promises";
import { constants, setPriority } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { adapterEnvironment, loadConfig, providerCommand, resolveCommand } from "./providers.js";
import { cacheKey, cachedHome, extractCArchive, isPyInstallerOnefile, pyiCacheRoot } from "./pyi.js";
import { since, timing } from "./timing.js";

async function target() {
  const config = await loadConfig();
  if (process.platform !== "win32" || config.pyiCache === false) return;
  const command = providerCommand("gemini", config);
  const exe = await resolveCommand(command?.command ?? join(pyiCacheRoot(), "..", "agy-acp", "agy_acp_server.exe"));
  if (!exe || !isPyInstallerOnefile(exe)) return;
  const key = cacheKey(exe), root = pyiCacheRoot();
  return { exe, key, root };
}

/** One low-priority worker per cache root, including across native hosts. Paused workers do no extraction I/O. */
export class GeminiPreparation {
  private worker?: ChildProcess;
  private timer?: NodeJS.Timeout;
  private closed = false;
  private busy = false;
  private started = false;
  constructor() { this.resume(); }
  pause(): void {
    this.busy = true;
    clearTimeout(this.timer);
    if (this.worker?.connected) this.worker.send("pause", () => {});
  }
  resume(): void {
    this.busy = false;
    clearTimeout(this.timer);
    if (this.closed) return;
    this.timer = setTimeout(() => { void this.run(); }, 1500);
    this.timer.unref();
  }
  private async run(): Promise<void> {
    if (this.closed || this.busy) return;
    if (this.worker) { if (this.worker.connected) this.worker.send("resume", () => {}); return; }
    if (this.started) return;
    this.started = true;
    try {
      const t = await target();
      if (!t || cachedHome(t.key, t.root) || this.closed) return;
      if (this.busy) { this.started = false; return; }
      const worker = this.worker = fork(fileURLToPath(new URL("index.js", import.meta.url)), ["--prepare-gemini", "--background"], {
        windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"], env: adapterEnvironment(false, "gemini"), execArgv: [],
      });
      worker.on("error", () => {});
      worker.on("message", () => { if (worker.connected) worker.send(this.busy ? "pause" : "resume", () => {}); });
      worker.once("exit", () => { if (this.worker === worker) this.worker = undefined; });
    } catch { /* optional preparation must never break the helper */ }
  }
  close(): void {
    this.closed = true; clearTimeout(this.timer);
    if (this.worker?.connected) this.worker.disconnect(); // abort and clean its private stage; no detached work
  }
}

export async function prepareGemini(background = false): Promise<void> {
  // Set priority inside the worker, before reading the exe or making files; never lower the foreground helper.
  try { setPriority(0, constants.priority.PRIORITY_LOW); } catch { /* best effort */ }
  const started = performance.now(), abort = new AbortController();
  let paused = background, wake: (() => void) | undefined, fallback = false;
  let t: Awaited<ReturnType<typeof target>>;
  const stop = () => { abort.abort(); wake?.(); };
  process.once("disconnect", stop);
  const message = (m: unknown) => {
    paused = m === "pause";
    if (paused && fallback) stop(); // a bootloader cannot pause safely; retry on a later helper start
    if (!paused) wake?.();
  };
  process.on("message", message);
  process.send?.("ready");
  t = await target();
  if (!t || cachedHome(t.key, t.root)) return;
  const { exe, key, root } = t;
  const checkpoint = async () => {
    while (paused && !abort.signal.aborted) await new Promise<void>(r => { wake = r; });
    abort.signal.throwIfAborted();
    if (cachedHome(key, root)) throw new Error("Cache prepared by a foreground launch");
  };
  await mkdir(root, { recursive: true });
  const lock = join(root, "stage-prepare.lock");
  let held = false;
  try {
    // A crashed owner's PID is reclaimable. A just-created empty lock is left alone until stale.
    for (let attempt = 0; attempt < (background ? 2 : 360); attempt++) {
      if (cachedHome(key, root)) return;
      await checkpoint();
      try {
        const file = await open(lock, "wx"); held = true;
        try { await file.writeFile(String(process.pid)); } finally { await file.close(); }
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const owner = Number(await readFile(lock, "utf8").catch(() => ""));
        let stale = !owner && Date.now() - (await stat(lock)).mtimeMs > 3_600_000;
        if (owner) try { process.kill(owner, 0); } catch (e) { stale = (e as NodeJS.ErrnoException).code === "ESRCH"; }
        if (stale) { await rm(lock, { force: true }); continue; }
        if (background) return;
        await new Promise(r => setTimeout(r, 500));
      }
    }
    if (!held) throw new Error("Gemini preparation is already running");
    if (!background) console.log("Preparing Gemini (one time, about a minute)...");
    try { await extractCArchive(exe, key, root, checkpoint); }
    catch (error) {
      if (cachedHome(key, root)) return;
      await checkpoint();
      timing(`gemini direct extraction unavailable: ${(error as Error).message}; using bootloader`);
      fallback = true;
      const { Adapter } = await import("./acp.js");
      const adapter = await Adapter.launch("gemini", { update() {}, permission: async () => ({ outcome: { outcome: "cancelled" } }), url() {}, dead() {} }, abort.signal);
      adapter.close(); await adapter.stopped;
      // Harvest finishes asynchronously after process-tree shutdown.
      for (let n = 0; n < 100 && !cachedHome(key, root); n++) await new Promise(r => setTimeout(r, 100));
      if (!cachedHome(key, root)) throw new Error("Bootloader cache harvest failed");
    }
    timing(`gemini cache prepared ${since(started)}`);
    if (!background) console.log(`Gemini prepared (${since(started)}).`);
  } finally {
    if (held) await rm(lock, { force: true });
    process.removeListener("message", message); process.removeListener("disconnect", stop);
  }
}
