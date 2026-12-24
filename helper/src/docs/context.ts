import type { ContentBlock } from "@agentclientprotocol/sdk";
import type { LoadedDoc } from "./engine.js";
import { renderDocumentPages } from "./render.js";

export const MAX_PAGE_IMAGES = 6;
export const MAX_PAGE_IMAGE_BYTES = 4_000_000;

const pageList = (pages: number[]) => pages.length > 20 ? `${pages.slice(0, 20).join(", ")}, ...` : pages.join(", ");

/**
 * Images of scanned pages and of equation pages (whose text garbles formulas), one budget for the whole prompt, most relevant
 * first: pages the question names (directly or through a section or chapter), then the page in view, then, only when nothing
 * is named, the pages nearest the one in view (else the first ones). Each document gets a note on what was attached and what
 * was left out. Providers without images only hear about scanned pages, as before.
 */
export async function buildPageImageBlocks(docs: { doc: LoadedDoc; page?: number }[], text: string, acceptsImages: boolean, maxImages = MAX_PAGE_IMAGES, maxBytes = MAX_PAGE_IMAGE_BYTES): Promise<ContentBlock[]> {
  const notes: ContentBlock[] = [], named: [LoadedDoc, number][] = [], viewed: [LoadedDoc, number][] = [], nearby: [LoadedDoc, number, number][] = [];
  for (const { doc, page } of docs) {
    const scanned = doc.metadata.scannedPages ?? [];
    if (!acceptsImages) {
      if (scanned.length) notes.push({ type: "text", text: `Pages ${pageList(scanned)} of ${JSON.stringify(doc.metadata.title)} are scanned images without a text layer, and this provider cannot read images, so their content is unavailable. Tell the user instead of guessing.` });
      continue;
    }
    const pages = [...scanned, ...doc.metadata.mathPages ?? []].sort((a, b) => a - b);
    if (!pages.length) continue;
    const ranges = parseDocumentReferences(text, true).flatMap(ref => resolveDocumentReference(doc, ref) ?? []);
    for (const { fromPage, toPage } of ranges) for (const p of pages) if (p >= fromPage && p <= toPage) named.push([doc, p]);
    if (page && pages.includes(page)) viewed.push([doc, page]);
    if (!ranges.length) [...pages].sort((a, b) => Math.abs(a - (page ?? 0)) - Math.abs(b - (page ?? 0))).forEach((p, rank) => nearby.push([doc, p, rank]));
  }
  if (!acceptsImages) return notes;
  // Several documents without named pages take turns: each one's nearest page, then each one's second nearest, ...
  const ranked = [...named, ...viewed, ...nearby.sort((a, b) => a[2] - b[2]).map(([doc, p]) => [doc, p] as [LoadedDoc, number])]
    .filter(([doc, p], i, all) => all.findIndex(([d, q]) => d === doc && q === p) === i);
  const chosen = ranked.slice(0, Math.max(0, maxImages));
  const images = new Map<LoadedDoc, Map<number, Uint8Array>>(), failed = new Set<LoadedDoc>();
  await Promise.all([...new Set(chosen.map(([doc]) => doc))].map(doc =>
    renderDocumentPages(doc.metadata.docId, chosen.flatMap(([d, p]) => d === doc ? [p] : [])).then(m => images.set(doc, m), () => failed.add(doc))));
  const blocks: ContentBlock[] = [], sent = new Map<LoadedDoc, number[]>();
  let bytes = 0, total = 0;
  for (const [doc, p] of chosen) {
    const jpeg = images.get(doc)?.get(p);
    if (!jpeg || (total && bytes + jpeg.length > maxBytes)) continue; // the byte budget still lets the most relevant page through
    bytes += jpeg.length; total++;
    sent.set(doc, [...sent.get(doc) ?? [], p]);
    blocks.push({ type: "text", text: `[p. ${p}]` }, { type: "image", mimeType: "image/jpeg", data: Buffer.from(jpeg).toString("base64") });
  }
  const budgetCut = ranked.length > total && !failed.size;
  for (const { doc } of docs) {
    const scanned = doc.metadata.scannedPages ?? [], math = doc.metadata.mathPages ?? [];
    if (!scanned.length && !math.length) continue;
    const title = JSON.stringify(doc.metadata.title), got = (sent.get(doc) ?? []).sort((a, b) => a - b);
    const gotScanned = got.filter(p => scanned.includes(p)), gotMath = got.filter(p => math.includes(p));
    const leftScanned = scanned.filter(p => !got.includes(p)), leftMath = math.filter(p => !got.includes(p));
    const attached = [gotScanned.length ? `scanned pages ${gotScanned.join(", ")} (no text layer)` : "", gotMath.length ? `pages ${gotMath.join(", ")} (equations, which the extracted text garbles)` : ""].filter(Boolean).join(" and ");
    const parts = [
      failed.has(doc) ? `Page images of ${title} could not be rendered.` :
        got.length ? `${attached[0].toUpperCase() + attached.slice(1)} of ${title} are attached below as images; read them directly${gotMath.length ? ", taking formulas from the images," : ""} and cite [p. N].` : "",
      leftScanned.length ? `Scanned pages ${pageList(leftScanned)} of ${title} were not attached, so their content is unavailable.` : "",
      leftMath.length ? `Pages ${pageList(leftMath)} of ${title} have equations that the extracted text may garble; their images were not attached.` : "",
      (leftScanned.length || leftMath.length) && !failed.has(doc) ? `To see one, ask the user to name the page (e.g. "page 12").` : "",
    ];
    notes.push({ type: "text", text: parts.filter(Boolean).join(" ") });
  }
  if (budgetCut && notes.length) notes.push({ type: "text", text: `At most ${maxImages} page images (about ${Math.round(maxBytes / 1e6)} MB) are attached per message.` });
  return [...notes, ...blocks];
}

export type DocumentReference =
  | { kind: "section" | "chapter"; number: string }
  | { kind: "pages"; fromPage: number | string; toPage: number | string };
type PageRange = { fromPage: number; toPage: number };

export function parseDocumentReferences(text: string, hasDocument: boolean): DocumentReference[] {
  if (!hasDocument) return [];
  const references: DocumentReference[] = [];
  const pattern = /\b(?:pages?|pp?\.)\s*(\d+|[ivxlcdm]+)\b(?:\s*[-–—]\s*(\d+|[ivxlcdm]+)\b)?|\b(?:chapter|ch\.)\s*(\d+)\b|(?:\bsection\s*|§\s*)(\d+(?:\.\d+)*)|(?<![\w.])(\d+(?:\.\d+)+)(?![\w.]\d)/gi;
  for (const match of text.matchAll(pattern)) {
    if (match[1]) {
      const page = (s: string) => /^\d+$/.test(s) ? Number(s) : s.toLowerCase();
      const fromPage = page(match[1]), toPage = page(match[2] ?? match[1]);
      if (typeof fromPage === "string" || typeof toPage === "string" || (fromPage > 0 && toPage >= fromPage)) references.push({ kind: "pages", fromPage, toPage });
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

/** The page a position in the Markdown falls on. */
export function pageAt(metadata: LoadedDoc["metadata"], offset: number): number {
  return Math.max(1, metadata.pageOffsets.filter(start => start <= offset).length);
}

const numberedTitle = (title: string) => title.match(/^(?:Chapter\s+|Section\s+)?(\d+(?:\.\d+)*)(?:\.?\s|$)/i)?.[1];
const findHeadings = (markdown: string) =>
  [...markdown.matchAll(/^(?:#{1,6}\s+)?(?:(Chapter|Section)\s+)?(\d+(?:\.\d+)*)(?:\.?[ \t]+)([^\n]+)$/gim)]
    .filter(m => !/(?:\.\s*){3,}|\s\d+\s*$/.test(m[3]));

export function resolveDocumentReference(doc: LoadedDoc, ref: DocumentReference): PageRange | undefined {
  const { metadata, markdown } = doc;
  if (ref.kind === "pages") {
    const physical = (page: number | string) => metadata.pageLabels?.length
      ? metadata.pageLabels.findIndex(label => label.trim().toLowerCase() === String(page).toLowerCase()) + 1
      : typeof page === "number" ? page : 0;
    const fromPage = physical(ref.fromPage), toPage = physical(ref.toPage);
    return fromPage > 0 && fromPage <= metadata.pages && toPage >= fromPage
      ? { fromPage, toPage: Math.min(toPage, metadata.pages) } : undefined;
  }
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
  const headings = findHeadings(markdown);
  const heading = headings.find(m => m[2] === ref.number && (ref.kind !== "chapter" || /^chapter$/i.test(m[1] ?? "")));
  if (heading) {
    const fromPage = pageAt(metadata, heading.index!);
    // Unnumbered PDF bookmarks still carry the authoritative extent of this section.
    const bookmark = metadata.outline.filter(e => e.fromPage === fromPage).sort((a, b) => b.level - a.level)[0];
    if (bookmark) return { fromPage, toPage: bookmark.toPage };
    const depth = ref.number.split(".").length;
    const next = headings.find(m => m.index! > heading.index! && m[2] !== ref.number && m[2].split(".").length <= depth);
    const toPage = next ? Math.max(fromPage, pageAt(metadata, next.index!) - 1) : metadata.pages;
    return { fromPage, toPage };
  }
  return undefined;
}

function capped(text: string, limit: number, tools = true): string {
  if (text.length <= limit) return text;
  const notice = tools ? "\n[Truncated; use doc_read for the remaining content.]" : "\n[Truncated.]";
  return text.slice(0, Math.max(0, limit - notice.length)) + notice.slice(0, limit);
}

const outlineText = (doc: LoadedDoc) => doc.metadata.outline.map(e => `${e.id && !e.title.startsWith(e.id) ? e.id + " " : ""}${e.title} (pp. ${e.fromPage}–${e.toPage})`).join("\n");

/** The whole document as one block (outline first) when it fits in maxChars; undefined otherwise. */
export function buildWholeDocument(doc: LoadedDoc, maxChars: number): ContentBlock | undefined {
  const head = `Document "${doc.metadata.title}" (docId=${doc.metadata.docId}, ${doc.metadata.pages} pages). Full text below; cite [p. N].\nOutline:\n${outlineText(doc)}\n\n`;
  if (head.length + doc.markdown.length > maxChars) return undefined;
  return { type: "resource", resource: { uri: `file:///documents/${doc.metadata.docId}/${encodeURIComponent(doc.metadata.title)}.md`, mimeType: "text/markdown", text: head + doc.markdown } };
}

export type FocusedRange = { fromPage: number; toPage: number; label: string };

/** Separate coverage key so a partial excerpt never marks the whole document as delivered. */
export function focusCoverageKey(docId: string, range: FocusedRange): string {
  return `docpart:${docId}:${range.fromPage}-${range.toPage}`;
}

const BROAD_OR_CROSS_PART =
  /\b(?:whole|entire|all\s+of|the\s+(?:book|paper|doc(?:ument)?|pdf|article|report|thesis|manuscript|textbook|manual|dissertation)|overall|compare|comparison|contrast|versus|vs\.?|relate\b.{0,40}\bto\b|rest\s+of|the\s+rest|elsewhere|throughout|across|(?:other|earlier|later|previous|next)\s+(?:chapters?|sections?|parts?|pages?))\b/i;

const NARROW_INTENT =
  /\b(?:sum+[ae]?r[iy](?:[sz](?:e|es|ed|ing)|es|s)?|tl;?dr|recap|overview|key\s+(?:points?|ideas?|takeaways?)|main\s+(?:points?|ideas?|takeaways?)|takeaways?|gist|bullets?|bullet\s+points?|expla(?:in(?:s|ed|ing)?|n(?:e|ed|ing)|nations?)|expalin|clarif(?:y|ies|ied)|walk\s+(?:me\s+)?through|break\s*down|elaborate|describ(?:e|es|ing)|interpret|unpack|simplif(?:y|ies)|eli5|teach|understand|def(?:in(?:e|es|ed|ing|itions?)|ne)|deriv(?:e|es|ed|ing|ations?)|prov(?:e|es|ed|ing)|proof|solv(?:e|es|ed|ing)|solutions?|work\s+(?:through|out)|calculat(?:e|es|ing)|comput(?:e|es|ing)|evaluat(?:e|es|ing)|quiz+(?:es|ed|ing)?|test\s+me|flashcards?|practice\s+questions?|list(?:s|ed|ing)?|enumerat(?:e|es|ing)|extract|quot(?:e|es|ing)|translat(?:e|es|ing)|paraphras(?:e|es|ing)|rewrit(?:e|es|ing)|condens(?:e|es|ing)|study\s+notes?|cheat\s*sheet|notes?\s+(?:on|for|about|from)|outline|read\s+(?:me\s+)?(?:section|chapter|pages?|pp?\.)|tell\s+me\s+about|what\s+does\b.{0,40}\b(?:say|mean|claim|state|show|prove|define|cover|explain|describe|discuss|argue|conclude|list|give|do)|what(?:'s|\s+is|\s+are)\s+(?:in|on|covered\s+in|the\s+(?:main|key|point|idea|gist|theorem|lemma|equation|formula|definition|proof|result|conclusion|argument)))\b/i;

// Catches version ranges like "version 7.1 and 7.2" where the parser only skips the first number.
const VERSION_PAIR =
  /(?:\b(?:version|ver\.?|release|rel\.?)\s*\d+(?:\.\d+)+|(?<![a-z])v\d+(?:\.\d+)+)(?:\s*(?:and|or|to|with|vs\.?|versus|[-–—]|,)\s*(?:version\s+|ver\.?\s*|v\.?\s*)?\d+(?:\.\d+)+)+/i;

const NON_DOC_NUMBER_BEFORE = /(?:[$€£¥₹¢=<>~≈±]|(?<!\w)[+-])\s*$|\b(?:version|ver\.?|v|release|rel\.?|build)\s*$/i;
const NON_DOC_NUMBER_AFTER =
  /^\s*(?:%|°|Ω|σ)|^(?:[kKmMbBxXgGsSlLcCfFvVwWjJ])(?![a-z])|^\s+(?:m|g|l)(?![a-z])|^\s*(?:percent(?:age)?|pct|million|billion|trillion|thousand|hundred|times|fold|usd|eur|gbp|jpy|cad|aud|dollars?|euros?|pounds?|yen|cents?|kg|mg|ug|µg|lb|lbs|oz|tons?|tonnes?|grams?|kilograms?|milligrams?|km|cm|mm|um|µm|nm|mi|ft|yd|miles?|meters?|metres?|centimeters?|millimeters?|feet|inch(?:es)?|yards?|ms|ns|µs|μs|sec|secs|seconds?|min|mins|minutes?|hr|hrs|hours?|days?|weeks?|months?|years?|yrs?|kb|mb|gb|tb|pb|kib|mib|gib|tib|bytes?|bits?|bps|kbps|mbps|gbps|hz|khz|mhz|ghz|mph|kph|km\/h|m\/s|fps|rpm|deg|degrees?|kj|mj|cal|kcal|kw|mw|gw|wh|kwh|mv|kv|ma|ohms?|ml|gal|liters?|litres?|px|pt|em|rem|db|dpi|ppi|ph|gpa|pts|points?|stars?|sigma|sd|std)(?![a-z])/i;

function looksLikeNonDocNumber(question: string, ref: DocumentReference): boolean {
  if (VERSION_PAIR.test(question)) return true;
  if (ref.kind !== "section") return false;
  const escaped = ref.number.replace(/\./g, "\\.");
  if (new RegExp(`(?:\\bsection\\s*|§\\s*)${escaped}(?![\\w.]\\d)`, "i").test(question)) return false;
  const bare = new RegExp(`(?<![\\w.])${escaped}(?![\\w.]\\d)`, "gi");
  for (const match of question.matchAll(bare)) {
    const start = match.index!;
    if (NON_DOC_NUMBER_BEFORE.test(question.slice(0, start))) return true;
    if (NON_DOC_NUMBER_AFTER.test(question.slice(start + match[0].length))) return true;
  }
  return false;
}

function hasUniqueResolution(doc: LoadedDoc, ref: DocumentReference): boolean {
  const { metadata, markdown } = doc;
  if (ref.kind === "pages") {
    if (!metadata.pageLabels?.length) return true;
    const countLabel = (page: number | string) => {
      const target = String(page).toLowerCase();
      return metadata.pageLabels!.filter(label => label.trim().toLowerCase() === target).length;
    };
    return countLabel(ref.fromPage) === 1 && countLabel(ref.toPage) === 1;
  }
  const outlineMatches = metadata.outline.filter(e =>
    (ref.kind !== "chapter" || e.level === 1) && (e.id === ref.number || numberedTitle(e.title) === ref.number));
  if (outlineMatches.length > 1) return false;
  if (outlineMatches.length === 1) return true;
  if (ref.kind === "chapter") {
    const chapters = metadata.outline.filter(e => e.level === 1);
    if (chapters.every(e => !e.id && !numberedTitle(e.title))) return true;
  }
  return findHeadings(markdown).filter(m =>
    m[2] === ref.number && (ref.kind !== "chapter" || /^chapter$/i.test(m[1] ?? ""))).length <= 1;
}

/** Selects a narrow, uniquely resolved page range when the question targets only that part. */
export function selectFocusedRange(doc: LoadedDoc, question: string): FocusedRange | undefined {
  const refs = parseDocumentReferences(question, true);
  if (refs.length !== 1) return undefined;
  const ref = refs[0];
  if (looksLikeNonDocNumber(question, ref)) return undefined;
  if (BROAD_OR_CROSS_PART.test(question) || !NARROW_INTENT.test(question)) return undefined;
  if (!hasUniqueResolution(doc, ref)) return undefined;
  const range = resolveDocumentReference(doc, ref);
  if (!range || range.fromPage < 1 || range.toPage < range.fromPage || range.toPage > doc.metadata.pages) return undefined;
  const span = range.toPage - range.fromPage + 1;
  if (span >= doc.metadata.pages || span > Math.max(1, Math.floor(doc.metadata.pages * 0.5))) return undefined;
  const label = ref.kind === "pages"
    ? (ref.fromPage === ref.toPage ? `page ${ref.fromPage}` : `pages ${ref.fromPage}–${ref.toPage}`)
    : `${ref.kind} ${ref.number}`;
  return { fromPage: range.fromPage, toPage: range.toPage, label };
}

/** Framed partial excerpt for a focused range; returns undefined if it exceeds maxChars. */
export function buildFocusedDocument(doc: LoadedDoc, range: FocusedRange, maxChars: number): ContentBlock[] | undefined {
  const { docId, title, pages, pageOffsets, pageLabels } = doc.metadata;
  const { fromPage, toPage, label } = range;
  const fromLabel = pageLabels?.[fromPage - 1]?.trim();
  const toLabel = pageLabels?.[toPage - 1]?.trim();
  const printedNote = fromPage === toPage
    ? (fromLabel ? `, printed page ${fromLabel}` : "")
    : (fromLabel || toLabel ? `, printed pages ${fromLabel || "?"}–${toLabel || "?"}` : "");
  const pageSpan = fromPage === toPage ? `physical page ${fromPage}` : `physical pages ${fromPage}–${toPage}`;
  const verb = fromPage === toPage ? "is" : "are";
  const header =
    `Document "${title}" (docId=${docId}, ${pages} pages). ` +
    `ONLY ${pageSpan} (${label}${printedNote}) ${verb} included because the user asked about that part; the rest of the document was not sent. ` +
    `Cite [p. N] using physical page numbers. ` +
    `If answering needs other pages, read them with doc_read when available; otherwise say exactly which part is missing instead of guessing.\n` +
    `Outline:\n${capped(outlineText(doc), 4000)}`;
  const excerpt = doc.markdown.slice(pageOffsets[fromPage - 1] ?? 0, pageOffsets[toPage] ?? doc.markdown.length);
  if (header.length + excerpt.length > maxChars) return undefined;
  const name = `${title} — ${label} (pp. ${fromPage}–${toPage}).md`;
  return [
    { type: "text", text: header },
    { type: "resource", resource: { uri: `file:///documents/${docId}/${encodeURIComponent(name)}`, mimeType: "text/markdown", text: excerpt } },
  ];
}

/** tools: whether the agent has the doc_* tools; without them it is not told to call one. */
export function buildDocumentContext(doc: LoadedDoc | undefined, text: string, maxChars = 40_000, tools = true): ContentBlock[] {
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
    const content = capped(doc.markdown.slice(start, end), remaining, tools);
    remaining -= content.length;
    blocks.push({ type: "resource", resource: { uri: `file:///documents/${doc.metadata.docId}/${encodeURIComponent(name)}`, mimeType: "text/markdown", text: content } });
  }
  if (blocks.length) blocks.unshift({ type: "text", text: `The relevant section is included; answer from it and cite [p. N].${tools ? " Use doc_* tools only if something is missing." : ""}` });
  if (!references.length || unresolved) {
    const header = `Document "${doc.metadata.title}" (docId=${doc.metadata.docId}, ${doc.metadata.pages} pages). ${unresolved ? "Some references were not resolved. " : ""}${tools ? "Read the needed range with doc_read" : "The user can ask about a page or section by number to include its text"}; cite [p. N].\n`;
    blocks.push({ type: "text", text: capped(header + outlineText(doc), 6000, tools) });
  }
  return blocks;
}
