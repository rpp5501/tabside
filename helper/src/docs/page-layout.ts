// From the text items of one PDF page to its lines in reading order: columns, table cells, raised and lowered text.
import type { RawTextItem } from "./extract-worker.js";

export interface PageLine { text: string; outline: string; fontSize: number }
interface Row { y: number; items: RawTextItem[]; size: number }

const end = (i: RawTextItem) => i.x + i.width;
const drawn = (row: Row) => row.items.filter(i => i.str.trim());
const median = (n: number[]) => n.sort((a, b) => a - b)[n.length >> 1] ?? 0;

/** "10" + a small raised "-3" + "kg" becomes "10^-3 kg", and "H" + a small lowered "2" + "O" becomes "H_2O". */
function joinScripts(items: RawTextItem[]): RawTextItem[] {
  const out: RawTextItem[] = [];
  let base: RawTextItem | undefined, script = "", size = 0;
  for (const item of items) {
    const gap = base ? item.x - end(base) : 0, dy = base ? item.y - base.y : 0;
    if (base && item.str.trim() && base.str.trim()) {
      const em = base.fontSize;
      if (item.fontSize < 0.85 * em && Math.abs(dy) > 0.1 * em && Math.abs(dy) < 0.75 * em && gap > -0.25 * em && gap < 0.3 * em) {
        const mark = dy > 0 ? "^" : "_";
        base.str = base.str.trimEnd() + (script === mark ? "" : mark) + item.str;
        base.width = end(item) - base.x; script = mark; size = item.fontSize;
        continue;
      }
      // Text that goes on right after a script belongs to the same word.
      if (script && Math.abs(dy) < 0.05 * em && Math.abs(item.fontSize - em) < 0.05 * em && gap > -0.25 * em && gap < 0.12 * em) {
        base.str += item.str; base.width = end(item) - base.x; script = "";
        continue;
      }
    }
    // pdfjs puts the space after a script on the script's own baseline.
    if (script && base && !item.str.trim() && item.fontSize === size) { base.str += " "; base.width = Math.max(base.width, end(item) - base.x); continue; }
    base = { ...item }; script = "";
    out.push(base);
  }
  return out;
}

/** Items whose baselines are 2-3 points apart share a row; rows run from top to bottom, items from left to right. */
function toRows(items: RawTextItem[]): Row[] {
  const rows: Row[] = [];
  for (const item of items) {
    const row = rows.find(r => Math.abs(r.y - item.y) <= Math.max(2, item.height * 0.3));
    if (!row) rows.push({ y: item.y, items: [item], size: item.fontSize });
    else { row.items.push(item); row.size = Math.max(row.size, item.fontSize); }
  }
  for (const row of rows) {
    const text = drawn(row), rtl = text.filter(i => i.rtl).length > text.length / 2;
    row.items.sort((a, b) => rtl ? b.x - a.x : a.x - b.x);
  }
  return rows.sort((a, b) => b.y - a.y);
}

/** The x of the empty strip between two columns of running text, or undefined. */
function gutter(rows: Row[]): number | undefined {
  const spans = rows.map(row => drawn(row).map(i => [i.x, end(i), i.str.trim().length] as const));
  const all = spans.flat();
  if (all.length < 10) return;
  const left = Math.min(...all.map(s => s[0])), width = Math.max(...all.map(s => s[1])) - left, size = median(rows.map(r => r.size));
  if (width < 20 * size) return;
  let best = 0, from = 0, to = 0;
  for (let x = Math.ceil(left + 0.15 * width); x < left + 0.85 * width; x += 2) {
    let l = 0, r = 0;
    for (const row of spans) {
      let near = -Infinity, next = Infinity;
      for (const [a, b] of row) { if (b <= x + 1) near = Math.max(near, b); else if (a >= x - 1) next = Math.min(next, a); else { near = Infinity; break; } }
      if (near === Infinity || next - near < 0.6 * size) continue;
      if (near > -Infinity) l++;
      if (next < Infinity) r++;
    }
    const score = Math.min(l, r);
    if (score > best) { best = score; from = to = x; } else if (score === best && x - to <= 2) to = x;
  }
  if (best < 5) return;
  const x = (from + to) / 2;
  // One column must be mostly sentences; the other can hold figures or code too, but not only the short cells of a table.
  const both = sides(rows, x, left, left + width);
  return both.every(s => s.prose >= 5 && s.prose >= 0.2 * s.rows) && both.some(s => s.prose >= 0.6 * s.rows) ? x : undefined;
}

/** Whether a line runs over x: a word covers it, or only a space between two words does. */
function crosses(row: Row, x: number): boolean {
  let near = -Infinity, next = Infinity;
  for (const i of drawn(row)) { if (end(i) <= x + 1) near = Math.max(near, end(i)); else if (i.x >= x - 1) next = Math.min(next, i.x); else return true; }
  return next - near < 0.6 * row.size;
}

/** For the text on each side of x: how many rows it has, and how many of them read as sentences rather than cells or labels. */
function sides(rows: Row[], x: number, left: number, right: number): { rows: number; prose: number }[] {
  const free = rows.filter(r => !crosses(r, x)).map(drawn);
  return [[left, x], [x, right]].map(([a, b]) => {
    const side = free.map(r => r.filter(i => i.x + i.width / 2 > a && i.x + i.width / 2 < b)).filter(s => s.length);
    return { rows: side.length, prose: side.filter(s => s.reduce((n, i) => n + i.str.trim().length, 0) >= 15 && s.reduce((n, i) => n + i.width, 0) >= 0.5 * (b - a)).length };
  });
}

/** Groups of rows in reading order: a column is read to its end before the next, and a line across the page parts them. */
function regions(rows: Row[], depth = 0): Row[][] {
  const x = depth < 3 ? gutter(rows) : undefined;
  if (x === undefined) return [rows];
  const all = rows.flatMap(drawn), left = Math.min(...all.map(i => i.x)), right = Math.max(...all.map(end));
  const step = median(rows.slice(1).map((r, i) => rows[i].y - r.y));
  // A header or page number that stands apart from the columns belongs to neither.
  const apart = (i: number) => (i === 0 && rows[0].y - rows[1].y > 1.6 * step) || (i === rows.length - 1 && rows[i - 1].y - rows[i].y > 1.6 * step);
  const out: Row[][] = [];
  let band: Row[] = [], wide: Row[] = [];
  const flush = () => {
    if (wide.length) out.push(wide);
    // A stretch without sentences on either side is a table across both columns.
    if (band.length && (band.length < 3 || sides(band, x, left, right).some(s => s.prose >= 0.5 * s.rows))) {
      const items = band.flatMap(r => r.items);
      for (const side of [items.filter(i => i.x + i.width / 2 < x), items.filter(i => i.x + i.width / 2 >= x)]) if (side.some(i => i.str.trim())) out.push(...regions(toRows(side), depth + 1));
    } else if (band.length) out.push(band);
    band = []; wide = [];
  };
  rows.forEach((row, i) => {
    if (crosses(row, x) || apart(i)) { if (band.length) flush(); wide.push(row); }
    else band.push(row);
  });
  flush();
  return out;
}

/** pdfjs hands over a space wherever it sees one, so pieces that touch are parts of one word. */
const joined = (items: RawTextItem[]) => items.reduce((text, item, i) => {
  const prev = items[i - 1], touch = prev && prev.str.trim() && Math.abs(item.x - end(prev)) < 0.04 * item.fontSize;
  return !text || touch || text.endsWith(" ") || item.str.startsWith(" ") ? text + item.str : `${text} ${item.str}`;
}, "").trim();

/** The pieces of a row that stand at least one letter height apart. */
function cells(row: Row): { from: number; to: number; text: string }[] {
  const out: { from: number; to: number; items: RawTextItem[] }[] = [];
  for (const item of drawn(row)) {
    const last = out.at(-1);
    if (last && item.x - last.to < row.size) { last.items.push(item); last.to = Math.max(last.to, end(item)); }
    else out.push({ from: item.x, to: end(item), items: [item] });
  }
  return out.map(c => ({ from: c.from, to: c.to, text: joined(c.items) }));
}

/** Rows of a table with three or more columns get " | " between their cells, so that an empty cell doesn't shift the rest. */
function tableText(rows: Row[]): Map<Row, string> {
  const out = new Map<Row, string>();
  const split = rows.map(cells);
  for (let i = 0; i < rows.length; i++) {
    if (split[i].length < 3) continue;
    let cols: { from: number; to: number }[] = [], j = i, full = 0;
    for (; j < rows.length && split[j].length >= 2 && (j === i || rows[j - 1].y - rows[j].y < 4 * rows[j].size); j++) {
      const next = cols.map(c => ({ ...c }));
      const fits = split[j].every(c => {
        const hit = next.filter(k => c.from < k.to && c.to > k.from);
        if (hit.length > 1) return false;
        if (hit[0]) { hit[0].from = Math.min(hit[0].from, c.from); hit[0].to = Math.max(hit[0].to, c.to); } else next.push({ from: c.from, to: c.to });
        return true;
      });
      next.sort((a, b) => a.from - b.from);
      if (!fits || next.some((k, n) => n > 0 && k.from < next[n - 1].to)) break;
      cols = next;
      if (split[j].length >= 3) full++;
    }
    if (full < 3) continue;
    for (let n = i; n < j; n++) out.set(rows[n], cols.map(k => split[n].find(c => c.from < k.to && c.to > k.from)?.text ?? "").join(" | ").trim());
    i = j - 1;
  }
  return out;
}

export function pageLines(items: RawTextItem[], tables = true): PageLine[] {
  const out: PageLine[] = [];
  // Text that runs sideways or at an angle is laid out by itself, after the upright text.
  for (const turn of [...new Set(items.map(i => i.turn ?? 0))].sort((a, b) => a - b)) {
    for (const rows of regions(toRows(joinScripts(items.filter(i => (i.turn ?? 0) === turn))))) {
      const table = tables ? tableText(rows) : undefined;
      for (const row of rows) {
        const text = joined(row.items);
        if (text) out.push({ text: table?.get(row) ?? text, outline: row.items.map(i => i.str).join(" ").trim(), fontSize: row.size });
      }
    }
  }
  return out;
}
