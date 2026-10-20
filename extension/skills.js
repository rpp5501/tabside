// Skills = saved prompts, picked with "/" in the panel composer and edited on the Options page.
// Storage (chrome.storage.sync): one key per custom skill ("skill:<id>" -> {name, prompt}, so each stays
// under the 8 KB per-item quota) plus "hiddenSkills" (ids of hidden built-ins).
export const BUILTIN_SKILLS = [
  { id: "summarize", name: "Summarize this page", prompt: "Summarize this page in a short paragraph, then list the main takeaways." },
  { id: "key-points", name: "Key points", prompt: "List the key points of this page as concise bullets." },
  { id: "explain-simply", name: "Explain simply", prompt: "Explain {selection} in simple terms, as if to someone new to the topic." },
  { id: "translate", name: "Translate to English", prompt: "Translate the following into English:\n\n{selection}" },
  { id: "compare-tabs", name: "Compare open tabs", prompt: "Compare the open tabs I have included: how are they similar, how do they differ, and which is most useful?" },
  { id: "dates", name: "Find dates and deadlines", prompt: "Find every date, deadline and time-sensitive item on this page and list them in chronological order." },
  // Condensed from the user's paper-section-digest skill (MIT).
  { id: "paper-digest", name: "Digest this paper", prompt: "Walk me through this paper (or PDF) section by section, fast and high-signal. First give a map: the sections in order, each with a 4-8 word role tag, then stop and ask where to start. For each section after that, in bullets: Role (one line: what the section does for the argument); Key concepts (3-6 load-bearing ideas, plain words before notation); Terms decoded (what each new term is, the job it does, what it is computed from); Threads (builds on / sets up, by section); and one Next line saying which section to read next and what question it answers. Flag weak or assumption-heavy claims in one bullet. One section per reply; I'll say \"next\"." },
  // Retrieval practice: answering beats rereading, and one question at a time keeps the feedback on the answer just given.
  { id: "quiz", name: "Quiz me on this page", prompt: "Quiz me on this page, one question at a time. Start with its central ideas, then ask me to apply them. Mix recall, \"why\" and problem questions. After each answer, tell me whether it is right and correct any misconception in a sentence or two, then ask the next question. After five questions, list what I should review." },
  // Condensed from the user's humanizer skill (MIT).
  { id: "humanize", name: "Make it sound human", prompt: "Rewrite the following so it reads like a person wrote it: plain words, varied sentence length, concrete over abstract. Remove AI tells: inflated or promotional wording, \"delve/tapestry/testament/landscape\", rule-of-three lists, \"not only X but Y\", em-dash chains, filler hedges, sign-off pleasantries. Keep the meaning, facts and tone; don't add anything. Return only the rewrite.\n\n{selection}" },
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
  { id: "study", name: "Study mode", style: true, instructions: [
    "The user is studying and wants to understand, not just collect answers. Tutor them in this chat:",
    "1. If it is unclear what they are trying to learn or what they already know, ask one short question first.",
    "2. Guide rather than solve: for a problem, give the next step or a hint and let them try. Give the full worked solution when they ask for it, after two honest attempts, or to check finished work.",
    "3. Teach one idea at a time, starting from a concrete example and building to the general rule. Tie it to something they already know.",
    "4. When they answer, say what is right, then the first thing that is wrong and why. Don't just give the corrected answer.",
    "5. Check understanding by asking them to apply the idea to a new case, never with \"does that make sense?\".",
    "6. Keep replies short so they do the thinking, and end with one question or task.",
    "Answer directly when they need a fact, a definition or logistics, or ask for a straight answer.",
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
