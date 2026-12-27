// worker_threads entry for converter.ts: the only place pdfjs-dist is loaded, so the main thread stays
// free of it. Worker k of N extracts the raw text lines of its contiguous page range; worker 0 also reads
// page labels, the outline and the metadata title. Release pdfjs before posting the result and exiting.
import Module from "node:module";
import { parentPort, workerData } from "node:worker_threads";
import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import { pageLines } from "./page-layout.js";
import { pageNotes } from "./page-notes.js";
import { isMathDense } from "./page-quality.js";
import type { DocumentOutlineItem } from "./types.js";

export interface RawTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  turn?: number; // quarter turns of sideways text, whose x and y are then along and across the text; 0.5 for any other angle
  rtl?: boolean;
}

export interface ExtractedPage {
  lines: string[]; // join #1 trimmed, non-empty, sorted top-to-bottom
  fontSizes: number[]; // max item fontSize per line, parallel to lines
  outlineLines?: [number, string][]; // [lineIndex, join #2 trimmed] when different from lines[lineIndex]
}

export interface ExtractJob {
  bytes: Uint8Array;
  k: number;
  count: number;
}

export interface ExtractResult {
  numPages: number;
  pages: ExtractedPage[]; // lines of this worker's pages, in page order
  fontSizes: Float64Array; // distinct font sizes across this worker's range
  fontCounts: Uint32Array; // occurrences per distinct font size, parallel to fontSizes
  pageChars: number[]; // trimmed text length per page of this worker's range
  pageMath: boolean[]; // per page of this worker's range: equations that plain text garbles (isMathDense)
  // worker 0 only
  pageLabels?: string[];
  outline?: DocumentOutlineItem[];
  metaTitle?: string;
}

const { bytes, k, count } = workerData as ExtractJob;

// pdfjs's Node build loads the native @napi-rs/canvas addon at import; concurrent worker teardown then
// crashes the whole process (0xC0000005 on Windows). Text extraction never renders, so refuse it.
const nodeModule = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown };
const load = nodeModule._load;
nodeModule._load = function (request, ...rest) {
  if (request === "@napi-rs/canvas") throw new Error("canvas disabled in PDF text extraction");
  return load.call(this, request, ...rest);
};
// pdfjs's import-time warnings use console.log; worker stdout reaches the helper's native-messaging stdout.
console.log = console.error;

async function extract(): Promise<ExtractResult> {
const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs");
// verbosity 0: pdfjs warnings go to console.log, which would end up on the helper's native-messaging stdout.
// Many Chinese, Japanese and Korean PDFs name a character table instead of carrying it; without pdfjs's copies their text is empty.
const cMapUrl = join(dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")), "cmaps") + sep;
const task = pdfjsLib.getDocument({ data: bytes, useSystemFonts: true, cMapUrl, cMapPacked: true, verbosity: 0 });
try {
const doc = await task.promise;
const numPages = doc.numPages;
const fontSizeCounts = new Map<number, number>();
const pages: ExtractedPage[] = [];
const pageChars: number[] = [];
const pageMath: boolean[] = [];
const result: ExtractResult = { numPages, pages, fontSizes: new Float64Array(0), fontCounts: new Uint32Array(0), pageChars, pageMath };

if (k === 0) {
  try {
    const rawLabels = await doc.getPageLabels();
    if (Array.isArray(rawLabels) && rawLabels.length === numPages) {
      result.pageLabels = rawLabels;
    }
  } catch {
    // Page labels are optional
  }
  const pageLabels = result.pageLabels;

  // Extract outline / bookmarks
  const rawOutline = await doc.getOutline().catch(() => null);
  const flatOutline: DocumentOutlineItem[] = [];

  async function walkOutline(items: any[], level = 1): Promise<void> {
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      let dest = item.dest;
      if (typeof dest === "string") {
        dest = await doc.getDestination(dest).catch(() => null);
      }
      let pageNumber: number | null = null;
      if (Array.isArray(dest) && dest.length > 0) {
        if (typeof dest[0] === "number") {
          pageNumber = dest[0] + 1;
        } else if (dest[0] && typeof dest[0] === "object") {
          try {
            const pageIndex = await doc.getPageIndex(dest[0]);
            pageNumber = pageIndex + 1;
          } catch {
            // Cannot resolve page ref
          }
        }
      }

      const title = typeof item.title === "string" ? item.title.trim() : "";
      if (pageNumber !== null && title.length > 0) {
        const idMatch = title.match(/^(?:(?:Chapter|Section)\s+)?(\d+(?:\.\d+)*)\b/i);
        const label = pageLabels?.[pageNumber - 1]?.trim();
        flatOutline.push({
          ...(idMatch ? { id: idMatch[1] } : {}),
          title,
          level,
          page: pageNumber,
          fromPage: pageNumber,
          toPage: pageNumber,
          ...(label ? { label } : {}),
        });
      }

      if (Array.isArray(item.items) && item.items.length > 0) {
        await walkOutline(item.items, level + 1);
      }
    }
  }

  if (Array.isArray(rawOutline) && rawOutline.length > 0) {
    await walkOutline(rawOutline, 1);
  }
  result.outline = flatOutline;

  try {
    const meta = (await doc.getMetadata().catch(() => null)) as { info?: Record<string, unknown> } | null;
    const metaTitle = meta?.info?.Title;
    if (typeof metaTitle === "string" && metaTitle.trim().length > 0) {
      result.metaTitle = metaTitle.trim();
    }
  } catch {
    // metadata is optional
  }
}

// Extract raw lines for this worker's page range
for (let p = Math.floor((k * numPages) / count) + 1; p <= Math.floor(((k + 1) * numPages) / count); p++) {
  const page = await doc.getPage(p);
  const content = await page.getTextContent();
  const rawItems: RawTextItem[] = [], mathItems: RawTextItem[] = [];
  let chars = 0;

  for (const item of content.items) {
    if (!("str" in item) || typeof item.str !== "string" || item.str.length === 0) continue;
    const [a, b, , , px, py] = item.transform;
    const quarter = Math.atan2(b, a) / (Math.PI / 2), nearest = Math.round(quarter);
    const turn = Math.abs(quarter - nearest) > 0.1 ? 0.5 : (nearest + 4) % 4;
    const [x, y] = turn === 1 ? [py, -px] : turn === 2 ? [-px, -py] : turn === 3 ? [-py, px] : [px, py];
    const width = item.width || 0;
    const height = item.height || 0;
    const fontSize = Math.hypot(item.transform[0], item.transform[1]) || height || 10;
    const raw: RawTextItem = { str: item.str, x, y, width, height, fontSize, ...(turn ? { turn } : {}), ...(item.dir === "rtl" ? { rtl: true } : {}) };
    rawItems.push(raw);
    // Code listings are full of one-letter tokens and operators; pdfjs reports monospace fonts by their fallback family.
    if (content.styles[item.fontName]?.fontFamily !== "monospace") mathItems.push(raw);
    fontSizeCounts.set(fontSize, (fontSizeCounts.get(fontSize) ?? 0) + 1);
    chars += item.str.trim().length;
  }

  const math = isMathDense(mathItems), notes = pageNotes(await page.getAnnotations().catch(() => []), rawItems);
  const lines: string[] = [], lineFontSizes: number[] = [];
  let outlineLines: [number, string][] | undefined;
  for (const { text, outline, fontSize } of pageLines([...rawItems, ...notes.fields], !math)) {
    if (outline !== text) (outlineLines ??= []).push([lines.length, outline]);
    lines.push(text);
    lineFontSizes.push(fontSize);
  }
  for (const note of notes.lines) { lines.push(note); lineFontSizes.push(0); }

  pages.push(outlineLines ? { lines, fontSizes: lineFontSizes, outlineLines } : { lines, fontSizes: lineFontSizes });
  pageChars.push(chars);
  pageMath.push(math);
  page.cleanup();
}

const fontSizes = new Float64Array(fontSizeCounts.size);
const fontCounts = new Uint32Array(fontSizeCounts.size);
let fi = 0;
for (const [size, freq] of fontSizeCounts) {
  fontSizes[fi] = size;
  fontCounts[fi] = freq;
  fi++;
}
result.fontSizes = fontSizes;
result.fontCounts = fontCounts;

return result;
} finally {
  await task.destroy();
}
}

const extracted = await extract();
const transfer: ArrayBuffer[] = [];
if (extracted.fontSizes.byteLength > 0) transfer.push(extracted.fontSizes.buffer as ArrayBuffer);
if (extracted.fontCounts.byteLength > 0) transfer.push(extracted.fontCounts.buffer as ArrayBuffer);
parentPort!.postMessage(extracted, transfer);
parentPort!.close();
