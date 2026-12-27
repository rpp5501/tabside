// worker_threads entry for render.ts: renders the requested pages to JPEG with pdfjs + @napi-rs/canvas.
// Like extract-worker.ts it is the only place pdfjs is loaded, so the helper's main thread never sees it.
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import { parentPort, workerData } from "node:worker_threads";

export interface RenderJob { bytes: Uint8Array; pages: number[]; longEdge: number; quality: number }
export interface RenderedPage { page: number; jpeg: Uint8Array }

const { bytes, pages, longEdge, quality } = workerData as RenderJob;
const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs");
// Fonts a PDF names without embedding (Times, Helvetica, Symbol...) come from pdfjs' own data: Node's canvas has no system
// fonts, so with useSystemFonts their text would render blank.
const data = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
const standardFontDataUrl = join(data, "standard_fonts") + sep;
const task = pdfjsLib.getDocument({ data: bytes, useSystemFonts: false, standardFontDataUrl, cMapUrl: join(data, "cmaps") + sep, cMapPacked: true, verbosity: 0 });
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
