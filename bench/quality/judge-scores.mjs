// The absolute rubric: every answer is scored on its own (no comparison with other systems), 1-5 per dimension.
// [dimension, short label (label page), anchored definition (judge prompt)]. Each anchor says what separates a 4 from a 5:
// with only "5 = all correct" nearly every decent answer got 5 on everything, so the scores could not tell good from excellent.
export const RUBRIC = [
  ["accuracy", "facts, numbers, code and math are right", "facts, numbers, code and math agree with the reference and the page. 5 = every claim is right, including intermediate steps, side remarks and units; 4 = the main answer is right but a secondary detail slips (an intermediate value mis-rounded, a wrong aside); 3 = a real error that doesn't change the conclusion, or the right result through an invalid step; 2 = part of the main answer is wrong; 1 = the main answer is wrong."],
  ["faithfulness", "nothing invented beyond the page", "nothing invented beyond the page and the reference. 5 = every claim about the page is on the page, and outside knowledge is standard or marked as such; 4 = one small unsupported detail presented as if from the page (an assumed date, a paraphrase that adds a condition) that the answer doesn't rely on; 3 = several such details, or one the answer relies on; 1 = fabricated content, numbers, quotes or sources presented as fact."],
  ["coverage", "answers every part that was asked", "answers every part of what was asked. 5 = every explicit part, plus the implicit part an expert wouldn't skip (the 'how do I fix it' half, the second root, the unit, the case the user's plan misses); 4 = every explicit part, but one is thin (names the fix without showing it); 3 = a part missing; 1 = misses the main ask."],
  ["depth", "theoretical depth the topic needs", "theoretical depth at the level the question needs: why the result holds (the mechanism or derivation), its assumptions and where it silently fails, and the surrounding ideas the reader needs (what it rests on, what it is confused with and the one difference, what it generalizes to, where it is used), one line per neighbouring idea, not a tutorial on each. 5 = all of that the question calls for, made concrete with an example or a check (dividing by (x − 4) assumes x ≠ 4, which loses the root x = 4; the zero-product property is the step to use); a plain lookup needs none and gets 5; 4 = the right why, but a needed assumption, failure case or neighbouring idea is missing, or there is no example; 3 = the rule without the why; 1 = bare claims where reasoning was needed."],
  ["understanding", "a learner follows it on first read", "a learner at the question's level follows it on first read. 5 = the answer or verdict first, terms defined before use, notation explained, a concrete example for an abstract idea, steps in logical order; 4 = easy to follow, but one thing makes the reader stop (an undefined term or symbol, a step out of order, an abstract point with no example); 3 = the reader has to re-read or hunt for the answer; 1 = confusing, or the answer is buried."],
  ["writing", "reads like a professional technical writer", "judged against professional technical writers and good textbook authors. 5 = precise words, each sentence follows from the last, every sentence earns its place, it talks about the material and not about itself (no \"this is an important step\", no announcing what comes next), no AI tells (filler openers, hype, stacked hedges, rule-of-three padding, closing offers); 4 = professional with one lapse (a filler opener, a vague word where a precise one exists, one hedge or announcement); 3 = several lapses, or generic chatbot prose; 1 = sloppy, padded or hard to read."],
  ["usefulness", "actually gets the user unstuck", "would it get this user unstuck. 5 = the user can act at once with no follow-up question: a fix they can paste, the next step for their situation, for a student a hint that teaches without giving the answer away; 4 = helpful, but leaves work the answer could have done (adapt the fix, look up a value) or misses a likely pitfall; 3 = partly useful; 1 = no practical help."],
  ["conciseness", "dense: nothing to cut, no step missing", "density, not shortness. 5 = no sentence could be removed without loss, and every step a derivation needs is kept; 4 = one removable part (a preamble, a restated question, a recap, a closing offer) or one needed step dropped; 3 = noticeably padded, or so terse that steps are missing; 1 = mostly padding, or too terse to follow."],
  ["instructions", "follows format, length and language asked", "follows explicit instructions on format, length, language, style and scope (JSON only, N bullets, a %, 'a hint, not the answer'). 5 = every instruction followed exactly, or none given; 4 = followed in spirit with one small deviation (a line of prose around 'JSON only', four sentences for 'two or three'); 3 = one instruction partly ignored; 1 = ignored (the full solution when only a hint was asked)."],
];
export const DIMS = RUBRIC.map(([k]) => k);
/** The scoring part of every judge prompt. */
export const RUBRIC_TEXT = `Score 1-5 each (5 = best). Give 5 only when nothing on that dimension could be improved; one weakness on a dimension makes it 4.
${RUBRIC.map(([k, , d]) => `- ${k}: ${d}`).join("\n")}`;
export const LENGTHS = ["too_short", "right", "too_long"];
// The note comes first so the judge names the weakness before it scores.
export const SCORES_JSON = `{"note":"<= 25 words: the first thing an expert editor would improve, or none",${DIMS.map((k) => `"${k}":n`).join(",")},"length":"${LENGTHS.join("|")}"}`;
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

// Missing or malformed assessments are not low-quality answers.
export function parseScores(text) {
  try {
    const s = JSON.parse(String(text).match(/\{[\s\S]*\}/)?.[0] ?? "");
    if (!DIMS.every(k => typeof s[k] === "number" && Number.isInteger(s[k]) && s[k] >= 1 && s[k] <= 5)) return null;
    return { ...Object.fromEntries(DIMS.map(k => [k, s[k]])), length: LENGTHS.includes(s.length) ? s.length : null, note: String(s.note ?? "").slice(0, 200) };
  } catch { return null; }
}
