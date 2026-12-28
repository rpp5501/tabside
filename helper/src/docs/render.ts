import { fork } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getDocsCacheDir } from "./cache.js";
import type { RenderJob, RenderedPage } from "./render-worker.js";

const LONG_EDGE = 1500; // px; readable small print, ~150-400 KB as JPEG
const QUALITY = 80;
const TIMEOUT = 60_000; // then the question goes out with a note that the images are missing
const WORKER_PATH = fileURLToPath(new URL("./render-worker.js", import.meta.url));

function render(bytes: Uint8Array, pages: number[]): Promise<RenderedPage[]> {
  return new Promise((resolve, reject) => {
    const job: RenderJob = { bytes, pages, longEdge: LONG_EDGE, quality: QUALITY };
    // Its own output is dropped, because the helper's stdout carries messages to Chrome.
    const child = fork(WORKER_PATH, [], { execArgv: [], serialization: "advanced", stdio: ["ignore", "ignore", "ignore", "ipc"], timeout: TIMEOUT, killSignal: "SIGKILL", windowsHide: true });
    child.once("message", m => { resolve(m as RenderedPage[]); child.kill("SIGKILL"); });
    child.once("error", reject);
    child.once("exit", (code, signal) => reject(new Error(`PDF render process ended with ${signal ?? `code ${code}`}`))); // no effect after a message
    child.send(job, error => { if (error) reject(error); });
  });
}

/** JPEG bytes of the given 1-based pages of a cached scanned document, rendered once and cached next to it. */
export async function renderDocumentPages(docId: string, pages: number[]): Promise<Map<number, Uint8Array>> {
  const dir = getDocsCacheDir();
  const images = new Map<number, Uint8Array>();
  const missing: number[] = [];
  for (const p of pages) {
    try { images.set(p, await readFile(join(dir, `${docId}.p${p}.jpg`))); } catch { missing.push(p); }
  }
  if (missing.length) {
    const rendered = await render(await readFile(join(dir, `${docId}.pdf`)), missing);
    await mkdir(dir, { recursive: true });
    await Promise.all(rendered.map(async ({ page, jpeg }) => { images.set(page, jpeg); await writeFile(join(dir, `${docId}.p${page}.jpg`), jpeg); }));
  }
  return images;
}
