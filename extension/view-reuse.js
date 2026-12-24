// Automatic screenshots of the current tab are only worth sending when the view changed.
// A digest of the last image the provider conversation holds is enough to replace an
// identical one with VIEW_REUSE_NOTE. Explicit user uploads never pass through here.
export const VIEW_REUSE_NOTE = "The user's view of this tab is unchanged since the screenshot attached earlier in this chat (identical image), so it is not attached again; use that earlier screenshot.";

// At most one confirmed entry per chat+tab, oldest evicted beyond this many.
const MAX_ENTRIES = 50;

// The identifiers a view is recognised by; the image data itself is never stored.
const FIELDS = ["chatId", "sessionId", "provider", "tabId", "url", "mimeType", "digest", "bytes"];

const copyView = (view) => Object.fromEntries(FIELDS.map((field) => [field, view[field]]));
const keyOf = (view) => JSON.stringify([view.chatId, view.tabId]);

function inScope(view, scope) {
  return (scope.chatId === undefined || view.chatId === scope.chatId)
    && (scope.tabId === undefined || view.tabId === scope.tabId);
}

/** SHA-256 hex of the base64 payload's decoded bytes. Decoding is forgiving: padding and whitespace may vary. */
export async function imageDigest(base64) {
  const binary = atob(String(base64));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i); // Uint8Array.from takes ~100 ms on a screenshot
  const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** One instance per panel. */
export function createViewReuse() {
  const confirmed = new Map(); // JSON [chatId, tabId] -> view identifiers
  let pending = null;

  function remember(view) {
    const key = keyOf(view);
    confirmed.delete(key);
    confirmed.set(key, view);
    while (confirmed.size > MAX_ENTRIES) confirmed.delete(confirmed.keys().next().value);
  }

  return {
    // Pure lookup: a confirmed view for this chat+tab with every identifier identical.
    isReusable(view) {
      const entry = confirmed.get(keyOf(view));
      return Boolean(entry) && FIELDS.every((field) => entry[field] === view[field]);
    },
    stage(view) {
      pending = copyView(view);
    },
    confirm() {
      if (!pending) return;
      remember(pending);
      pending = null;
    },
    drop() {
      pending = null;
    },
    invalidate(scope = {}) {
      if (pending && inScope(pending, scope)) pending = null;
      for (const [key, view] of confirmed) if (inScope(view, scope)) confirmed.delete(key);
    },
  };
}
