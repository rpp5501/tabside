import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Helper } from "../src/helper.js";
import type { HelperToPanel } from "../../shared/protocol.js";
import { allocateSourceBudget } from "../src/docs/source-budget.js";

test("allocateSourceBudget gives small entries their full need regardless of order", () => {
  const entries = [
    { id: "pdf", need: 500_000 },
    { id: "a", need: 1_500 },
    { id: "b", need: 2_000 },
  ];
  const fwd = allocateSourceBudget(entries, 100_000);
  const rev = allocateSourceBudget([...entries].reverse(), 100_000);
  for (const r of [fwd, rev]) {
    assert.equal(r.get("a"), 1_500);
    assert.equal(r.get("b"), 2_000);
    assert.equal(r.get("pdf"), 96_500);
  }
});

test("allocateSourceBudget splits remainder evenly with +1 to earliest open entries", () => {
  const r = allocateSourceBudget([{ id: "a", need: 10 }, { id: "b", need: 10 }, { id: "c", need: 10 }], 11);
  assert.deepEqual([r.get("a"), r.get("b"), r.get("c")], [4, 4, 3]);
});

test("allocateSourceBudget handles zero, negative, and empty inputs", () => {
  assert.equal(allocateSourceBudget([], 100).size, 0);
  assert.deepEqual([...allocateSourceBudget([{ id: "a", need: 5 }, { id: "b", need: 5 }], 0)], [["a", 0], ["b", 0]]);
  assert.deepEqual([...allocateSourceBudget([{ id: "a", need: 5 }], -10)], [["a", 0]]);
});

// End to end: a 100k budget, one huge PDF tab and two small HTML tabs reach the stub adapter's prompt.
async function promptFor(order: number[]) {
  const dir = await mkdtemp(join(tmpdir(), "aisp-source-budget-"));
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  await mkdir(join(dir, "ai-side-panel"), { recursive: true });
  await writeFile(join(dir, "ai-side-panel", "config.json"), JSON.stringify({ contextChars: { claude: 100_000 } }));
  const sent: HelperToPanel[] = [], prompts: { prompt: { type: string; text?: string }[] }[] = [];
  const helper = new Helper(m => sent.push(m));
  const abort = new AbortController();
  const adapter = {
    provider: "claude" as const, capabilities: { sessionCapabilities: {} }, promptCapabilities: { image: false, audio: false, embeddedContext: true },
    idleMs: 0, authenticating: false, stopped: Promise.resolve(), close: () => abort.abort(),
    connection: { signal: abort.signal, agent: { notify: async () => {}, request: async (method: string, params: any) => { if (method === "session/prompt") prompts.push(params); return { stopReason: "end_turn" }; } } },
  };
  const markdown = "<!-- p. 1 -->\n" + "pdf filler. ".repeat(40_000);
  const doc = { markdown, metadata: { docId: "big", title: "Big", pages: 1, pageOffsets: [0], outline: [] } };
  const pages: Record<number, { text: string; title: string; url: string }> = {
    2: { text: "Price is $10. ".repeat(200), title: "A", url: "https://a.invalid/" },
    3: { text: "Price is $20. ".repeat(200), title: "B", url: "https://b.invalid/" },
  };
  const bridge = {
    mode: "guide", attachTabs() {}, beginTurn() {}, cancelSession() {}, close: async () => {},
    pageText: async (_s: string, tab: number) => pages[tab],
    tabDocId: async (_s: string, tab: number) => { if (tab === 1) return "big"; throw new Error("This tab is not a PDF"); },
    getDocEngine: () => ({ get: async () => doc }),
  };
  const internal = helper as any;
  internal.bridge = bridge; internal.bridgeReady = Promise.resolve(bridge);
  internal.adapters.set("claude", Promise.resolve(adapter));
  internal.sessions.set("s", { adapter, remoteId: "r", cwd: dir, busy: false, cancelled: false, suspended: false, titles: new Map(), options: [], pcAccess: false, guide: "off" });
  try {
    await helper.handle({ type: "prompt", sessionId: "s", text: "Compare", contextTabIds: order });
    const text = prompts[0].prompt.map(b => b.type === "resource" ? (b as any).resource.text : b.text ?? "").join("\n");
    return { text, sent, size: text.length };
  } finally {
    await helper.close();
    if (previous === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

for (const order of [[1, 2, 3], [3, 2, 1]]) {
  test(`mixed PDF + two HTML tabs at 100k keep both exceptions (tab order ${order})`, async () => {
    const { text, sent } = await promptFor(order);
    assert.ok(text.includes("Price is $10. ".repeat(200)), "tab A whole");
    assert.ok(text.includes("Price is $20. ".repeat(200)), "tab B whole");
    assert.match(text, /pdf filler/);
    assert.match(text, /Excerpt limit.*doc_read/); // clipped PDF says so; it is not delivered whole
    assert.ok(text.length <= 100_000, `prompt ${text.length}`);
    const trimmed = sent.find(m => m.type === "context_trimmed") as { cut: string[]; omitted: string[] } | undefined;
    assert.deepEqual(trimmed?.cut, ["Big"]);
    assert.deepEqual(trimmed?.omitted, []);
  });
}

async function runBudgetScenario(
  budget: number,
  docs: Record<string, { markdown: string; metadata: { docId: string; title: string; pages: number; pageOffsets: number[]; outline: [] } }>,
  tabDocs: Record<number, string>,
  pages: Record<number, { text: string; title: string; url: string }>,
  turns: { text: string; contextTabIds: number[]; instructions?: string; stopReason?: string }[],
) {
  const dir = await mkdtemp(join(tmpdir(), "aisp-source-budget-"));
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = dir;
  await mkdir(join(dir, "ai-side-panel"), { recursive: true });
  await writeFile(join(dir, "ai-side-panel", "config.json"), JSON.stringify({ contextChars: { claude: budget } }));
  const sent: HelperToPanel[] = [], prompts: { prompt: { type: string; text?: string; resource?: { uri: string; text: string } }[] }[] = [];
  let stopReason = "end_turn";
  const helper = new Helper(m => sent.push(m));
  const abort = new AbortController();
  const adapter = {
    provider: "claude" as const, capabilities: { sessionCapabilities: {} }, promptCapabilities: { image: false, audio: false, embeddedContext: true },
    idleMs: 0, authenticating: false, stopped: Promise.resolve(), close: () => abort.abort(),
    connection: { signal: abort.signal, agent: { notify: async () => {}, request: async (method: string, params: any) => { if (method === "session/prompt") prompts.push(params); return { stopReason }; } } },
  };
  const bridge = {
    mode: "guide", attachTabs() {}, beginTurn() {}, cancelSession() {}, close: async () => {},
    pageText: async (_s: string, tab: number) => pages[tab],
    tabDocId: async (_s: string, tab: number) => { if (tab in tabDocs) return tabDocs[tab]; throw new Error("This tab is not a PDF"); },
    getDocEngine: () => ({ get: async (id: string) => docs[id] }),
  };
  const internal = helper as any;
  internal.bridge = bridge; internal.bridgeReady = Promise.resolve(bridge);
  internal.adapters.set("claude", Promise.resolve(adapter));
  internal.sessions.set("s", { adapter, remoteId: "r", cwd: dir, busy: false, cancelled: false, suspended: false, titles: new Map(), options: [], pcAccess: false, guide: "off" });
  try {
    for (const turn of turns) {
      stopReason = turn.stopReason ?? "end_turn";
      await helper.handle({ type: "prompt", sessionId: "s", text: turn.text, contextTabIds: turn.contextTabIds, ...(turn.instructions !== undefined ? { instructions: turn.instructions } : {}) });
    }
    return { prompts, sent };
  } finally {
    await helper.close();
    if (previous === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

test("tiny full PDFs under 500 chars are preserved whole and deduplicated by docId", async () => {
  const { prompts, sent } = await runBudgetScenario(
    10_000,
    {
      d1: { markdown: "<!-- p. 1 -->\nFirst tiny source.", metadata: { docId: "d1", title: "book.pdf", pages: 1, pageOffsets: [0], outline: [] } },
      d2: { markdown: "<!-- p. 1 -->\nDistinct tiny source.", metadata: { docId: "d2", title: "book.pdf", pages: 1, pageOffsets: [0], outline: [] } },
    },
    { 1: "d1", 2: "d2", 3: "d1" },
    {},
    [{ text: "Compare", contextTabIds: [1, 2, 3] }],
  );
  const resources = prompts[0].prompt.filter(b => b.type === "resource");
  assert.equal(resources.length, 2);
  assert.match(resources[0].resource!.text, /First tiny source\./);
  assert.match(resources[1].resource!.text, /Distinct tiny source\./);
  assert.notEqual(resources[0].resource!.uri, resources[1].resource!.uri);
  assert.equal(sent.find(m => m.type === "context_trimmed"), undefined);
});

test("cancelled turn resends tiny PDF and framed tab; confirmed turn follows up with one unchanged note block", async () => {
  const { prompts } = await runBudgetScenario(
    100_000,
    { d1: { markdown: "<!-- p. 1 -->\nTiny PDF.", metadata: { docId: "d1", title: "Tiny", pages: 1, pageOffsets: [0], outline: [] } } },
    { 1: "d1" },
    { 2: { text: "page body for retry " + "z".repeat(800), title: "Big page", url: "https://example.com/big" } },
    [
      { text: "First", contextTabIds: [1, 2], instructions: "Be terse.", stopReason: "cancelled" },
      { text: "Retry", contextTabIds: [1, 2], instructions: "Be terse.", stopReason: "end_turn" },
      { text: "Follow up", contextTabIds: [1, 2], instructions: "Be terse.", stopReason: "end_turn" },
    ],
  );
  for (const idx of [0, 1]) {
    assert.ok(prompts[idx].prompt.some(b => b.type === "resource"));
    assert.ok(prompts[idx].prompt.some(b => b.text?.startsWith('<page tabId="2"')));
    assert.match(prompts[idx].prompt[0].text ?? "", /Cite as \[p\. N\]/);
    assert.match(prompts[idx].prompt[0].text ?? "", /<answer-style>[\s\S]*Be terse\./);
  }
  assert.equal(prompts[2].prompt.length, 1);
  assert.match(prompts[2].prompt[0].text ?? "", /was sent earlier in this chat and has not changed/);
  assert.doesNotMatch(prompts[2].prompt[0].text ?? "", /Cite as \[p\. N\]|<answer-style>|<page tabId=/);
});

test("small useful partial PDF and tab excerpts under 500-char shares are retained within budget", async () => {
  const { prompts, sent } = await runBudgetScenario(
    1_000,
    { big: { markdown: "<!-- p. 1 -->\n" + "pdf filler. ".repeat(500), metadata: { docId: "big", title: "Big", pages: 1, pageOffsets: [0], outline: [] } } },
    { 1: "big" },
    { 2: { text: "tab filler. ".repeat(100), title: "A", url: "https://a.invalid/" } },
    [{ text: "Compare", contextTabIds: [1, 2] }],
  );
  const text = prompts[0].prompt.map(b => b.type === "resource" ? b.resource!.text : b.text ?? "").join("\n");
  assert.match(text, /pdf filler/);
  assert.match(text, /Excerpt limit.*doc_read/);
  assert.match(text, /tab filler/);
  assert.match(text, /get_page_text has the rest/);
  assert.ok(text.length <= 1_000, `prompt ${text.length}`);
  const trimmed = sent.find(m => m.type === "context_trimmed") as { cut: string[]; omitted: string[] } | undefined;
  assert.deepEqual(trimmed?.cut, ["Big", "A"]);
  assert.deepEqual(trimmed?.omitted, []);
});
