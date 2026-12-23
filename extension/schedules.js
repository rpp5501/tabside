// The panel's names for them (panel.js PROVIDERS).
export const PROVIDERS = {
  claude: "Claude", codex: "ChatGPT", gemini: "Gemini", nvidia: "Step 5 (NIM)", openrouter: "DeepSeek V4.1 Flash",
};

function validate(s) {
  if (typeof s.name !== "string" || !s.name.trim() || s.name.length > 80) throw new Error("Enter a name up to 80 characters.");
  if (typeof s.prompt !== "string" || !s.prompt.trim() || s.prompt.length > 4000) throw new Error("Enter a prompt up to 4,000 characters.");
  if (typeof s.provider !== "string" || !Object.hasOwn(PROVIDERS, s.provider)) throw new Error("Choose an AI provider.");
  if (s.url !== "") {
    let url;
    try { url = new URL(s.url); } catch { /* checked below */ }
    if (typeof s.url !== "string" || !url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("Use an http or https address without a username or password.");
    }
  }
  if (s.when?.type === "daily" && typeof s.when.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s.when.time)) return;
  if (s.when?.type === "hourly" && Number.isInteger(s.when.hours) && s.when.hours >= 1 && s.when.hours <= 24) return;
  throw new Error("Choose a daily time or an interval of 1 to 24 hours.");
}

export function nextRun(when, now, due = now) {
  if (when.type === "hourly") {
    const interval = when.hours * 3_600_000;
    return due + (Math.floor((now - due) / interval) + 1) * interval;
  }
  // Construct each day independently. Adding 24 hours drifts across clock changes.
  const [hour, minute] = when.time.split(":").map(Number);
  const date = new Date(now);
  const at = offset => new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset, hour, minute).getTime();
  return at(0) > now ? at(0) : at(1);
}

export function scheduleStore(storage, locks = globalThis.navigator.locks) {
  async function list() {
    const { schedules = [] } = await storage.get(["schedules"]);
    if (!Array.isArray(schedules) || schedules.length > 20 || new Set(schedules.map(s => s.id)).size !== schedules.length) {
      throw new Error("The saved schedules are not readable.");
    }
    for (const s of schedules) {
      validate(s);
      if (typeof s.id !== "string" || !s.id || typeof s.enabled !== "boolean" || !Number.isSafeInteger(s.nextRun) ||
          !Array.isArray(s.runs) || s.runs.some(r => !Number.isFinite(r.time) || !["running", "completed", "failed", "skipped"].includes(r.status))) {
        throw new Error("The saved schedule is not readable.");
      }
    }
    return schedules;
  }

  const update = change => locks.request("aisp-schedules", async () => {
    const schedules = await list();
    const result = change(schedules);
    if (result) await storage.set({ schedules });
    return result;
  });
  function lookup(items, id) {
    const s = items.find(item => item.id === id);
    if (!s) throw new Error("This schedule was deleted.");
    return s;
  }

  return {
    list,
    save: ({ name, prompt, url = "", provider, when }, id) => update(items => {
      const fields = { name, prompt, url, provider, when };
      validate(fields);
      if (id) {
        const s = lookup(items, id);
        if (s.when.type !== when.type || s.when.hours !== when.hours || s.when.time !== when.time) s.nextRun = nextRun(when, Date.now());
        return Object.assign(s, fields);
      }
      if (items.length >= 20) throw new Error("You can save up to 20 schedules.");
      const s = { ...fields, id: crypto.randomUUID(), enabled: true, nextRun: nextRun(when, Date.now()), runs: [] };
      items.push(s);
      return s;
    }),
    enable: (id, enabled) => update(items => {
      const s = lookup(items, id);
      if (enabled && !s.enabled) s.nextRun = nextRun(s.when, Date.now());
      s.enabled = enabled;
      return s;
    }),
    remove: id => update(items => {
      const s = lookup(items, id);
      if (s.runs[0]?.status === "running") throw new Error("Wait for this run to finish before deleting it.");
      items.splice(items.indexOf(s), 1);
      return true;
    }),
    // savedChats: ids in History. An answer saved just before the browser stopped is a finished run, not one to pay for again.
    recover: (savedChats = new Set()) => update(items => {
      let changed = false;
      for (const s of items) for (const run of s.runs) {
        if (run.status !== "running") continue;
        changed = true;
        if (savedChats.has(run.chatId)) { run.status = "completed"; continue; }
        run.status = "failed";
        run.error = "The browser stopped before the run finished.";
      }
      return changed;
    }),
    // Advance the due time in the same write that records the attempt, before any side effects.
    // lastRun: the time of the newest run the user saw when they pressed Run now, so a run that just started is not repeated.
    claim: (id, dueBy = Date.now(), lastRun) => update(items => {
      const now = Date.now();
      const s = id ? lookup(items, id) : items.filter(i => i.enabled && i.nextRun <= dueBy).sort((a, b) => a.nextRun - b.nextRun)[0];
      if (!s) return null;
      if (items.some(i => i.runs[0]?.status === "running")) throw new Error("A scheduled prompt is still running.");
      if (lastRun !== undefined && (s.runs[0]?.time ?? 0) !== lastRun) throw new Error("This schedule has just run. Check its result first.");
      if (s.nextRun <= now) s.nextRun = nextRun(s.when, now, s.nextRun);
      s.runs.unshift({ time: now, status: "running", chatId: `chat_${crypto.randomUUID()}` });
      s.runs.length = Math.min(15, s.runs.length);
      return s;
    }),
    finish: (id, result) => update(items => {
      const run = lookup(items, id).runs[0];
      if (run?.status !== "running") throw new Error("This run is no longer active.");
      return Object.assign(run, result);
    }),
  };
}
