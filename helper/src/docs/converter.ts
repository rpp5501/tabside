import { createHash } from "node:crypto";
import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import type { ExtractJob, ExtractResult, RawLine } from "./extract-worker.js";
import { isGarbled, runningLines } from "./page-quality.js";
import { since, timing } from "../timing.js";
import type { DocumentMetadata, DocumentOutlineItem } from "./types.js";

// pdfjs runs only inside these workers (see extract-worker.ts) so the helper's event loop stays free
// and its memory goes back when they exit.
const WORKER_COUNT = Math.min(4, availableParallelism());
export const SCANNED_PAGE_NOTE = "[Scanned page: image only, no text layer. Its image is attached to the user's message when their question refers to this page and the provider accepts images.]";
export const GARBLED_PAGE_NOTE = "[Unreadable text layer on this page (garbled fonts or poor embedded OCR); text omitted. Its image is attached to the user's message when their question refers to this page and the provider accepts images.]";
export const SCANNED_PAGE_CHARS = 20;
const WORKER_URL = new URL("./extract-worker.js", import.meta.url);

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

export async function convertPdfToMarkdown(
  pdfBytes: Uint8Array,
  fallbackTitle?: string,
  sha: string = createHash("sha256").update(pdfBytes).digest("hex"),
): Promise<{ markdown: string; metadata: DocumentMetadata }> {
  const start = performance.now();
  const parts = await extractInWorkers(pdfBytes);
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
  const pageRawLines: { pageNum: number; lines: RawLine[] }[] = parts
    .flatMap(part => part.pages)
    .map((lines, i) => ({ pageNum: i + 1, lines }));
  const allFontSizes = parts.flatMap(part => part.fontSizes);
  const totalChars = parts.reduce((sum, part) => sum + part.totalChars, 0);

  // shortcut: a page with < 20 text chars counts as scanned (also true for blank pages); no image-operator check.
  const scannedPages = parts.flatMap(part => part.pageChars).flatMap((n, i) => (n < SCANNED_PAGE_CHARS ? [i + 1] : []));

  // Text of every non-empty line, built once. Garbled pages lose their text; running headers/footers lose their lines.
  const pageTexts = pageRawLines.map(({ lines }) => {
    const kept: RawLine[] = [], texts: string[] = [];
    for (const line of lines) {
      let lineText = "";
      for (const { str: s } of line.items) {
        if (!s) continue;
        lineText = lineText.length === 0 ? s : lineText.endsWith(" ") || s.startsWith(" ") ? lineText + s : lineText + " " + s;
      }
      const trimmed = lineText.trim();
      if (trimmed.length > 0) { kept.push(line); texts.push(trimmed); }
    }
    return { kept, texts };
  });
  const scannedSet = new Set(scannedPages);
  const garbledPages: number[] = [];
  pageTexts.forEach((page, i) => {
    if (!scannedSet.has(i + 1) && isGarbled(page.texts.join("\n"))) { garbledPages.push(i + 1); page.texts = []; page.kept = []; }
  });
  const imagePages = [...scannedPages, ...garbledPages].sort((a, b) => a - b);
  // Readable pages whose equations plain text garbles keep their text and also get an image for providers that read them.
  const mathPages = parts.flatMap(part => part.pageMath).flatMap((math, i) => (math && !imagePages.includes(i + 1) ? [i + 1] : []));
  const running = runningLines(pageTexts.map(p => p.texts), new Set(imagePages), flatOutline.map(item => item.title));
  pageTexts.forEach((p, i) => {
    p.kept = p.kept.filter((_, j) => !running[i].has(j));
    p.texts = p.texts.filter((_, j) => !running[i].has(j));
    pageRawLines[i].lines = p.kept;
  });

  // Compute body median font size
  allFontSizes.sort((a, b) => a - b);
  const medianFontSize = allFontSizes.length > 0 ? allFontSizes[Math.floor(allFontSizes.length / 2)] : 10;

  // If no outline exists, generate fallback outline from headings
  const hasOutline = flatOutline.length > 0;
  const fallbackOutline: DocumentOutlineItem[] = [];

  if (!hasOutline) {
    for (const { pageNum, lines } of pageRawLines) {
      for (const line of lines) {
        const text = line.items.map(i => i.str).join(" ").trim();
        if (!text) continue;
        // A number needs a word after it: lone sub/superscript digits and formulas such as "1/3" are lines of their own too.
        const isNumbered = /^(?:Chapter\s+\d+|[0-9]+(?:\.[0-9]+)*\.?\s+\p{L}{2})/iu.test(text);
        const isLargerFont = line.fontSize >= medianFontSize * 1.25;
        if (isNumbered || isLargerFont) {
          let level = 2;
          if (/^Chapter\s+\d+/i.test(text) || line.fontSize >= medianFontSize * 1.5) level = 1;
          else if (/^\d+\.\d+\.\d+\b/.test(text)) level = 3;
          else if (/^\d+\.\d+\b/.test(text)) level = 2;
          else if (level > 3) level = 3;

          const idMatch = text.match(/^(?:(?:Chapter|Section)\s+)?(\d+(?:\.\d+)*)\b/i);
          const label = pageLabels?.[pageNum - 1]?.trim();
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

  // Build Markdown per page
  const pageOffsets: number[] = [];
  const markdownParts: string[] = [];
  let currentOffset = 0;

  for (let p = 1; p <= numPages; p++) {
    pageOffsets.push(currentOffset);
    const label = pageLabels?.[p - 1]?.trim();
    const pageMarker = `<!-- p. ${p}${label ? ` (printed ${label})` : ""} -->\n`;

    const textLines = pageTexts[p - 1].texts;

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
    else if (garbledPages.includes(p)) processedLines.push(GARBLED_PAGE_NOTE);
    const pageContent = pageMarker + (processedLines.length > 0 ? processedLines.join("\n") + "\n" : "");
    markdownParts.push(pageContent);
    currentOffset += Buffer.byteLength(pageContent, "utf8"); // offset tracking
  }

  // Derive document title
  let title = metaTitle ?? fallbackTitle;
  if (!title && effectiveOutline.length > 0) {
    title = effectiveOutline[0].title;
  }
  if (!title) {
    title = `${imagePages.length === numPages ? "Scanned PDF" : "Document"} (${numPages} pages)`;
  }

  const markdown = markdownParts.join("\n");

  // Re-index offsets based on character positions in markdown string
  const charOffsets: number[] = [];
  let pos = 0;
  for (let p = 1; p <= numPages; p++) {
    charOffsets.push(pos);
    const label = pageLabels?.[p - 1]?.trim();
    const marker = `<!-- p. ${p}${label ? ` (printed ${label})` : ""} -->`;
    const nextIdx = markdown.indexOf(`<!-- p. ${p + 1}`, pos + marker.length);
    pos = nextIdx >= 0 ? nextIdx : markdown.length;
  }

  const quality = { textPages: numPages - imagePages.length, scannedPages: scannedPages.length, garbledPages: garbledPages.length };
  timing(`pdf convert ${sha.slice(0, 8)} pages=${numPages} text=${quality.textPages} scanned=${quality.scannedPages} garbled=${quality.garbledPages} math=${mathPages.length} ${since(start)}`);

  return {
    markdown,
    metadata: {
      docId: sha,
      title,
      pages: numPages,
      outline: effectiveOutline,
      pageOffsets: charOffsets,
      ...(imagePages.length ? { scannedPages: imagePages } : {}),
      mathPages, // always present: cache.ts converts entries made before math detection again
      quality,
      ...(pageLabels ? { pageLabels } : {}),
    },
  };
}
