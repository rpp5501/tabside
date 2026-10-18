// worker_threads entry for render.ts: renders the requested pages to JPEG with pdfjs + @napi-rs/canvas.
// Like extract-worker.ts it is the only place pdfjs is loaded, so the helper's main thread never sees it.
import { parentPort, workerData } from "node:worker_threads";

export interface RenderJob { bytes: Uint8Array; pages: number[]; longEdge: number; quality: number }
export interface RenderedPage { page: number; jpeg: Uint8Array }

const { bytes, pages, longEdge, quality } = workerData as RenderJob;
const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs");
const task = pdfjsLib.getDocument({ data: bytes, useSystemFonts: true, verbosity: 0 });
const out: RenderedPage[] = [];
try {
  const doc = await task.promise;
  for (const p of pages) {
    if (p < 1 || p > doc.numPages) continue;
    const page = await doc.getPage(p);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: longEdge / Math.max(base.width, base.height) });
    // pdfjs' own canvas factory loads @napi-rs/canvas in Node.
    const { canvas, context } = (doc as any).canvasFactory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({ canvasContext: context, viewport } as any).promise;
    out.push({ page: p, jpeg: new Uint8Array(canvas.toBuffer("image/jpeg", quality)) });
    page.cleanup();
  }
} finally {
  await task.destroy();
}
parentPort!.postMessage(out);
parentPort!.close();
