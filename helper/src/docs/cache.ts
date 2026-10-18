import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { convertPdfToMarkdown } from "./converter.js";
import type { DocumentMetadata } from "./types.js";

export function getDocsCacheDir(): string {
  return join(process.env.LOCALAPPDATA ?? "", "ai-side-panel", "docs");
}

export async function getOrConvertDocument(
  pdfBytes: Uint8Array,
  fallbackTitle?: string,
): Promise<{ metadata: DocumentMetadata; markdown: string; cacheHit: boolean }> {
  const sha = createHash("sha256").update(pdfBytes).digest("hex");
  const dir = getDocsCacheDir();
  const mdPath = join(dir, `${sha}.md`);
  const jsonPath = join(dir, `${sha}.json`);

  try {
    const [jsonStr, markdown] = await Promise.all([
      readFile(jsonPath, "utf8"),
      readFile(mdPath, "utf8"),
    ]);
    const metadata = JSON.parse(jsonStr) as DocumentMetadata;
    return { metadata, markdown, cacheHit: true };
  } catch {
    // Cache miss, convert
    const result = await convertPdfToMarkdown(pdfBytes, fallbackTitle);
    await mkdir(dir, { recursive: true });
    await Promise.all([
      writeFile(jsonPath, JSON.stringify(result.metadata, null, 2), "utf8"),
      writeFile(mdPath, result.markdown, "utf8"),
    ]);
    return { metadata: result.metadata, markdown: result.markdown, cacheHit: false };
  }
}

export async function loadCachedDocument(
  docId: string,
): Promise<{ metadata: DocumentMetadata; markdown: string } | null> {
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
