export interface BudgetSource {
  id: string;
  label: string;
  /** Extracted text; undefined or empty means unreadable. */
  text?: string;
  /** Required sources are reserved evidence before optional ones get anything. */
  required?: boolean;
}

export type SourceCoverage = "full" | "partial" | "unreadable" | "omitted";

export interface SourceAllocation {
  id: string;
  status: SourceCoverage;
  totalChars: number;
  excerptChars: number;
  /** Rendered block (header + excerpt + notice); "" when omitted. Counted fully against the budget. */
  text: string;
}

const NOTICE = "\n[truncated]";
const header = (s: BudgetSource) => `[${s.label}]\n`;
const stub = (s: BudgetSource) => `[${s.label}: unreadable]`;

/** Never splits a surrogate pair. */
function cut(text: string, n: number): string {
  if (n < text.length) {
    const c = text.charCodeAt(n - 1);
    if (c >= 0xd800 && c <= 0xdbff) n--;
  }
  return text.slice(0, Math.max(0, n));
}

/**
 * Splits `budget` chars over sources. Required sources share the budget first
 * (equal shares, unused share flows to larger ones); optional sources only get
 * what is left. Output keeps input order and total text length <= budget.
 */
export function allocateSourceBudget(sources: BudgetSource[], budget: number): SourceAllocation[] {
  let room = Math.max(0, Math.floor(budget));
  const out: SourceAllocation[] = sources.map((s) => ({
    id: s.id,
    status: "omitted",
    totalChars: s.text?.length ?? 0,
    excerptChars: 0,
    text: "",
  }));

  for (const required of [true, false]) {
    const tier = sources.map((s, i) => i).filter((i) => !!sources[i].required === required);
    // Unreadable stubs are tiny and fixed: reserve them first.
    for (const i of tier) {
      if (sources[i].text) continue;
      const t = stub(sources[i]);
      if (t.length <= room) {
        room -= t.length;
        out[i].status = "unreadable";
        out[i].text = t;
      }
    }
    const pending = tier.filter((i) => sources[i].text);
    const min = (i: number) => header(sources[i]).length + NOTICE.length + 1;
    const need = (i: number) => header(sources[i]).length + sources[i].text!.length;
    while (pending.length && pending.reduce((n, i) => n + Math.min(min(i), need(i)), 0) > room) pending.pop();

    const alloc = new Map<number, number>();
    let open = [...pending];
    for (;;) {
      const share = Math.floor(room / (open.length || 1));
      const fit = open.filter((i) => need(i) <= share);
      if (!fit.length) break;
      for (const i of fit) {
        alloc.set(i, need(i));
        room -= need(i);
      }
      open = open.filter((i) => !fit.includes(i));
    }
    const base = open.length ? Math.floor(room / open.length) : 0;
    let extra = open.length ? room % open.length : 0;
    for (const i of open) alloc.set(i, base + (extra-- > 0 ? 1 : 0));
    room = 0;

    for (const i of pending) {
      const a = alloc.get(i)!;
      const s = sources[i];
      if (a >= need(i)) {
        out[i].status = "full";
        out[i].text = header(s) + s.text;
        out[i].excerptChars = s.text!.length;
      } else if (a >= min(i)) {
        const ex = cut(s.text!, a - header(s).length - NOTICE.length);
        out[i].status = "partial";
        out[i].text = header(s) + ex + NOTICE;
        out[i].excerptChars = ex.length;
      }
      room += a - out[i].text.length; // unspent share flows to the next tier
    }
  }
  return out;
}
