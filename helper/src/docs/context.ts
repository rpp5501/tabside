import type { ContentBlock } from "@agentclientprotocol/sdk";
import type { LoadedDoc } from "./engine.js";

export type DocumentReference =
  | { kind: "section" | "chapter"; number: string }
  | { kind: "pages"; fromPage: number; toPage: number };
type PageRange = { fromPage: number; toPage: number };

export function parseDocumentReferences(text: string, hasDocument: boolean): DocumentReference[] {
  if (!hasDocument) return [];
  const references: DocumentReference[] = [];
  const pattern = /\b(?:pages?|pp\.)\s*(\d+)(?:\s*[-–—]\s*(\d+))?|\b(?:chapter|ch\.)\s*(\d+)\b|(?:\bsection\s*|§\s*)(\d+(?:\.\d+)*)|(?<![\w.])(\d+(?:\.\d+)+)(?![\w.]\d)/gi;
  for (const match of text.matchAll(pattern)) {
    if (match[1]) {
      const fromPage = Number(match[1]), toPage = Number(match[2] ?? match[1]);
      if (fromPage > 0 && toPage >= fromPage) references.push({ kind: "pages", fromPage, toPage });
    } else if (match[3]) {
      if (Number(match[3]) > 0) references.push({ kind: "chapter", number: match[3] });
    } else {
      if (match[5] && /(?:version|v)\s*$/i.test(text.slice(0, match.index))) continue;
      const number = match[4] ?? match[5];
      // A three-part bare number is normally a version; explicit sections still accept it.
      if (match[5] && number.split(".").length > 2) continue;
      references.push({ kind: "section", number });
    }
  }
  return references.filter((ref, i) => references.findIndex(r => JSON.stringify(r) === JSON.stringify(ref)) === i);
}

function pageAt(doc: LoadedDoc, offset: number): number {
  let page = 1;
  for (let i = 0; i < doc.metadata.pageOffsets.length; i++) {
    if (doc.metadata.pageOffsets[i] > offset) break;
    page = i + 1;
  }
  return page;
}

export function resolveDocumentReference(doc: LoadedDoc, ref: DocumentReference): PageRange | undefined {
  const { metadata, markdown } = doc;
  if (ref.kind === "pages") return ref.fromPage <= metadata.pages ? { fromPage: ref.fromPage, toPage: Math.min(ref.toPage, metadata.pages) } : undefined;
  const numberedTitle = (title: string) => title.match(/^(?:Chapter\s+|Section\s+)?(\d+(?:\.\d+)*)(?:\.?\s|$)/i)?.[1];
  const item = metadata.outline.find(e => (ref.kind !== "chapter" || e.level === 1) && (e.id === ref.number || numberedTitle(e.title) === ref.number));
  if (item) return { fromPage: item.fromPage, toPage: item.toPage };
  if (ref.kind === "chapter") {
    const chapters = metadata.outline.filter(e => e.level === 1);
    if (chapters.every(e => !e.id && !numberedTitle(e.title))) {
      const chapter = chapters[Number(ref.number) - 1];
      if (chapter) return { fromPage: chapter.fromPage, toPage: chapter.toPage };
    }
  }

  // Skip dotted-leader TOC entries and running headers ending in a page number.
  const headings = [...markdown.matchAll(/^(?:#{1,6}\s+)?(?:(Chapter|Section)\s+)?(\d+(?:\.\d+)*)(?:\.?[ \t]+)([^\n]+)$/gim)]
    .filter(m => !/(?:\.\s*){3,}|\s\d+\s*$/.test(m[3]));
  const heading = headings.find(m => m[2] === ref.number && (ref.kind !== "chapter" || /^chapter$/i.test(m[1] ?? "")));
  if (heading) {
    const fromPage = pageAt(doc, heading.index!);
    // Unnumbered PDF bookmarks still carry the authoritative extent of this section.
    const bookmark = metadata.outline.filter(e => e.fromPage === fromPage).sort((a, b) => b.level - a.level)[0];
    if (bookmark) return { fromPage, toPage: bookmark.toPage };
    const depth = ref.number.split(".").length;
    const next = headings.find(m => m.index! > heading.index! && m[2] !== ref.number && m[2].split(".").length <= depth);
    const toPage = next ? Math.max(fromPage, pageAt(doc, next.index!) - 1) : metadata.pages;
    return { fromPage, toPage };
  }
  return undefined;
}

function capped(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const notice = "\n[Truncated; use doc_read for the remaining content.]";
  return text.slice(0, Math.max(0, limit - notice.length)) + notice.slice(0, limit);
}

export function buildDocumentContext(doc: LoadedDoc | undefined, text: string, maxChars = 40_000): ContentBlock[] {
  if (!doc) return [];
  const references = parseDocumentReferences(text, true);
  const blocks: ContentBlock[] = [];
  let remaining = maxChars;
  let unresolved = false;
  for (const ref of references) {
    const range = resolveDocumentReference(doc, ref);
    if (!range || remaining < 100) { unresolved = true; continue; }
    const label = ref.kind === "pages" ? `pages ${ref.fromPage}–${ref.toPage}` : `${ref.kind} ${ref.number}`;
    const name = `${doc.metadata.title} — ${label} (pp. ${range.fromPage}–${range.toPage}).md`;
    const start = doc.metadata.pageOffsets[range.fromPage - 1] ?? 0;
    const end = doc.metadata.pageOffsets[range.toPage] ?? doc.markdown.length;
    const content = capped(doc.markdown.slice(start, end), remaining);
    remaining -= content.length;
    blocks.push({ type: "resource", resource: { uri: `file:///documents/${doc.metadata.docId}/${encodeURIComponent(name)}`, mimeType: "text/markdown", text: content } });
  }
  if (blocks.length) blocks.unshift({ type: "text", text: "The relevant section is included; answer from it and cite [p. N]. Use doc_* tools only if something is missing." });
  if (!references.length || unresolved) {
    const limitation = doc.markdown === "no text layer (scanned PDF); OCR not supported yet" ? `This document has ${doc.markdown}. ` : "";
    const header = `${limitation}Document "${doc.metadata.title}" (docId=${doc.metadata.docId}, ${doc.metadata.pages} pages). ${unresolved ? "Some references were not resolved. " : ""}Read the needed range with doc_read; cite [p. N].\n`;
    blocks.push({ type: "text", text: capped(header + doc.metadata.outline.map(e => `${e.id && !e.title.startsWith(e.id) ? e.id + " " : ""}${e.title} (pp. ${e.fromPage}–${e.toPage})`).join("\n"), 6000) });
  }
  return blocks;
}
