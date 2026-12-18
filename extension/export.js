// Builders for the table buttons under an answer: CSV (RFC 4180) and calendar (.ics, RFC 5545).
// Pure functions over rows (arrays of strings, header row first) so they test without a DOM.

/** A cell's visible text; math comes out as its TeX source (markdown.js keeps it in data-tex). */
export function cellText(cell) {
  const copy = cell.cloneNode(true);
  for (const m of copy.querySelectorAll("[data-tex]")) m.replaceWith(m.getAttribute("data-tex"));
  return copy.textContent.replace(/\s+/g, " ").trim();
}
export const tableRows = (table) => [...table.rows].map((r) => [...r.cells].map(cellText));

export function toCsv(rows) {
  const field = (s) => {
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // a spreadsheet would run it as a formula
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "\uFEFF" + rows.map((r) => r.map(field).join(",")).join("\r\n") + "\r\n";
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n, w = 2) => String(n).padStart(w, "0");
const validDate = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d; };
const month = (s) => MONTHS.indexOf(s.slice(0, 3).toLowerCase()) + 1 || 0;

/** {y, m, d, hh?, mm?} from ISO or English text; numeric forms like 03/04/2027 are ambiguous, so null. */
function parseDate(text) {
  const s = text.trim();
  let y, m, d, t, x;
  if ((x = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2}))?$/.exec(s))) [, y, m, d, ...t] = x;
  else if ((x = /^([A-Za-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/.exec(s))) { y = x[3]; m = month(x[1]); d = x[2]; }
  else if ((x = /^(\d{1,2})(?:st|nd|rd|th)? ([A-Za-z]{3,9})\.?,? (\d{4})$/.exec(s))) { y = x[3]; m = month(x[2]); d = x[1]; }
  else return null;
  [y, m, d] = [+y, +m, +d];
  if (!validDate(y, m, d)) return null;
  const [hh, mm] = (t ?? []).map((v) => (v == null ? v : +v));
  if (hh != null && (hh > 23 || mm > 59)) return null;
  return { y, m, d, hh, mm };
}
function parseTime(text) {
  const x = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  return x && +x[1] < 24 && +x[2] < 60 ? { hh: +x[1], mm: +x[2] } : null;
}

const esc = (s) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n|\r/g, "\\n");
/** Fold at 75 octets, never inside a multi-byte character; continuation lines start with a space. */
function fold(line) {
  const enc = new TextEncoder();
  const out = [];
  let cur = "", size = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (size + n > (out.length ? 74 : 75)) { out.push(cur); cur = ""; size = 0; }
    cur += ch; size += n;
  }
  return [...out, cur].join("\r\n ");
}

/** {text, count} for the rows that have a parseable date, or null when the table has no date column or no such row. */
export function toIcs(rows, now = new Date()) {
  const head = rows[0] ?? [];
  const dateCol = head.findIndex((h) => /\b(date|due|deadline|when)\b/i.test(h)); // whole words: not "Updated"
  if (dateCol < 0) return null;
  const timeCol = head.findIndex((h, i) => i !== dateCol && /^(time|start|from)\b/i.test(h.trim()));
  const endCol = head.findIndex((h, i) => i !== dateCol && /^(end|to|until)\b/i.test(h.trim()));
  const nameCol = head.findIndex((h, i) => i !== dateCol && /^(item|task|assignment|title|what|event|name)\b/i.test(h.trim()));
  const stamp = now.toISOString().replace(/[-:]|\.\d+/g, "");
  const lines = [];
  let count = 0;
  for (const row of rows.slice(1)) {
    const when = parseDate(row[dateCol] ?? "");
    if (!when) continue;
    const start = parseTime(row[timeCol] ?? "") ?? (when.hh != null ? when : null);
    const end = parseTime(row[endCol] ?? "");
    const summaryCol = nameCol >= 0 && row[nameCol] ? nameCol : row.findIndex((c, i) => c && i !== dateCol && i !== timeCol && i !== endCol);
    const skip = new Set([dateCol, summaryCol]);
    if (start) skip.add(timeCol);
    if (end) skip.add(endCol);
    const desc = row.map((c, i) => (c && !skip.has(i) ? `${head[i]}: ${c}` : "")).filter(Boolean).join("\n");
    const day = (add) => { const t = new Date(Date.UTC(when.y, when.m - 1, when.d + add)); return `${pad(t.getUTCFullYear(), 4)}${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())}`; };
    let dtstart, dtend;
    if (!start) { dtstart = `DTSTART;VALUE=DATE:${day(0)}`; dtend = `DTEND;VALUE=DATE:${day(1)}`; }
    else {
      const mins = start.hh * 60 + start.mm;
      const endMins = end && end.hh * 60 + end.mm > mins ? end.hh * 60 + end.mm : mins + 60;
      const at = (m) => `${day(Math.floor(m / 1440))}T${pad(Math.floor(m / 60) % 24)}${pad(m % 60)}00`;
      dtstart = `DTSTART:${at(mins)}`; dtend = `DTEND:${at(endMins)}`;
    }
    lines.push("BEGIN:VEVENT", `UID:${crypto.randomUUID()}@ai-side-panel`, `DTSTAMP:${stamp}`, dtstart, dtend,
      `SUMMARY:${esc(summaryCol >= 0 ? row[summaryCol] : "Event")}`, ...(desc ? [`DESCRIPTION:${esc(desc)}`] : []), "END:VEVENT");
    count++;
  }
  if (!count) return null;
  const all = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//AI Side Panel//Table//EN", "CALSCALE:GREGORIAN", ...lines, "END:VCALENDAR"];
  return { text: all.map(fold).join("\r\n") + "\r\n", count };
}
