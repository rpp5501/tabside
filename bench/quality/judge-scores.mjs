// The absolute rubric: every answer is scored on its own (no comparison with other systems), 1-5 per dimension.
// [dimension, short label (label page), anchored definition (judge prompt)]
export const RUBRIC = [
  ["accuracy", "facts, numbers, code and math are right", "facts, numbers, code and math agree with the reference and the page. 5 = all correct; 3 = a minor slip that doesn't change the conclusion; 1 = the main answer is wrong."],
  ["faithfulness", "nothing invented beyond the page", "no invented facts, page content, sources or numbers. 5 = nothing made up; 1 = fabricated content presented as fact."],
  ["coverage", "answers every part that was asked", "thoroughness: answers every part of what was asked. 5 = all parts; 3 = a part missing or thin; 1 = misses the main ask."],
  ["depth", "reasoning as deep as the question needs", "explanation and reasoning as deep as the question calls for (steps for math, the why for code, the key insight for a puzzle). 5 = the right depth (a plain lookup needs none); 1 = bare claims where working was needed."],
  ["clarity", "easy to understand", "ease of understanding: answer up front, clear structure, plain language, readable notation. 5 = easy to follow at a glance; 1 = confusing or the answer is buried."],
  ["usefulness", "actually gets the user unstuck", "would it get this user unstuck: a working fix, the right next step, a hint that teaches when they are studying. 5 = fully meets the need; 1 = no practical help."],
  ["verbosity", "length fits the question", "length fits the question: no padding, preamble or repetition, yet not too terse to follow. 5 = the right length; 3 = noticeably too long or too short; 1 = far too long or too terse."],
  ["instructions", "follows format, length and language asked", "follows explicit format, length, language and style instructions (JSON only, N bullets, a %, ...). 5 = all followed, or none given; 1 = ignored."],
];
export const DIMS = RUBRIC.map(([k]) => k);
export const LENGTHS = ["too_short", "right", "too_long"];
// Correctness dominates: polish cannot make up for a wrong or invented answer.
const WEIGHTS = { accuracy: 3, faithfulness: 2, coverage: 1.5, usefulness: 1.5, depth: 1, clarity: 1, verbosity: 1, instructions: 1 };
export const GATE = 0.4; // quality cap when accuracy or faithfulness is 2 or less

/** Quality 0-1 from 1-5 scores (means over judges may be fractional). */
export function quality(s) {
  const w = DIMS.reduce((a, k) => a + WEIGHTS[k], 0), q = DIMS.reduce((a, k) => a + WEIGHTS[k] * (s[k] - 1) / 4, 0) / w;
  return s.accuracy <= 2 || s.faithfulness <= 2 ? Math.min(q, GATE) : q;
}

// Missing or malformed assessments are not low-quality answers.
export function parseScores(text) {
  try {
    const s = JSON.parse(String(text).match(/\{[\s\S]*\}/)?.[0] ?? "");
    if (!DIMS.every(k => typeof s[k] === "number" && Number.isInteger(s[k]) && s[k] >= 1 && s[k] <= 5)) return null;
    return { ...Object.fromEntries(DIMS.map(k => [k, s[k]])), length: LENGTHS.includes(s.length) ? s.length : null, note: String(s.note ?? "").slice(0, 200) };
  } catch { return null; }
}
