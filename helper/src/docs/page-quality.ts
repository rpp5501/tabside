// Per-page text-layer quality and running header/footer detection, run on the merged worker output.
const BAD = /[\uFFFD\uE000-\uF8FF\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;
const DIGIT = /[0-9]/g;
const WORD = /\p{L}+/gu;
const VOWEL = /[aeiouyàáâãäåæèéêëìíîïòóôõöøùúûüýœаеёиоуыэюяіїєαεηιουω]/i;

export function isGarbled(text: string): boolean {
  const s = text.replace(/\s+/g, "");
  if (s.length < 30) return false;
  if ((s.match(BAD)?.length ?? 0) / s.length > 0.2) return true; // mojibake, private-use glyphs of broken font maps
  // Share of plausible words (3-20 letters with a vowel) among Latin/Cyrillic/Greek words of 2+ letters; single letters
  // (math variables) and other scripts (CJK, Arabic, Devanagari) are ignored. Prose is ~0.7; bad OCR of artwork ~0.4.
  let letters = 0, total = 0, plausible = 0;
  for (const w of text.match(WORD) ?? []) {
    letters += w.length;
    if (w.length < 2 || w.charCodeAt(0) >= 0x530) continue; // Latin, Greek and Cyrillic stay below U+0530
    total++;
    if (w.length >= 3 && w.length <= 20 && VOWEL.test(w)) plausible++;
  }
  if ((letters + (s.match(DIGIT)?.length ?? 0)) / s.length < 0.3) return true; // almost no letters or digits
  return total >= 20 && plausible / total <= 0.5; // fewer words say too little: "H_2O is 10 kg" has none
}

// Greek, operators, math alphanumerics (Word/PowerPoint "Cambria Math", unicode-math), primes, ±, ×, ÷, ‖.
const MATH_CHAR = /[Ͱ-Ͽ∀-⋿⟀-⟯⨀-⫿′-‷±×÷‖]|[\u{1D400}-\u{1D7FF}]/u;
const MATH_GLYPH = /^[\p{L}\p{Sm}]$/u;

/**
 * Text items of one page in content order (code in monospace fonts left out): true when its equations will read garbled as
 * plain text. TeX, Word and PowerPoint math comes out as isolated letters and operators (TeX's big operators even as "X", "Z"),
 * sub/superscripts on their own baselines, and math symbols. On 957 real pages math pages scored 20+ such tokens and at least
 * 15% of their items; prose, slides with bullets and web printouts with split apostrophes stayed below.
 */
export function isMathDense(items: { str: string; x: number; y: number; width: number; fontSize: number }[]): boolean {
  let tokens = 0, count = 0, prev: (typeof items)[number] | undefined;
  for (const item of items) {
    const s = item.str.trim();
    if (!s) continue;
    count++;
    if (MATH_GLYPH.test(s)) tokens++;
    for (const c of s) if (MATH_CHAR.test(c)) tokens++;
    if (prev) {
      const size = Math.max(item.fontSize, prev.fontSize), dy = Math.abs(item.y - prev.y), gap = item.x - prev.x - prev.width;
      // A sub/superscript or the return from one: a size change right after the previous glyphs, 15-70% of an em up or down.
      if (dy > 0.15 * size && dy < 0.7 * size && Math.abs(item.fontSize - prev.fontSize) > 0.1 * size && gap > -2 && gap < size) tokens++;
    }
    prev = item;
  }
  return tokens >= 20 && tokens >= 0.15 * count;
}

const BAND = 2; // lines at the top and at the bottom of a page that may be running text
const normalize = (line: string) => line.replace(/\d+/g, "#").replace(/\s+/g, " ").toLowerCase();
const titleKey = (line: string) => line.trim().replace(/\s+/g, " ").toLowerCase();

/** Per page, the line indexes to drop: lines in the top/bottom band whose digit-normalised text repeats on many pages. */
export function runningLines(pages: string[][], skip: Set<number>, outlineTitles: string[] = []): Set<number>[] {
  const titles = new Set(outlineTitles.map(titleKey));
  const isHeading = (line: string) => titles.has(titleKey(line)) ||
    /^(?:chapter|section|part)\s+(?:\d+(?:\.\d+)*|[ivxlcdm]+)\b/i.test(line) ||
    // Numbered running headers with a trailing page number are still stripped.
    (/^\d+(?:\.\d+)+\.?\s+\S/i.test(line) && !/\s\d+\s*$/.test(line));
  const counts = new Map<string, number>();
  const bands = pages.map((lines, p) => {
    // Short pages are skipped: the bands would cover the whole body.
    const idx = skip.has(p + 1) || lines.length <= 2 * BAND ? [] : [...lines.keys()].filter(i => i < BAND || i >= lines.length - BAND);
    for (const key of new Set(idx.map(i => normalize(lines[i])))) counts.set(key, (counts.get(key) ?? 0) + 1);
    return idx;
  });
  const min = Math.max(4, Math.ceil(pages.length * 0.5));
  // Page 1 keeps its lines (title); a repeat elsewhere is what marks a line as running.
  return bands.map((idx, p) => new Set(p === 0 ? [] : idx.filter(i => !isHeading(pages[p][i]) && (counts.get(normalize(pages[p][i])) ?? 0) >= min)));
}
