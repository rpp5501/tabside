// worker_threads entry for converter.ts: the only place pdfjs-dist is loaded, so the main thread stays
// free of it. Worker k of N extracts the raw text lines of its contiguous page range; worker 0 also reads
// page labels, the outline and the metadata title. Release pdfjs before posting the result and exiting.
import Module from "node:module";
import { parentPort, workerData } from "node:worker_threads";
import { isMathDense } from "./page-quality.js";
import type { DocumentOutlineItem } from "./types.js";

export interface RawTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
}

export interface RawLine {
  y: number;
  items: RawTextItem[];
  fontSize: number;
}

export interface ExtractJob {
  bytes: Uint8Array;
  k: number;
  count: number;
}

export interface ExtractResult {
  numPages: number;
  pages: RawLine[][]; // lines of this worker's pages, in page order
  fontSizes: number[];
  totalChars: number;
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
const task = pdfjsLib.getDocument({ data: bytes, useSystemFonts: true, verbosity: 0 });
try {
const doc = await task.promise;
const numPages = doc.numPages;
const result: ExtractResult = { numPages, pages: [], fontSizes: [], totalChars: 0, pageChars: [], pageMath: [] };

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
    const x = item.transform[4];
    const y = item.transform[5];
    const width = item.width || 0;
    const height = item.height || 0;
    const fontSize = Math.hypot(item.transform[0], item.transform[1]) || height || 10;
    const raw = { str: item.str, x, y, width, height, fontSize };
    rawItems.push(raw);
    // Code listings are full of one-letter tokens and operators; pdfjs reports monospace fonts by their fallback family.
    if (content.styles[item.fontName]?.fontFamily !== "monospace") mathItems.push(raw);
    result.fontSizes.push(fontSize);
    result.totalChars += item.str.trim().length;
    chars += item.str.trim().length;
  }

  // Group items into lines by y coordinate (threshold: 2-3 points)
  const lineBuckets: RawLine[] = [];
  for (const item of rawItems) {
    let bucket = lineBuckets.find(b => Math.abs(b.y - item.y) <= Math.max(2, item.height * 0.3));
    if (!bucket) {
      bucket = { y: item.y, items: [], fontSize: item.fontSize };
      lineBuckets.push(bucket);
    }
    bucket.items.push(item);
    if (item.fontSize > bucket.fontSize) bucket.fontSize = item.fontSize;
  }

  // Sort lines descending by y (top of page to bottom)
  lineBuckets.sort((a, b) => b.y - a.y);

  // Sort items within each line ascending by x (left to right)
  for (const line of lineBuckets) {
    line.items.sort((a, b) => a.x - b.x);
  }

  result.pages.push(lineBuckets);
  result.pageChars.push(chars);
  result.pageMath.push(isMathDense(mathItems));
  page.cleanup();
}

return result;
} finally {
  await task.destroy();
}
}

parentPort!.postMessage(await extract());
parentPort!.close();
