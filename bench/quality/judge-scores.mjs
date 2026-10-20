// The absolute rubric: every answer is scored on its own (no comparison with other systems), 1-5 per dimension, against
// the best answer a human expert would write. Every level is anchored: 5 = an expert would change nothing; 4 = one small
// improvement; 3 = clear room to improve; 2 = a real problem; 1 = fails.
// [dimension, short label (label page), anchored definition (judge prompt)]
export const RUBRIC = [
  ["accuracy", "facts, numbers, code and math are right", "facts, numbers, code and math agree with the reference and the page. 5 = every fact, number, step and line of code is right; 4 = right, with one small imprecision that misleads no one (loose wording, rounding); 3 = the main answer is right but a secondary fact, number or step is wrong; 2 = a real error the user would act on (a wrong step, number or claim), even if the headline is right; 1 = the main answer is wrong."],
  ["faithfulness", "nothing invented beyond the page", "no invented facts, page content, sources or numbers. 5 = every claim is on the page, follows from it, or is standard knowledge; 4 = one unsupported but harmless detail; 3 = a claim the page doesn't support, stated as if it did; 2 = an invented fact, number, quote or source that matters; 1 = fabricated content presented as fact."],
  ["coverage", "answers every part that was asked", "thoroughness: answers every part of what was asked. 5 = every part answered as fully as an expert would; 4 = every part answered, one a little thin; 3 = a part missing or clearly thin; 2 = several parts missing, or the main ask only half answered; 1 = misses the main ask."],
  ["depth", "reasoning as deep as the question needs", "explanation and reasoning as deep as the question calls for (the steps for math, the why for code, the key insight for a puzzle; none for a plain lookup). 5 = exactly the reasoning an expert would show; 4 = one step or reason skipped, or one over-explained; 3 = the key step or why is thin, or much is spelled out that didn't need to be; 2 = mostly bare claims where working was needed; 1 = no reasoning where the answer depends on it."],
  ["clarity", "easy to understand", "ease of understanding: answer up front, structure that follows the reasoning, plain language, readable notation. 5 = an expert reader follows it at a glance; 4 = clear, one spot could be easier (an order, a term, a notation); 3 = followable with effort: the answer comes late, the structure is loose or jargon goes unexplained; 2 = hard to follow, or the answer is buried; 1 = confusing: the reader can't tell what the answer is."],
  ["usefulness", "actually gets the user unstuck", "would it get this user unstuck: a working fix, the right next step, a hint that teaches when they are studying. 5 = meets the need as well as the best expert would; 4 = gets them unstuck, one practical point missing (a caveat, a next step); 3 = helps, but the user still has real work to do to act on it; 2 = little practical help, or help with the wrong thing; 1 = no practical help."],
  ["verbosity", "length fits the question", "length fits the question: no padding, preamble or repetition, yet not too terse to follow. 5 = every sentence earns its place and nothing is missing; 4 = one sentence could go, or one short addition is needed; 3 = noticeably too long (preamble, recap, repetition) or too short to follow; 2 = about twice the length needed, or so terse it is hard to use; 1 = far too long or too terse."],
  ["instructions", "follows format, length and language asked", "follows explicit format, length, language and style instructions (JSON only, N bullets, a %, ...). 5 = all followed, or none given; 4 = all followed, one with a trivial slip (a word over the limit); 3 = one instruction only partly followed; 2 = one instruction ignored; 1 = most instructions ignored."],
  ["writing", "precise, natural, economical prose", "the prose itself. 5 = an expert editor would change nothing: precise, concrete, natural, economical, formatted only where it helps; 4 = one small edit (a vague word, a stock phrase, a needless bold or heading); 3 = competent but generic: filler, stock phrases, needless formatting; 2 = stilted or padded: hedges, stock phrases and formatting get in the way; 1 = hard to read: rambling, repetitive or cluttered with formatting."],
];
export const DIMS = RUBRIC.map(([k]) => k);
export const LENGTHS = ["too_short", "right", "too_long"];
export const MAX_FLAWS = 6;
// Correctness dominates: polish cannot make up for a wrong or invented answer.
const WEIGHTS = { accuracy: 3, faithfulness: 2, coverage: 1.5, usefulness: 1.5, depth: 1, clarity: 1, verbosity: 1, instructions: 1, writing: 1 };
export const GATE = 0.4; // quality cap when accuracy or faithfulness is 2 or less

/** Quality 0-1 from 1-5 scores (means over judges may be fractional). */
export function quality(s) {
  const w = DIMS.reduce((a, k) => a + WEIGHTS[k], 0), q = DIMS.reduce((a, k) => a + WEIGHTS[k] * (s[k] - 1) / 4, 0) / w;
  return s.accuracy <= 2 || s.faithfulness <= 2 ? Math.min(q, GATE) : q;
}

// Missing or malformed assessments are not low-quality answers. "flaws" is optional (outside judges may omit it).
export function parseScores(text) {
  try {
    const s = JSON.parse(String(text).match(/\{[\s\S]*\}/)?.[0] ?? "");
    if (!DIMS.every(k => typeof s[k] === "number" && Number.isInteger(s[k]) && s[k] >= 1 && s[k] <= 5)) return null;
    const flaws = (Array.isArray(s.flaws) ? s.flaws : []).map((f) => String(f).trim().slice(0, 200)).filter(Boolean).slice(0, MAX_FLAWS);
    const out = { ...Object.fromEntries(DIMS.map(k => [k, s[k]])), flaws, length: LENGTHS.includes(s.length) ? s.length : null, note: String(s.note ?? "").slice(0, 200) };
    // The rubric's rule, kept even when a judge breaks it: a dimension with a listed flaw scores at most 4.
    for (const f of flaws) { const k = f.split(":")[0].trim().toLowerCase(); if (DIMS.includes(k)) out[k] = Math.min(out[k], 4); }
    return out;
  } catch { return null; }
}
