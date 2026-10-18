import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { getDocsCacheDir } from "./cache.js";
import type { RenderJob, RenderedPage } from "./render-worker.js";

const LONG_EDGE = 1500; // px; readable small print, ~150-400 KB as JPEG
const QUALITY = 80;
const WORKER_URL = new URL("./render-worker.js", import.meta.url);

function renderInWorker(bytes: Uint8Array, pages: number[]): Promise<RenderedPage[]> {
  return new Promise((resolve, reject) => {
    const job: RenderJob = { bytes, pages, longEdge: LONG_EDGE, quality: QUALITY };
    const worker = new Worker(WORKER_URL, { workerData: job, transferList: [bytes.buffer as ArrayBuffer] });
    let result: RenderedPage[] | undefined, failure: Error | undefined;
    worker.once("message", (m: RenderedPage[]) => { result = m; });
    worker.once("error", e => { failure = e instanceof Error ? e : Object.assign(new Error(), e); });
    worker.once("exit", code => failure ? reject(failure) : code !== 0 || !result ? reject(new Error(`PDF render worker exited with code ${code}`)) : resolve(result));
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
    const rendered = await renderInWorker(new Uint8Array(await readFile(join(dir, `${docId}.pdf`))), missing);
    await mkdir(dir, { recursive: true });
    await Promise.all(rendered.map(async ({ page, jpeg }) => { images.set(page, jpeg); await writeFile(join(dir, `${docId}.p${page}.jpg`), jpeg); }));
  }
  return images;
}
