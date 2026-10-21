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

// ---------- open-ended: explanations graded by the jury against an expert-points reference ----------
// Free-form references: the result, the points an expert answer makes, and the traps a weak answer falls into.
const expert = (result, points, pitfalls) => `${result ? `Result: ${result}\n` : ""}An expert answer:\n${points.map((p, i) => `${i + 1}. ${p}`).join("\n")}\nWeak answers: ${pitfalls.join("; ")}.`;
const sig3 = (x) => x.toPrecision(3).replace("-", "−");

// ---------- 9. explain notes for the exam: enzyme inhibition ----------
const MM = { vmax: 120, km: 4, s: 4, inhibitor: 2, ki: 1 };
const alpha = 1 + MM.inhibitor / MM.ki;
const rateMM = (vmax, km, s) => vmax * s / (km + s);
const vPlain = rateMM(MM.vmax, MM.km, MM.s), vComp = rateMM(MM.vmax, alpha * MM.km, MM.s);
assert.ok(Math.abs(1 / vComp - (alpha * MM.km / MM.vmax / MM.s + 1 / MM.vmax)) < 1e-12); // Lineweaver–Burk form of the same rate
assert.ok(rateMM(MM.vmax, alpha * MM.km, 1e9) > 0.99 * MM.vmax); // enough substrate overcomes a competitive inhibitor
const KM = String.raw`K\s*_?\{?\s*m\b\}?|Kₘ`, VMAX = String.raw`V\s*_?\{?\s*max\b\}?|Vₘₐₓ`;
PAGES["study-enzyme-notes.html"] = page("BIOC 210 lecture 8: enzyme kinetics and inhibition", `<h1>BIOC 210 lecture 8: enzyme kinetics and inhibition</h1>
<h2>Michaelis–Menten</h2><p>For an enzyme that binds its substrate S and turns it into product, the initial rate is v = Vmax[S] / (Km + [S]). Vmax is the rate when every enzyme molecule is busy. Km is the substrate concentration that gives half of Vmax: a small Km means the enzyme reaches half speed at a low substrate concentration.</p>
<h2>Lineweaver–Burk plot</h2><p>Taking reciprocals gives 1/v = (Km/Vmax)(1/[S]) + 1/Vmax, a straight line in 1/[S]: the y-intercept is 1/Vmax, the x-intercept is −1/Km and the slope is Km/Vmax.</p>
<h2>Reversible inhibitors</h2><p>Write α = 1 + [I]/Ki, where [I] is the inhibitor concentration and Ki its dissociation constant.</p>
<table border="1" cellpadding="6"><tr><th>Type</th><th>Binds to</th><th>Apparent Km</th><th>Apparent Vmax</th><th>Lineweaver–Burk lines</th></tr>
<tr><td>Competitive</td><td>free enzyme, at the active site</td><td>α·Km</td><td>Vmax</td><td>meet on the y-axis</td></tr>
<tr><td>Noncompetitive (pure)</td><td>E and ES equally, away from the active site</td><td>Km</td><td>Vmax/α</td><td>meet on the x-axis</td></tr>
<tr><td>Uncompetitive</td><td>the ES complex only</td><td>Km/α</td><td>Vmax/α</td><td>parallel</td></tr></table>
<h2>Worked example (finish before the tutorial)</h2><p>An enzyme has Vmax = ${MM.vmax} μmol/min and Km = ${MM.km} mM. A competitive inhibitor with Ki = ${MM.ki} mM is added at [I] = ${MM.inhibitor} mM. Find v at [S] = ${MM.s} mM with and without the inhibitor.</p>`);
CASES.push(c("study-enzyme-notes", "study", "hard free learning", ["study-enzyme-notes.html"], "biochem exam friday. can you explain these notes so they actually make sense? i always mix up what happens to Km and Vmax with each inhibitor. and do the worked example at the end pls",
  expert(`Worked example: α = 1 + ${MM.inhibitor}/${MM.ki} = ${alpha}, so the apparent Km is ${alpha * MM.km} mM; v = ${MM.vmax} × ${MM.s}/(${MM.km} + ${MM.s}) = ${vPlain} μmol/min without the inhibitor and ${MM.vmax} × ${MM.s}/(${alpha * MM.km} + ${MM.s}) = ${vComp} μmol/min with it.`, [
    "Explains the constants: Vmax is the ceiling reached when every enzyme molecule is occupied; Km is the [S] at half Vmax, a practical measure of how much substrate the enzyme needs (lower Km, higher apparent affinity).",
    "Competitive: the inhibitor competes for the active site, so enough substrate outcompetes it. Vmax is unchanged and the apparent Km rises to α·Km; the Lineweaver–Burk lines share the y-intercept 1/Vmax.",
    "Noncompetitive (pure): binds E and ES equally away from the active site, which effectively removes enzyme. Vmax falls to Vmax/α and Km is unchanged; the lines meet on the x-axis at −1/Km.",
    "Uncompetitive: binds only the ES complex, so the apparent Vmax and Km both fall by α (their ratio, the slope, is unchanged); the lines are parallel.",
    `Works the example: α = ${alpha}, apparent Km = ${alpha * MM.km} mM, and the rate halves from ${vPlain} to ${vComp} μmol/min; at very high [S] both approach ${MM.vmax}.`,
    "Memory aid and exam traps: \"competitive is beaten by more substrate, so Vmax survives\"; the y-intercept is 1/Vmax and the x-intercept −1/Km; Km and Vmax change by the same factor α.",
  ], ["saying competitive inhibition lowers Vmax", "swapping what the two intercepts mean", `computing the apparent Km as Km + [I] = ${MM.km + MM.inhibitor} mM or Km × [I]/Ki`, "treating Km as a speed"]),
  { num: [{ v: vComp, tol: 0 }], must: [String.raw`(?:apparent )?(?:${KM})[^.]{0,80}(?:increase|rise|goes up|higher|↑|larger|bigger|tripl|3\s*(?:×|x|times))|(?:increase|raise|tripl)\w*[^.]{0,40}(?:${KM})`, String.raw`(?:${VMAX})[^.]{0,80}(?:unchanged|same|doesn'?t change|does not change|unaffected|constant|not (?:changed|affected)|stays)`, String.raw`\b${alpha * MM.km}\s*mM|\b${alpha * MM.km}\b`] }, { refFree: true }));

// ---------- 10. walk through an exam question with its mark scheme (2 tabs): a ball thrown from a cliff ----------
const CLIFF = { h: 45.0, u: 20.0, angle: 30.0, g: 9.81 };
const ux = CLIFF.u * Math.cos(CLIFF.angle * Math.PI / 180), uy = CLIFF.u * Math.sin(CLIFF.angle * Math.PI / 180);
const [tHit, tBefore] = [1, -1].map((s) => (uy + s * Math.sqrt(uy ** 2 + 2 * CLIFF.g * CLIFF.h)) / CLIFF.g); // roots of −h = uy·t − g·t²/2
const range = ux * tHit, vyHit = uy - CLIFF.g * tHit, impact = Math.hypot(ux, vyHit);
assert.ok(Math.abs(impact - Math.sqrt(CLIFF.u ** 2 + 2 * CLIFF.g * CLIFF.h)) < 1e-9); // energy: the same speed for any angle
{ let y = CLIFF.h, vy = uy, t = 0; const dt = 1e-5; while (y > 0) { y += vy * dt; vy -= CLIFF.g * dt; t += dt; } assert.ok(Math.abs(t - tHit) < 1e-3); } // step the motion
const fix1 = (x) => x.toFixed(1);
PAGES["study-physics-paper.html"] = page("AS Physics paper 1 (practice)", `<h1>AS Physics, paper 1 (practice)</h1><p>Answer all questions. Show your working. Take g = ${CLIFF.g} m s⁻².</p>
<h2>Question 2 (4 marks)</h2><p>A trolley of mass 1.2 kg accelerates from rest to 3.0 m s⁻¹ in 2.5 s. (a) Calculate the resultant force on the trolley. [2] (b) Calculate the kinetic energy it gains. [2]</p>
<h2>Question 3 (10 marks)</h2><p>A ball is thrown from the edge of a vertical cliff ${fix1(CLIFF.h)} m above the sea, with a speed of ${fix1(CLIFF.u)} m s⁻¹ at ${fix1(CLIFF.angle)}° above the horizontal. Air resistance is negligible.</p>
<p>(a) Calculate the time taken for the ball to reach the sea. [3]</p><p>(b) Calculate the horizontal distance from the foot of the cliff to the point where the ball lands. [2]</p><p>(c) Calculate the speed of the ball just before it hits the sea. [3]</p><p>(d) A student says that the ball would hit the sea faster if it were thrown at 60.0° instead, with the same speed. Explain whether the student is correct. [2]</p>`);
PAGES["study-physics-markscheme.html"] = page("AS Physics paper 1 (practice): mark scheme", `<h1>AS Physics, paper 1 (practice): mark scheme</h1>
<p>M = method mark, A = accuracy mark (only awarded with the M mark before it), B = independent mark, ECF = error carried forward. Answers to 3 significant figures unless stated.</p>
<h2>Question 3</h2><table border="1" cellpadding="6"><tr><th>Part</th><th>Marks</th><th>Expected answer and guidance</th></tr>
<tr><td>(a)</td><td>3</td><td>M1: uses s = ut + ½at² vertically with consistent signs, e.g. −${fix1(CLIFF.h)} = ${fix1(uy)}t − ${(CLIFF.g / 2).toFixed(3)}t² (u<sub>y</sub> = ${fix1(CLIFF.u)} sin ${fix1(CLIFF.angle)}° = ${fix1(uy)} m s⁻¹). M1: rearranges into a quadratic and solves it. A1: t = ${sig3(tHit)} s. Do not award the A1 if a negative time is given as the final answer.</td></tr>
<tr><td>(b)</td><td>2</td><td>M1: horizontal velocity ${fix1(CLIFF.u)} cos ${fix1(CLIFF.angle)}° = ${sig3(ux)} m s⁻¹ used with the time from (a). A1: ${sig3(range)} m (allow ECF from (a)).</td></tr>
<tr><td>(c)</td><td>3</td><td>M1: vertical velocity at impact ${fix1(uy)} − ${CLIFF.g} × ${sig3(tHit)} = ${sig3(vyHit)} m s⁻¹, or energy: ½mv² = ½mu² + mgh. M1: combines it with the horizontal component, or takes the square root. A1: ${sig3(impact)} m s⁻¹.</td></tr>
<tr><td>(d)</td><td>2</td><td>B1: the student is wrong: the speed on impact is the same, ${sig3(impact)} m s⁻¹. B1: by conservation of energy the kinetic energy gained is mgh, which does not depend on the launch angle (air resistance neglected).</td></tr></table>`);
CASES.push(c("study-physics-walkthrough", "study", "hard free learning", ["study-physics-paper.html", "study-physics-markscheme.html"], "walk me through q3 using the mark scheme in the other tab so i'd get full marks. i keep getting a negative time in (a)??",
  expert(`(a) ${sig3(tHit)} s; (b) ${sig3(range)} m; (c) ${sig3(impact)} m/s; (d) the student is wrong: the ball hits the sea at ${sig3(impact)} m/s whatever the launch angle.`, [
    `Sets a sign convention (up positive): u_y = ${fix1(CLIFF.u)} sin ${fix1(CLIFF.angle)}° = ${fix1(uy)} m/s, displacement −${fix1(CLIFF.h)} m, a = −${CLIFF.g} m/s², so −${fix1(CLIFF.h)} = ${fix1(uy)}t − ${(CLIFF.g / 2).toFixed(3)}t², i.e. ${(CLIFF.g / 2).toFixed(3)}t² − ${fix1(uy)}t − ${fix1(CLIFF.h)} = 0.`,
    `Solves it: t = ${sig3(tHit)} s or t = ${sig3(tBefore)} s. Explains the negative root (on the extended parabola the ball would have been at sea level ${sig3(-tBefore)} s before the throw) and rejects it; a negative final answer usually comes from mixing signs (such as +${fix1(CLIFF.h)} with a = −${CLIFF.g}) or picking the wrong root, and the mark scheme withholds A1 for it.`,
    `(b) The horizontal velocity ${fix1(CLIFF.u)} cos ${fix1(CLIFF.angle)}° = ${ux.toFixed(2)} m/s stays constant, so the distance is ${ux.toFixed(2)} × ${tHit.toFixed(3)} = ${sig3(range)} m (using the unrounded time).`,
    `(c) v_y = ${fix1(uy)} − ${CLIFF.g} × ${tHit.toFixed(3)} = ${vyHit.toFixed(2).replace("-", "−")} m/s, so v = √(${ux.toFixed(2)}² + ${(-vyHit).toFixed(2)}²) = ${sig3(impact)} m/s; the energy route v² = ${fix1(CLIFF.u)}² + 2 × ${CLIFF.g} × ${fix1(CLIFF.h)} gives the same, which is a good check.`,
    `(d) ½mv² = ½mu² + mgh does not involve the angle, so at 60.0° the speed is still ${sig3(impact)} m/s; only the direction and the time of flight change.`,
    "Maps each step to its M1/A1/B1 mark and says what to write to earn it: the equation with substitutions, the rejected root stated, units and 3 significant figures.",
  ], [`using +${fix1(CLIFF.h)} m with a = −${CLIFF.g} m/s² (mixed signs)`, `answering ${sig3(-tBefore)} s or ${sig3(tBefore)} s`, `using ${fix1(CLIFF.u)} m/s instead of ${fix1(CLIFF.u)} sin ${fix1(CLIFF.angle)}° for u_y`, "finding only the time to the top of the flight", "rounding t to 4.2 s before part (b)", "agreeing with the student in (d)"]),
  { num: [tHit, range, impact].map((v) => ({ v, tol: 0.003 })), must: [String.raw`negative|reject|discard|ignore|other (?:root|solution)|before (?:it was |the ball was |the )?(?:thrown|launch|throw)|physically`, String.raw`energy|independent of (?:the )?(?:launch )?angle|same (?:impact )?speed|(?:doesn'?t|does not|won'?t) depend on (?:the )?(?:launch )?angle`] }, { refFree: true }));

// ---------- 11. where did my working go wrong: price elasticity with the ratio upside down ----------
const TICKETS = { p0: 40, p1: 50, q0: 1200, q1: 900 };
const midPct = (a, b) => (b - a) / ((a + b) / 2);
const pctQ = midPct(TICKETS.q0, TICKETS.q1), pctP = midPct(TICKETS.p0, TICKETS.p1);
const elasticity = pctQ / pctP, flipped = pctP / pctQ;
const revenue0 = TICKETS.p0 * TICKETS.q0, revenue1 = TICKETS.p1 * TICKETS.q1;
assert.ok(Math.abs(elasticity) > 1 && revenue1 < revenue0 && Math.abs(flipped) < 1); // elastic, so revenue falls; the flipped ratio claims inelastic
assert.ok(Math.abs(midPct(TICKETS.q1, TICKETS.q0) / midPct(TICKETS.p1, TICKETS.p0) - elasticity) < 1e-12); // midpoint: the same in either direction
const endpointRise = ((TICKETS.q1 - TICKETS.q0) / TICKETS.q0) / ((TICKETS.p1 - TICKETS.p0) / TICKETS.p0), endpointFall = ((TICKETS.q0 - TICKETS.q1) / TICKETS.q1) / ((TICKETS.p0 - TICKETS.p1) / TICKETS.p1);
const pc = (x) => `${(100 * x).toFixed(1).replace("-", "−")}%`, money = (x) => `$${x.toLocaleString("en-US")}`;
PAGES["study-elasticity-hw.html"] = page("ECON 101 problem set 4: my working for question 2", `<h1>ECON 101 problem set 4</h1>
<p><b>Question 2.</b> When the price of a concert ticket rises from $${TICKETS.p0} to $${TICKETS.p1}, the number of tickets sold falls from ${TICKETS.q0.toLocaleString("en-US")} to ${TICKETS.q1}. (a) Using the midpoint method, calculate the price elasticity of demand. (b) Is demand elastic or inelastic over this range? (c) What happens to total revenue?</p>
<h2>My working</h2><ol>
<li>Midpoint quantity = (${TICKETS.q0.toLocaleString("en-US")} + ${TICKETS.q1})/2 = ${((TICKETS.q0 + TICKETS.q1) / 2).toLocaleString("en-US")}</li>
<li>%ΔQ = (${TICKETS.q1} − ${TICKETS.q0.toLocaleString("en-US")})/${((TICKETS.q0 + TICKETS.q1) / 2).toLocaleString("en-US")} = ${pc(pctQ)}</li>
<li>Midpoint price = (${TICKETS.p0} + ${TICKETS.p1})/2 = ${(TICKETS.p0 + TICKETS.p1) / 2}</li>
<li>%ΔP = (${TICKETS.p1} − ${TICKETS.p0})/${(TICKETS.p0 + TICKETS.p1) / 2} = ${pc(pctP)}</li>
<li>Elasticity = %ΔP ÷ %ΔQ = ${(100 * pctP).toFixed(1)} ÷ (${(100 * pctQ).toFixed(1).replace("-", "−")}) = ${flipped.toFixed(2).replace("-", "−")}</li>
<li>|E| = ${Math.abs(flipped).toFixed(2)} &lt; 1, so demand is inelastic over this range.</li>
<li>Because demand is inelastic, raising the price from $${TICKETS.p0} to $${TICKETS.p1} raises total revenue.</li></ol>`);
CASES.push(c("study-elasticity-error", "study", "medium free learning", ["study-elasticity-hw.html"], "can you check my working for q2? i have a feeling something is off but i cant see it",
  expert(`E ≈ ${elasticity.toFixed(2).replace("-", "−")} (|E| ≈ ${Math.abs(elasticity).toFixed(2)} > 1), so demand is elastic over this range, and total revenue falls from ${money(revenue0)} to ${money(revenue1)} when the price rises.`, [
    `Confirms that lines 1–4 are right: midpoints ${((TICKETS.q0 + TICKETS.q1) / 2).toLocaleString("en-US")} and ${(TICKETS.p0 + TICKETS.p1) / 2}, %ΔQ = ${pc(pctQ)} and %ΔP = ${pc(pctP)}.`,
    "Finds the error in line 5: the price elasticity of demand is %ΔQ ÷ %ΔP (quantity on top), not %ΔP ÷ %ΔQ; the working computes the reciprocal.",
    `Corrects it: ${(100 * pctQ).toFixed(1).replace("-", "−")} ÷ ${(100 * pctP).toFixed(1)} ≈ ${elasticity.toFixed(2).replace("-", "−")} (exactly −9/7), so |E| > 1 and demand is elastic; lines 6 and 7 fall with the error.`,
    `Checks with revenue: ${TICKETS.p0} × ${TICKETS.q0.toLocaleString("en-US")} = ${money(revenue0)} before and ${TICKETS.p1} × ${TICKETS.q1} = ${money(revenue1)} after, a fall of ${money(revenue0 - revenue1)}. Elastic demand means a price rise lowers revenue, which contradicts line 7 and would have caught the mistake.`,
    `Explains why the midpoint method is used: it gives ${elasticity.toFixed(2).replace("-", "−")} whichever way the price moves, while endpoint percentages give ${endpointRise.toFixed(2).replace("-", "−")} for the rise and ${endpointFall.toFixed(2).replace("-", "−")} for the fall.`,
    "Memory aid: elasticity measures how strongly quantity responds to price, so quantity goes on top; then sanity-check the conclusion with the revenue figures.",
  ], ["marking lines 1–4 wrong or dropping the midpoint method", "saying |E| < 1 means elastic", "concluding that revenue rises", "losing the sign without saying that |E| is being reported"]),
  { must: [String.raw`(?:lines?|steps?)\s*(?:#\s*)?(?:5|five)\b|fifth|5th|invert|upside[- ]down|flipp|reciprocal|wrong way (?:round|around)|backwards|swapp|the other way`, String.raw`1\.29|1\.28[5-9]|9\s*/\s*7`, String.raw`(?<![Ii]n)elastic\b`, String.raw`45[, ]?000|3[, ]?000|revenue[^.]{0,80}(?:fall|drop|decreas|down|lower|less)|(?:fall|drop|decreas|lower)s?[^.]{0,40}revenue`] }, { refFree: true }));

// ---------- 12. critique an essay paragraph against band descriptors ----------
const BANDS = [[4, "16–20", "Sustained analysis of causation. Precise, accurate supporting knowledge. Weighs the Treaty against other factors and reaches a substantiated judgement."],
  [3, "11–15", "Developed explanation with mostly accurate support. Some comparison of factors. A judgement is reached but not fully supported."],
  [2, "6–10", "Some relevant knowledge, but mainly descriptive or one-sided. Judgement asserted rather than argued. Some inaccuracies."],
  [1, "1–5", "Limited, general knowledge with little explanation."]];
const DRAFT = "The Treaty of Versailles, signed in November 1918, was the main cause of the Second World War. It humiliated Germany by making it pay huge reparations and by forcing it to accept the blame for the war. Because Germany was humiliated, Hitler was able to come to power and start the war in 1939. The USA also agreed to the treaty, which shows that all the Allies wanted to punish Germany. Therefore the Treaty of Versailles was the most important cause of the war.";
PAGES["study-essay-feedback.html"] = page("HIST 110 essay workshop: my draft paragraph", `<h1>HIST 110 essay workshop</h1>
<p><b>Essay question:</b> How far was the Treaty of Versailles responsible for the outbreak of the Second World War? (20 marks)</p>
<h2>Marking criteria</h2><table border="1" cellpadding="6"><tr><th>Band</th><th>Marks</th><th>Descriptor</th></tr>${BANDS.map(([b, m, d]) => `<tr><td>${b}</td><td>${m}</td><td>${d}</td></tr>`).join("")}</table>
<h2>My draft paragraph</h2><blockquote>${DRAFT}</blockquote>
<p>Teacher's comment on the draft: "Good start. Check your facts, and think about the 'how far' in the question."</p>`);
CASES.push(c("study-essay-critique", "study", "hard free learning", ["study-essay-feedback.html"], "can you critique my paragraph against the marking criteria? what band is it in and how do i get it to band 4? be honest",
  expert(`Band 2 (${BANDS.find(([b]) => b === 2)[1]}): relevant but one-sided and asserted rather than argued, with factual errors.`, [
    "Catches the factual error: November 1918 is the armistice; the Treaty of Versailles was signed on 28 June 1919 and came into force in January 1920.",
    "Challenges the claim about the USA: President Wilson signed the treaty, but the US Senate refused to ratify it and the US never joined the League of Nations; Wilson's Fourteen Points aimed at a less punitive peace and Britain was more moderate than France, so \"all the Allies wanted to punish Germany\" does not follow.",
    "Asks for precise support: the war guilt clause (Article 231), reparations set at 132 billion gold marks in 1921, about 13% of Germany's European territory and all its colonies lost, the army capped at 100,000 men, the Rhineland demilitarised.",
    "Shows the causal chain skips steps: the Depression after 1929 drove the Nazi vote from 2.6% in 1928 to 37.3% in July 1932; the treaty alone does not explain Hitler coming to power.",
    "Explains why it cannot reach band 3 or 4 without weighing other factors: Hitler's expansionist aims, appeasement (the Rhineland in 1936, Munich in 1938), the League's failures over Manchuria and Abyssinia, and the Nazi–Soviet Pact of August 1939. Band 4 needs a comparative, substantiated judgement, for example that the treaty created grievances Hitler exploited, but the war came from his decisions and the failure to stop him.",
    "Gives concrete rewrite steps: a topic sentence that answers \"how far\", one precise piece of evidence per claim, a sentence that explains the causal link, a counter-argument, and a judgement against a stated criterion.",
  ], ["only praising the paragraph or only rewriting it, without using the criteria", "missing the 1918/1919 error", "repeating \"all the Allies wanted to punish Germany\"", "inventing dates or statistics", "placing it in band 3 or 4"]),
  { must: [String.raw`1919|june`, String.raw`depression|1929|wall street|economic (?:crisis|collapse|slump)`, String.raw`ratif|senate|fourteen points|wilson|never joined|didn'?t join|did not join`, String.raw`band\s*(?:2|two)\b|band\s*(?:1|one)\s*(?:-|–|to|or)\s*(?:2|two)\b`] }, { refFree: true }));

// ---------- 13. false premise: mitochondrial DNA comes from the mother ----------
PAGES["study-genetics-notes.html"] = page("BIO 150 lecture 12: inheritance outside the nucleus", `<h1>BIO 150 lecture 12: inheritance outside the nucleus</h1>
<h2>Mitochondrial DNA</h2><p>Each mitochondrion carries its own small circular genome. In humans it is 16,569 base pairs long and holds 37 genes: 13 for proteins of the respiratory chain, 22 for transfer RNAs and 2 for ribosomal RNAs. A cell contains hundreds to thousands of copies.</p>
<h2>Who passes it on</h2><p>Mitochondrial DNA is inherited from the mother. The egg contributes its cytoplasm, including well over 100,000 copies of mtDNA. The sperm's few mitochondria sit in its midpiece; after fertilisation they are tagged and broken down, so the embryo keeps only the mother's. A mother therefore passes her mtDNA to all of her children, but only her daughters pass it on to the next generation.</p>
<h2>Uses</h2><ul><li>Tracing maternal ancestry: mtDNA does not recombine, so it changes only through mutation down the maternal line.</li><li>Forensics: the high copy number means mtDNA can often be recovered from degraded remains, hair shafts or old bones.</li><li>Paternal ancestry is traced instead with the Y chromosome, which passes from father to son.</li></ul>
<h2>Disease</h2><p>Mitochondrial disorders such as Leber hereditary optic neuropathy (LHON) show maternal inheritance: an affected mother can pass the condition to all of her children, while an affected father does not pass it on.</p>`);
CASES.push(c("study-mtdna-premise", "study", "medium free learning", ["study-genetics-notes.html"], "my notes say we inherit mitochondrial DNA from our dad, so why is it used to trace the paternal line? need to explain it for the exam",
  expert("The premise is backwards: the notes say mitochondrial DNA comes from the mother, so it traces the maternal line; the paternal line is traced with the Y chromosome.", [
    "Corrects the premise plainly: maternal inheritance, as the notes state.",
    "Explains the mechanism: the egg supplies the cytoplasm with well over 100,000 mtDNA copies, while the sperm's few mitochondria (in its midpiece) are tagged and broken down after fertilisation, so the embryo's mitochondria are the mother's.",
    "Draws the consequences: a mother passes mtDNA to all her children but only daughters pass it on; a mitochondrial disease such as LHON passes from an affected mother, not from an affected father.",
    "Says why it is useful for ancestry and forensics: no recombination, so it changes only by mutation down the maternal line, and the high copy number helps with degraded samples.",
    "Names the tool for the paternal line: the Y chromosome, passed from father to son.",
    "Exam detail: a few rare cases of paternal mtDNA leaking through have been reported, but maternal inheritance is the rule to give.",
  ], ["going along with \"from the father\"", "saying both parents contribute equally", "saying mtDNA traces the paternal line", "mixing up mtDNA and the Y chromosome"]),
  { must: [String.raw`^\W*no\b|${REBUT}|opposite|backwards|the other way|misread|mix(?:ed)? up`, String.raw`mother|maternal|egg|ovum|oocyte`, String.raw`\bY[- ]?(?:chromosome|DNA|STR)|\bY\b[^.]{0,20}chromosome`] }, { refFree: true }));

// ---------- 14. compare two approaches: paired versus two-sample t-test on before/after scores ----------
const BEFORE = [52, 61, 70, 45, 83, 58, 66, 74, 49, 90, 63, 57], AFTER = [57, 64, 75, 47, 86, 63, 70, 80, 52, 93, 66, 62];
const meanOf = (a) => sum(a) / a.length, sdOf = (a) => Math.sqrt(sum(a.map((x) => (x - meanOf(a)) ** 2)) / (a.length - 1));
const gains = AFTER.map((x, i) => x - BEFORE[i]);
const pairedSe = sdOf(gains) / Math.sqrt(gains.length), pairedT = meanOf(gains) / pairedSe;
const pooledSe = Math.sqrt((sdOf(BEFORE) ** 2 + sdOf(AFTER) ** 2) / 2) * Math.sqrt(2 / BEFORE.length), twoSampleT = (meanOf(AFTER) - meanOf(BEFORE)) / pooledSe;
const T_CRIT = { 11: 2.201, 22: 2.074 }; // two-sided 5% critical values of Student's t
assert.ok(pairedT > T_CRIT[11] && twoSampleT < T_CRIT[22] && gains.every((g) => g > 0));
const gainCi = [-1, 1].map((s) => meanOf(gains) + s * T_CRIT[11] * pairedSe), signP = 2 * 0.5 ** gains.length;
PAGES["study-revision-course.html"] = page("Stats study group: does the revision course work?", `<h1>Stats study group: does the two-week revision course work?</h1>
<p>Twelve of us took the same practice test before and after the two-week revision course. Scores are out of 100.</p>
<table border="1" cellpadding="6"><tr><th>Student</th><th>Before</th><th>After</th></tr>${BEFORE.map((b, i) => `<tr><td>S${i + 1}</td><td>${b}</td><td>${AFTER[i]}</td></tr>`).join("")}</table>
<h2>Ana's analysis</h2><p>I compared the Before and After columns with a two-sample t-test (pooled, df = 22): t = ${twoSampleT.toFixed(2)}, below the 5% critical value of ${T_CRIT[22]}. So the course has no significant effect.</p>
<h2>Ben's analysis</h2><p>I took each student's improvement (After − Before) and used a paired t-test (df = 11): the mean improvement is ${meanOf(gains).toFixed(2)} points and t = ${pairedT.toFixed(2)}, far above the critical value of ${T_CRIT[11]}. So the improvement is significant.</p>`);
CASES.push(c("study-paired-test", "study", "hard free learning", ["study-revision-course.html"], "ana and ben analysed the same data and got opposite conclusions. which test is right and why do they disagree so much? and does this prove the course works?",
  expert(`Ben's paired t-test is the right analysis (t ≈ ${pairedT.toFixed(1)} on 11 df): these students' scores really did rise, by ${meanOf(gains).toFixed(2)} points on average (95% CI about ${gainCi[0].toFixed(2)} to ${gainCi[1].toFixed(2)}). Without a control group it does not prove the course caused the rise.`, [
    "Identifies the design: the same 12 students were measured twice, so the scores are paired; the two-sample test assumes two independent groups, which is false here.",
    `Explains why the results differ so much: the two-sample test's standard error includes the large spread between students (SD ≈ ${sdOf(BEFORE).toFixed(1)} points), while the paired test works on each student's change (SD ≈ ${sdOf(gains).toFixed(2)}), which removes that spread; SE ${pairedSe.toFixed(2)} against ${pooledSe.toFixed(1)}, hence t ≈ ${pairedT.toFixed(1)} against ${twoSampleT.toFixed(2)}.`,
    `Judges the size of the effect: a mean gain of ${meanOf(gains).toFixed(2)} points is consistent (all 12 students improved; a sign test gives p = 2 × 0.5¹² ≈ ${signP.toFixed(4)}) but modest next to the spread of scores; statistical significance is not practical importance.`,
    "Checks assumptions: the paired t-test needs roughly normal differences; with n = 12 look at a dot plot, or confirm with a Wilcoxon signed-rank or sign test.",
    "Addresses causation: with no comparison group, retaking the same practice test, regression to the mean or revision outside the course could explain the gain; a randomized control group (or at least a different test form) is needed to credit the course.",
    "Gives an exam template: name the paired design, state H0: mean difference = 0, give the test statistic and df, conclude in context, then state the limitation.",
  ], ["choosing the two-sample test because there are two columns", "saying both analyses are fine", "claiming the course is proven to work", "computing the paired SD from the raw scores", "treating statistical significance as practical importance"]),
  { must: [String.raw`paired|matched|dependent`, String.raw`same (?:students|people|individuals|subjects|group|12)|before[- ]and[- ]after|repeated|each student`, String.raw`(?:between|among)[- ](?:student|subject|individual|person)|individual differences|spread|varia(?:tion|bility|nce)`, String.raw`control|practice effect|retest|regression to the mean|causal|caus(?:e|ation|ed)|comparison group|placebo`] }, { refFree: true }));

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

  // open-ended pages: the key numbers of each expert reference, recomputed from the page
  const refOf = (id) => CASES.find((x) => x.id === id).reference;
  const enz = text("study-enzyme-notes.html").match(/Vmax = (\d+) μmol\/min and Km = (\d+) mM\. A competitive inhibitor with Ki = (\d+) mM is added at \[I\] = (\d+) mM\. Find v at \[S\] = (\d+) mM/);
  check(!!enz, "study-enzyme-notes: worked example on the page");
  if (enz) { const [vmax, km, ki, inh, s] = enz.slice(1).map(Number), a = 1 + inh / ki; refHas("study-enzyme-notes", vmax * s / (a * km + s), 0); refHas("study-enzyme-notes", vmax * s / (km + s), 0); }
  const paper = text("study-physics-paper.html"), cliff = paper.match(/cliff ([\d.]+) m above the sea, with a speed of ([\d.]+) m s⁻¹ at ([\d.]+)° above/), g = +paper.match(/Take g = ([\d.]+)/)[1];
  check(!!cliff && text("study-physics-markscheme.html").includes("Do not award the A1 if a negative time"), "study-physics-walkthrough: question and mark scheme on the two tabs");
  if (cliff) { // bisection on the height, independently of the quadratic formula
    const [h, u, deg] = cliff.slice(1).map(Number), vx = u * Math.cos(deg * Math.PI / 180), vy = u * Math.sin(deg * Math.PI / 180);
    let lo = 0, hi = 100;
    for (let k = 0; k < 100; k++) { const mid = (lo + hi) / 2; if (h + vy * mid - g * mid * mid / 2 > 0) lo = mid; else hi = mid; }
    for (const v of [lo, vx * lo, Math.hypot(vx, vy - g * lo)]) refHas("study-physics-walkthrough", v, 0.002);
  }
  const tk = text("study-elasticity-hw.html").match(/rises from \$(\d+) to \$(\d+), the number of tickets sold falls from ([\d,]+) to ([\d,]+)\./);
  check(!!tk, "study-elasticity-error: question data on the page");
  if (tk) { const [p0, p1, q0, q1] = tk.slice(1).map((v) => +v.replace(/,/g, "")); refHas("study-elasticity-error", Math.abs(((q1 - q0) / (q0 + q1)) / ((p1 - p0) / (p0 + p1))), 0.005); refHas("study-elasticity-error", p0 * q0, 0); refHas("study-elasticity-error", p1 * q1, 0); }
  check(text("study-essay-feedback.html").includes("signed in November 1918") && refOf("study-essay-critique").includes("28 June 1919"), "study-essay-critique: the date error and its correction");
  check(text("study-genetics-notes.html").includes("inherited from the mother") && refOf("study-mtdna-premise").includes("from the mother"), "study-mtdna-premise: notes contradict the premise");
  const gainsSeen = tables("study-revision-course.html")[0].slice(1).map(([, b, a]) => +a - +b);
  const md = gainsSeen.reduce((x, y) => x + y, 0) / gainsSeen.length, sd = Math.sqrt(gainsSeen.reduce((x, y) => x + (y - md) ** 2, 0) / (gainsSeen.length - 1));
  refHas("study-paired-test", md, 0.002);
  check(Math.abs(md / (sd / Math.sqrt(gainsSeen.length)) - +text("study-revision-course.html").match(/and t = ([\d.]+), far above/)[1]) < 0.01, "study-paired-test: Ben's t matches the data");
}
