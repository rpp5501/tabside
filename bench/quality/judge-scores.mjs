// The absolute rubric: every answer is scored on its own (no comparison with other systems), 1-5 per dimension, against
// the best answer a human expert would write. Every level is anchored, and each anchor says what separates a 4 from a 5:
// with only "5 = all correct" nearly every decent answer got 5 on everything, so the scores could not tell good from excellent.
// [dimension, short label (label page), anchored definition (judge prompt)]
export const RUBRIC = [
  ["accuracy", "facts, numbers, code and math are right", "facts, numbers, code and math agree with the reference and the page. 5 = every claim is right, including intermediate steps, side remarks and units; 4 = right, with one small imprecision that misleads no one (loose wording, an intermediate value rounded early); 3 = the main answer is right but a secondary fact, number or step is wrong, or the right result comes through an invalid step; 2 = a real error the user would act on, even if the headline is right; 1 = the main answer is wrong."],
  ["faithfulness", "nothing invented beyond the page", "nothing invented beyond the page and the reference. 5 = every claim about the page is on the page or follows from it, and outside knowledge is standard or marked as such; 4 = one unsupported but harmless detail presented as if from the page (an assumed date, a paraphrase that adds a condition); 3 = a claim the page doesn't support, stated as if it did, or several harmless ones; 2 = an invented fact, number, quote or source that matters; 1 = fabricated content presented as fact."],
  ["coverage", "answers every part that was asked", "answers every part of what was asked. 5 = every explicit part, plus the implicit part an expert wouldn't skip (the 'how do I fix it' half, the second root, the unit, the case the user's plan misses); 4 = every explicit part, but one is thin (names the fix without showing it); 3 = a part missing; 2 = several parts missing, or the main ask only half answered; 1 = misses the main ask."],
  ["depth", "theoretical depth the topic needs", "theoretical depth at the level the question needs: why the result holds (the mechanism or derivation), its assumptions and where it silently fails, and the surrounding ideas the reader needs (what it rests on, what it is confused with and the one difference, what it generalizes to, where it is used), one line per neighbouring idea, not a tutorial on each. 5 = all of that the question calls for, made concrete with an example or a check (dividing by (x − 4) assumes x ≠ 4, which loses the root x = 4; the zero-product property is the step to use); a plain lookup needs none and gets 5; 4 = the right why, but a needed assumption, failure case or neighbouring idea is missing, or there is no example; 3 = the rule without the why; 2 = mostly bare claims where reasoning was needed; 1 = no reasoning where the answer depends on it."],
  ["understanding", "a learner follows it on first read", "a learner at the question's level follows it on first read. 5 = the answer or verdict first, terms defined before use, notation explained, a concrete example for an abstract idea, steps in logical order; 4 = easy to follow, but one thing makes the reader stop (an undefined term or symbol, a step out of order, an abstract point with no example); 3 = followable with effort: the answer comes late, the order is loose or jargon goes unexplained; 2 = hard to follow, or the answer is buried; 1 = confusing: the reader can't tell what the answer is."],
  ["writing", "reads like a professional technical writer", "judged against professional technical writers and good textbook authors. 5 = precise, concrete words; each sentence follows from the last and earns its place; it talks about the material, not about itself (no \"this is an important step\", no announcing what comes next); no AI tells (filler openers, hype, stacked hedges, rule-of-three padding, closing offers); formatting only where it helps; 4 = one small edit (a filler opener, a vague word where a precise one exists, one hedge or announcement, a needless bold or heading); 3 = competent but generic: several lapses, stock phrases or needless formatting; 2 = stilted or padded: hedges, stock phrases and formatting get in the way; 1 = hard to read: rambling, repetitive or cluttered."],
  ["usefulness", "actually gets the user unstuck", "would it get this user unstuck. 5 = the user can act at once with no follow-up question: a fix they can paste, the next step for their situation, for a student a hint that teaches without giving the answer away; 4 = gets them unstuck, but leaves work the answer could have done (adapt the fix, look up a value) or misses a likely pitfall; 3 = helps, but the user still has real work to do to act on it; 2 = little practical help, or help with the wrong thing; 1 = no practical help."],
  ["conciseness", "dense: nothing to cut, no step missing", "density, not shortness. 5 = no sentence could be removed without loss, and every step a derivation needs is kept; 4 = one removable part (a preamble, a restated question, a recap, a closing offer) or one needed step dropped; 3 = noticeably padded (preamble, recap, repetition), or so terse that steps are missing; 2 = about twice the length needed, or so terse it is hard to use; 1 = mostly padding, or too terse to follow."],
  ["instructions", "follows format, length and language asked", "follows explicit instructions on format, length, language, style and scope (JSON only, N bullets, a %, 'a hint, not the answer'). 5 = every instruction followed exactly, or none given; 4 = followed with one small deviation (a word over the limit, a line of prose around 'JSON only', four sentences for 'two or three'); 3 = one instruction only partly followed; 2 = one instruction ignored (the full solution when only a hint was asked); 1 = most instructions ignored."],
];
export const DIMS = RUBRIC.map(([k]) => k);
export const LENGTHS = ["too_short", "right", "too_long"];
export const MAX_FLAWS = 6;
// Correctness dominates: polish cannot make up for a wrong or invented answer.
const WEIGHTS = { accuracy: 3, faithfulness: 2, coverage: 1.5, usefulness: 1.5, depth: 1, understanding: 1, writing: 1, conciseness: 1, instructions: 1 };
export const GATE = 0.4; // quality cap when accuracy or faithfulness is 2 or less

/** Quality 0-1 from 1-5 scores (means over judges may be fractional). */
export function quality(s) {
  const w = DIMS.reduce((a, k) => a + WEIGHTS[k], 0), q = DIMS.reduce((a, k) => a + WEIGHTS[k] * (s[k] - 1) / 4, 0) / w;
  return s.accuracy <= 2 || s.faithfulness <= 2 ? Math.min(q, GATE) : q;
}

const decode = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
/** A fixture page as the judge reads it: tags dropped and whitespace collapsed, except in <pre> and <code>, where spacing is part of the code. */
export function pageText(html) {
  const kept = [];
  return decode(html.replace(/<(script|style|title)[\s\S]*?<\/\1>/g, "")
    .replace(/<(pre|code)\b[^>]*>([\s\S]*?)<\/\1>/g, (_, tag, inner) => { const nl = tag === "pre" ? "\n" : ""; return `${nl}\u0000${kept.push(inner.replace(/<[^>]+>/g, "")) - 1}\u0000${nl}`; })
    .replace(/<(br|p|li|tr|h\d|div)\b[^>]*>/g, "\n").replace(/<[^>]+>/g, " ").replace(/[ \t]+/g, " ").replace(/\n\s*/g, "\n"))
    .replace(/\u0000(\d+)\u0000/g, (_, i) => decode(kept[i])).trim();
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
