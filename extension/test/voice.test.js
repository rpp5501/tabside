import { test } from "node:test";
import assert from "node:assert/strict";
import { createDocument } from "./dom-harness.js";
import {
  markdownToSpeakableText,
  chunkSpeechText,
  sortVoices,
  formatVoiceLabel,
  pickPreferredVoice,
  detectRecognitionMode,
  resolveRecognitionStart,
  createVoiceController,
} from "../voice.js";

test("markdownToSpeakableText drops code blocks once, reads links by text, drops math, and expands citations", () => {
  const md = [
    "# Heading One",
    "",
    "Some **bold**, *italic*, ~~struck~~, and `inlineCode` text.",
    "",
    "See [documentation](https://example.com/docs(v2)) and [p. 3] or [pp. 12–15].",
    "",
    "```js",
    "const x = 1;",
    "console.log(x);",
    "```",
    "",
    "Inline math $a^2 + b^2 = c^2$ stays out, and display math too:",
    "",
    "$$\\int_0^1 x\\,dx = \\tfrac{1}{2}$$",
    "",
    "Second block:",
    "",
    "~~~py",
    "print('hi')",
    "~~~",
    "",
    "Prices like $5-$10 and \\$700 stay.",
  ].join("\n");

  const out = markdownToSpeakableText(md);
  assert.ok(!out.includes("const x = 1"));
  assert.ok(!out.includes("print('hi')"));
  assert.equal(out.match(/code block omitted/gi)?.length, 1);
  assert.ok(out.includes("See documentation and page 3 or pages 12 to 15."));
  assert.ok(!out.includes("https://example.com"));
  assert.ok(!out.includes("a^2"));
  assert.ok(!out.includes("\\int"));
  assert.ok(out.includes("inlineCode"));
  assert.ok(out.includes("Prices like $5-$10 and $700 stay."));
});

test("markdownToSpeakableText reads a citation of one of several PDFs or tabs without its id, also in a table", () => {
  assert.equal(markdownToSpeakableText("See [p. 2 | d-0123456789ab] and [w-12: quick brown fox]."), "See page 2 and quick brown fox.");
  assert.equal(markdownToSpeakableText("| A | [p. 2 \\| d-0123456789ab] |"), "A, page 2");
});

test("markdownToSpeakableText handles \\[...\\] and \\(...\\) math, images, lists, and tables", () => {
  const md = [
    "- First item with \\(x + y\\) and ![alt diagram](https://example.com/a.png)",
    "- Second item \\[E = mc^2\\]",
    "",
    "| Col A | Col B |",
    "| --- | --- |",
    "| one | two |",
  ].join("\n");
  const out = markdownToSpeakableText(md);
  assert.ok(!out.includes("x + y"));
  assert.ok(!out.includes("mc^2"));
  assert.ok(out.includes("First item with and alt diagram"));
  assert.ok(out.includes("Col A, Col B"));
  assert.ok(out.includes("one, two"));
});

test("chunkSpeechText splits replies into sentence-sized chunks under maxLen", () => {
  const text = [
    "First sentence here. Second sentence follows! Is this third one clear?",
    "A very long run-on sentence without terminal punctuation, with several clauses, that needs to be split cleanly at clause or word boundaries before Chrome cuts it off mid-utterance.",
  ].join("\n");
  const chunks = chunkSpeechText(text, 80);
  assert.ok(chunks.length >= 5);
  assert.equal(chunks[0], "First sentence here.");
  assert.equal(chunks[1], "Second sentence follows!");
  assert.equal(chunks[2], "Is this third one clear?");
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 80, `chunk too long (${chunk.length}): ${chunk}`);
  }
});

test("sortVoices and pickPreferredVoice prefer localService voices and mark them", () => {
  const voices = [
    { name: "Google US English", voiceURI: "g-en", lang: "en-US", localService: false, default: true },
    { name: "Local French", voiceURI: "l-fr", lang: "fr-FR", localService: true, default: false },
    { name: "Local English", voiceURI: "l-en", lang: "en-US", localService: true, default: false },
  ];
  const sorted = sortVoices(voices, "en-US");
  assert.deepEqual(sorted.map((v) => v.voiceURI), ["l-en", "l-fr", "g-en"]);
  assert.match(formatVoiceLabel(sorted[0]), /local$/);
  assert.doesNotMatch(formatVoiceLabel(sorted[2]), /local$/);
  assert.equal(pickPreferredVoice(voices, "", "en-US")?.voiceURI, "l-en");
  assert.equal(pickPreferredVoice(voices, "g-en", "en-US")?.voiceURI, "g-en");
});

test("detectRecognitionMode and resolveRecognitionStart handle local, installable, cloud consent, and none", async () => {
  // 1. Unavailable
  const none = await detectRecognitionMode({});
  assert.equal(none.mode, "none");
  assert.deepEqual(await resolveRecognitionStart(none), { status: "unavailable" });

  // 2. Local available (no consent needed)
  class LocalSR {
    static async available({ processLocally }) {
      return processLocally ? "available" : "available";
    }
  }
  const local = await detectRecognitionMode({ SpeechRecognition: LocalSR }, "en-US");
  assert.equal(local.mode, "local");
  const localStart = await resolveRecognitionStart(local, { consent: false });
  assert.equal(localStart.status, "ready");
  assert.equal(localStart.processLocally, true);

  // 3. Installable local -> installs and uses processLocally: true
  let installedLangs = null;
  class InstallableSR {
    static async available({ processLocally }) {
      return processLocally ? "downloadable" : "available";
    }
    static async install({ langs }) {
      installedLangs = langs;
      return true;
    }
  }
  const inst = await detectRecognitionMode({ SpeechRecognition: InstallableSR }, "en-US");
  assert.equal(inst.mode, "local-installable");
  const instStart = await resolveRecognitionStart(inst, { consent: false });
  assert.deepEqual(installedLangs, ["en-US"]);
  assert.equal(instStart.status, "ready");
  assert.equal(instStart.processLocally, true);

  // 4. Install fails -> falls back to cloud and requires consent
  class FallbackSR {
    static async available({ processLocally }) {
      return processLocally ? "downloadable" : "available";
    }
    static async install() {
      return false;
    }
  }
  const fb = await detectRecognitionMode({ SpeechRecognition: FallbackSR }, "en-US");
  assert.equal((await resolveRecognitionStart(fb, { consent: false })).status, "needs-consent");
  const fbConsented = await resolveRecognitionStart(fb, { consent: true });
  assert.equal(fbConsented.status, "ready");
  assert.equal(fbConsented.processLocally, false);
  assert.equal(fbConsented.mode, "cloud");

  // 5. Legacy webkitSpeechRecognition without .available -> cloud with consent
  class LegacySR {}
  const cloud = await detectRecognitionMode({ webkitSpeechRecognition: LegacySR }, "en-US");
  assert.equal(cloud.mode, "cloud");
  assert.equal((await resolveRecognitionStart(cloud, { consent: false })).status, "needs-consent");
  assert.equal((await resolveRecognitionStart(cloud, { consent: true })).status, "ready");

  // 6. Both local and cloud unavailable -> none
  class UnavailableSR {
    static async available() {
      return "unavailable";
    }
  }
  const unavail = await detectRecognitionMode({ SpeechRecognition: UnavailableSR }, "en-US");
  assert.equal(unavail.mode, "none");
});

test("createVoiceController handles read aloud, Esc stop, and push-to-talk consent & transcript", async () => {
  const doc = createDocument();
  const winListeners = new Map();
  const win = {
    navigator: { language: "en-US", permissions: { query: async () => ({ state: "granted" }) } },
    addEventListener: (t, fn) => {
      if (!winListeners.has(t)) winListeners.set(t, []);
      winListeners.get(t).push(fn);
    },
    removeEventListener: () => {},
  };
  const emitWin = (t, e) => (winListeners.get(t) || []).forEach((fn) => fn(e));

  const spoken = [];
  let cancelled = 0;
  let activeUtterance = null;
  const synth = {
    speaking: false,
    getVoices: () => [{ name: "Local", voiceURI: "v1", lang: "en-US", localService: true }],
    speak: (u) => {
      spoken.push(u.text);
      synth.speaking = true;
      activeUtterance = u;
    },
    cancel: () => {
      cancelled++;
      synth.speaking = false;
      activeUtterance = null;
    },
  };
  class FakeUtterance {
    constructor(t) { this.text = t; }
  }

  let lastRec = null;
  class FakeSR {
    static async available({ processLocally }) {
      return processLocally ? "unavailable" : "available";
    }
    start() {
      lastRec = this;
    }
    stop() {
      this.onend?.();
    }
    abort() {}
  }
  win.SpeechRecognition = FakeSR;

  const syncData = { readAloud: false, sendAfterSpeaking: false, cloudSpeechConsent: false };
  const chromeApi = {
    storage: {
      sync: {
        get: async (d) => ({ ...d, ...syncData }),
        set: async (v) => Object.assign(syncData, v),
      },
    },
  };

  const input = doc.createElement("textarea");
  const micBtn = doc.createElement("button");
  const statusEl = doc.createElement("div");
  const interimEl = doc.createElement("span");
  const announceEl = doc.createElement("span");
  const consentBar = doc.createElement("div");
  consentBar.hidden = true;
  const consentAllowBtn = doc.createElement("button");
  const consentCancelBtn = doc.createElement("button");
  let submitted = 0;

  const ctrl = createVoiceController({
    input, micBtn, statusEl, interimEl, announceEl,
    consentBar, consentAllowBtn, consentCancelBtn,
    onSubmit: () => { submitted++; },
    win, doc, chromeApi,
    getSpeechSynthesis: () => synth,
    getUtteranceCtor: () => FakeUtterance,
  });
  await ctrl._ready;
  assert.equal(micBtn.hidden, false);

  // Read aloud button speaks chunks and Esc cancels
  const bubble = doc.createElement("div");
  const readBtn = ctrl.addReadAloud(bubble, "Sentence one. Sentence two.");
  assert.equal(readBtn.textContent, "Read aloud");
  readBtn.onclick();
  assert.equal(readBtn.textContent, "Stop reading");
  assert.deepEqual(spoken, ["Sentence one."]);
  activeUtterance.onend();
  assert.deepEqual(spoken, ["Sentence one.", "Sentence two."]);
  const cancelsBeforeEsc = cancelled; // speaking also cancels once first, to clear the queue
  emitWin("keydown", { key: "Escape", preventDefault() {} });
  assert.equal(cancelled, cancelsBeforeEsc + 1);
  assert.equal(readBtn.textContent, "Read aloud");

  // First cloud dictation asks for consent
  micBtn.listeners.get("pointerdown")({ button: 0, preventDefault() {} });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(consentBar.hidden, false);
  assert.equal(lastRec, null);

  await consentAllowBtn.onclick();
  assert.equal(consentBar.hidden, true);
  assert.equal(syncData.cloudSpeechConsent, true);

  // Now hold & release inserts transcript without auto-sending
  micBtn.listeners.get("pointerdown")({ button: 0, preventDefault() {} });
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(lastRec);
  lastRec.onresult({ results: [[{ transcript: "hello world" }]] });
  assert.equal(interimEl.textContent, "hello world");
  micBtn.listeners.get("pointerup")({});
  assert.equal(input.value, "hello world");
  assert.equal(submitted, 0);

  // Holding again right after releasing: the last release's fallback timer must not end the new hold.
  const firstRec = lastRec;
  micBtn.listeners.get("pointerdown")({ button: 0, preventDefault() {} });
  await new Promise((r) => setTimeout(r, 0));
  assert.notEqual(lastRec, firstRec);
  await new Promise((r) => setTimeout(r, 300));
  lastRec.onresult({ results: [[{ transcript: "again" }]] });
  assert.equal(interimEl.textContent, "again");
  micBtn.listeners.get("pointerup")({});
  assert.equal(input.value, "hello world again");
});
