import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Helper, isComparisonPrompt, trustedComparisonUrl } from "../src/helper.js";
import type { HelperToPanel } from "../../shared/protocol.js";

type TestDoc = { markdown: string; metadata: { docId: string; title: string; pages: number; pageOffsets: number[]; outline: [] } };
type TestPage = { text: string; title?: string; url?: string; truncated?: boolean; totalChars?: number };

async function runScenario(opts: {
  provider?: "claude" | "gemini";
  budget?: number;
  docs?: Record<string, TestDoc>;
  tabDocs?: Record<number, string>;
  pages?: Record<number, TestPage | Error>;
  turns: {
    text: string;
    contextTabIds: number[];
    tabs?: { id?: number; title?: string; url?: string }[];
    cancelDuringRead?: boolean;
    replyText?: string;
  }[];
}) {
  const provider = opts.provider ?? "claude";
  const dir = await mkdtemp(join(tmpdir(), "aisp-compare-"));
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  await mkdir(join(dir, "ai-side-panel"), { recursive: true });
  await writeFile(join(dir, "ai-side-panel", "config.json"), JSON.stringify({ contextChars: { [provider]: opts.budget ?? 100_000 } }));
  const events: ({ kind: "send"; msg: HelperToPanel } | { kind: "prompt"; text: string })[] = [];
  const helper = new Helper(msg => events.push({ kind: "send", msg }));
  const internal = helper as any;
  let currentReplyText: string | undefined;
  let cancelOnNextRead = false;
  const abort = new AbortController();
  const adapter = {
    provider,
    capabilities: { sessionCapabilities: {} },
    promptCapabilities: { image: false, audio: false, embeddedContext: true },
    idleMs: 0,
    authenticating: false,
    stopped: Promise.resolve(),
    close: () => abort.abort(),
    connection: {
      signal: abort.signal,
      agent: {
        notify: async () => {},
        request: async (method: string, params: any) => {
          if (method === "session/prompt") {
            const text = params.prompt.map((b: any) => b.type === "resource" ? b.resource.text : b.text ?? "").join("\n");
            events.push({ kind: "prompt", text });
            if (currentReplyText) {
              internal.update(provider, {
                sessionId: "r",
                update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: currentReplyText } },
              });
            }
          }
          return { stopReason: "end_turn" };
        },
      },
    },
  };
  const bridge = {
    mode: "guide",
    attachTabs() {}, beginTurn() {},
    cancelSession() {},
    close: async () => {},
    pageText: async (_s: string, tab: number) => {
      if (cancelOnNextRead) {
        cancelOnNextRead = false;
        await helper.handle({ type: "cancel", sessionId: "s" });
      }
      const page = opts.pages?.[tab];
      if (page instanceof Error) throw page;
      return page;
    },
    tabDocId: async (_s: string, tab: number) => {
      if (opts.tabDocs && tab in opts.tabDocs) return opts.tabDocs[tab];
      throw new Error("This tab is not a PDF");
    },
    getDocEngine: () => ({ get: async (id: string) => opts.docs?.[id] }),
  };
  internal.bridge = bridge;
  internal.bridgeReady = Promise.resolve(bridge);
  internal.adapters.set(provider, Promise.resolve(adapter));
  internal.sessions.set("s", { adapter, remoteId: "r", cwd: dir, busy: false, cancelled: false, suspended: false, titles: new Map(), options: [], pcAccess: false, guide: "off" });
  try {
    const perTurn: typeof events[] = [];
    for (const turn of opts.turns) {
      const start = events.length;
      currentReplyText = turn.replyText;
      cancelOnNextRead = Boolean(turn.cancelDuringRead);
      await helper.handle({
        type: "prompt",
        sessionId: "s",
        text: turn.text,
        contextTabIds: turn.contextTabIds,
        ...(turn.tabs ? { tabs: turn.tabs } : {}),
      });
      perTurn.push(events.slice(start));
    }
    return perTurn;
  } finally {
    await helper.close();
    if (previous === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

test("trustedComparisonUrl accepts credential-free http(s) URLs and rejects unsafe or credentialed URLs", () => {
  assert.equal(trustedComparisonUrl("https://example.com/pricing?tier=pro#cancel"), "https://example.com/pricing?tier=pro#cancel");
  assert.equal(trustedComparisonUrl("http://example.com:8080/@user/docs"), "http://example.com:8080/@user/docs");
  assert.equal(trustedComparisonUrl("https://example.com/contact?email=a@b.com"), "https://example.com/contact?email=a@b.com");
  assert.equal(trustedComparisonUrl("HTTP://EXAMPLE.COM/terms"), "http://example.com/terms");

  for (const bad of [
    "https://user:pass@example.com/",
    "https://user@example.com/",
    "https://:pass@example.com/",
    "https://:@example.com/",
    "file:///C:/secret.html",
    "chrome://settings",
    "chrome-extension://abc/p.html",
    "javascript:alert(1)",
    "data:text/html,hi",
    "ftp://example.com/file",
    "https://example.com/\nfoo",
    "",
    "not a url",
    undefined,
    null,
  ]) {
    assert.equal(trustedComparisonUrl(bad), undefined, `expected reject for ${String(bad)}`);
  }
});

test("Gemini is asked for a table but not for quotes, which make it think for seconds longer", async () => {
  const [turn] = await runScenario({
    provider: "gemini",
    pages: { 2: { text: "Plan A costs 5." }, 3: { text: "Plan B costs 6." } },
    turns: [{ text: "Compare the prices", contextTabIds: [2, 3], tabs: [{ id: 2, title: "A", url: "https://a.example/" }, { id: 3, title: "B", url: "https://b.example/" }] }],
  });
  const text = turn.find(e => e.kind === "prompt")!.text;
  assert.match(text, /Compare in a table\. Name tabs by title/);
  assert.match(text, /do not guess\./);
  assert.doesNotMatch(text, /[Cc]ite/);
  assert.doesNotMatch(text, /give just those, briefly/, "no note when the guide is off"); // this harness has it off
  assert.ok(turn.some(e => e.kind === "send" && e.msg.type === "comparison_sources"), "a quote it gives anyway still becomes a link");
});

test("isComparisonPrompt detects comparison requests and skips non-comparisons", () => {
  for (const yes of [
    "Compare",
    "Compare cancellation terms",
    "Please compare the pricing",
    "Compare the open tabs I have included: how are they similar, how do they differ, and which is most useful?",
    "What are the differences between these plans?",
    "Show a side-by-side table",
    "Plan A vs. Plan B",
    "Plan A versus Plan B",
    "How do these policies differ?",
    "Which option is cheaper?",
  ]) {
    assert.equal(isComparisonPrompt(yes), true, `expected comparison for ${yes}`);
  }
  for (const no of [
    "Summarize these pages",
    "First",
    "Retry",
    "Follow up",
    "Don't compare them, just summarize",
    "Explain comparison sort",
    "Check high contrast settings",
    "Find every date and deadline",
  ]) {
    assert.equal(isComparisonPrompt(no), false, `expected non-comparison for ${no}`);
  }
});

test("multi-source comparison sends comparison_sources once ahead of reply with trusted metadata only", async () => {
  const [turn] = await runScenario({
    docs: {
      d1: { markdown: "<!-- p. 1 -->\nCancel 7 days prior.", metadata: { docId: "d1", title: "Policy PDF", pages: 1, pageOffsets: [0], outline: [] } },
    },
    tabDocs: { 1: "d1" },
    pages: {
      2: { text: "Free cancellation up to 48 hours before arrival.", title: "Vendor A", url: "https://vendor-a.example/terms" },
      3: { text: "Partial cancellation excerpt.", title: "Vendor B", url: "https://vendor-b.example/terms", truncated: true, totalChars: 5000 },
      4: new Error("tab crashed"),
      5: { text: "Private body text.", title: "Private", url: "https://alice:secret@private.example/terms" },
      6: { text: "Local file body text.", title: "Local Notes", url: "file:///C:/notes.html" },
      [-7]: { text: "Negative id body text.", title: "Neg", url: "https://neg.example/" },
    },
    turns: [{
      text: "Compare cancellation terms",
      contextTabIds: [1, 2, 3, 4, 5, 6, -7],
      tabs: [{ id: 4, title: "Down Site", url: "https://down.example/terms" }],
      replyText: "| Term | Vendor A |",
    }],
  });

  const csIdx = turn.findIndex(e => e.kind === "send" && e.msg.type === "comparison_sources");
  const promptIdx = turn.findIndex(e => e.kind === "prompt");
  const deltaIdx = turn.findIndex(e => e.kind === "send" && e.msg.type === "text_delta");
  const doneIdx = turn.findIndex(e => e.kind === "send" && e.msg.type === "turn_done");
  assert.equal(turn.filter(e => e.kind === "send" && e.msg.type === "comparison_sources").length, 1);
  assert.ok(csIdx >= 0 && csIdx < promptIdx && promptIdx < deltaIdx && deltaIdx < doneIdx);

  const cs = (turn[csIdx] as { kind: "send"; msg: Extract<HelperToPanel, { type: "comparison_sources" }> }).msg;
  assert.equal(cs.sessionId, "s");
  assert.deepEqual(Object.keys(cs.sources), ["w-2", "w-3", "w-4"]);
  assert.deepEqual(cs.sources["w-2"], { title: "Vendor A", url: "https://vendor-a.example/terms", status: "included" });
  assert.deepEqual(cs.sources["w-3"], { title: "Vendor B", url: "https://vendor-b.example/terms", status: "partial" });
  assert.deepEqual(cs.sources["w-4"], { title: "Down Site", url: "https://down.example/terms", status: "unavailable" });
  const serialized = JSON.stringify(cs.sources);
  for (const forbidden of ["Free cancellation", "Partial cancellation", "Private body", "secret", "alice", "file:///"]) {
    assert.ok(!serialized.includes(forbidden), `unexpected value in sources: ${forbidden}`);
  }

  const promptText = (turn[promptIdx] as { kind: "prompt"; text: string }).text;
  assert.match(promptText, /Compare in a table\./);
  assert.match(promptText, /\[w-<tabId>: short verbatim phrase\] \(exact substring, no ellipsis\/paraphrase\) for w-2, w-3\./);
  assert.match(promptText, /Keep PDF citations \(\[p\. N\]\)\./);
  assert.match(promptText, /Mark unreadable\/omitted sources unavailable, missing facts unstated; do not guess\./);
  assert.match(promptText, /For partial\/unchanged tabs, cite only text already shown\./);
  assert.match(promptText, /Unavailable \(could not read; do not cite or guess\): w-4 \("Down Site"\)/);
  assert.doesNotMatch(promptText, /get_page_text tool/);
});

test("omitted tab is marked unavailable and excluded from citable keys and get_page_text hint", async () => {
  const longTitle = "L".repeat(260);
  const [turn] = await runScenario({
    budget: 600,
    pages: {
      2: { text: "Cancel free within 14 days.", title: "Small", url: "https://s.example/" },
      3: { text: "Cancel fee $50.", title: longTitle, url: "https://long.example/" },
    },
    turns: [{ text: "Compare cancellation terms", contextTabIds: [2, 3] }],
  });

  const cs = turn.find(e => e.kind === "send" && e.msg.type === "comparison_sources") as { kind: "send"; msg: Extract<HelperToPanel, { type: "comparison_sources" }> } | undefined;
  assert.ok(cs);
  assert.deepEqual(cs.msg.sources["w-2"], { title: "Small", url: "https://s.example/", status: "included" });
  assert.deepEqual(cs.msg.sources["w-3"], { title: longTitle, url: "https://long.example/", status: "unavailable" });

  const trimmed = turn.find(e => e.kind === "send" && e.msg.type === "context_trimmed") as { kind: "send"; msg: Extract<HelperToPanel, { type: "context_trimmed" }> } | undefined;
  assert.deepEqual(trimmed?.msg.omitted, [longTitle]);

  const promptText = (turn.find(e => e.kind === "prompt") as { kind: "prompt"; text: string }).text;
  assert.match(promptText, /for w-2\./);
  assert.doesNotMatch(promptText, /for w-2, w-3\./);
  assert.match(promptText, /Omitted by budget \(unavailable; do not cite or guess\): w-3 \(/);
  assert.doesNotMatch(promptText, /get_page_text tool/);
});

test("unchanged follow-up comparison reports full vs partial status and preserves multi-PDF alias citations", async () => {
  const docId1 = "a".repeat(64);
  const docId2 = "b".repeat(64);
  const [turn1, turn2, turn3] = await runScenario({
    docs: {
      [docId1]: { markdown: "<!-- p. 1 -->\nContract A.", metadata: { docId: docId1, title: "A.pdf", pages: 1, pageOffsets: [0], outline: [] } },
      [docId2]: { markdown: "<!-- p. 1 -->\nContract B.", metadata: { docId: docId2, title: "B.pdf", pages: 1, pageOffsets: [0], outline: [] } },
    },
    tabDocs: { 1: docId1, 2: docId2 },
    pages: {
      3: { text: "Full terms body.", title: "Full", url: "https://full.example/" },
      4: { text: "Beginning only.", title: "Part", url: "https://part.example/", truncated: true, totalChars: 2000 },
    },
    turns: [
      { text: "First", contextTabIds: [1, 2, 3, 4] },
      { text: "Compare cancellation terms", contextTabIds: [1, 2, 3, 4] },
      { text: "Compare fees again", contextTabIds: [1, 2, 3, 4] },
    ],
  });

  assert.equal(turn1.find(e => e.kind === "send" && e.msg.type === "comparison_sources"), undefined);

  const cs2 = turn2.find(e => e.kind === "send" && e.msg.type === "comparison_sources") as { kind: "send"; msg: Extract<HelperToPanel, { type: "comparison_sources" }> } | undefined;
  assert.ok(cs2);
  assert.deepEqual(cs2.msg.sources, {
    "w-3": { title: "Full", url: "https://full.example/", status: "included" },
    "w-4": { title: "Part", url: "https://part.example/", status: "partial" },
  });
  const prompt2 = (turn2.find(e => e.kind === "prompt") as { kind: "prompt"; text: string }).text;
  assert.match(prompt2, /Keep PDF citations \(the earlier multi-PDF alias rules\)\./);
  assert.match(prompt2, /was sent earlier in this chat and has not changed/);
  assert.match(prompt2, /Only the beginning of tab 4 .* has not changed/);

  assert.ok(turn3.find(e => e.kind === "send" && e.msg.type === "comparison_sources"));
});

test("multi-PDF comparison on first turn keeps multi-PDF rules above", async () => {
  const docId1 = "1".repeat(64);
  const docId2 = "2".repeat(64);
  const [turn] = await runScenario({
    docs: {
      [docId1]: { markdown: "<!-- p. 1 -->\nContract 1.", metadata: { docId: docId1, title: "One.pdf", pages: 1, pageOffsets: [0], outline: [] } },
      [docId2]: { markdown: "<!-- p. 1 -->\nContract 2.", metadata: { docId: docId2, title: "Two.pdf", pages: 1, pageOffsets: [0], outline: [] } },
    },
    tabDocs: { 1: docId1, 2: docId2 },
    pages: {
      3: { text: "Web policy terms.", title: "Web", url: "https://web.example/" },
    },
    turns: [{ text: "Compare cancellation terms", contextTabIds: [1, 2, 3] }],
  });

  const promptText = (turn.find(e => e.kind === "prompt") as { kind: "prompt"; text: string }).text;
  assert.match(promptText, /Multiple PDFs are active in this chat\./);
  assert.match(promptText, /Keep PDF citations \(the multi-PDF rules above\)\./);
});

test("non-comparison multi-source, single-source compare, duplicate PDF, and cancelled compare emit no comparison_sources", async () => {
  const [nonCompare, singleWeb, dupPdf, cancelled] = await runScenario({
    docs: {
      d1: { markdown: "<!-- p. 1 -->\nOne doc.", metadata: { docId: "d1", title: "One.pdf", pages: 1, pageOffsets: [0], outline: [] } },
    },
    tabDocs: { 1: "d1", 2: "d1" },
    pages: {
      3: { text: "Alpha text.", title: "Alpha", url: "https://alpha.example/" },
      4: { text: "Beta text.", title: "Beta", url: "https://beta.example/" },
    },
    turns: [
      { text: "Summarize these tabs", contextTabIds: [3, 4] },
      { text: "Compare cancellation terms", contextTabIds: [3] },
      { text: "Compare cancellation terms", contextTabIds: [1, 2] },
      { text: "Compare cancellation terms", contextTabIds: [3, 4], cancelDuringRead: true },
    ],
  });

  for (const [label, turn] of [
    ["nonCompare", nonCompare],
    ["singleWeb", singleWeb],
    ["dupPdf", dupPdf],
    ["cancelled", cancelled],
  ] as const) {
    assert.equal(turn.find(e => e.kind === "send" && e.msg.type === "comparison_sources"), undefined, label);
    const prompt = turn.find(e => e.kind === "prompt") as { kind: "prompt"; text: string } | undefined;
    if (prompt) assert.doesNotMatch(prompt.text, /\[w-<tabId>:/, label);
  }
  const done = cancelled.find(e => e.kind === "send" && e.msg.type === "turn_done") as { kind: "send"; msg: Extract<HelperToPanel, { type: "turn_done" }> } | undefined;
  assert.equal(done?.msg.stopReason, "cancelled");
});
