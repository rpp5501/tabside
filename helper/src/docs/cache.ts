import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convertPdfToMarkdown, hasValidPageOffsets, LAYOUT } from "./converter.js";
import type { DocumentMetadata } from "./types.js";

export function getDocsCacheDir(): string {
  // LOCALAPPDATA is always set on Windows; elsewhere (tests, Linux) use the temp folder, not the working directory.
  return join(process.env.LOCALAPPDATA || tmpdir(), "ai-side-panel", "docs");
}

const inFlightConversions = new Map<
  string,
  Promise<{ metadata: DocumentMetadata; markdown: string; cacheHit: boolean }>
>();

function isLegacyPlaceholder(markdown: string, metadata: DocumentMetadata): boolean {
  return metadata.pages === 0 || (!metadata.mathPages && markdown.includes("no text layer (scanned PDF)"));
}

function isCacheMetadata(value: unknown): value is DocumentMetadata {
  return typeof value === "object" && value !== null;
}

async function reconvertFromCachedPdf(
  dir: string,
  docId: string,
  fallbackTitle?: string,
): Promise<{ metadata: DocumentMetadata; markdown: string } | null> {
  if (!/^[0-9a-f]{64}$/.test(docId)) return null;
  const key = join(dir, docId);
  let pdfBytes: Uint8Array;
  try {
    pdfBytes = new Uint8Array(await readFile(join(dir, `${docId}.pdf`)));
  } catch {
    return null;
  }
  if (createHash("sha256").update(pdfBytes).digest("hex") !== docId) return null;

  const existing = inFlightConversions.get(key);
  if (existing) {
    try {
      const res = await existing;
      return { metadata: res.metadata, markdown: res.markdown };
    } catch {
      return null;
    }
  }

  const pending = (async () => {
    const result = await convertPdfToMarkdown(pdfBytes, fallbackTitle, docId);
    try {
      await mkdir(dir, { recursive: true });
      await Promise.all([
        writeFile(join(dir, `${docId}.json`), JSON.stringify(result.metadata, null, 2), "utf8"),
        writeFile(join(dir, `${docId}.md`), result.markdown, "utf8"),
      ]);
    } catch {
      // Cache write errors should not discard the valid reconverted document or delete user files.
    }
    return { metadata: result.metadata, markdown: result.markdown, cacheHit: false };
  })();
  inFlightConversions.set(key, pending);
  void pending.then(() => inFlightConversions.delete(key), () => inFlightConversions.delete(key));
  try {
    const res = await pending;
    return { metadata: res.metadata, markdown: res.markdown };
  } catch {
    return null;
  }
}

export function getOrConvertDocument(
  pdfBytes: Uint8Array,
  fallbackTitle?: string,
): Promise<{ metadata: DocumentMetadata; markdown: string; cacheHit: boolean }> {
  const sha = createHash("sha256").update(pdfBytes).digest("hex");
  const dir = getDocsCacheDir();
  const mdPath = join(dir, `${sha}.md`);
  const jsonPath = join(dir, `${sha}.json`);
  const key = join(dir, sha);
  const existing = inFlightConversions.get(key);
  if (existing) return existing;

  const pending = (async () => {
    try {
      const [jsonStr, markdown] = await Promise.all([
        readFile(jsonPath, "utf8"),
        readFile(mdPath, "utf8"),
      ]);
      const metadata = JSON.parse(jsonStr) as DocumentMetadata;
      // Reconvert entries made by an older reading order or carrying bad page offsets (e.g. literal marker collisions).
      if (!isCacheMetadata(metadata) || metadata.layout !== LAYOUT || !hasValidPageOffsets(markdown, metadata)) {
        throw new Error("stale cache entry");
      }
      return { metadata, markdown, cacheHit: true };
    } catch {
      const result = await convertPdfToMarkdown(pdfBytes, fallbackTitle, sha);
      await mkdir(dir, { recursive: true });
      await Promise.all([
        writeFile(jsonPath, JSON.stringify(result.metadata, null, 2), "utf8"),
        writeFile(mdPath, result.markdown, "utf8"),
        // Scanned and equation pages are rendered later, on demand, from this copy (the bytes are not kept anywhere else).
        ...(result.metadata.scannedPages?.length || result.metadata.mathPages?.length ? [writeFile(join(dir, `${sha}.pdf`), pdfBytes)] : []),
      ]);
      return { metadata: result.metadata, markdown: result.markdown, cacheHit: false };
    }
  })();
  inFlightConversions.set(key, pending);
  void pending.then(() => inFlightConversions.delete(key), () => inFlightConversions.delete(key));
  return pending;
}

export async function loadCachedDocument(
  docId: string,
): Promise<{ metadata: DocumentMetadata; markdown: string } | null> {
  const inFlight = inFlightConversions.get(join(getDocsCacheDir(), docId));
  if (inFlight) {
    const res = await inFlight;
    return { metadata: res.metadata, markdown: res.markdown };
  }

  const dir = getDocsCacheDir();
  const mdPath = join(dir, `${docId}.md`);
  const jsonPath = join(dir, `${docId}.json`);

  try {
    const [jsonStr, markdown] = await Promise.all([
      readFile(jsonPath, "utf8"),
      readFile(mdPath, "utf8"),
    ]);
    const metadata = JSON.parse(jsonStr) as DocumentMetadata;
    if (!isCacheMetadata(metadata)) return null;
    if (!hasValidPageOffsets(markdown, metadata) && !isLegacyPlaceholder(markdown, metadata)) {
      const title = typeof metadata.title === "string" && metadata.title ? metadata.title : undefined;
      return await reconvertFromCachedPdf(dir, docId, title);
    }
    return { metadata, markdown };
  } catch {
    return null;
  }
}
