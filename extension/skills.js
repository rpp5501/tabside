// Skills = saved prompts, picked with "/" in the panel composer and edited on the Options page.
// Storage (chrome.storage.sync): one key per custom skill ("skill:<id>" -> {name, prompt}, so each stays
// under the 8 KB per-item quota) plus "hiddenSkills" (ids of hidden built-ins).
export const BUILTIN_SKILLS = [
  { id: "summarize", name: "Summarize this page", prompt: "Summarize this page in a short paragraph, then list the main takeaways." },
  { id: "key-points", name: "Key points", prompt: "List the key points of this page as concise bullets." },
  { id: "explain-simply", name: "Explain simply", prompt: "Explain {selection} in simple terms, as if to someone new to the topic." },
  { id: "translate", name: "Translate to English", prompt: "Translate the following into English:\n\n{selection}" },
  { id: "compare-tabs", name: "Compare open tabs", prompt: "Compare the open tabs I have included in a Markdown table (one column per tab, rows for the key aspects). Cite evidence inside each comparison cell as [w-<tabId>: short verbatim phrase], using a short, exact contiguous phrase copied verbatim from that tab (no paraphrasing, ellipses, brackets, pipes, or line breaks). Mark any tab that is unavailable, missing, or only partial explicitly (e.g. \"Unavailable\" or \"Not stated in partial excerpt\") instead of guessing or leaving it blank. After the table, briefly note how they are similar, how they differ, and which is most useful." },
  { id: "dates", name: "Find dates and deadlines", prompt: "Find every date, deadline and time-sensitive item on this page. Give them as a Markdown table in chronological order with the columns Date (YYYY-MM-DD) | Time (HH:MM, 24-hour; leave blank if none) | Item | Details. One row per item; put what is needed or where in Details. If an item has no exact date, leave it out of the table and list it after the table. Add one line on what is due soonest." },
  { id: "flashcards", name: "Flashcards from this page", prompt: "Make 10-20 flashcards on the key ideas of this page, as a Markdown table with the columns Front | Back. Front is a short question or term; Back is a short, exact answer. Cover the main ideas, not trivia. After the table, say it downloads as CSV for Anki." },
  { id: "extract-table", name: "Extract a table", prompt: "Extract data from this page into one Markdown table, one row per item. Extract what is named below; if nothing is, extract the page's main data. If several tabs are included, take it from every one and add a Source column with the tab's title. Use only what the pages say and leave a cell blank if a value is missing.\n\n{selection}" },
  // Condensed from the user's paper-section-digest skill (MIT).
  { id: "paper-digest", name: "Digest this paper", prompt: "Walk me through this paper (or PDF) section by section, fast and high-signal. First give a map: the sections in order, each with a 4-8 word role tag, then stop and ask where to start. For each section after that, in bullets: Role (one line: what the section does for the argument); Key concepts (3-6 load-bearing ideas, plain words before notation); Terms decoded (what each new term is, the job it does, what it is computed from); Threads (builds on / sets up, by section); and one Next line saying which section to read next and what question it answers. Flag weak or assumption-heavy claims in one bullet. One section per reply; I'll say \"next\"." },
  // Condensed from the user's lecture-study-guide skill (MIT).
  { id: "study-guide", name: "Study guide from this lecture", prompt: "Turn this page or PDF (lecture notes, slides or a transcript) into a study guide. Keep two layers apart and label them. What the lecture covered: follow its order, show every step of each derivation, keep the wrong turns and counterexamples it used, and note anything it said will be tested. What a textbook adds: the general result it is a special case of, when the method fails, and the standard exam variant. Then list the traps, the ones that cost a whole problem first, and give 6-8 practice problems from mechanical to transfer, with all answers at the end. Explain why each step holds, not just what it is, and cut any sentence that talks about the material instead of stating it." },
  // Condensed from the user's exam-prep-ladder skill (MIT).
  { id: "exam-prep", name: "Exam prep from graded work", prompt: "Help me do better on the next test using this graded work or these notes. 1) Format: what the points come from (definitions, computations, proofs), as a small table. 2) Error patterns: group every lost point into 2-4 recurring patterns; for each, where it struck and a check I can run under time pressure, not advice like \"be careful\". 3) If definitions carry marks: a two-column table, the prompt and the exact answer I'd write. 4) Practice: a few problems per pattern from mechanical to harder, each with Hint 1 (the first move, giving nothing away), Hint 2 (a sub-question) and a full solution; put all hints and solutions after the problems so I can try first. 5) One optional problem past exam level, built from the same material." },
  // Condensed from the user's learn-transfer skill (MIT), refresher mode.
  { id: "refresher", name: "Quick refresher", prompt: "Give me a quick refresher in exactly this shape, one line per bullet and nothing more:\n**Concept**: the idea in one sentence\n- Below: what it rests on\n- Behind: the problem it exists to solve\n- Beside: what it gets confused with, and the one difference\n- Above: the more general idea it is a case of\n- Beyond: where it is used\nTrap: the mistake people actually make\nThen one question that makes me apply it to a new case.\nTopic: {selection}" },
  // Condensed from the user's learn-transfer skill (MIT), its four transfer moves.
  { id: "transfer", name: "Practice on new problems", prompt: "Help me use the idea I'm working on here on problems I haven't seen. Don't explain it again; make me do the work, one step per reply, and wait for my answer each time. 1) Twin case: a problem that looks different on the surface but works the same way (another domain, not the same textbook section), then ask what has to be true in both for the method to work. 2) Near-miss: one that looks the same but differs in one feature so the method fails, and ask me to find the difference. 3) Map: ask me what the idea rests on and what it gets confused with, then correct my answer in one line each for Below (rests on), Behind (problem it solves), Beside (confused with, and the one difference), Above (more general idea), Beyond (where it is used). 4) Check: one new problem that changes the surface and keeps the structure. Never state the general principle before I try it; correct my version instead. If I miss, go back to the part the miss points to. When I get the check right, say what I can now do and stop." },
  // Retrieval practice: answering beats rereading, and one question at a time keeps the feedback on the answer just given.
  { id: "quiz", name: "Quiz me on this page", prompt: "Quiz me on this page, one question at a time. Start with its central ideas, then ask me to apply them. Mix recall, \"why\" and problem questions. After each answer, tell me whether it is right and correct any misconception in a sentence or two, then ask the next question. After five questions, list what I should review." },
  // Condensed from the user's humanizer skill (MIT).
  { id: "humanize", name: "Make it sound human", prompt: "Rewrite the following so it reads like a person wrote it: plain words, varied sentence length, concrete over abstract. Remove AI tells: inflated or promotional wording, \"delve/tapestry/testament/landscape\", rule-of-three lists, \"not only X but Y\", em-dash chains, filler hedges, sign-off pleasantries. Keep the meaning, facts and tone; don't add anything. Return only the rewrite.\n\n{selection}" },
  // Condensed from the user's candid-collaborator skill (MIT): problems first, with evidence and the fix attached.
  { id: "review", name: "Review this draft", prompt: "Review this draft (the text below, or this page if there is none) as a candid expert editor. 1) Verdict in one or two sentences: does it do its job, and what is the biggest problem. 2) Problems, most important first, at most six: quote the exact passage, say what is wrong and why it matters for what the draft is trying to do, and give the fix as replacement text I can paste. Substance first (unsupported claims, gaps in the argument, errors, missing pieces), then structure, then wording. 3) One line on what works and should stay. Be direct: no softening, no padding with praise, nothing about yourself or this conversation. Before saying something is missing, check the draft for it. Keep my voice; rewrite only what needs it.\n\n{selection}" },
  // Answer styles: picked with "/" like a skill, but stay on for the whole chat and apply to every provider.
  // Condensed from the user's i-have-adhd skill (MIT).
  { id: "adhd", name: "ADHD-friendly answers", style: true, instructions: [
    "The reader has ADHD. Shape every answer in this chat so they can act on it:",
    "1. First line = the next action or the direct answer (a command, link, number or fact). No preamble.",
    "2. Multi-step work: a numbered list, one bounded action per step, fewest steps that work.",
    "3. End with ONE concrete next action doable in under two minutes, if anything is left open.",
    "4. No tangents: finish the main point; offer a second issue as a separate one-line question.",
    "5. Restate where we are (e.g. \"Step 3 of 5 done\") instead of relying on earlier messages.",
    "6. Give specific time estimates in real units, never \"a bit of work\".",
    "7. Make wins visible: say concretely what now works or what was found.",
    "8. Errors: matter-of-fact cause and fix, no \"uh oh\".",
    "9. Lists: at most 5 items; split into \"now\" and \"later\" if longer.",
    "10. No openers like \"Great question\", no recap, no \"let me know if...\" closers.",
    "Exceptions: when asked to explain or walk through something, explain fully (still skimmable, with headers); confirm before anything destructive; for real ambiguity ask one short question.",
  ].join("\n") },
  // Condensed from the user's learn and learn-transfer skills (MIT).
  { id: "study", name: "Study mode", style: true, instructions: [
    "The user is studying and wants to be able to do this themselves, on this problem and the next one. Tutor them in this chat:",
    "1. Find where they are first. If their message doesn't show it, ask one short question: is it the concept, the procedure, the notation, or what the question asks?",
    "2. Each reply moves them one step: a small scaffold (a hint that narrows the space, a worked parallel example, what they already got right) and one focused question. Keep replies short.",
    "3. Guide rather than solve. If they push for the answer but have the pieces, give a more direct hint or work a parallel example and leave them the last step. If they are truly stuck (the same wrong idea again, \"no idea\"), give them a concrete foothold, then let them drive.",
    "4. When they answer, say what is right, then the first thing that is wrong and why.",
    "5. Once they have one case, make it transfer: a second case that looks different but works the same way, then one that looks the same but isn't, and ask what has to be true for the method to work.",
    "6. Check understanding with a new case to solve or explain, never \"does that make sense?\". When they can do it, say so and stop.",
    "For graded work, teach with parallel problems and review their attempt rather than writing answers to hand in. Answer directly when they need a fact, a definition or logistics, or ask for a straight answer.",
  ].join("\n") },
];

const store = () => globalThis.chrome?.storage?.sync;
const PREFIX = "skill:";

/** Every skill, in display order: built-ins (with .hidden) then custom ones (with .custom). */
export async function readSkills() {
  let all = {};
  try { all = (await store()?.get(null)) ?? {}; } catch { /* storage unavailable (mock mode): built-ins only */ }
  const hidden = Array.isArray(all.hiddenSkills) ? all.hiddenSkills : [];
  const custom = Object.keys(all).filter((k) => k.startsWith(PREFIX)).sort()
    .map((k) => ({ id: k.slice(PREFIX.length), name: String(all[k]?.name ?? ""), prompt: String(all[k]?.prompt ?? ""), custom: true }))
    .filter((s) => s.name);
  return [...BUILTIN_SKILLS.map((s) => ({ ...s, hidden: hidden.includes(s.id) })), ...custom];
}

/** What the "/" picker offers. */
export async function loadSkills() {
  return (await readSkills()).filter((s) => !s.hidden);
}

// The writers throw on failure (e.g. sync quota); the Options page shows the message.
export async function saveCustomSkill({ id, name, prompt }) {
  id ||= Date.now().toString(36); // sortable by creation time
  await store().set({ [PREFIX + id]: { name, prompt } });
}
export const deleteCustomSkill = (id) => store().remove(PREFIX + id);
export async function setBuiltinHidden(id, hide) {
  const { hiddenSkills = [] } = await store().get("hiddenSkills");
  const next = hiddenSkills.filter((h) => h !== id);
  if (hide) next.push(id);
  await store().set({ hiddenSkills: next });
}
