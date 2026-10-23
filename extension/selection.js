// Content script, as in Gemini in Chrome: text the user highlights on a page becomes context for the next question.
// Only the selection text is sent, only to this extension, and the panel uses it only for tabs that are in the chat.
{ // a block: injected again into open tabs after a reload, beside an orphaned copy (background.js)
let last = "";
let timer = 0;
document.addEventListener("selectionchange", () => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const text = String(getSelection() ?? "").trim().slice(0, 20_000);
    if (text === last) return;
    last = text;
    chrome.runtime.sendMessage({ type: "aisp_selection", text }).catch(() => {}); // no panel open: nobody listens
  }, 250);
});
}
