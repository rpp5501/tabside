// A page too long to send whole goes out as its beginning plus the passages the question is about, so the answer does not
// need a search round trip first. Broad questions ("summarize this") name nothing rare on the page and keep the plain cut.
const PASSAGE = 1_500; // characters, up to the next line break
const COMMON = new Set("the and for are was were has have had this that these those with from what which who whom whose when where why how many much does did can could should would will page document article section number give tell show list find about into than then them they there their its you your please both each any all not but our out explain describe summarize summary".split(" "));

/** Ranges of `text` after `head` that hold the question's rare words, in page order and at most `limit` characters; [] when it has none. */
export function relevantPassages(text: string, question: string, head: number, limit: number): { from: number; to: number }[] {
  const terms = [...new Set(question.toLowerCase().match(/[\p{L}\p{N}]+(?:[-._'][\p{L}\p{N}]+)*/gu) ?? [])].filter(t => (t.length > 2 || /\d/.test(t)) && !COMMON.has(t));
  if (!terms.length) return [];
  const passages: { from: number; to: number; words: string; score: number }[] = [];
  for (let from = 0; from < text.length;) {
    const line = text.indexOf("\n", from + PASSAGE), to = line === -1 || line > from + 2 * PASSAGE ? Math.min(text.length, from + 2 * PASSAGE) : line + 1;
    passages.push({ from, to, words: text.slice(from, to).toLowerCase(), score: 0 });
    from = to;
  }
  for (const term of terms) {
    const hits = passages.filter(p => p.words.includes(term));
    if (hits.length > Math.max(3, passages.length / 10)) continue; // on every other screen of this page: says nothing about where to look
    for (const p of hits) p.score += Math.log(passages.length / hits.length) * Math.min(3, p.words.split(term).length - 1);
  }
  let left = limit;
  const chosen = new Set<number>();
  for (const { i } of passages.map((p, i) => ({ i, score: p.score })).filter(p => p.score > 0).sort((a, b) => b.score - a.score)) {
    for (const n of [i, i + 1]) { // a definition runs on into the next passage
      const p = passages[n];
      if (!p || p.to <= head || chosen.has(n) || p.to - p.from > left) continue;
      chosen.add(n); left -= p.to - p.from;
    }
  }
  return [...chosen].sort((a, b) => a - b).reduce<{ from: number; to: number }[]>((all, n) => {
    const from = Math.max(head, passages[n].from), last = all.at(-1);
    if (last && last.to === from) last.to = passages[n].to; else all.push({ from, to: passages[n].to });
    return all;
  }, []);
}
