import { createHash } from "node:crypto";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { DocumentMetadata, DocumentOutlineItem } from "./types.js";

interface RawTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
}

interface RawLine {
  y: number;
  items: RawTextItem[];
  fontSize: number;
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
): Promise<{ markdown: string; metadata: DocumentMetadata }> {
  const cleanBytes = new Uint8Array(pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength));
  const sha = createHash("sha256").update(cleanBytes).digest("hex");
  // Ordinary chats and cached documents do not need to load the PDF parser.
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: cleanBytes, useSystemFonts: true });
  try {
    return await extractDocument(await task.promise, sha, fallbackTitle);
  } finally {
    await task.destroy();
  }
}

async function extractDocument(
  doc: PDFDocumentProxy,
  sha: string,
  fallbackTitle?: string,
): Promise<{ markdown: string; metadata: DocumentMetadata }> {
  const numPages = doc.numPages;

  let pageLabels: string[] | undefined;
  try {
    const rawLabels = await doc.getPageLabels();
    if (Array.isArray(rawLabels) && rawLabels.length === numPages) {
      pageLabels = rawLabels;
    }
  } catch {
    // Page labels are optional
  }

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

  // Extract raw lines per page
  const pageRawLines: { pageNum: number; lines: RawLine[] }[] = [];
  const allFontSizes: number[] = [];
  let totalChars = 0;

  for (let p = 1; p <= numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const rawItems: RawTextItem[] = [];

    for (const item of content.items) {
      if (!("str" in item) || typeof item.str !== "string" || item.str.length === 0) continue;
      const x = item.transform[4];
      const y = item.transform[5];
      const width = item.width || 0;
      const height = item.height || 0;
      const fontSize = Math.hypot(item.transform[0], item.transform[1]) || height || 10;
      rawItems.push({ str: item.str, x, y, width, height, fontSize });
      allFontSizes.push(fontSize);
      totalChars += item.str.trim().length;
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

    pageRawLines.push({ pageNum: p, lines: lineBuckets });
    page.cleanup();
  }

  // Scanned PDF check: no text layer
  if (totalChars === 0) {
    const scannedMsg = "no text layer (scanned PDF); OCR not supported yet";
    return {
      markdown: scannedMsg,
      metadata: {
        docId: sha,
        title: fallbackTitle || "Scanned PDF",
        pages: numPages,
        outline: [],
        pageOffsets: [0],
        ...(pageLabels ? { pageLabels } : {}),
      },
    };
  }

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
        const isNumbered = /^(?:Chapter\s+\d+|[0-9]+(?:\.[0-9]+)*\b)/i.test(text);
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

    const raw = pageRawLines[p - 1];
    const textLines: string[] = [];

    // Reconstruct string for each line
    for (const line of raw.lines) {
      let lineText = "";
      for (const item of line.items) {
        const s = item.str;
        if (!s) continue;
        if (lineText.length === 0) {
          lineText = s;
        } else if (lineText.endsWith(" ") || s.startsWith(" ")) {
          lineText += s;
        } else {
          lineText += " " + s;
        }
      }
      const trimmed = lineText.trim();
      if (trimmed.length > 0) textLines.push(trimmed);
    }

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

    const pageContent = pageMarker + (processedLines.length > 0 ? processedLines.join("\n") + "\n" : "");
    markdownParts.push(pageContent);
    currentOffset += Buffer.byteLength(pageContent, "utf8"); // offset tracking
  }

  // Derive document title
  let title = fallbackTitle;
  try {
    const meta = (await doc.getMetadata().catch(() => null)) as { info?: Record<string, unknown> } | null;
    const metaTitle = meta?.info?.Title;
    if (typeof metaTitle === "string" && metaTitle.trim().length > 0) {
      title = metaTitle.trim();
    }
  } catch {
    // metadata is optional
  }
  if (!title && effectiveOutline.length > 0) {
    title = effectiveOutline[0].title;
  }
  if (!title) {
    title = `Document (${numPages} pages)`;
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

  return {
    markdown,
    metadata: {
      docId: sha,
      title,
      pages: numPages,
      outline: effectiveOutline,
      pageOffsets: charOffsets,
      ...(pageLabels ? { pageLabels } : {}),
    },
  };
}
