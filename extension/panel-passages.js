// Passages picked for the next message, each with an optional comment: the chip above the message box, its list, and the
// numbered markers beside passages of this chat.

/** Text between marks longer than any run of quotes in it, so that it cannot end its own quote. */
export function quoted(text) {
  let mark = '"""';
  while (text.includes(mark)) mark += '"';
  return `${mark}\n${text}\n${mark}`;
}

/** What goes with the message: comments join the person's own words, passages stay a quote (task-handoff.js trusts only the former). */
export function withPassages(passages, typed) {
  if (!passages.length) return { text: typed, quotes: [], before: "" };
  const num = (i) => (passages.length > 1 ? `${i + 1}. ` : "");
  const comments = passages.map((p, i) => (p.comment.trim() ? num(i) + p.comment.trim() : "")).filter(Boolean).join("\n");
  const block = (p) => `${p.from}:\n${quoted(p.text)}`;
  return {
    text: [comments, typed].filter(Boolean).join("\n\n"),
    quotes: passages.map((p, i) => num(i) + p.text),
    before: passages.length === 1 ? `The user is replying to this passage from ${block(passages[0])}`
      : `The user is replying to these ${passages.length} passages. Below them, a line that starts with a passage's number is the user's comment on it.\n\n${
        passages.map((p, i) => `${i + 1}. From ${block(p)}`).join("\n\n")}`,
  };
}

const oneLine = (text) => text.replace(/\s+/g, " ").trim();

export function createPassagesUi({ $, el, messagesEl, input, onChange }) {
  let passages = []; // { text, from, comment, range }
  let marks = [];
  const box = $("passages"), list = $("passages-list"), open = $("passages-open");

  // A marker sits in its message, so it scrolls with it. One whose text was redrawn has lost its place and is not shown.
  function placeMarks() {
    for (const { mark, bubble, range } of marks) {
      const at = range.collapsed ? null : range.getClientRects()[0];
      mark.hidden = !at;
      if (!at) continue;
      const frame = bubble.getBoundingClientRect(), zoom = Number(messagesEl.style.zoom) || 1;
      mark.style.left = `${Math.min(at.right - frame.left, frame.width - 20 * zoom) / zoom}px`;
      mark.style.top = `${(at.top - frame.top) / zoom - 16}px`;
    }
  }
  const resized = globalThis.ResizeObserver ? new ResizeObserver(placeMarks) : null;
  function renderMarks() {
    resized?.disconnect();
    for (const { mark } of marks) mark.remove();
    marks = [];
    passages.forEach(({ range }, i) => {
      const start = range?.startContainer;
      const bubble = (start?.nodeType === 1 ? start : start?.parentElement)?.closest(".msg");
      if (!bubble) return; // text from a page, or a message that is gone
      const mark = el("button", "passage-mark", String(i + 1));
      mark.type = "button";
      mark.setAttribute("aria-label", `Edit comment ${i + 1}`);
      mark.onclick = () => edit(i);
      bubble.append(mark);
      marks.push({ mark, bubble, range });
      resized?.observe(bubble);
    });
    if (globalThis.CSS?.highlights) CSS.highlights.set("passages", new Highlight(...marks.map((m) => m.range)));
    placeMarks();
  }

  function renderChip() {
    const first = passages[0];
    box.hidden = !first;
    if (!first) return;
    open.replaceChildren(el("span", "", `${oneLine(first.comment) || "Selected:"} “${oneLine(first.text)}”`));
    if (passages.length > 1) open.append(el("b", "", `+${passages.length - 1}`));
  }
  function show(editing = -1) {
    list.hidden = false;
    open.setAttribute("aria-expanded", "true");
    list.replaceChildren(...passages.map((p, i) => {
      const button = (label, onclick) => {
        const b = el("button", "msg-action", label);
        b.type = "button";
        b.setAttribute("aria-label", `${label} ${i + 1}`);
        b.onclick = onclick;
        return b;
      };
      const quote = el("div", "passage-text", p.text);
      let comment = el("div", "passage-comment", p.comment);
      if (i === editing) {
        comment = el("textarea", "passage-comment");
        comment.rows = 2;
        comment.value = p.comment;
        comment.placeholder = "Comment (optional)";
        comment.setAttribute("aria-label", `Comment ${i + 1}`);
        comment.oninput = () => { p.comment = comment.value; renderChip(); onChange(); }; // kept as typed: closing the list loses nothing
        comment.onkeydown = (e) => {
          if (e.key !== "Enter" || e.shiftKey || e.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          close();
          input.focus();
        };
      }
      return el("li", "", el("div", "passage-head", el("span", "", `${i + 1}.`), button("Edit", () => edit(i)), button("Delete", () => remove(i))), quote, comment);
    }));
    const field = list.querySelector("textarea");
    field?.focus();
    field?.scrollIntoView?.({ block: "nearest" });
  }
  function close() {
    list.hidden = true;
    open.setAttribute("aria-expanded", "false");
  }
  const edit = (i) => show(i);
  function set(next) {
    passages = next;
    renderChip();
    renderMarks();
    onChange();
  }
  function remove(i) {
    set(passages.filter((_, j) => j !== i));
    if (passages.length) show();
    else { close(); input.focus(); }
  }

  open.onclick = () => (list.hidden ? show() : close());
  $("passages-clear").onclick = () => { set([]); close(); input.focus(); };
  list.onkeydown = box.onkeydown = (e) => {
    if (e.key !== "Escape" || list.hidden) return;
    e.stopPropagation(); // Escape elsewhere stops the answer
    close();
    input.focus();
  };
  globalThis.addEventListener?.("pointerdown", (e) => {
    if (!list.hidden && !list.contains(e.target) && !box.contains(e.target) && !e.target.closest?.(".passage-mark")) close();
  });

  return {
    add(passage, { editing = true } = {}) {
      set([...passages, { comment: "", ...passage }]);
      if (editing) edit(passages.length - 1);
    },
    get count() { return passages.length; },
    hasComment: () => passages.some((p) => p.comment.trim()),
    take() { const taken = passages; if (taken.length) set([]); close(); return taken; },
    restore(taken) { if (taken.length) set([...taken, ...passages]); }, // before any picked meanwhile
  };
}
