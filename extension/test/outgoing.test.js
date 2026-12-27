import { test } from "node:test";
import assert from "node:assert/strict";
import { describeOutgoing, fileKinds, readingLabel, tabTexts } from "../outgoing.js";

test("describeOutgoing names each provider in plain words", () => {
  assert.equal(describeOutgoing({ provider: "claude", parts: ["your message"] }), "Sending to Anthropic (Claude): your message");
  assert.equal(describeOutgoing({ provider: "codex", parts: ["your message"] }), "Sending to OpenAI (ChatGPT): your message");
  assert.equal(describeOutgoing({ provider: "gemini", parts: ["your message"] }), "Sending to Google (Gemini): your message");
  assert.equal(describeOutgoing({ provider: "nvidia", parts: ["your message"] }), "Sending to NVIDIA (Step 5): your message");
  assert.equal(describeOutgoing({ provider: "openrouter", parts: ["your message"] }), "Sending to OpenRouter (DeepSeek): your message");
});

test("describeOutgoing lists what the message carries", () => {
  assert.equal(
    describeOutgoing({ provider: "claude", parts: ["your message", 'page text of "Example Domain"', "1 screen image"] }),
    'Sending to Anthropic (Claude): your message, page text of "Example Domain", 1 screen image',
  );
  assert.equal(
    describeOutgoing({ provider: "gemini", parts: ['page text of "Alpha Page"', "screen unchanged"] }),
    'Sending to Google (Gemini): page text of "Alpha Page", screen unchanged',
  );
});

test("describeOutgoing appends what the agent read while the turn ran", () => {
  assert.equal(
    describeOutgoing({ provider: "codex", parts: ["your message", 'page text of "Example Domain"'], extra: ["page text", "a screenshot"] }),
    'Sending to OpenAI (ChatGPT): your message, page text of "Example Domain" + page text + a screenshot',
  );
});

test("describeOutgoing never leaves the list empty", () => {
  assert.equal(describeOutgoing({ provider: "claude", parts: [] }), "Sending to Anthropic (Claude): your message");
  assert.equal(describeOutgoing({ provider: "claude", parts: [], extra: ["page text"] }), "Sending to Anthropic (Claude): your message + page text");
  assert.equal(describeOutgoing({ provider: "something-else", parts: ["your message"] }), "Sending to something-else: your message");
});

test("fileKinds counts attachments by kind", () => {
  assert.equal(fileKinds([]), "");
  assert.equal(fileKinds([{ kind: "image", mimeType: "image/png" }]), "1 image");
  assert.equal(fileKinds([{ kind: "file", mimeType: "application/pdf" }]), "1 PDF");
  assert.equal(fileKinds([{ kind: "file", mimeType: "text/plain" }]), "1 text file");
  assert.equal(fileKinds([{ kind: "file", mimeType: "application/octet-stream" }]), "1 file");
  assert.equal(fileKinds([{ kind: "file", mimeType: "application/pdf", uploadId: "u1" }]), "1 PDF");
  assert.equal(
    fileKinds([
      { kind: "image", mimeType: "image/png" },
      { kind: "file", mimeType: "application/pdf" },
      { kind: "file", mimeType: "application/pdf" },
    ]),
    "3 files (1 image, 2 PDFs)",
  );
  assert.equal(
    fileKinds([
      { kind: "image", mimeType: "image/png" },
      { kind: "image", mimeType: "image/jpeg" },
    ]),
    "2 files (2 images)",
  );
});

test("readingLabel says what a browser tool read, and ignores the rest", () => {
  assert.equal(readingLabel("aisp_browser: get_page_text"), "page text");
  assert.equal(readingLabel("mcp__aisp_browser__screenshot"), "a screenshot");
  assert.equal(readingLabel("aisp_browser: get_accessibility_tree"), "the page structure");
  assert.equal(readingLabel("aisp_browser: get_selection"), "the selection");
  assert.equal(readingLabel("aisp_browser: get_page_images"), "pictures on the page");
  assert.equal(readingLabel("aisp_browser: get_page_html"), "the page's HTML");
  assert.equal(readingLabel("aisp_browser: inspect_page"), "the page's scripts and requests");
  assert.equal(readingLabel("aisp_browser: fetch_document"), "a document");
  assert.equal(readingLabel("Read page"), null);
  assert.equal(readingLabel("aisp_browser: scroll"), null);
  assert.equal(readingLabel(undefined), null);
});

test("tabTexts counts every tab, names at most two and shortens long titles", () => {
  const tabs = (...titles) => titles.map(title => ({ title }));
  assert.equal(tabTexts([]), "");
  assert.equal(tabTexts(tabs("Alpha")), 'page text of "Alpha"');
  assert.equal(tabTexts(tabs("Alpha", "Beta")), 'page text of 2 tabs ("Alpha", "Beta")');
  assert.equal(tabTexts(tabs("Alpha", "Beta", "Gamma")), 'page text of 3 tabs ("Alpha", "Beta" and 1 more)');
  assert.equal(tabTexts(tabs("x".repeat(60))), `page text of "${"x".repeat(39)}…"`);
  assert.equal(tabTexts([{ title: "", url: "https://a.test/" }]), 'page text of "https://a.test/"');
});
