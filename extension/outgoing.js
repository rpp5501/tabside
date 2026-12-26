// The line above the composer while a turn runs: in plain words, what this message sends and to whom.
const PROVIDER_NAMES = {
  claude: "Anthropic (Claude)",
  codex: "OpenAI (ChatGPT)",
  gemini: "Google (Gemini)",
  nvidia: "NVIDIA (Step 5)",
  openrouter: "OpenRouter (DeepSeek)",
};

/**
 * "Sending to Anthropic (Claude): your message, page text of \"Example Domain\", 1 screen image"
 * parts: what the user sent. extra: what the agent read from browser tools while the turn ran.
 */
export function describeOutgoing({ provider, parts = [], extra = [] }) {
  const to = PROVIDER_NAMES[provider] ?? provider ?? "the provider";
  const body = parts.length ? parts.join(", ") : "your message";
  const read = extra.length ? ` + ${extra.join(" + ")}` : "";
  return `Sending to ${to}: ${body}${read}`;
}

const clip = (s) => (s.length > 40 ? `${s.slice(0, 39)}…` : s);

/** The tabs whose text goes along, all counted but at most two named: 'page text of 5 tabs ("A", "B" and 3 more)'. */
export function tabTexts(tabs = []) {
  const names = tabs.slice(0, 2).map((t) => JSON.stringify(clip(t.title || t.url || ""))).join(", ");
  if (tabs.length < 2) return names && `page text of ${names}`;
  return `page text of ${tabs.length} tabs (${names}${tabs.length > 2 ? ` and ${tabs.length - 2} more` : ""})`;
}

/** File attachments by kind: "1 image", "1 PDF", "3 files (1 image, 2 PDFs)", or "" when there are none. */
export function fileKinds(attachments = []) {
  if (!attachments.length) return "";
  if (attachments.length === 1) return `1 ${fileKind(attachments[0])}`;
  const counts = new Map();
  for (const a of attachments) {
    const kind = fileKind(a);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  const list = [...counts].map(([kind, n]) => `${n} ${kind}${n > 1 ? "s" : ""}`).join(", ");
  return `${attachments.length} files (${list})`;
}

function fileKind(a) {
  if (a?.kind === "image" || /^image\//.test(a?.mimeType ?? "")) return "image";
  if (a?.mimeType === "application/pdf") return "PDF";
  if (/^text\//.test(a?.mimeType ?? "") || a?.text !== undefined) return "text file";
  return "file";
}

// Browser tools that read something, and the short phrase the outgoing line adds for them.
const READS = [
  ["get_page_text", "page text"],
  ["get_accessibility_tree", "the page structure"],
  ["get_selection", "the selection"],
  ["screenshot", "a screenshot"],
  ["get_page_images", "pictures on the page"],
  ["get_page_html", "the page's HTML"],
  ["inspect_page", "the page's scripts and requests"],
  ["fetch_document", "a document"],
  ["list_tabs", "the tab list"],
  ["search_history", "history results"],
  ["find_in_page", "a page search"],
];

/** What a browser tool read, from its tool-call title ("aisp_browser: get_page_text"); null for the rest. */
export function readingLabel(title) {
  const name = String(title ?? "").toLowerCase();
  for (const [tool, label] of READS) if (name.includes(tool)) return label;
  return null;
}
