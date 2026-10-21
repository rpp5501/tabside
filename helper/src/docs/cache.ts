import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convertPdfToMarkdown } from "./converter.js";
import type { DocumentMetadata } from "./types.js";

export function getDocsCacheDir(): string {
  // LOCALAPPDATA is always set on Windows; elsewhere (tests, Linux) use the temp folder, not the working directory.
  return join(process.env.LOCALAPPDATA || tmpdir(), "ai-side-panel", "docs");
}

const inFlightConversions = new Map<
  string,
  Promise<{ metadata: DocumentMetadata; markdown: string; cacheHit: boolean }>
>();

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
      // Cached before scanned or equation pages were detected: convert again so those pages can be sent as images.
      if (!metadata.mathPages) throw new Error("stale cache entry");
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
    return { metadata, markdown };
  } catch {
    return null;
  }
}
