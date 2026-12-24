// Panel UI for routines (routines.js) and site lessons (site-notes.js): the offers after a turn, and replaying a routine.
// A replay runs each step through the same gate as the AI's own actions (describe_action, then the action tool with
// expect), so site rules, refusals, take-over and Esc twice apply; a step that can't be undone waits for a real click.
import {
  newRecording, recordTool, findStepTarget, describeStep, describeTarget, handOffText, pageOf,
  readRoutines, saveRoutine, findBlanks, getRoutineBlanks, fillStep, restoreBlanks, hasAnyBlankValue, repairRoutine, movePages,
} from "./routines.js";
import { addSiteLessons, hostFromUrl } from "./site-notes.js";

const el = (tag, cls, ...kids) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...kids);
  return e;
};
const button = (label, cls = "") => {
  const b = el("button", cls, label);
  b.type = "button";
  return b;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ICON = { running: "…", done: "✓", failed: "✗" };

/**
 * deps: stickyScroll(fn), messagesEl, actionRow(bubble), setBusy(on), isBusy(), ask(text) sends a chat message,
 * runTool(tool, args) (tools.js executeTool), endTakeover() (act.js), tab(tabId?) the tab, or the active one.
 */
export function createRoutinesUi({ stickyScroll, messagesEl, actionRow, setBusy, isBusy, ask, runTool, endTakeover, tab }) {
  let rec = null; // what the current turn did, from tool_done messages
  let playing = null; // { stopped, settle } while a routine runs
  let pendingRepair = null; // set when a saved routine hands off to the AI; cleared by the very next afterTurn
  let blankFieldSeq = 0;
  const add = (node, parent) => stickyScroll(() => parent.append(node));

  function offerSave(bubble, steps) {
    const btn = button("Save these steps as a routine", "msg-action");
    btn.onclick = () => {
      btn.hidden = true;
      const editors = [];
      const save = button("Save", "primary"), cancel = button("Cancel"), result = el("span", "note");
      result.setAttribute("role", "status");
      const items = steps.map((s, i) => {
        if (s.tool !== "type" && s.tool !== "navigate") return el("li", "", describeStep(s));
        const field = el("input", "routine-step-input");
        field.type = "text";
        field.value = s.tool === "navigate" ? s.destination : s.text;
        field.setAttribute("aria-label", s.tool === "navigate" ? `Address for step ${i + 1}` : `Text for step ${i + 1}`);
        const summary = el("span", "", describeStep(s));
        const stepFromField = () => (s.tool === "navigate" ? { ...s, destination: field.value.trim() } : { ...s, text: field.value });
        field.oninput = () => { summary.textContent = describeStep(stepFromField()); };
        field.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); void save.onclick(); } };
        editors[i] = stepFromField;
        return el("li", "routine-step-edit", summary, field);
      });
      const name = el("input", "remember-input");
      name.type = "text";
      const hint = el("div", "note routine-hint", "Use {name} in typed text or an address (after the site) to ask for a value each time.");
      const form = el("div", "routine-form", el("strong", "", "Save these steps as a routine"), hint,
        el("ol", "", ...items),
        el("div", "remember-form", el("label", "", "Name ", name), save, cancel), result);
      form.setAttribute("role", "group");
      form.setAttribute("aria-label", "Save as a routine");
      save.onclick = async () => {
        try {
          const editedSteps = movePages(steps, steps.map((s, i) => (editors[i] ? editors[i]() : s)));
          const blanks = findBlanks(editedSteps);
          const r = await saveRoutine({ name: name.value, steps: editedSteps, blanks });
          const done = el("div", "note", `Saved "${r.name}". Type / to run it.`);
          done.setAttribute("role", "status");
          form.remove();
          add(done, bubble);
        } catch (err) { result.textContent = err?.message || String(err); }
      };
      name.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); void save.onclick(); } };
      form.onkeydown = (e) => { if (e.key === "Escape") { e.preventDefault(); cancel.onclick(); } };
      cancel.onclick = () => { form.remove(); btn.hidden = false; btn.focus(); };
      add(form, bubble);
      name.focus();
    };
    actionRow(bubble).append(btn);
  }

  function offerRepair(bubble, repair, rawNewSteps) {
    // Restore blanks right away and keep no reference to the run's values beyond this preview.
    const oldTail = repair.originalSteps.slice(repair.failedIndex);
    const newSteps = restoreBlanks(rawNewSteps, repair.activeBlanks, repair.values, repair.originalSteps.slice(0, repair.failedIndex));
    const stillHasValue = hasAnyBlankValue(newSteps, repair.activeBlanks, repair.values);
    const expected = { name: repair.name, steps: repair.originalSteps, blanks: repair.originalBlanks };
    const btn = button("Update this routine", "msg-action");
    btn.onclick = () => {
      btn.hidden = true;
      const keeps = repair.failedIndex === 0 ? "This replaces all steps."
        : repair.failedIndex === 1 ? "Step 1 stays the same."
          : `Steps 1–${repair.failedIndex} stay the same.`;
      const oldList = el("ol", "", ...oldTail.map((s) => el("li", "", describeStep(s))));
      oldList.setAttribute("start", String(repair.failedIndex + 1));
      const newList = el("ol", "", ...newSteps.map((s) => el("li", "", describeStep(s))));
      newList.setAttribute("start", String(repair.failedIndex + 1));
      const confirm = button("Update", "primary"), cancel = button("Cancel"), result = el("span", "note");
      result.setAttribute("role", "status");
      const form = el("div", "routine-form routine-repair",
        el("strong", "", `Update "${repair.name}"?`),
        el("div", "note routine-hint", keeps),
        el("div", "routine-section-label", "Old steps being replaced"),
        oldList,
        el("div", "routine-section-label", "New steps"),
        newList);
      if (stillHasValue) {
        form.append(el("div", "note routine-warn", "A value you entered for this run still appears in the new steps above."));
      }
      form.append(el("div", "row", confirm, cancel, result));
      form.setAttribute("role", "group");
      form.setAttribute("aria-label", `Update routine ${repair.name}`);
      confirm.onclick = async () => {
        try {
          const updated = await repairRoutine({ id: repair.id, expected, failedIndex: repair.failedIndex, newSteps });
          const done = el("div", "note", `Updated "${updated.name}".`);
          done.setAttribute("role", "status");
          form.remove();
          btn.remove();
          add(done, bubble);
        } catch (err) {
          const msg = err?.message || String(err);
          result.textContent = msg;
          if (/deleted|changed since/i.test(msg)) confirm.disabled = true;
        }
      };
      cancel.onclick = () => { form.remove(); btn.hidden = false; btn.focus(); };
      form.onkeydown = (e) => { if (e.key === "Escape") { e.preventDefault(); cancel.onclick(); } };
      add(form, bubble);
      confirm.focus();
    };
    actionRow(bubble).append(btn);
  }

  function askValues(box, routineName, blanks, run) {
    return new Promise((resolve) => {
      const fields = blanks.map((name) => {
        const input = el("input", "routine-step-input");
        input.type = "text";
        input.id = `routine-blank-${++blankFieldSeq}`;
        input.setAttribute("aria-label", name);
        const label = el("label", "routine-blank-row", el("span", "", name), input);
        label.setAttribute("for", input.id);
        return { name, input, label };
      });
      const go = button("Run", "primary"), cancel = button("Cancel"), result = el("span", "note");
      result.setAttribute("role", "status");
      const form = el("div", "routine-form routine-values",
        el("strong", "", "Fill in values for this run"),
        ...fields.map((f) => f.label),
        el("div", "row", go, cancel, result));
      form.setAttribute("role", "group");
      form.setAttribute("aria-label", `Values for ${routineName}`);
      let done = false;
      const settle = (values, remove = false) => {
        if (done) return;
        done = true;
        if (run.settle === stopSettle) run.settle = null;
        if (remove) form.remove();
        else {
          go.disabled = cancel.disabled = true;
          for (const f of fields) f.input.disabled = true;
          result.textContent = "";
        }
        resolve(values);
      };
      const stopSettle = () => settle(null, true);
      const submit = () => {
        if (done) return;
        const values = {};
        for (const f of fields) {
          if (!f.input.value.trim()) {
            result.textContent = `Enter a value for "${f.name}".`;
            f.input.focus();
            return;
          }
          values[f.name] = f.input.value;
        }
        settle(values);
      };
      go.onclick = submit;
      cancel.onclick = () => settle(null, true);
      for (const f of fields) {
        f.input.onkeydown = (e) => {
          if (e.key === "Enter") { e.preventDefault(); submit(); }
        };
      }
      form.onkeydown = (e) => {
        if (e.key === "Escape") { e.preventDefault(); cancel.onclick(); }
      };
      run.settle = stopSettle;
      add(form, box);
      fields[0]?.input.focus();
    });
  }

  function offerLessons(bubble, host, lessons) {
    const boxes = lessons.map((text) => {
      const box = el("input");
      box.type = "checkbox";
      box.checked = true;
      return { box, text, label: el("label", "lesson", box, ` ${text}`) };
    });
    const title = `Save as notes for ${host}?`;
    const save = button("Save", "primary"), dismiss = button("Dismiss"), result = el("span", "note");
    result.setAttribute("role", "status");
    const card = el("div", "perm lessons", el("strong", "", title), ...boxes.map((b) => b.label), el("div", "row", save, dismiss, result));
    card.setAttribute("role", "group");
    card.setAttribute("aria-label", title);
    save.onclick = async () => {
      const chosen = boxes.filter((b) => b.box.checked).map((b) => b.text);
      if (!chosen.length) return void (result.textContent = "Tick at least one note, or choose Dismiss.");
      try {
        await addSiteLessons(host, chosen);
        save.disabled = dismiss.disabled = true;
        for (const b of boxes) b.box.disabled = true;
        result.textContent = `Saved as notes for ${host}.`;
      } catch (err) { result.textContent = err?.message || String(err); }
    };
    dismiss.onclick = () => card.remove();
    add(card, bubble);
  }

  // Same look as the panel's Allow card for the AI. Only a real click allows: nothing a script does counts.
  function askAllow(box, { summary, reason }) {
    return new Promise((resolve) => {
      const allow = button("Allow", "primary"), deny = button("Deny"), result = el("span", "note");
      const card = el("div", "perm irreversible", el("strong", "", summary), el("div", "warn", "Can't be undone"));
      if (reason) card.append(el("pre", "", reason));
      card.append(el("div", "row", allow, deny, result));
      card.setAttribute("role", "group");
      card.setAttribute("aria-label", "Permission request");
      const settle = (ok, text) => {
        allow.disabled = deny.disabled = true;
        result.textContent = text;
        if (playing) playing.settle = null;
        resolve(ok);
      };
      allow.onclick = (e) => { if (e?.isTrusted) settle(true, "Allowed"); };
      deny.onclick = () => settle(false, "Denied");
      playing.settle = () => settle(false, "Stopped");
      add(card, box);
    });
  }

  async function play(routine) {
    const box = el("div", "msg assistant routine-run", el("strong", "", `Routine: ${routine.name}`));
    box.setAttribute("role", "article");
    box.setAttribute("aria-label", "Routine");
    stickyScroll(() => { messagesEl.querySelector(".empty")?.remove(); messagesEl.append(box); });
    const say = (text) => { const n = el("div", "note", text); n.setAttribute("role", "status"); add(n, box); };
    const { agentMode } = (await globalThis.chrome?.storage?.sync?.get({ agentMode: "guide" }).catch(() => null)) ?? {};
    if (agentMode !== "act") return say("Routines run only in Act mode. Turn on Act in the extension's options, under \"What the AI may do in your tabs\".");
    if (playing || isBusy()) return say("Wait until the current reply or routine has finished, then run it again.");

    const run = playing = { stopped: false, settle: null };
    pendingRepair = null;
    setBusy(true);
    let handOff = null;
    let nextRepair = null;
    try {
      const tabId = (await tab())?.id; // before asking for values: the user may look at another tab meanwhile
      const blanks = getRoutineBlanks(routine);
      let values = {};
      let steps = routine.steps;
      if (blanks.length) {
        values = await askValues(box, routine.name, blanks, run);
        if (!values || run.stopped) return say(run.stopped ? "Stopped." : "Cancelled.");
        try {
          steps = steps.map((s) => fillStep(s, blanks, values));
        } catch (err) {
          return say(err?.message || String(err));
        }
      }
      await endTakeover(); // starting a routine hands taken-over tabs back, as a new message does
      const loaded = async () => { // a click may have started loading a new page
        for (let i = 0; i < 50; i++) {
          const t = await tab(tabId);
          if (t?.status !== "loading") return t;
          await sleep(200);
        }
        return tab(tabId);
      };
      const gated = async (tool, args) => {
        const info = await runTool("describe_action", { ...args, tool });
        if (info.refusal) throw new Error(info.refusal);
        if (info.risk === "irreversible" && !(await askAllow(box, info))) throw Object.assign(new Error("denied"), { denied: true });
        if (run.stopped) throw new Error("stopped");
        await runTool(tool, args);
      };
      for (let i = 0; i < steps.length && !run.stopped; i++) {
        const step = steps[i];
        const line = el("div", "tool running", el("span", "ico", ICON.running), el("span", "title", `Step ${i + 1} of ${steps.length}: ${describeStep(step)}`), el("span", "sr", " (running)"));
        line.firstChild.setAttribute("aria-hidden", "true");
        add(line, box);
        const status = (s) => { line.className = `tool ${s}`; line.firstChild.textContent = ICON[s]; line.children[2].textContent = ` (${s})`; };
        let page = "";
        try {
          let t = await loaded();
          if (!t) throw new Error("The tab the routine ran in is gone.");
          page = pageOf(t.url) || t.url;
          if (step.tool !== "navigate" && step.page && pageOf(t.url) !== step.page) {
            await gated("navigate", { url: step.page, tabId });
            t = await loaded();
            page = pageOf(t?.url) || t?.url;
          }
          let args = { tabId };
          if (step.tool === "navigate") args.url = step.destination;
          else if (step.target) {
            let found = null;
            for (let k = 0; k < 3 && !found && !run.stopped; k++) { // the page may still be drawing what the step needs
              if (k) await sleep(500);
              found = findStepTarget(await runTool("get_accessibility_tree", { tabId }), step);
            }
            if (!found) throw new Error(`${describeTarget(step.target)} was not found.`);
            args = { ...args, ref: found.ref, expect: step.target };
          }
          if (step.tool === "type") Object.assign(args, { text: step.text, submit: step.submit === true });
          if (step.tool === "scroll" && step.direction) args.direction = step.direction;
          if (run.stopped) throw new Error("stopped");
          await gated(step.tool, args);
          status("done");
          // Let the page react before the next step reads it: a click or Enter can take a second to change the page, and
          // the same-named element of the old page must not be acted on again.
          await sleep(step.tool === "click" || step.tool === "type" ? 1600 : 300);
        } catch (err) {
          status("failed");
          const msg = err?.message || String(err);
          if (run.stopped) say("Stopped.");
          else if (err?.denied) say(`Stopped: you denied step ${i + 1}.`);
          else if (/took over this tab/.test(msg)) say("Stopped: you took over the tab.");
          else {
            say(`Step ${i + 1} could not be done: ${msg} The AI takes over from here.`);
            handOff = handOffText({ ...routine, steps }, i, page, msg);
            if (routine.id) {
              nextRepair = {
                id: routine.id,
                name: routine.name,
                originalSteps: routine.steps.map((s) => ({ ...s, ...(s.target ? { target: { ...s.target } } : {}) })),
                originalBlanks: Array.isArray(routine.blanks) ? [...routine.blanks] : [],
                activeBlanks: blanks,
                failedIndex: i,
                values,
              };
            }
          }
          return;
        }
      }
      say(run.stopped ? "Stopped." : "Done.");
    } finally {
      if (playing === run) {
        playing = null;
        setBusy(false);
      }
      if (handOff) {
        pendingRepair = nextRepair && { ...nextRepair, question: handOff.trim() };
        ask(handOff);
      }
    }
  }

  return {
    record(m) { recordTool(rec ??= newRecording(), m.tool, m.args, m.result); },
    /** After a turn: offer to update a failed routine (only on normal end with steps), or save its steps, and offer site lessons. */
    async afterTurn(bubble, lessons = [], stopReason, question) {
      const r = rec;
      rec = null;
      // The hand-off may never have been sent (chat changed, not connected): only the turn that answered it is the repair.
      const repair = pendingRepair?.question === question ? pendingRepair : null;
      pendingRepair = null;
      if (!bubble) return;
      if (repair) {
        if (stopReason === "end_turn" && r?.steps.length) offerRepair(bubble, repair, r.steps);
      } else if (r?.steps.length) {
        offerSave(bubble, r.steps);
      }
      if (!r || !lessons.length) return;
      const host = r.host || hostFromUrl((await tab(r.tabId).catch(() => null))?.url);
      if (host) offerLessons(bubble, host, lessons);
    },
    /** Saved routines for the "/" picker. */
    list: async () => (await readRoutines()).map((r) => ({ ...r, routine: true })),
    play,
    stop() {
      if (!playing) return;
      playing.stopped = true;
      playing.settle?.();
    },
    /** The chat is being replaced: stop, and leave the busy state to the new chat. */
    leave() {
      this.stop();
      playing = null;
    },
    get playing() { return !!playing; },
  };
}
