// UI-help questions: "where is the X setting", "how do I turn on Y" about a product's own interface.
// Those are answered from the product's documentation plus one look at the screen, not from page text.

// A long message states its question in the first sentence or two; the rest is context worth skipping.
const HEAD_CHARS = 500;

// A question about the interface: where a control is, how to change it, or what one does.
const UI_INTENT = /(?:\bwhere (?:is|are|do i (?:find|change|set|edit|turn on|turn off|enable|disable|get to|open))\b|\bhow (?:do|can|would) i (?:turn on|turn off|enable|disable|change|set|find|get to|open|access|use|edit)\b|\b(?:can'?t|cannot|unable to) find\b|\bwhich (?:menu|tab|page|panel|setting|option)\b|\bwhat does (?:this|that) (?:button|toggle|switch|setting|option|menu|field)\b)/i;

// Something that lives in a product's interface. "branch" counts: a repo's default branch is a settings screen.
const UI_NOUN = /\b(?:settings?|options?|menu|button|toggle|switch|tabs?|panels?|pages?|dashboard|console|preferences|admin|account settings|sidebar|fields?|dropdowns?|api keys?|billing|branch)\b/i;

/** True when the text asks where a control is, or how to use one, in a product's interface. */
export function isUiHelpQuestion(text) {
  const head = String(text ?? "").slice(0, HEAD_CHARS);
  return UI_INTENT.test(head) && UI_NOUN.test(head);
}
