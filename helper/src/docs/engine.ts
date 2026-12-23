import MiniSearch from "minisearch";
import { getOrConvertDocument, loadCachedDocument } from "./cache.js";
import type { DocumentMetadata, DocumentOutlineItem, SearchResult } from "./types.js";

export interface LoadedDoc {
  metadata: DocumentMetadata;
  markdown: string;
  miniSearch?: MiniSearch;
  pageTexts?: Map<number, string>;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export class DocumentEngine {
  private docs = new Map<string, LoadedDoc>();
  private loading = new Map<string, Promise<LoadedDoc>>();
  private cachedChars = 0;

  private remember(doc: LoadedDoc): LoadedDoc {
    const docId = doc.metadata.docId;
    const previous = this.docs.get(docId);
    if (previous) {
      this.cachedChars -= previous.markdown.length;
      this.docs.delete(docId);
    }
    // Bound retained text and search indexes; evicted documents remain on disk.
    if (doc.markdown.length > 8_000_000) return doc;
    this.docs.set(docId, doc);
    this.cachedChars += doc.markdown.length;
    while (this.docs.size > 4 || this.cachedChars > 8_000_000) {
      const oldestId = this.docs.keys().next().value!;
      this.cachedChars -= this.docs.get(oldestId)!.markdown.length;
      this.docs.delete(oldestId);
    }
    return doc;
  }

  async getOrConvert(pdfBytes: Uint8Array, title?: string): Promise<{ metadata: DocumentMetadata; markdown: string }> {
    const res = await getOrConvertDocument(pdfBytes, title);
    const previous = this.docs.get(res.metadata.docId);
    this.remember(previous ?? { metadata: res.metadata, markdown: res.markdown });
    return { metadata: res.metadata, markdown: res.markdown };
  }

  async get(docId: string): Promise<LoadedDoc> {
    const doc = this.docs.get(docId);
    if (doc) {
      // Map insertion order doubles as the least-recently-used queue.
      this.docs.delete(docId);
      this.docs.set(docId, doc);
      return doc;
    }
    const existing = this.loading.get(docId);
    if (existing) return existing;
    const pending = (async () => {
      const loaded = await loadCachedDocument(docId);
      if (!loaded) throw new Error(`Document ${docId} not found in cache`);
      return this.remember({ metadata: loaded.metadata, markdown: loaded.markdown });
    })();
    this.loading.set(docId, pending);
    void pending.then(() => this.loading.delete(docId), () => this.loading.delete(docId));
    return pending;
  }

  private ensureIndex(doc: LoadedDoc): { miniSearch: MiniSearch; pageTexts: Map<number, string> } {
    if (doc.miniSearch && doc.pageTexts) {
      return { miniSearch: doc.miniSearch, pageTexts: doc.pageTexts };
    }

    const miniSearch = new MiniSearch({
      fields: ["text"],
      storeFields: ["page"],
      searchOptions: { boost: { text: 2 }, prefix: true, fuzzy: 0.2 },
    });

    const pageTexts = new Map<number, string>();
    const documents: { id: number; page: number; text: string }[] = [];

    const numPages = doc.metadata.pages;
    const offsets = doc.metadata.pageOffsets;
    for (let p = 1; p <= numPages; p++) {
      const start = offsets[p - 1] ?? 0;
      const end = p < numPages ? (offsets[p] ?? doc.markdown.length) : doc.markdown.length;
      const text = doc.markdown.slice(start, end);
      pageTexts.set(p, text);
      documents.push({ id: p, page: p, text });
    }

    miniSearch.addAll(documents);
    doc.miniSearch = miniSearch;
    doc.pageTexts = pageTexts;
    return { miniSearch, pageTexts };
  }

  async outline(docId: string): Promise<DocumentOutlineItem[]> {
    const doc = await this.get(docId);
    return doc.metadata.outline.map(item => {
      const page = item.page ?? item.fromPage;
      const label = item.label ?? doc.metadata.pageLabels?.[page - 1]?.trim();
      return {
        ...item,
        page,
        ...(label ? { label } : {}),
      };
    });
  }

  async search(docId: string, query: string, limit = 10): Promise<SearchResult[]> {
    const doc = await this.get(docId);
    if (doc.metadata.pages === 0 || doc.markdown.includes("no text layer (scanned PDF)")) { // legacy placeholder
      return [];
    }

    const { miniSearch, pageTexts } = this.ensureIndex(doc);
    const searchHits = miniSearch.search(query);
    const results: SearchResult[] = [];

    const queryTerms = query.toLowerCase().split(/\s+/).filter(Boolean);

    for (const hit of searchHits.slice(0, limit)) {
      const page = hit.page as number;
      const pageText = pageTexts.get(page) ?? "";
      const label = doc.metadata.pageLabels?.[page - 1]?.trim();

      // Find innermost section covering this page
      let sectionName: string | undefined;
      let deepestLevel = -1;
      for (const item of doc.metadata.outline) {
        if (item.fromPage <= page && page <= item.toPage) {
          if (item.level >= deepestLevel) {
            deepestLevel = item.level;
            sectionName = item.title;
          }
        }
      }

      // Generate snippet around match
      let matchIdx = -1;
      const lowerPageText = pageText.toLowerCase();
      for (const term of queryTerms) {
        const idx = lowerPageText.indexOf(term);
        if (idx >= 0 && (matchIdx === -1 || idx < matchIdx)) {
          matchIdx = idx;
        }
      }

      let snippet: string;
      if (matchIdx >= 0) {
        const snippetStart = Math.max(0, matchIdx - 60);
        const snippetEnd = Math.min(pageText.length, matchIdx + 120);
        let excerpt = pageText.slice(snippetStart, snippetEnd).replace(/\s+/g, " ").trim();
        if (snippetStart > 0) excerpt = "..." + excerpt;
        if (snippetEnd < pageText.length) excerpt = excerpt + "...";
        snippet = excerpt;
      } else {
        const firstLines = pageText.slice(0, 180).replace(/\s+/g, " ").trim();
        snippet = firstLines + (pageText.length > 180 ? "..." : "");
      }

      results.push({ page, ...(label ? { label } : {}), ...(sectionName ? { section: sectionName } : {}), snippet });
    }

    return results;
  }

  async read(
    docId: string,
    options: { section?: string; fromPage?: number; toPage?: number },
  ): Promise<string> {
    const doc = await this.get(docId);
    const numPages = doc.metadata.pages;

    if (numPages === 0 || doc.markdown.includes("no text layer (scanned PDF)")) {
      return doc.markdown;
    }

    let fromPage: number | undefined;
    let toPage: number | undefined;

    if (options.section) {
      const s = options.section.trim();
      const sNorm = s.toLowerCase();
      const sStripped = sNorm.replace(/^(?:section|chapter)\s+/i, "");

      // 1. Try outline lookup
      const outlineMatch =
        doc.metadata.outline.find(e => e.id === s || e.id === sStripped) ??
        doc.metadata.outline.find(e => e.title.toLowerCase() === sNorm || e.title.toLowerCase() === sStripped) ??
        doc.metadata.outline.find(e => e.title.toLowerCase().startsWith(sNorm) || e.title.toLowerCase().startsWith(sStripped)) ??
        doc.metadata.outline.find(e => e.title.toLowerCase().includes(sNorm) || e.title.toLowerCase().includes(sStripped));

      if (outlineMatch) {
        fromPage = outlineMatch.fromPage;
        toPage = outlineMatch.toPage;
      } else {
        // 2. Fall back to heading search in Markdown
        const escaped = escapeRegex(sStripped || s);
        const headingRegex = new RegExp(`^#+\\s*(?:Chapter\\s+|Section\\s+)?${escaped}\\b[^\\n]*`, "im");
        const match = doc.markdown.match(headingRegex);

        if (match && match.index !== undefined) {
          const matchPos = match.index;
          // Find preceding page marker
          const precedingText = doc.markdown.slice(0, matchPos);
          const lastPageMatch = [...precedingText.matchAll(/<!--\s*p\.\s*(\d+)/g)].pop();
          if (lastPageMatch) {
            fromPage = parseInt(lastPageMatch[1], 10);
            // Search for next heading to find end page
            const afterText = doc.markdown.slice(matchPos + match[0].length);
            const nextHeadingMatch = afterText.match(/^#+\s+[^\n]+/m);
            if (nextHeadingMatch && nextHeadingMatch.index !== undefined) {
              const nextPos = matchPos + match[0].length + nextHeadingMatch.index;
              const nextPreceding = doc.markdown.slice(0, nextPos);
              const nextHeadingPageMatch = [...nextPreceding.matchAll(/<!--\s*p\.\s*(\d+)/g)].pop();
              if (nextHeadingPageMatch) {
                const nextHeadingPage = parseInt(nextHeadingPageMatch[1], 10);
                toPage = nextHeadingPage > fromPage ? nextHeadingPage - 1 : fromPage;
              }
            }
            if (!toPage) {
              toPage = Math.min(numPages, fromPage + 5);
            }
          }
        }

        if (!fromPage) {
          throw new Error(`Section "${options.section}" not found in document outline or headings.`);
        }
      }
    }

    if (options.fromPage !== undefined) {
      fromPage = Math.max(1, Math.min(options.fromPage, numPages));
      toPage = options.toPage !== undefined ? Math.max(fromPage, Math.min(options.toPage, numPages)) : fromPage;
    }

    if (fromPage === undefined) {
      fromPage = 1;
      toPage = numPages;
    }
    if (toPage === undefined) {
      toPage = fromPage;
    }

    const startOffset = doc.metadata.pageOffsets[fromPage - 1] ?? 0;
    const endOffset = toPage < numPages ? (doc.metadata.pageOffsets[toPage] ?? doc.markdown.length) : doc.markdown.length;

    let content = doc.markdown.slice(startOffset, endOffset);
    const MAX_CHARS = 60_000;

    if (content.length > MAX_CHARS) {
      // Find page cut point
      let cutPage = fromPage;
      for (let p = fromPage; p <= toPage; p++) {
        const pageEnd = p < numPages ? (doc.metadata.pageOffsets[p] ?? doc.markdown.length) : doc.markdown.length;
        if (pageEnd - startOffset <= MAX_CHARS) {
          cutPage = p;
        } else {
          break;
        }
      }

      if (cutPage >= fromPage && cutPage < toPage) {
        const cutOffset = (cutPage < numPages ? doc.metadata.pageOffsets[cutPage] : doc.markdown.length) - startOffset;
        content = content.slice(0, cutOffset).trimEnd();
        const nextPage = cutPage + 1;
        content += `\n\n[Truncated at ~60,000 characters. To continue reading, call doc_read with fromPage=${nextPage} toPage=${toPage}]`;
      } else {
        // Single page exceeds 60k
        const cut = content.lastIndexOf("\n", MAX_CHARS);
        const cutIdx = cut > 0 ? cut : MAX_CHARS;
        content = content.slice(0, cutIdx).trimEnd();
        content += `\n\n[Truncated at ~60,000 characters: page ${fromPage} alone is longer than that. Use doc_search to find text in the rest of it.]`;
      }
    }

    return content;
  }
}
