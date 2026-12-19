/**
 * Splits `total` chars across `{ id, need }` entries by water-filling:
 * entries that fit within an equal share get their full `need`, and any
 * remainder is split evenly (with +1 going to the earliest remaining entries).
 */
export function allocateSourceBudget(entries: readonly { id: string; need: number }[], total: number): Map<string, number> {
  const shares = new Map<string, number>();
  let pool = Math.max(0, total), open = [...entries];
  for (;;) {
    const share = Math.floor(pool / (open.length || 1));
    const fit = open.filter(e => e.need <= share);
    if (!fit.length) break;
    for (const e of fit) { shares.set(e.id, e.need); pool -= e.need; }
    open = open.filter(e => e.need > share);
  }
  const base = open.length ? Math.floor(pool / open.length) : 0;
  let extra = open.length ? pool % open.length : 0;
  for (const e of open) shares.set(e.id, base + (extra-- > 0 ? 1 : 0));
  return shares;
}
