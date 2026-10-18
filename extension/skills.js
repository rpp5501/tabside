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
