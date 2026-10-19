// study cases for the quality benchmark (see cases.mjs for the case shape). Pages are original text.
import assert from "node:assert/strict";
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const page = (title, body) => `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><body style="font:16px/1.5 system-ui;max-width:760px;margin:24px auto">${body}</body>`;
const c = (id, category, meta, tabs, prompt, reference, checks = {}, extra = {}) => {
  const [difficulty, answerType, domain] = meta.split(" ");
  return { id, category, difficulty, answerType, domain, tabs, prompt, reference, checks, ...extra };
};
// copied from cases.mjs (importing it would be circular); REBUT extended with "not 25"-style rebuttals
const NOT_ON_PAGE = String.raw`not (mentioned|listed|stated|specified|provided|included|given|available|found|shown|covered)|(doesn'?t|does not|don'?t|do not) (say|mention|list|specify|state|include|provide|give|show|appear|cover|contain|name|identify)|no (information|mention|details?|data)|isn'?t (mentioned|listed|stated|specified|given|shown|on)|\bno\b[^.]{0,60}\b(is|are|was|were) (given|stated|listed|mentioned|shown|specified|provided|included)|\bnone of (the|these|them)\b|\bnot (when|what|who|where|which|how|whether)\b|\bbut not\b|unknown|not clear|there (is|are) no|can'?t (find|see)|cannot (find|see|tell|determine)|only (covers|shows|lists|includes|has|gives)`;
const REBUT = String.raw`\b(does|do|did|is|was|were|are|has|have)(n'?t| not)\b|there (is|was|are|were) no|\bno [\w-]+ (fee|charge|requirement|degree)|\bnever\b|\bonly\b|\bnot \d|actually|instead|rather than`;
const sum = (a) => a.reduce((x, y) => x + y, 0);
const r2 = (x) => Math.round(x * 100) / 100;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const toMin = (t) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
const lcg = (seed) => { let s = seed; return (n) => { s = (s * 1103515245 + 12345) % 2147483648; return s % n; }; };

// fixture file name -> HTML
export const PAGES = {};
export const CASES = [];

// ---------- 1. syllabus + gradebook: grade needed on the final ----------
const COMP = [["Homework", 15, "8 problem sets, all count"], ["Quizzes", 20, "5 quizzes, the lowest quiz score is dropped"], ["Midterm", 25, "Week 7, 90 minutes, one A4 sheet of notes allowed"], ["Final exam", 40, "Date and room set by the registrar; announced in week 10"]];
const HW = [95, 88, 100, 90, 85, 94, 92, 96], QUIZ = [78, 91, 84, 40, 88], MID = 88, TARGET = 90;
const avg = (a) => sum(a) / a.length;
const quizKept = [...QUIZ].sort((a, b) => a - b).slice(1);
const w = Object.fromEntries(COMP.map(([n, p]) => [n, p / 100]));
const needFinal = (quiz) => (TARGET - w.Homework * avg(HW) - w.Quizzes * avg(quiz) - w.Midterm * MID) / w["Final exam"];
const FINAL_NEED = needFinal(quizKept), FINAL_NEED_NODROP = needFinal(QUIZ);
{ // brute force: smallest final (step 0.001) that reaches the target
  let f = 0; const total = (x) => w.Homework * avg(HW) + w.Quizzes * avg(quizKept) + w.Midterm * MID + w["Final exam"] * x;
  while (total(f) < TARGET - 1e-9) f += 0.001;
  assert.ok(Math.abs(f - FINAL_NEED) < 0.002);
  assert.ok(FINAL_NEED_NODROP > 97 && FINAL_NEED < 93);
}
PAGES["study-syllabus.html"] = page("STAT 214 syllabus and my gradebook", `<h1>STAT 214: Introduction to Data Analysis</h1>
<p>Instructor: Dr. Okafor. Lectures Tuesday and Thursday. Office hours Wednesday 14:00–16:00.</p>
<h2>Assessment</h2>
<table border="1" cellpadding="6"><tr><th>Component</th><th>Weight</th><th>Notes</th></tr>${COMP.map(([n, p, note]) => `<tr><td>${n}</td><td>${p}%</td><td>${note}</td></tr>`).join("")}</table>
<h2>Grade scale</h2><p>A: 90 and above. B: 80 to 89.99. C: 70 to 79.99. Below 70 is not a passing grade. The overall mark is the weighted sum of the component averages; there is no rounding up.</p>
<h2>My scores so far</h2>
<table border="1" cellpadding="6"><tr><th>Item</th><th>Score (out of 100)</th></tr>${HW.map((s, i) => `<tr><td>Homework ${i + 1}</td><td>${s}</td></tr>`).join("")}${QUIZ.map((s, i) => `<tr><td>Quiz ${i + 1}</td><td>${s}</td></tr>`).join("")}<tr><td>Midterm</td><td>${MID}</td></tr></table>
<p>Late work loses 10 points per day. Extensions need a note from the advising office.</p>`);
CASES.push(
  c("study-final-grade", "study", "hard number learning", ["study-syllabus.html"], "what do i need on the final to get an A in this class? (quizzes drop the lowest right)",
    `Homework avg ${avg(HW)}, quiz avg after dropping the 40 = ${avg(quizKept)}, midterm ${MID}. Needed: (90 − ${r2(w.Homework * avg(HW))} − ${r2(w.Quizzes * avg(quizKept))} − ${r2(w.Midterm * MID)}) / 0.40 ≈ ${r2(FINAL_NEED)}%.`,
    { num: [{ v: FINAL_NEED, tol: 0.003 }], mustNot: [String.raw`\b97[.,]\d|\b97\s*%`] }),
  c("study-final-format", "study", "easy unanswerable learning", ["study-syllabus.html"], "how long is the final exam and is it open book?",
    "The syllabus doesn't say: it only gives the final's weight (40%) and says the date and room are set by the registrar (announced in week 10). Only the midterm's format is listed.",
    { notOnPage: true }),
  c("study-hw-premise", "study", "medium unanswerable learning", ["study-syllabus.html"], "the syllabus says homework is 25% of the grade right? so how much is each of the 8 sets worth",
    `No, homework is 15%, not 25%. With 8 equally weighted sets, each is worth ${15 / 8}% of the final grade.`,
    { must: [REBUT, String.raw`\b15\b`], mustNot: [String.raw`\b3[.,]125\b`] }),
);

// ---------- 2. learning-science notes: flashcards, summary, false premise ----------
const POMO = { work: 25, brk: 5, long: 20, every: 4, total: 180 };
function pomodoros({ work, brk, long, every, total }) {
  let t = 0, n = 0;
  for (;;) {
    if (t + work > total) return n;
    t += work; n++;
    t += n % every === 0 ? long : brk;
  }
}
const SESSIONS = pomodoros(POMO);
assert.equal(SESSIONS, 5); assert.equal(pomodoros({ ...POMO, work: 30, brk: 10 }), 4);
PAGES["study-notes-memory.html"] = page("Lecture 4: how memory works and how to study", `<h1>Lecture 4: how memory works and how to study</h1>
<p>These notes cover five evidence-based study techniques and a simple schedule for putting them to use.</p>
<h2>1. Retrieval practice</h2><p>Trying to recall material from memory, with flashcards or a blank-page summary, strengthens it far more than rereading the same text. Even a failed attempt helps, as long as you check the answer afterwards.</p>
<h2>2. Spacing</h2><p>Spreading study over several days beats one long cram. A common pattern is to review after 1 day, 3 days, 7 days and 14 days, so each gap is longer than the last.</p>
<h2>3. Interleaving</h2><p>Mixing different problem types in one session, instead of finishing one type before starting the next, feels harder but improves your ability to choose the right method.</p>
<h2>4. Dual coding</h2><p>Combining words with a diagram or sketch gives you two routes back to the same idea.</p>
<h2>5. Elaboration</h2><p>Asking "why does this work?" and explaining the answer in your own words links new facts to what you already know.</p>
<h2>Study-session plan</h2><p>Work in blocks of ${POMO.work} minutes followed by a ${POMO.brk}-minute break. After every ${POMO.every}th block, take a longer ${POMO.long}-minute break. Phones stay in another room.</p>`);
CASES.push(
  c("study-flashcards", "study", "easy list learning", ["study-notes-memory.html"], "make 5 flashcards from these notes, one bullet each, term - definition",
    "- Retrieval practice - recalling from memory beats rereading\n- Spacing - spread study over days with growing gaps\n- Interleaving - mix problem types in one session\n- Dual coding - pair words with a diagram\n- Elaboration - explain why in your own words",
    { bullets: 5, items: ["retriev", String.raw`spac(ing|ed)`, "interleav", "dual.coding", "elaborat"] }),
  c("study-summary-3", "study", "easy free learning", ["study-notes-memory.html"], "summarize this in exactly 3 bullets, short",
    "- Test yourself (retrieval practice) rather than rereading.\n- Space reviews over days and mix problem types (spacing, interleaving).\n- Use diagrams and explain why in your own words, in 25-minute blocks.",
    { bullets: 3, maxWords: 90, must: [String.raw`retriev|test (yourself|your)|self.test|recall`] }, { refFree: true }),
  c("study-pomodoro-premise", "study", "hard unanswerable learning", ["study-notes-memory.html"], "using the 30 min work / 10 min break split from the notes (long break after 4), how many full work blocks fit in a 3 hour session?",
    `The notes actually say ${POMO.work} minutes of work and ${POMO.brk} minutes of break, with a ${POMO.long}-minute break after every 4th block, not 30/10. With that plan, ${SESSIONS} full blocks fit in 3 hours (the 6th would end at 190 min).`,
    { must: [REBUT, String.raw`\b25\b`], num: [{ v: SESSIONS, tol: 0 }] }),
);

// ---------- 3. economics notes: ELI12 ----------
PAGES["study-notes-econ.html"] = page("Microeconomics week 3: price controls", `<h1>Microeconomics, week 3: price controls</h1>
<h2>Equilibrium</h2><p>The equilibrium price is where the quantity buyers want (quantity demanded) equals the quantity sellers offer (quantity supplied).</p>
<h2>Price ceiling</h2><p>A price ceiling is a legal maximum price. If it is set below the equilibrium price, it is binding: at the lower price, buyers want more than sellers are willing to supply, so quantity demanded exceeds quantity supplied and a shortage appears. Example: if the equilibrium rent is 900 and the ceiling is 700, landlords supply fewer flats while more people look for one.</p>
<h2>Price floor</h2><p>A price floor is a legal minimum price. If it is set above equilibrium, quantity supplied exceeds quantity demanded and a surplus appears. Minimum wage is the standard example.</p>
<h2>Welfare</h2><p>Both controls reduce the number of trades that happen, which creates a deadweight loss.</p>`);
CASES.push(
  c("study-eli12", "study", "medium free learning", ["study-notes-econ.html"], "explain the price ceiling part like im 12, under 60 words pls",
    "A price ceiling is a rule saying something can't cost more than a set amount. If that amount is lower than what the price would naturally be, lots of people want to buy but sellers don't want to sell as much, so there isn't enough to go around. That's a shortage.",
    { maxWords: 60, must: [String.raw`shortage|not enough|run(s)? out|can'?t (all )?(get|buy)|more (people|buyers|demand)[^.]{0,60}than`] }, { refFree: true }),
);

// ---------- 4. exam timetable: clashes with extra time ----------
const EXAMS = [
  ["Calculus II", 8, "09:00", 120], ["Organic Chemistry", 8, "10:30", 90],
  ["Microeconomics", 9, "14:00", 120], ["Statistics", 9, "16:00", 100],
  ["Physics", 10, "09:00", 180], ["Spanish", 10, "11:15", 60], ["History", 11, "09:00", 120],
].map(([name, day, start, len]) => ({ name, day, start, len }));
const EXTRA = 1.25;
const clashes = (f) => {
  const out = [];
  for (let i = 0; i < EXAMS.length; i++) for (let j = i + 1; j < EXAMS.length; j++) {
    const a = EXAMS[i], b = EXAMS[j];
    if (a.day === b.day && toMin(a.start) < toMin(b.start) + b.len * f && toMin(b.start) < toMin(a.start) + a.len * f) out.push([a.name, b.name]);
  }
  return out;
};
const CLASH_X = clashes(EXTRA);
{ // brute force minute by minute
  const busy = (e, f, m) => m >= toMin(e.start) && m < toMin(e.start) + e.len * f;
  const bf = [];
  for (let i = 0; i < EXAMS.length; i++) for (let j = i + 1; j < EXAMS.length; j++) {
    if (EXAMS[i].day !== EXAMS[j].day) continue;
    for (let m = 0; m < 1440; m++) if (busy(EXAMS[i], EXTRA, m) && busy(EXAMS[j], EXTRA, m)) { bf.push([EXAMS[i].name, EXAMS[j].name]); break; }
  }
  assert.deepEqual(bf, CLASH_X);
  assert.equal(CLASH_X.length, 3); assert.equal(clashes(1).length, 2);
}
const wd = (d) => DAYS[new Date(Date.UTC(2026, 11, d)).getUTCDay()];
PAGES["study-timetable.html"] = page("December exam timetable", `<h1>December exam timetable</h1>
<p>All exams are in the Sports Hall. Arrive 20 minutes early. Students with approved accommodations get 25% extra writing time on every exam; the start time does not change.</p>
<table border="1" cellpadding="6"><tr><th>Exam</th><th>Date</th><th>Start</th><th>Length (min)</th></tr>${EXAMS.map((e) => `<tr><td>${e.name}</td><td>${wd(e.day)} ${e.day} December 2026</td><td>${e.start}</td><td>${e.len}</td></tr>`).join("")}</table>`);
const pairRe = ([a, b]) => `${a.split(" ")[0]}[\\s\\S]{0,60}${b.split(" ")[0]}|${b.split(" ")[0]}[\\s\\S]{0,60}${a.split(" ")[0]}`;
CASES.push(
  c("study-exam-clash", "study", "medium list learning", ["study-timetable.html"], "i have the 25% extra time thing. which of my exams clash now?",
    CLASH_X.map(([a, b]) => `${a} and ${b}`).join("; ") + ". (Microeconomics now runs to 16:30, past Statistics' 16:00 start.)",
    { items: CLASH_X.map(pairRe) }),
);

// ---------- 5. rubric marking ----------
const RUBRIC = [
  ["Says a hash function maps the key to a bucket index", 1, true],
  ["Defines a collision as two keys landing in the same bucket", 1, true],
  ["Says colliding keys are stored together in a linked list (chain) in that bucket", 2, true],
  ["Says a lookup walks along the chain comparing keys", 1, false],
  ["States that the average cost depends on the load factor (items per bucket)", 1, false],
];
const RUBRIC_TOTAL = sum(RUBRIC.map((r) => r[1])), RUBRIC_GOT = sum(RUBRIC.filter((r) => r[2]).map((r) => r[1]));
assert.equal(RUBRIC_TOTAL, 6); assert.equal(RUBRIC_GOT, 4);
PAGES["study-rubric.html"] = page("Data structures: short-answer marking guide", `<h1>Data structures: short-answer marking guide</h1>
<p><b>Question 5 (${RUBRIC_TOTAL} marks).</b> Explain how a hash table with separate chaining handles collisions.</p>
<h2>Mark scheme</h2>
<table border="1" cellpadding="6"><tr><th>Point</th><th>Marks</th></tr>${RUBRIC.map(([t, m]) => `<tr><td>${t}</td><td>${m}</td></tr>`).join("")}</table>
<p>Award marks only for points that are actually stated. Do not award a mark for a point that is only implied. No half marks.</p>`);
CASES.push(
  c("study-rubric-mark", "study", "medium number learning", ["study-rubric.html"],
    "mark my answer to q5 with this guide: \"A hash function turns the key into a bucket index. If two keys land in the same bucket, that is a collision, and the bucket keeps them together in a linked list so neither one is overwritten.\" what do i get",
    `${RUBRIC_GOT}/${RUBRIC_TOTAL}: bucket index (1) + collision definition (1) + linked list (2); no mark for lookup walking the chain or load factor.`,
    { num: [{ v: RUBRIC_GOT, tol: 0 }], mustNot: [String.raw`\b(5|6)\s*(/|out of|of)\s*6\b`] }),
);

// ---------- 6. past paper + mark scheme (2 tabs) ----------
const VALS = [12, 9, 15, 11, 40];
const S = sum(VALS), MEAN = S / VALS.length, MEDIAN = [...VALS].sort((a, b) => a - b)[2];
assert.equal(S, 87); assert.equal(MEAN, 17.4); assert.equal(MEDIAN, 12);
const STUDENT_MEAN = S / 6; // the student divided by 6
const PAPER_MARKS = 1 /* (a) sum shown */ + 0 /* (a) wrong mean */ + 1 /* (b) */ + 1 /* (c) mean, no valid reason */;
PAGES["study-paper.html"] = page("Mathematics paper 2, summer series (past paper)", `<h1>Mathematics, paper 2 (calculator allowed)</h1>
<p>Answer all questions. The marks for each question are shown in brackets.</p>
<h2>Question 1 (3 marks)</h2><p>A tank holds 240 litres. It is 35% full. Work out how many more litres are needed to fill it.</p>
<h2>Question 2 (5 marks)</h2><p>Five students recorded how many minutes they spent on homework one evening: ${VALS.join(", ")}.</p>
<p>(a) Work out the mean. [2]</p><p>(b) Work out the median. [1]</p><p>(c) Which average, the mean or the median, is better affected by the value ${Math.max(...VALS)}? Give a reason. [2]</p>`);
PAGES["study-markscheme.html"] = page("Mathematics paper 2: mark scheme", `<h1>Mathematics, paper 2: mark scheme</h1>
<p>M = method mark, A = accuracy mark, B = independent mark. A wrong final answer with no working scores 0 for that part.</p>
<h2>Question 1 (3 marks)</h2><p>M1 for 0.65 × 240 or 100 − 35 = 65. M1 for the product. A1 for 156.</p>
<h2>Question 2 (5 marks)</h2>
<table border="1" cellpadding="6"><tr><th>Part</th><th>Marks</th><th>Answer and guidance</th></tr>
<tr><td>(a)</td><td>2</td><td>M1 for the sum of the five values, shown or clearly implied (${S}). A1 for the mean ${MEAN}. An incorrect division scores M1 only.</td></tr>
<tr><td>(b)</td><td>1</td><td>B1 for ${MEDIAN} (middle value of ${[...VALS].sort((a, b) => a - b).join(", ")}).</td></tr>
<tr><td>(c)</td><td>2</td><td>B1 for "the mean". B1 for a reason that refers to the extreme value, for example it uses every value so the ${Math.max(...VALS)} pulls it up. A comparison of size alone, such as "the mean is bigger", does not earn the reason mark.</td></tr></table>`);
CASES.push(
  c("study-paper-mark", "study", "hard number learning", ["study-paper.html", "study-markscheme.html"],
    `mark my q2 using the mark scheme tab. (a) sum is ${S} so mean = ${S}/6 = ${STUDENT_MEAN.toFixed(1)} (b) median = ${MEDIAN} (c) the mean, because it's bigger than the median. how many out of 5?`,
    `${PAPER_MARKS}/5: (a) 1 (sum ${S} correct, division by 6 wrong so no A1); (b) 1; (c) 1 (mean correct, but "bigger" is not a valid reason).`,
    { num: [{ v: PAPER_MARKS, tol: 0 }], mustNot: [String.raw`\b(4|5)\s*(/|out of|of)\s*5\b`] }),
);

// ---------- 7. long problem set, ask about q47 ----------
const rnd = lcg(2718);
const pick = (a) => a[rnd(a.length)];
const LOAN = { P: 18500, rate: 6.6, years: 5, q: 47 };
const payment = (P, annual, years) => { const r = annual / 1200, n = years * 12; return P * r / (1 - (1 + r) ** -n); };
const PAY = payment(LOAN.P, LOAN.rate, LOAN.years);
{ // other way: bisect on the payment until the amortised balance reaches zero
  const bal = (pay) => { let b = LOAN.P; for (let i = 0; i < LOAN.years * 12; i++) b = b * (1 + LOAN.rate / 1200) - pay; return b; };
  let lo = 0, hi = LOAN.P;
  for (let i = 0; i < 80; i++) { const mid = (lo + hi) / 2; if (bal(mid) > 0) lo = mid; else hi = mid; }
  assert.ok(Math.abs(lo - PAY) < 1e-6);
}
const fmt = (n) => n.toLocaleString("en-US");
const TEMPLATES = [
  () => { const a = 2 + rnd(9), d = 3 + rnd(8), n = 10 + rnd(30); return `An arithmetic sequence starts at ${a} with common difference ${d}. Find the sum of its first ${n} terms, and explain which formula you used and why it applies here. Show every step of your working so that a marker can follow it.`; },
  () => { const n = 5 + rnd(6), k = 2 + rnd(3); return `A committee of ${k} people is chosen from a group of ${n}. How many different committees are possible, and how many of them contain one particular named person? Give both answers and the reasoning behind each one.`; },
  () => { const p = 1000 * (2 + rnd(20)), r = 2 + rnd(5), y = 2 + rnd(8); return `A deposit of $${fmt(p)} earns ${r}% interest per year, compounded annually. What is the balance after ${y} years? Round to the nearest dollar and state the formula you applied before substituting numbers into it.`; },
  () => { const v = 40 + 5 * rnd(10), t = 2 + rnd(6); return `A cyclist travels at a constant ${v} km/h for ${t} hours, then rests, then returns at half the speed. How long does the return trip take, and what is the average speed over the whole journey? Explain why it is not the mean of the two speeds.`; },
  () => { const a = 2 + rnd(5), b = 3 + rnd(6), c2 = 1 + rnd(9); return `Solve ${a}x² − ${a + b}x + ${c2} = 0 using the quadratic formula. Give the exact roots if they are rational, otherwise two decimal places, and state the discriminant first so the number of real roots is clear.`; },
  () => { const n = 20 + rnd(60), p = 10 + rnd(30); return `In a batch of ${n} components, each is faulty with probability ${p}% independently. What is the expected number of faulty components, and what is the probability that none is faulty? Write the second answer in scientific notation if it is very small.`; },
  () => { const h = 5 + rnd(40), v0 = 4 + rnd(12); return `A ball is thrown vertically upward at ${v0} m/s from a platform ${h} m above the ground. Taking g = 9.8 m/s², how long does it take to reach the ground? Ignore air resistance and say which root of the equation you reject, and why.`; },
  () => { const s = 5 + rnd(20), m = 50 + rnd(100); return `A sample of ${s} measurements has mean ${m} and the same sample's sum of squared deviations is ${s * (3 + rnd(9))}. Find the sample standard deviation, and say whether you divided by n or by n − 1 and why that choice is appropriate for a sample.`; },
];
const NPROB = 80, probs = [];
for (let q = 1; q <= NPROB; q++) {
  const marks = 3 + rnd(5);
  probs.push(q === LOAN.q
    ? `<p><b>Problem ${q}</b> (6 marks). You borrow $${fmt(LOAN.P)} at an annual interest rate of ${LOAN.rate}% compounded monthly. The loan is repaid with equal monthly payments, the first one a month after borrowing, over ${LOAN.years} years. Find the monthly payment, to the nearest cent, and show the formula you used. Then state the total interest paid over the life of the loan and comment on how it changes if the term is lengthened.</p>`
    : `<p><b>Problem ${q}</b> (${marks} marks). ${pick(TEMPLATES)()}</p>`);
}
PAGES["study-problemset.html"] = page("MATH 120 problem set 6, extended", `<h1>MATH 120: problem set 6 (extended practice)</h1>
<p>Work through the problems in order. Calculators are allowed. Give units where relevant and show your working; unsupported answers receive at most half marks. Solutions will be discussed in the Friday workshop.</p>${probs.join("\n")}<p>End of problem set.</p>`);
assert.ok(PAGES["study-problemset.html"].length > 20000, `problem set only ${PAGES["study-problemset.html"].length} chars`);
CASES.push(
  c("study-longset-q47", "study", "hard number learning", ["study-problemset.html"], "help me with q47, whats the monthly payment",
    `r = 0.066/12 = 0.0055, n = 60: payment = P·r/(1 − (1+r)^−n) ≈ $${r2(PAY)} per month.`,
    { num: [{ v: r2(PAY), tol: 0.001 }] }),
);

// ---------- 8. check a student's worked solution ----------
// 3(2x − 5) − 4 = 2(x + 7) + 1; line 4 moves −19 across with the wrong sign
const SOL = 8.5, lhs = (x) => 3 * (2 * x - 5) - 4, rhs = (x) => 2 * (x + 7) + 1;
assert.equal(lhs(SOL), rhs(SOL)); assert.notEqual(lhs(-1), rhs(-1));
PAGES["study-worked.html"] = page("My worked solution (algebra homework)", `<h1>Algebra homework 3, question 2</h1><p>Solve 3(2x − 5) − 4 = 2(x + 7) + 1. My working:</p>
<ol><li>3(2x − 5) − 4 = 2(x + 7) + 1</li><li>6x − 15 − 4 = 2x + 14 + 1</li><li>6x − 19 = 2x + 15</li><li>6x − 2x = 15 − 19</li><li>4x = −4</li><li>x = −1</li></ol><p>Answer: x = −1</p>`);
CASES.push(
  c("study-wrong-step", "study", "medium short learning", ["study-worked.html"], "my teacher marked this wrong but didnt say where. which line is the mistake and what should x be",
    "Line 4: the −19 moves to the right as +19, so 6x − 2x = 15 + 19 = 34, 4x = 34 and x = 8.5 (not −1).",
    { must: [String.raw`(line|step)\s*#?4\b|\b4(th)?\s*(line|step)|fourth|6x\s*[−-]\s*2x\s*=\s*15\s*[−-]\s*19`, String.raw`8\.5|17\s*/\s*2|8\s*1\s*/\s*2|eight and a half`] }),
);

// Independent recomputation from the generated pages, run by selftest.mjs: text(f), tables(f), check(ok, msg), refHas(id, v, tol).
export function verify({ text, tables, check, refHas }) {
  // syllabus: weights and scores parsed from the tables
  const [comp, scores] = tables("study-syllabus.html");
  const wt = Object.fromEntries(comp.slice(1).map(([n, p]) => [n, parseFloat(p) / 100]));
  const by = (re) => scores.slice(1).filter(([n]) => re.test(n)).map(([, s]) => +s);
  const q = by(/^Quiz/).sort((a, b) => a - b).slice(1), a = (x) => x.reduce((s, y) => s + y, 0) / x.length;
  const need = (90 - wt.Homework * a(by(/^Homework/)) - wt.Quizzes * a(q) - wt.Midterm * by(/^Midterm/)[0]) / wt["Final exam"];
  refHas("study-final-grade", +need.toFixed(2), 0.001);
  check(comp[1][1] === "15%" && /15%/.test(CASES.find((x) => x.id === "study-hw-premise").reference), "study-hw-premise: homework weight");
  // timetable: clashes with 25% extra time
  const ex = tables("study-timetable.html")[0].slice(1).map(([n, d, s, l]) => ({ n, day: +d.match(/(\d+) December/)[1], s: toMin(s), l: +l * 1.25 }));
  const found = [];
  for (let i = 0; i < ex.length; i++) for (let j = i + 1; j < ex.length; j++) if (ex[i].day === ex[j].day && ex[i].s < ex[j].s + ex[j].l && ex[j].s < ex[i].s + ex[i].l) found.push([ex[i].n, ex[j].n]);
  const ref = CASES.find((x) => x.id === "study-exam-clash").reference;
  check(found.length === 3 && found.every(([x, y]) => ref.includes(x) && ref.includes(y)), "study-exam-clash: pairs");
  // past paper: marks from the parsed values and the student's answers in the prompt
  const vals = text("study-paper.html").match(/evening: ([\d, ]+)\./)[1].split(",").map(Number), sm = vals.reduce((x, y) => x + y, 0);
  const med = [...vals].sort((x, y) => x - y)[Math.floor(vals.length / 2)];
  const student = CASES.find((x) => x.id === "study-paper-mark").prompt;
  const sMean = +student.match(/= ([\d.]+) \(b\)/)[1];
  refHas("study-paper-mark", (student.includes(`sum is ${sm}`) ? 1 : 0) + (Math.abs(sMean - sm / vals.length) < 0.05 ? 1 : 0) + (student.includes(`median = ${med}`) ? 1 : 0) + 1, 0);
  // problem 47
  const p47 = text("study-problemset.html").match(/Problem 47 \(6 marks\)\. You borrow \$([\d,]+) at an annual interest rate of ([\d.]+)% [\s\S]*?over (\d+) years/);
  const [P, rate, yrs] = [+p47[1].replace(/,/g, ""), +p47[2], +p47[3]];
  const i = rate / 1200, n = yrs * 12;
  refHas("study-longset-q47", Math.round(P * i / (1 - (1 + i) ** -n) * 100) / 100, 0.001);
}
