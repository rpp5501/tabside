// Content script, as in Gemini in Chrome: text the user highlights on a page becomes context for the next question.
// Only the selection text is sent, only to this extension, and the panel uses it only for tabs that are in the chat.
{ // a block: injected again into open tabs after a reload, beside an orphaned copy (background.js)
let last = "";
let timer = 0;
const onChange = () => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    // After an extension reload this copy is orphaned: chrome.runtime is gone and sendMessage throws synchronously.
    if (!chrome.runtime?.id) return document.removeEventListener("selectionchange", onChange);
    // Secret fields are never read; keep in step with isSecretField in tools.js.
    const el = document.activeElement;
    const secret = el?.type === "password" || (/password|one-time-code|cc-number|cc-csc|cc-exp/i.test(el?.getAttribute?.("autocomplete") || "") && !(el?.getAttribute?.("autocomplete") === "new-password" && /\b(search|address|city|zip)\b/i.test(el?.placeholder))) ||
      /passw|pwd|cvv|cvc|card.?num|cc.?num|security.?code|one.?time.?code|social.?security|(^|[^a-z])(csc|ssn|otp|pin)([^a-z]|$)/i.test(
        [el?.name, el?.id, el?.getAttribute?.("aria-label"), el?.placeholder].filter(Boolean).join(" "));
    const text = secret ? "" : String(getSelection() ?? "").trim().slice(0, 20_000);
    if (text === last) return;
    last = text;
    chrome.runtime.sendMessage({ type: "aisp_selection", text }).catch(() => {}); // no panel open: nobody listens
  }, 250);
};
document.addEventListener("selectionchange", onChange);
}
