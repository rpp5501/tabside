import { PROVIDERS, scheduleStore } from "./schedules.js";

function element(tag, text = "", className = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function select(choices) {
  const field = element("select", "", "select-input");
  for (const [value, text] of Object.entries(choices)) {
    const option = element("option", text);
    option.value = value;
    field.append(option);
  }
  return field;
}

function label(text, field) {
  const wrapper = element("label", text, "setting-label");
  wrapper.append(field);
  return wrapper;
}

export async function initSchedules(root) {
  const store = scheduleStore(chrome.storage.local);
  const error = element("p", "", "skill-error");
  error.setAttribute("role", "alert");
  const list = element("div");
  const form = element("form", "", "skill-form");
  const name = element("input", "", "select-input");
  const prompt = element("textarea", "", "select-input");
  const url = element("input", "", "select-input");
  const provider = select(PROVIDERS);
  // An AI without a saved key is left out, unless the schedule being edited already uses it.
  async function markKeys() {
    const fields = { nvidia: "nvidiaKey", openrouter: "openrouterKey" };
    const saved = await chrome.storage.local.get(Object.values(fields));
    for (const option of provider.options) {
      const missing = option.value in fields && !saved[fields[option.value]];
      option.hidden = missing;
      option.textContent = PROVIDERS[option.value] + (missing ? " (needs an API key)" : "");
    }
  }
  const repeat = select({ daily: "Daily", hourly: "Every 1 to 24 hours" });
  const time = element("input", "", "select-input");
  const hours = element("input", "", "select-input");
  name.maxLength = 80;
  prompt.maxLength = 4000;
  prompt.rows = 4;
  name.required = prompt.required = time.required = hours.required = true;
  url.type = "url";
  time.type = "time";
  time.defaultValue = "08:00";
  hours.type = "number";
  hours.min = "1";
  hours.max = "24";
  hours.defaultValue = "1";
  const daily = label("Local time", time);
  const hourly = label("Hours between runs", hours);
  repeat.onchange = () => {
    time.disabled = daily.hidden = repeat.value !== "daily";
    hours.disabled = hourly.hidden = !daily.hidden;
  };

  const pending = new Set();
  let editing;
  let windowId; // sidePanel.open needs it inside the click, with nothing awaited first
  async function attempt(action) {
    error.textContent = "";
    try { await action(); }
    catch (err) { error.textContent = err.message || "Could not save this change."; }
  }
  function button(text, action, context) {
    const b = element("button", text);
    b.type = "button";
    if (context) b.setAttribute("aria-label", `${text} ${context}`);
    b.onclick = () => attempt(action);
    return b;
  }

  function answerButton(s, run) {
    return button("Open answer", () => {
      const opened = chrome.sidePanel.open({ windowId });
      const asked = chrome.storage.session.set({ openChatRequest: { chatId: run.chatId, windowId, at: Date.now() } });
      return Promise.all([opened, asked]);
    }, `${s.name} from ${new Date(run.time).toLocaleString()}`);
  }

  const save = element("button");
  save.type = "submit";
  const cancel = button("Cancel", () => edit());
  function edit(s) {
    editing = s?.id;
    form.reset();
    if (s) {
      name.value = s.name;
      prompt.value = s.prompt;
      url.value = s.url;
      provider.value = s.provider;
      repeat.value = s.when.type;
      if (s.when.type === "daily") time.value = s.when.time;
      else hours.value = s.when.hours;
      name.focus();
    }
    repeat.onchange();
    save.textContent = s ? "Save changes" : "Add schedule";
    cancel.hidden = !s;
  }
  form.onsubmit = event => {
    event.preventDefault();
    if (save.disabled) return;
    return attempt(async () => {
      save.disabled = true;
      try {
        const when = repeat.value === "daily" ? { type: "daily", time: time.value } : { type: "hourly", hours: hours.valueAsNumber };
        await store.save({ name: name.value.trim(), prompt: prompt.value, url: url.value.trim(), provider: provider.value, when }, editing);
        edit();
        await render();
      } finally { save.disabled = false; }
    });
  };
  const actions = element("div", "", "skill-actions");
  actions.append(save, cancel);
  form.append(label("Name", name), label("Prompt", prompt), label("Page address (optional)", url),
    label("AI provider", provider), label("Repeat", repeat), daily, hourly, actions);
  root.classList.add("settings-section", "schedules");
  root.append(element("h3", "Scheduled prompts", "card-title"),
    element("p", "Each run uses your AI plan and runs only while the browser is open. The AI gets only your prompt and the page you name, and cannot act on pages. ChatGPT and Gemini can still search the web on their own.", "setting-hint"),
    list, form, error);
  edit();

  function entry(s) {
    const row = element("article");
    const controls = element("div", "", "skill-actions");
    const running = s.runs[0]?.status === "running" || pending.has(s.id);
    function runButton(title, context) {
      const b = button(title, async () => {
        if (pending.has(s.id)) return;
        pending.add(s.id);
        b.disabled = true;
        try {
          const response = await chrome.runtime.sendMessage({ type: "run_schedule", id: s.id, lastRun: s.runs[0]?.time ?? 0 });
          if (!response?.ok) throw new Error(response?.error || "Could not start this run.");
        } finally {
          pending.delete(s.id);
          await render();
        }
      }, context);
      b.disabled = running;
      return b;
    }
    const next = s.enabled ? "Next run " + new Date(s.nextRun).toLocaleString() : "Paused";
    const last = s.runs[0];
    const answered = run => run?.status === "completed" && run.chatId;
    const lastLine = element("p", last ? "Last run " + last.status + (last.error ? " · " + last.error : "") : "No runs yet", "setting-hint");
    if (answered(last)) lastLine.append(" ", answerButton(s, last));
    row.append(element("h4", s.name), element("p", `${PROVIDERS[s.provider]} · ${next}`, "setting-hint"), lastLine, controls);
    controls.append(runButton("Run now", s.name), button(s.enabled ? "Pause" : "Resume", async () => {
      await store.enable(s.id, !s.enabled);
      await render();
    }, s.name), button("Edit", () => edit(s), s.name), button("Delete", async () => {
      if (!confirm(`Delete “${s.name}” and its run history? Saved chats will stay in History.`)) return;
      await store.remove(s.id);
      if (editing === s.id) edit();
      await render();
    }, s.name));
    if (s.runs.length) {
      const details = element("details");
      details.append(element("summary", "Run history"));
      for (const run of s.runs) {
        const date = new Date(run.time).toLocaleString();
        const result = element("p", `${date} · ${run.status}${run.error ? " · " + run.error : ""} `);
        if (run.status === "failed") result.append(runButton("Retry", `${s.name} from ${date}`));
        if (answered(run)) result.append(answerButton(s, run));
        details.append(result);
      }
      row.append(details);
    }
    return row;
  }

  async function render() {
    const schedules = await store.list();
    list.replaceChildren(...schedules.map(entry));
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.schedules) void attempt(render);
    if (area === "local" && (changes.nvidiaKey || changes.openrouterKey)) void attempt(markKeys);
  });
  const findWindow = () => attempt(async () => { windowId = (await chrome.windows.getCurrent()).id; });
  chrome.tabs.onAttached.addListener(findWindow); // Settings dragged into another window
  await findWindow();
  await attempt(markKeys);
  await attempt(render);
}
