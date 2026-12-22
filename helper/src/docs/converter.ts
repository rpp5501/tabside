import { createHash } from "node:crypto";
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import type { ExtractJob, ExtractResult } from "./extract-worker.js";
import { isGarbled, runningLines } from "./page-quality.js";
import { since, timing } from "../timing.js";
import type { DocumentMetadata, DocumentOutlineItem } from "./types.js";

// pdfjs runs only inside these workers (see extract-worker.ts) so the helper's event loop stays free
// and its memory goes back when they exit.
const WORKER_COUNT = Math.min(4, availableParallelism());
export const SCANNED_PAGE_NOTE = "[Scanned page: image only, no text layer. Its image is attached to the user's message when their question refers to this page and the provider accepts images.]";
export const GARBLED_PAGE_NOTE = "[Unreadable text layer on this page (garbled fonts or poor embedded OCR); text omitted. Its image is attached to the user's message when their question refers to this page and the provider accepts images.]";
export const SCANNED_PAGE_CHARS = 20;
const PAGE_SEPARATOR = "\n";
const WORKER_URL = new URL("./extract-worker.js", import.meta.url);

function formatPageMarker(page: number, pageLabels?: string[]): string {
  const label = pageLabels?.[page - 1]?.trim();
  return `<!-- p. ${page}${label ? ` (printed ${label})` : ""} -->\n`;
}

/** Validates that every page offset points to the real page marker boundary in the assembled Markdown string. */
export function hasValidPageOffsets(
  markdown: string,
  metadata: Pick<DocumentMetadata, "pages" | "pageOffsets" | "pageLabels">,
): boolean {
  const { pages, pageOffsets, pageLabels } = metadata;
  if (!Number.isInteger(pages) || pages < 0) return false;
  if (!Array.isArray(pageOffsets) || pageOffsets.length !== pages) return false;
  for (let p = 1; p <= pages; p++) {
    const offset = pageOffsets[p - 1];
    if (!Number.isInteger(offset) || offset < 0 || offset > markdown.length) return false;
    if (p === 1 ? offset !== 0 : offset <= pageOffsets[p - 2]) return false;
    if (p > 1 && (offset < 2 || !markdown.startsWith("\n\n", offset - 2))) return false;
    if (!markdown.startsWith(formatPageMarker(p, pageLabels), offset)) return false;
  }
  return true;
}

async function extractInWorkers(pdfBytes: Uint8Array): Promise<ExtractResult[]> {
  const jobs = Array.from({ length: WORKER_COUNT }, (_, k) =>
    new Promise<ExtractResult>((resolve, reject) => {
      // Each worker needs its own copy, transferred (not structured-cloned: 66 MB x N clones are slow).
      const bytes = new Uint8Array(pdfBytes);
      const job: ExtractJob = { bytes, k, count: WORKER_COUNT };
      const worker = new Worker(WORKER_URL, { workerData: job, transferList: [bytes.buffer] });
      let result: ExtractResult | undefined;
      let failure: Error | undefined;
      worker.once("message", (message: ExtractResult) => { result = message; });
      // pdfjs exceptions (InvalidPDFException...) arrive as plain objects with name and message; keep them Errors.
      worker.once("error", error => { failure = error instanceof Error ? error : Object.assign(new Error(), error); });
      worker.once("exit", code => {
        if (failure) reject(failure);
        else if (code !== 0 || !result) reject(new Error(`PDF extraction worker exited with code ${code}`));
        else resolve(result);
      });
    }),
  );
  // Do not interrupt siblings while pdfjs/native modules initialize or clean up.
  // Both success and failure return only after every worker has released its heap.
  const results = await Promise.allSettled(jobs);
  const failure = results.find(result => result.status === "rejected");
  if (failure?.status === "rejected") throw failure.reason;
  return results.map(result => (result as PromiseFulfilledResult<ExtractResult>).value);
}

export function dehyphenateLines(lines: string[]): string[] {
  const result: string[] = [];
  let i = 0;
  while (i < lines.length) {
    let line = lines[i];
    while (i + 1 < lines.length) {
      const match = line.match(/^([\s\S]*?\b[a-zA-Z]+)-\s*$/);
      if (match) {
        const nextLine = lines[i + 1].trim();
        const nextMatch = nextLine.match(/^([a-zA-Z]+)([\s\S]*)$/);
        if (nextMatch) {
          line = match[1] + nextMatch[1] + (nextMatch[2] ? " " + nextMatch[2].trimStart() : "");
          i++;
          continue;
        }
      }
      break;
    }
    result.push(line);
    i++;
  }
  return result;
}

function normalizeTitle(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function assemblePdfMarkdown(
  parts: ExtractResult[],
  fallbackTitle?: string,
  sha = "",
): { markdown: string; metadata: DocumentMetadata } {
  const { numPages, pageLabels, outline: flatOutline = [], metaTitle } = parts[0];

  // Calculate toPage for each outline item
  for (let i = 0; i < flatOutline.length; i++) {
    const cur = flatOutline[i];
    let nextSameOrHigher: DocumentOutlineItem | undefined;
    for (let j = i + 1; j < flatOutline.length; j++) {
      if (flatOutline[j].level <= cur.level) {
        nextSameOrHigher = flatOutline[j];
        break;
      }
    }
    if (nextSameOrHigher) {
      cur.toPage = nextSameOrHigher.fromPage > cur.fromPage ? nextSameOrHigher.fromPage - 1 : cur.fromPage;
    } else {
      cur.toPage = numPages;
    }
    if (cur.toPage < cur.fromPage) cur.toPage = cur.fromPage;
  }

  // Group outline items by fromPage
  const outlineByPage = new Map<number, DocumentOutlineItem[]>();
  for (const item of flatOutline) {
    const list = outlineByPage.get(item.fromPage) ?? [];
    list.push(item);
    outlineByPage.set(item.fromPage, list);
  }

  // Merge the workers' page ranges (they are contiguous and in order)
  const pages = parts.flatMap(part => part.pages);

  // shortcut: a page with < 20 text chars counts as scanned (also true for blank pages); no image-operator check.
  const scannedPages = parts.flatMap(part => part.pageChars).flatMap((n, i) => (n < SCANNED_PAGE_CHARS ? [i + 1] : []));

  // Workers already built trimmed join #1 lines. Garbled pages lose their text; running headers/footers lose their lines.
  const pageTexts = pages.map(page => page.lines);
  const scannedSet = new Set(scannedPages);
  const garbledPages: number[] = [];
  pageTexts.forEach((lines, i) => {
    if (!scannedSet.has(i + 1) && isGarbled(lines.join("\n"))) { garbledPages.push(i + 1); pageTexts[i] = []; }
  });
  const garbledSet = new Set(garbledPages);
  const imagePages = [...scannedPages, ...garbledPages].sort((a, b) => a - b);
  const imageSet = new Set(imagePages);
  // Readable pages whose equations plain text garbles keep their text and also get an image for providers that read them.
  const mathPages = parts.flatMap(part => part.pageMath).flatMap((math, i) => (math && !imageSet.has(i + 1) ? [i + 1] : []));
  const running = runningLines(pageTexts, imageSet, flatOutline.map(item => item.title));
  pageTexts.forEach((lines, i) => {
    if (running[i].size > 0) pageTexts[i] = lines.filter((_, j) => !running[i].has(j));
  });

  // Compute exact body median font size from per-worker frequency histograms
  const fontSizeCounts = new Map<number, number>();
  let totalFontSizes = 0;
  for (const part of parts) {
    for (let i = 0; i < part.fontSizes.length; i++) {
      const size = part.fontSizes[i];
      const freq = part.fontCounts[i];
      fontSizeCounts.set(size, (fontSizeCounts.get(size) ?? 0) + freq);
      totalFontSizes += freq;
    }
  }
  let medianFontSize = 10;
  if (totalFontSizes > 0) {
    const sortedSizes = [...fontSizeCounts.entries()].sort((a, b) => a[0] - b[0]);
    const target = Math.floor(totalFontSizes / 2);
    let seen = 0;
    for (const [size, freq] of sortedSizes) {
      seen += freq;
      if (seen > target) {
        medianFontSize = size;
        break;
      }
    }
  }

  // If no outline exists, generate fallback outline from headings
  const hasOutline = flatOutline.length > 0;
  const fallbackOutline: DocumentOutlineItem[] = [];

  if (!hasOutline) {
    for (let i = 0; i < numPages; i++) {
      const pageNum = i + 1;
      if (garbledSet.has(pageNum)) continue;
      const page = pages[i];
      const removed = running[i];
      const overrides = page.outlineLines ? new Map(page.outlineLines) : undefined;
      for (let j = 0; j < page.lines.length; j++) {
        if (removed.has(j)) continue;
        const text = overrides?.get(j) ?? page.lines[j];
        if (!text) continue;
        const fontSize = page.fontSizes[j];
        // A number needs a word after it: lone sub/superscript digits and formulas such as "1/3" are lines of their own too.
        const isNumbered = /^(?:Chapter\s+\d+|[0-9]+(?:\.[0-9]+)*\.?\s+\p{L}{2})/iu.test(text);
        const isLargerFont = fontSize >= medianFontSize * 1.25;
        if (isNumbered || isLargerFont) {
          let level = 2;
          if (/^Chapter\s+\d+/i.test(text) || fontSize >= medianFontSize * 1.5) level = 1;
          else if (/^\d+\.\d+\.\d+\b/.test(text)) level = 3;
          else if (/^\d+\.\d+\b/.test(text)) level = 2;
          else if (level > 3) level = 3;

          const idMatch = text.match(/^(?:(?:Chapter|Section)\s+)?(\d+(?:\.\d+)*)\b/i);
          const label = pageLabels?.[i]?.trim();
          fallbackOutline.push({
            ...(idMatch ? { id: idMatch[1] } : {}),
            title: text,
            level,
            page: pageNum,
            fromPage: pageNum,
            toPage: pageNum,
            ...(label ? { label } : {}),
          });
        }
      }
    }

    // Calculate toPage for fallback outline items
    for (let i = 0; i < fallbackOutline.length; i++) {
      const cur = fallbackOutline[i];
      let nextSameOrHigher: DocumentOutlineItem | undefined;
      for (let j = i + 1; j < fallbackOutline.length; j++) {
        if (fallbackOutline[j].level <= cur.level) {
          nextSameOrHigher = fallbackOutline[j];
          break;
        }
      }
      cur.toPage = nextSameOrHigher && nextSameOrHigher.fromPage > cur.fromPage ? nextSameOrHigher.fromPage - 1 : numPages;
      if (cur.toPage < cur.fromPage) cur.toPage = cur.fromPage;
    }
  }

  const effectiveOutline = hasOutline ? flatOutline : fallbackOutline;

  // Build Markdown per page and track exact UTF-16 code unit offsets including join separators
  const pageOffsets: number[] = [];
  const markdownParts: string[] = [];
  let currentOffset = 0;

  for (let p = 1; p <= numPages; p++) {
    pageOffsets.push(currentOffset);
    const pageMarker = formatPageMarker(p, pageLabels);

    const textLines = pageTexts[p - 1];

    // De-hyphenate line ends
    let processedLines = dehyphenateLines(textLines);

    if (hasOutline) {
      const pageHeadings = outlineByPage.get(p) ?? [];
      const headingsToInsertAtTop: string[] = [];

      for (const item of pageHeadings) {
        const hashes = "#".repeat(Math.min(6, item.level));
        const headingMd = `${hashes} ${item.title}`;
        const normItem = normalizeTitle(item.title);

        let replaced = false;
        for (let idx = 0; idx < processedLines.length; idx++) {
          const normLine = normalizeTitle(processedLines[idx]);
          if (normLine.length > 3 && (normLine === normItem || normItem.startsWith(normLine) || normLine.startsWith(normItem))) {
            processedLines[idx] = headingMd;
            replaced = true;
            break;
          }
        }
        if (!replaced) {
          headingsToInsertAtTop.push(headingMd);
        }
      }

      if (headingsToInsertAtTop.length > 0) {
        processedLines = [...headingsToInsertAtTop, ...processedLines];
      }
    } else {
      // Fallback: apply heading formatting to large / numbered lines
      for (let idx = 0; idx < processedLines.length; idx++) {
        const line = processedLines[idx];
        const match = fallbackOutline.find(o => o.fromPage === p && o.title === line);
        if (match) {
          const hashes = "#".repeat(Math.min(6, match.level));
          processedLines[idx] = `${hashes} ${line}`;
        }
      }
    }

    if (scannedSet.has(p)) processedLines.push(SCANNED_PAGE_NOTE);
    else if (garbledSet.has(p)) processedLines.push(GARBLED_PAGE_NOTE);
    const pageContent = pageMarker + (processedLines.length > 0 ? processedLines.join("\n") + "\n" : "");
    markdownParts.push(pageContent);
    if (p < numPages) currentOffset += pageContent.length + PAGE_SEPARATOR.length;
  }

  // Derive document title
  let title = metaTitle ?? fallbackTitle;
  if (!title && effectiveOutline.length > 0) {
    title = effectiveOutline[0].title;
  }
  if (!title) {
    title = `${imagePages.length === numPages ? "Scanned PDF" : "Document"} (${numPages} pages)`;
  }

  const markdown = markdownParts.join(PAGE_SEPARATOR);
  const quality = { textPages: numPages - imagePages.length, scannedPages: scannedPages.length, garbledPages: garbledPages.length };

  return {
    markdown,
    metadata: {
      docId: sha,
      title,
      pages: numPages,
      outline: effectiveOutline,
      pageOffsets,
      ...(imagePages.length ? { scannedPages: imagePages } : {}),
      mathPages, // always present: cache.ts converts entries made before math detection again
      quality,
      ...(pageLabels ? { pageLabels } : {}),
    },
  };
}

export async function convertPdfToMarkdown(
  pdfBytes: Uint8Array,
  fallbackTitle?: string,
  sha: string = createHash("sha256").update(pdfBytes).digest("hex"),
): Promise<{ markdown: string; metadata: DocumentMetadata }> {
  const start = performance.now();
  const parts = await extractInWorkers(pdfBytes);
  const result = assemblePdfMarkdown(parts, fallbackTitle, sha);
  const { quality, mathPages = [], pages } = result.metadata;
  timing(`pdf convert ${sha.slice(0, 8)} pages=${pages} text=${quality?.textPages ?? pages} scanned=${quality?.scannedPages ?? 0} garbled=${quality?.garbledPages ?? 0} math=${mathPages.length} ${since(start)}`);
  return result;
}
