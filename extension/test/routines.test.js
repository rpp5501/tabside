import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_ROUTINES, MAX_ROUTINE_STEPS, ROUTINES_KEY, pageOf, newRecording, recordTool, findStepTarget, describeStep, handOffText,
  readRoutines, saveRoutine, deleteRoutine,
  isValidBlankName, findBlanks, getRoutineBlanks, fillStep, restoreBlanks, hasAnyBlankValue, repairRoutine,
  movePages,
} from "../routines.js";
import { createRoutinesUi } from "../panel-routines.js";
import { createDocument } from "./dom-harness.js";

const PAGE = "https://mail.example.com/compose?draft=1#top";
const tree = [
  { ref: "1", role: "textbox", name: "Subject" },
  { ref: "2", role: "button", name: "Next" },
  { ref: "3", role: "button", name: "Delete" },
  { ref: "4", role: "button", name: "Delete" },
];
const acted = (role, name, url = PAGE) => ({ done: "…", acted: { role, name, url } });

function localStorage(data = {}) {
  return {
    data,
    async get(keys) { const out = {}; for (const k of keys) if (k in data) out[k] = data[k]; return out; },
    async set(values) { Object.assign(data, values); },
  };
}

test("pageOf keeps origin and path, drops query and hash, and ignores non-web pages", () => {
  assert.equal(pageOf(PAGE), "https://mail.example.com/compose");
  assert.equal(pageOf("chrome://settings"), "");
  assert.equal(pageOf("not a url"), "");
});

test("recordTool builds steps from performed actions, with the target as acted on and its position among same-named elements", () => {
  const rec = newRecording();
  recordTool(rec, "get_accessibility_tree", {}, tree);
  recordTool(rec, "type", { ref: "1", text: "Hello  there", submit: true }, acted("textbox", "Subject"));
  recordTool(rec, "click", { ref: "4" }, acted("button", "Delete"));
  recordTool(rec, "scroll", { direction: "down" }, { done: "…", scrollY: 400, atBottom: false, acted: { role: "", name: "", url: PAGE } });
  recordTool(rec, "navigate", { url: "https://example.org/next" }, { tabId: 7, url: "https://example.org/next", title: "Next", status: "complete" });
  assert.deepEqual(rec.steps, [
    { tool: "type", page: "https://mail.example.com/compose", target: { role: "textbox", name: "Subject" }, nth: 0, text: "Hello  there", submit: true },
    { tool: "click", page: "https://mail.example.com/compose", target: { role: "button", name: "Delete" }, nth: 1 },
    { tool: "scroll", page: "https://mail.example.com/compose", direction: "down" },
    { tool: "navigate", destination: "https://example.org/next" },
  ]);
  assert.equal(rec.host, "example.org");
  assert.equal(rec.tabId, 7);
});

test("recordTool keeps no step for a dry run, but remembers the tab it ran in", () => {
  const rec = newRecording();
  recordTool(rec, "get_accessibility_tree", { tabId: 3 }, tree);
  recordTool(rec, "click", { ref: "2", tabId: 3 }, 'Dry run: not performed (would click "Next")');
  assert.deepEqual(rec.steps, []);
  assert.equal(rec.tabId, 3);
  assert.equal(rec.host, "");
});

test("findStepTarget: the one match, the same position among several, otherwise nothing", () => {
  const now = [
    { ref: "10", role: "Button", name: "  next " },
    { ref: "11", role: "button", name: "Delete" },
    { ref: "12", role: "button", name: "delete" },
  ];
  assert.equal(findStepTarget(now, { target: { role: "button", name: "Next" } }).ref, "10", "unique: case and spaces do not matter");
  assert.equal(findStepTarget(now, { target: { role: "button", name: "Delete" }, nth: 1 }).ref, "12", "duplicates: same position as when saved");
  assert.equal(findStepTarget(now, { target: { role: "button", name: "Delete" } }), null, "duplicates without a saved position");
  assert.equal(findStepTarget(now, { target: { role: "button", name: "Delete" }, nth: 2 }), null, "fewer duplicates than when saved");
  assert.equal(findStepTarget(now, { target: { role: "link", name: "Next" } }), null, "role must match too");
  assert.equal(findStepTarget(now, { target: { role: "button", name: "Send" } }), null, "not found");
});

test("describeStep says each step in plain words, with the whole typed text", () => {
  const page = "https://mail.example.com/compose";
  const long = "x".repeat(200);
  assert.equal(describeStep({ tool: "click", page, target: { role: "button", name: "Next" } }), 'Click the button "Next" on mail.example.com/compose');
  assert.equal(describeStep({ tool: "click", page, target: { role: "link", name: "" } }), "Click the unnamed link on mail.example.com/compose");
  assert.equal(describeStep({ tool: "type", page, target: { role: "textbox", name: "Subject" }, text: long, submit: true }), `Type "${long}" into the textbox "Subject" and press Enter on mail.example.com/compose`);
  assert.equal(describeStep({ tool: "scroll", page, direction: "up" }), "Scroll up on mail.example.com/compose");
  assert.equal(describeStep({ tool: "scroll", page, target: { role: "region", name: "Footer" } }), 'Scroll to the region "Footer" on mail.example.com/compose');
  assert.equal(describeStep({ tool: "navigate", destination: "https://example.org/" }), "Open https://example.org/");
});

test("handOffText lists the steps left from the one that failed, and why", () => {
  const steps = [
    { tool: "type", page: "https://a.example/f", target: { role: "textbox", name: "Subject" }, text: "Hi" },
    { tool: "click", page: "https://a.example/f", target: { role: "button", name: "Next" } },
    { tool: "click", page: "https://a.example/g", target: { role: "button", name: "Send" } },
  ];
  assert.equal(handOffText({ name: "Mail", steps }, 1, "https://a.example/f", 'the button "Next" was not found.'),
    'Continue this routine from step 2 of 3 on https://a.example/f:\n2. Click the button "Next" on a.example/f\n3. Click the button "Send" on a.example/g\nStep 2 stopped here: the button "Next" was not found.');
});

test("routines are saved in local storage, replace one of the same name, and keep their caps", async () => {
  const storage = localStorage();
  const steps = [{ tool: "click", page: "https://a.example/", target: { role: "button", name: "Go" } }];
  await assert.rejects(saveRoutine({ name: "  ", steps }, storage), /name/);
  await assert.rejects(saveRoutine({ name: "Empty", steps: [] }, storage), /no steps/);
  await assert.rejects(saveRoutine({ name: "Long", steps: Array(MAX_ROUTINE_STEPS + 1).fill(steps[0]) }, storage), /at most 30 steps/);
  await assert.rejects(saveRoutine({ name: "Big", steps: [{ ...steps[0], tool: "type", text: "x".repeat(30_000) }] }, storage), /too long/);
  const first = await saveRoutine({ name: " Morning   check ", steps }, storage);
  assert.equal(first.name, "Morning check");
  await saveRoutine({ name: "morning CHECK", steps: [...steps, ...steps] }, storage);
  let list = await readRoutines(storage);
  assert.equal(list.length, 1, "same name (any case) replaces");
  assert.equal(list[0].steps.length, 2);
  storage.data[ROUTINES_KEY] = Array.from({ length: MAX_ROUTINES }, (_, i) => ({ id: `r${i}`, name: `R${i}`, steps }));
  await assert.rejects(saveRoutine({ name: "One more", steps }, storage), /most there can be/);
  await saveRoutine({ name: "R3", steps }, storage); // replacing one is still allowed at the cap
  await deleteRoutine("r0", storage);
  list = await readRoutines(storage);
  assert.equal(list.length, MAX_ROUTINES - 1);
  assert.ok(!list.some((r) => r.id === "r0"));
  storage.data[ROUTINES_KEY] = [{ name: "broken" }, null, { id: "x", name: "ok", steps }];
  assert.deepEqual((await readRoutines(storage)).map((r) => r.name), ["ok"], "damaged entries are skipped");
});

const findNode = (node, pred) => (pred(node) ? node : node.childNodes.map((c) => findNode(c, pred)).find(Boolean));
const findAll = (node, pred) => [...(pred(node) ? [node] : []), ...node.childNodes.flatMap((c) => findAll(c, pred))];
const byButton = (node, text) => findNode(node, (n) => n.tagName === "button" && n.textContent === text);
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };

async function withPanelUi(opts, fn) {
  const prevDoc = globalThis.document;
  const prevChrome = globalThis.chrome;
  const document = createDocument();
  globalThis.document = document;
  const storage = localStorage(opts.data ? structuredClone(opts.data) : {});
  let writes = 0;
  const origSet = storage.set.bind(storage);
  storage.set = async (values) => { writes++; await origSet(values); };
  const sync = { agentMode: opts.agentMode ?? "act" };
  globalThis.chrome = {
    storage: {
      local: storage,
      sync: { get: async (d) => ({ ...d, ...sync }) },
    },
  };
  let busy = false;
  let takeovers = 0;
  let tabCalls = 0;
  const asked = [];
  const toolCalls = [];
  const messagesEl = document.getElementById("messages");
  const actionRow = (bubble) => bubble.querySelector(".msg-actions") ?? bubble.appendChild(Object.assign(document.createElement("div"), { className: "msg-actions" }));
  const ui = createRoutinesUi({
    stickyScroll: (f) => f(),
    messagesEl,
    actionRow,
    setBusy: (on) => { busy = on; },
    isBusy: () => busy,
    ask: (text) => asked.push(text),
    runTool: async (tool, args) => {
      toolCalls.push([tool, args]);
      if (opts.runTool) return opts.runTool(tool, args);
      if (tool === "describe_action") return { summary: args.tool, risk: "low" };
      if (tool === "get_accessibility_tree") return opts.tree ?? [];
      return { done: tool };
    },
    endTakeover: async () => { takeovers++; },
    tab: async (tabId) => {
      tabCalls++;
      return { id: tabId ?? 5, url: opts.url ?? PAGE, status: "complete" };
    },
  });
  const makeBubble = () => {
    const b = document.createElement("div");
    b.className = "msg assistant";
    messagesEl.append(b);
    return b;
  };
  try {
    await fn({ ui, document, messagesEl, makeBubble, storage, asked, toolCalls, getWrites: () => writes, getTakeovers: () => takeovers, getTabCalls: () => tabCalls, isBusy: () => busy });
  } finally {
    globalThis.document = prevDoc;
    globalThis.chrome = prevChrome;
  }
}

test("old routine with braces stays literal (no blanks stored, no form shown)", async () => {
  const step = { tool: "type", page: "https://mail.example.com/compose", target: { role: "textbox", name: "Subject" }, text: "Hello {course}" };
  const oldRoutine = { id: "old1", name: "Literal braces", steps: [step] };
  assert.deepEqual(getRoutineBlanks(oldRoutine), []);
  assert.deepEqual(fillStep(step, getRoutineBlanks(oldRoutine), { course: "CS 101" }), step);

  await withPanelUi({ tree: [{ ref: "1", role: "textbox", name: "Subject" }] }, async ({ ui, messagesEl, toolCalls }) => {
    await ui.play(oldRoutine);
    assert.equal(messagesEl.querySelector(".routine-values"), null);
    assert.equal(toolCalls.find(([t]) => t === "describe_action")[1].text, "Hello {course}");
    assert.equal(toolCalls.find(([t]) => t === "type")[1].text, "Hello {course}");
  });
});

test("blank name validation and saveRoutine blank handling", async () => {
  for (const ok of ["a", "course", "my course", "CS-101_fall", "a".repeat(30), "café"]) {
    assert.equal(isValidBlankName(ok), true, `expected valid: ${ok}`);
  }
  for (const bad of ["", "   ", " lead", "trail ", "a".repeat(31), "a/b", "a$b", "a:b", "a{b", "a\nb", null, 42]) {
    assert.equal(isValidBlankName(bad), false, `expected invalid: ${String(bad)}`);
  }
  assert.deepEqual(findBlanks([
    { tool: "type", text: "Search {course} and {course} for {bad!name} or {}" },
    { tool: "navigate", destination: "https://example.com/{term}?q={course}" },
    { tool: "click", target: { role: "button", name: "{ignored}" } },
  ]), ["course", "term"]);

  const storage = localStorage();
  const steps = [{ tool: "type", page: "https://a.example/", target: { role: "textbox", name: "Q" }, text: "Find {course}" }];
  await assert.rejects(saveRoutine({ name: "Bad list", steps, blanks: "course" }, storage), /Invalid blanks/);
  await assert.rejects(saveRoutine({ name: "Bad char", steps, blanks: ["bad!name"] }, storage), /1 to 30/);
  await assert.rejects(saveRoutine({ name: "Too long", steps, blanks: ["x".repeat(31)] }, storage), /1 to 30/);
  await assert.rejects(saveRoutine({ name: "Only spaces", steps, blanks: ["   "] }, storage), /1 to 30/);

  const saved = await saveRoutine({ name: "With blanks", steps, blanks: ["course", "course", "unused"] }, storage);
  assert.deepEqual(saved.blanks, ["course"]);
  const plain = await saveRoutine({ name: "Without blanks", steps }, storage);
  assert.equal("blanks" in plain, false, "omits blanks when not marked");
});

test("host protection rejects blanks before the path, query or hash, and allows them after", async () => {
  const storage = localStorage();
  const badUrls = [
    "https://{site}/search",
    "http://{site}.example.com/search",
    "https://example.com{site}",
    "https://example.com:{port}/search",
    "https://{user}@example.com/search",
    "https://user:{pass}@example.com/search",
    "{scheme}://example.com/search",
    "javascript:{x}",
    "https://example.com\\{x}",
  ];
  for (const destination of badUrls) {
    const name = destination.match(/\{([^}]+)\}/)[1];
    await assert.rejects(
      saveRoutine({ name: "Bad", steps: [{ tool: "navigate", destination }], blanks: [name] }, storage),
      /after the site name/,
      `should refuse ${destination}`,
    );
  }
  assert.throws(
    () => fillStep({ tool: "navigate", destination: "https://{site}.example.com/a" }, ["site"], { site: "evil" }),
    /after the site name/,
    "tampered stored routine is also refused at fill time",
  );
  const okUrls = [
    "https://example.com/{course}",
    "https://example.com?q={course}",
    "https://example.com#{course}",
    "https://example.com:8443/courses/{course}?term={term}#top",
  ];
  for (const [i, destination] of okUrls.entries()) {
    const blanks = findBlanks([{ tool: "navigate", destination }]);
    const saved = await saveRoutine({ name: `OK ${i}`, steps: [{ tool: "navigate", destination }], blanks }, storage);
    assert.deepEqual(saved.blanks, blanks);
  }
});

test("fillStep encodes navigate blanks, leaves typed text raw, and prevents double expansion", () => {
  const nav = { tool: "navigate", destination: "https://example.com/search?q={course}&tag={tag}" };
  const filledNav = fillStep(nav, ["course", "tag"], { course: "CS 101 & Lab/1#top", tag: "{course}" });
  assert.equal(filledNav.destination, "https://example.com/search?q=CS%20101%20%26%20Lab%2F1%23top&tag=%7Bcourse%7D");
  assert.equal(nav.destination, "https://example.com/search?q={course}&tag={tag}", "original step not mutated");

  const typed = { tool: "type", target: { role: "textbox", name: "Q" }, text: "{a} | {b} | {other}" };
  const filledTyped = fillStep(typed, ["a", "b"], { a: "{b}", b: "$& $$ $1" });
  assert.equal(filledTyped.text, "{b} | $& $$ $1 | {other}");
  assert.throws(() => fillStep(typed, ["a", "b"], { a: "   ", b: "ok" }), /Enter a value for "a"/);
});

test("save form exposes editable inputs for type and navigate only, explains blanks, and refuses host blanks", async () => {
  await withPanelUi({}, async ({ ui, makeBubble, storage }) => {
    const bubble = makeBubble();
    ui.record({ tool: "get_accessibility_tree", args: {}, result: tree });
    ui.record({ tool: "type", args: { ref: "1", text: "CS 101" }, result: acted("textbox", "Subject") });
    ui.record({ tool: "click", args: { ref: "2" }, result: acted("button", "Next") });
    ui.record({ tool: "navigate", args: { url: "https://example.com/courses/CS%20101" }, result: { url: "https://example.com/courses/CS%20101" } });
    await ui.afterTurn(bubble, [], "end_turn");

    byButton(bubble, "Save these steps as a routine").onclick();
    const form = bubble.querySelector(".routine-form");
    assert.match(form.textContent, /Use \{name\}/);
    const inputs = findAll(form, (n) => n.tagName === "input");
    assert.equal(inputs.length, 3, "two step inputs plus name input");
    assert.equal(inputs[0].value, "CS 101");
    assert.equal(inputs[1].value, "https://example.com/courses/CS%20101");
    const listItems = findAll(form, (n) => n.tagName === "li");
    assert.equal(findAll(listItems[1], (n) => n.tagName === "input").length, 0, "click step stays read-only");

    inputs[1].value = "https://{site}.example.com/courses";
    inputs[2].value = "Course lookup";
    await byButton(form, "Save").onclick();
    assert.match(form.textContent, /after the site name/);
    assert.equal((await readRoutines(storage)).length, 0);

    inputs[0].value = "Search for {course}";
    inputs[1].value = "https://example.com/courses/{course}";
    await byButton(form, "Save").onclick();
    const [saved] = await readRoutines(storage);
    assert.equal(saved.name, "Course lookup");
    assert.deepEqual(saved.blanks, ["course"]);
    assert.equal(saved.steps[0].text, "Search for {course}");
    assert.equal(saved.steps[2].destination, "https://example.com/courses/{course}");
  });
});

test("playing a routine with blanks waits for valid values, never stores them, and fills before the safety gate", async () => {
  const routine = {
    id: "r1",
    name: "Course lookup",
    blanks: ["course"],
    steps: [
      { tool: "type", page: "https://mail.example.com/compose", target: { role: "textbox", name: "Subject" }, text: "Search {course}" },
      { tool: "navigate", destination: "https://example.com/courses/{course}" },
    ],
  };
  await withPanelUi({ tree: [{ ref: "1", role: "textbox", name: "Subject" }] }, async ({ ui, messagesEl, toolCalls, getWrites, getTakeovers, getTabCalls, isBusy }) => {
    const cancelRun = ui.play(routine);
    await flush();
    assert.equal(getTakeovers(), 0);
    assert.equal(getTabCalls(), 1, "the tab is fixed when the routine starts, not when the values are in");
    assert.equal(toolCalls.length, 0);
    const form = messagesEl.querySelector(".routine-values");
    assert.ok(form, "asks for blank values before running");
    const field = findNode(form, (n) => n.tagName === "input");
    assert.equal(field.attributes.get("aria-label"), "course");

    field.value = "   ";
    byButton(form, "Run").onclick();
    await flush();
    assert.match(form.textContent, /Enter a value for "course"/);
    assert.equal(toolCalls.length, 0);

    byButton(form, "Cancel").onclick();
    await cancelRun;
    assert.equal(getTakeovers(), 0);
    assert.equal(toolCalls.length, 0);
    assert.equal(isBusy(), false);
    assert.match(messagesEl.textContent, /Cancelled\./);

    const run = ui.play(routine);
    await flush();
    const form2 = messagesEl.querySelector(".routine-values");
    const field2 = findNode(form2, (n) => n.tagName === "input");
    field2.value = "CS 101";
    byButton(form2, "Run").onclick();
    await run;

    const checks = toolCalls.filter(([t]) => t === "describe_action").map(([, a]) => a);
    assert.equal(checks[0].text, "Search CS 101");
    assert.equal(checks[1].url, "https://example.com/courses/CS%20101");
    assert.equal(getWrites(), 0, "values are never stored");
    assert.equal(routine.steps[0].text, "Search {course}", "routine object is not mutated");
  });
});

test("restoreBlanks replaces exact values (including encoded URLs after host) without touching hosts or partial words", () => {
  const restored = restoreBlanks([
    { tool: "type", text: "Search for CS 101" },
    { tool: "type", text: "cs 101" },
    { tool: "type", text: "ACS 101" },
    { tool: "type", text: "{course}" },
    { tool: "navigate", destination: "https://cs101.example.com/courses/CS%20101?q=CS%20101" },
    { tool: "type", text: "CS 101 vs foo" },
  ], ["course", "other", "host"], { course: "CS 101", other: "{course}", host: "cs101" });
  assert.deepEqual(restored.map((s) => s.text ?? s.destination), [
    "Search for {course}",
    "cs 101",
    "ACS 101",
    "{other}",
    "https://cs101.example.com/courses/{course}?q={course}",
    "{course} vs foo",
  ]);
  assert.equal(hasAnyBlankValue([restored[4]], ["host"], { host: "cs101" }), true);
  assert.equal(hasAnyBlankValue([restored[0]], ["course"], { course: "CS 101" }), false);

  const longestFirst = restoreBlanks([{ tool: "type", text: "CS 101" }], ["a", "b"], { a: "CS", b: "CS 101" });
  assert.equal(longestFirst[0].text, "{b}");
});

test("repairRoutine replaces the tail, preserves id/name/used blanks, and refuses deleted or changed routines", async () => {
  const original = {
    id: "r1",
    name: "Course routine",
    blanks: ["course", "dropMe"],
    steps: [
      { tool: "type", page: "https://mail.example.com/compose", target: { role: "textbox", name: "Subject" }, text: "Find {course}" },
      { tool: "type", page: "https://mail.example.com/compose", target: { role: "textbox", name: "Old" }, text: "{dropMe}" },
      { tool: "click", page: "https://mail.example.com/compose", target: { role: "button", name: "Send" } },
    ],
  };
  const storage = localStorage({ [ROUTINES_KEY]: [original] });
  const expected = structuredClone(original);
  const updated = await repairRoutine({
    id: "r1",
    expected,
    failedIndex: 1,
    newSteps: [{ tool: "navigate", destination: "https://example.com/courses/{course}" }],
  }, storage);
  assert.equal(updated.id, "r1");
  assert.equal(updated.name, "Course routine");
  assert.deepEqual(updated.blanks, ["course"]);
  assert.deepEqual(updated.steps, [original.steps[0], { tool: "navigate", destination: "https://example.com/courses/{course}" }]);

  await assert.rejects(
    repairRoutine({ id: "r1", expected, failedIndex: 1, newSteps: [{ tool: "click", target: { role: "button", name: "X" } }] }, storage),
    /changed since/,
    "changed routine must not be overwritten",
  );
  await deleteRoutine("r1", storage);
  await assert.rejects(
    repairRoutine({ id: "r1", expected, failedIndex: 1, newSteps: [{ tool: "click", target: { role: "button", name: "X" } }] }, storage),
    /deleted/,
    "deleted routine must not be recreated",
  );
});

test("repair UI offers Update this routine after a hand-off turn ends normally, previews restored blanks, and stops on changed/deleted", async () => {
  const routine = {
    id: "r1",
    name: "Find course",
    blanks: ["course"],
    steps: [
      { tool: "type", page: "https://mail.example.com/compose", target: { role: "textbox", name: "Subject" }, text: "Search {course}" },
      { tool: "click", page: "https://mail.example.com/compose", target: { role: "button", name: "Missing" } },
    ],
  };
  await withPanelUi({
    data: { [ROUTINES_KEY]: [routine] },
    tree: [{ ref: "1", role: "textbox", name: "Subject" }],
  }, async ({ ui, messagesEl, makeBubble, storage, asked }) => {
    const run = ui.play(routine);
    await flush();
    const form = messagesEl.querySelector(".routine-values");
    findNode(form, (n) => n.tagName === "input").value = "CS 101";
    byButton(form, "Run").onclick();
    await run;
    assert.equal(asked.length, 1);
    assert.match(asked[0], /Continue this routine from step 2 of 2/);

    const repairBubble = makeBubble();
    ui.record({ tool: "navigate", args: { url: "https://example.com/courses/CS%20101" }, result: { url: "https://example.com/courses/CS%20101" } });
    await ui.afterTurn(repairBubble, [], "end_turn", asked.at(-1));
    assert.equal(byButton(repairBubble, "Save these steps as a routine"), undefined);
    byButton(repairBubble, "Update this routine").onclick();
    const preview = repairBubble.querySelector(".routine-repair");
    assert.match(preview.textContent, /Step 1 stays the same\./);
    assert.match(preview.textContent, /Click the button "Missing"/);
    assert.match(preview.textContent, /Open https:\/\/example\.com\/courses\/\{course\}/);
    assert.doesNotMatch(preview.textContent, /CS%20101/, "restored blank shown in preview");

    assert.equal((await readRoutines(storage))[0].steps[1].tool, "click", "not saved before confirmation");
    await byButton(preview, "Update").onclick();
    const [updated] = await readRoutines(storage);
    assert.equal(updated.id, "r1");
    assert.equal(updated.name, "Find course");
    assert.deepEqual(updated.blanks, ["course"]);
    assert.deepEqual(updated.steps[1], { tool: "navigate", destination: "https://example.com/courses/{course}" });
  });

  // Changed meanwhile: Update refuses to overwrite.
  await withPanelUi({
    data: { [ROUTINES_KEY]: [routine] },
    tree: [{ ref: "1", role: "textbox", name: "Subject" }],
  }, async ({ ui, messagesEl, makeBubble, storage, asked }) => {
    const run = ui.play(routine);
    await flush();
    const form = messagesEl.querySelector(".routine-values");
    findNode(form, (n) => n.tagName === "input").value = "CS 101";
    byButton(form, "Run").onclick();
    await run;

    const repairBubble = makeBubble();
    ui.record({ tool: "navigate", args: { url: "https://example.com/courses/CS%20101" }, result: { url: "https://example.com/courses/CS%20101" } });
    await ui.afterTurn(repairBubble, [], "end_turn", asked.at(-1));
    byButton(repairBubble, "Update this routine").onclick();
    storage.data[ROUTINES_KEY] = [{ ...routine, name: "Renamed elsewhere" }];
    const preview = repairBubble.querySelector(".routine-repair");
    await byButton(preview, "Update").onclick();
    assert.match(preview.textContent, /changed since/);
    assert.equal(storage.data[ROUTINES_KEY][0].name, "Renamed elsewhere");
  });
});

test("stopped, failed, or empty repair turns make no offer and forget pending repair", async () => {
  const routine = {
    id: "r1",
    name: "Find course",
    steps: [{ tool: "click", page: "https://mail.example.com/compose", target: { role: "button", name: "Missing" } }],
  };
  for (const [stopReason, didStep] of [["cancelled", true], ["error", true], ["error", false], ["end_turn", false]]) {
    await withPanelUi({ data: { [ROUTINES_KEY]: [routine] }, tree: [] }, async ({ ui, makeBubble, asked }) => {
      await ui.play(routine);
      const b1 = makeBubble();
      if (didStep) ui.record({ tool: "click", args: { ref: "1" }, result: acted("button", "Found") });
      await ui.afterTurn(stopReason === "error" && !didStep ? null : b1, [], stopReason, asked.at(-1));
      assert.equal(byButton(b1, "Update this routine"), undefined, `${stopReason}/${didStep}: no repair offer`);
      assert.equal(byButton(b1, "Save these steps as a routine"), undefined, `${stopReason}/${didStep}: no save offer`);

      const b2 = makeBubble();
      ui.record({ tool: "click", args: { ref: "2" }, result: acted("button", "Later") });
      await ui.afterTurn(b2, [], "end_turn");
      assert.equal(byButton(b2, "Update this routine"), undefined, "later normal turn is never taken as repair");
      assert.ok(byButton(b2, "Save these steps as a routine"), "later normal turn offers normal save");
    });
  }
});

test("a turn that answered another message is never the repair", async () => {
  const routine = { id: "r1", name: "Find course", steps: [{ tool: "click", page: "https://mail.example.com/compose", target: { role: "button", name: "Missing" } }] };
  await withPanelUi({ data: { [ROUTINES_KEY]: [routine] }, tree: [] }, async ({ ui, makeBubble, asked }) => {
    await ui.play(routine);
    assert.equal(asked.length, 1); // handed off, but say the chat was changed before it went out
    const bubble = makeBubble();
    ui.record({ tool: "click", args: { ref: "1" }, result: acted("button", "Other") });
    await ui.afterTurn(bubble, [], "end_turn", "What is due this week?");
    assert.equal(byButton(bubble, "Update this routine"), undefined);
    assert.ok(byButton(bubble, "Save these steps as a routine"));
  });
});

test("a blank in an address also moves the page the next steps expect", () => {
  const steps = [
    { tool: "navigate", destination: "https://shop.example/orders/123?tab=1" },
    { tool: "click", page: "https://shop.example/orders/123" },
    { tool: "click", page: "https://shop.example/o/123/edit" }, // reached through a redirect or a click
    { tool: "click", page: "https://help.example/123" },
    { tool: "navigate", destination: "https://shop.example/home" },
    { tool: "click", page: "https://shop.example/orders/123" },
  ];
  const edit = (destination) => movePages(steps, [{ ...steps[0], destination }, ...steps.slice(1)]);
  const moved = edit("https://shop.example/orders/{order}?tab=1");
  assert.deepEqual(moved.map(s => s.page), [undefined, "https://shop.example/orders/{order}", "https://shop.example/o/{order}/edit",
    "https://help.example/123", undefined, "https://shop.example/orders/123"]);
  assert.equal(fillStep(moved[1], ["order"], { order: "4 5" }).page, "https://shop.example/orders/4%205");
  assert.deepEqual(edit("https://shop.example/orders/123?tab={tab}").map(s => s.page), steps.map(s => s.page));
  assert.equal(edit("https://shop.example/v2/orders/9")[1].page, "https://shop.example/v2/orders/9");

  const repaired = restoreBlanks([{ tool: "click", page: "https://shop.example/orders/456" }], ["order", "note"], { order: "456", note: "orders" }, [moved[0]]);
  assert.equal(repaired[0].page, "https://shop.example/orders/{order}", "only a blank used in an address can be part of a page");
});

test("a repair and a delete at the same time never bring the routine back", async () => {
  const steps = [{ tool: "click", page: "https://a.example/", target: { role: "button", name: "Go" } }];
  const routine = { id: "r1", name: "Go", steps };
  const storage = localStorage({ [ROUTINES_KEY]: [routine] });
  const results = await Promise.allSettled([deleteRoutine("r1", storage), repairRoutine({ id: "r1", expected: routine, failedIndex: 0, newSteps: steps }, storage)]);
  assert.match(results[1].reason.message, /deleted/);
  assert.deepEqual(await readRoutines(storage), []);
});

test("leaving the chat while a routine asks for values ends it, and the next routine can run", async () => {
  const routine = { id: "r1", name: "Ask", blanks: ["x"], steps: [{ tool: "navigate", destination: "https://a.example/{x}" }] };
  await withPanelUi({}, async ({ ui, messagesEl, toolCalls, isBusy }) => {
    const run = ui.play(routine);
    await flush();
    ui.leave();
    assert.equal(ui.playing, false);
    await run;
    assert.equal(isBusy(), true, "the busy state now belongs to the new chat");
    assert.equal(toolCalls.length, 0);
    assert.ok(messagesEl);
  });
});
