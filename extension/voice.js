// Voice support: spoken replies (speechSynthesis) and push-to-talk (SpeechRecognition).
// All browser speech APIs are feature-detected so environments without them stay unaffected.

export const VOICE_DEFAULTS = {
  readAloud: false,
  voiceURI: "",
  voiceRate: 1,
  sendAfterSpeaking: false,
  cloudSpeechConsent: false,
};

const SPACE = /\s/;
const DIGIT = /\d/;
const WORD = /[*\w]/;
const ESCAPABLE = /[!-/:-@[-`{-~]/;
const CITATION = /\[(pp?\.\s*\d+(?:\s*[\u2013\u2014\-]\s*\d+)?)(?:\s*\\?\|\s*d-[0-9a-fA-F]{12})?\](?!\()/y;
const WEB_CITATION = /\[w-\d+:\s*([^\[\]\r\n]{1,240})\](?!\()/y; // markdown.js: a quote from one of the compared tabs
const NEWLINE = /\n/;
const LINE_BREAK = /[\n\r\u2028\u2029]/;
const TABLE_DELIM = /^\s*\|?(?:\s*:?-{1,}:?\s*\|)+\s*:?-{1,}:?\s*\|?\s*$/;
const HR_LINE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;

function findCloser(text, from, hit, brk) {
  for (let i = from; i < text.length; i++) {
    if (brk && brk.test(text[i])) return -1;
    if (hit(text, i)) return i;
  }
  return -1;
}

const isBacktick = (t, i) => t[i] === "`";
const isDollar = (t, i) => t[i] === "$";
const isDoubleDollar = (t, i) => t[i] === "$" && t[i + 1] === "$";
const isEscBracket = (t, i) => t[i] === "\\" && t[i + 1] === "]";
const isEscParen = (t, i) => t[i] === "\\" && t[i + 1] === ")";
const isStrongStar = (t, i) => t[i] === "*" && t[i + 1] === "*";
const isStrongUnder = (t, i) => t[i] === "_" && t[i + 1] === "_";
const isEmStarClose = (t, i) => i > 0 && t[i] === "*" && !SPACE.test(t[i - 1]) && t[i + 1] !== "*";
const isEmUnderClose = (t, i) => i > 0 && t[i] === "_" && !SPACE.test(t[i - 1]) && t[i + 1] !== "_" && !WORD.test(t[i + 1] ?? "");
const isDoubleTilde = (t, i) => t[i] === "~" && t[i + 1] === "~";
const isBracketClose = (t, i) => t[i] === "]";

function linkEnd(text, from) {
  for (let i = from; i < text.length;) {
    const ch = text[i];
    if (ch === ")") return i > from ? i : -1;
    if (SPACE.test(ch)) return -1;
    if (ch !== "(") { i++; continue; }
    let close = i + 1;
    while (close < text.length && text[close] !== ")" && text[close] !== "(" && !SPACE.test(text[close])) close++;
    if (text[close] !== ")") return -1;
    i = close + 1;
  }
  return -1;
}

function formatCitation(inner) {
  const nums = inner.match(/\d+/g);
  if (!nums?.length) return inner;
  if (nums.length >= 2) return `pages ${nums[0]} to ${nums[1]}`;
  return `page ${nums[0]}`;
}

function cleanInline(text) {
  let out = "";
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    let handled = false;
    if (c === "`") {
      const end = findCloser(text, i + 1, isBacktick, NEWLINE);
      if (end >= i + 2) { out += text.slice(i + 1, end); i = end + 1; handled = true; }
    } else if (c === "\\" && text[i + 1] === "[") {
      const end = findCloser(text, i + 3, isEscBracket, null);
      if (end >= 0) { i = end + 2; handled = true; }
    } else if (c === "\\" && text[i + 1] === "(") {
      const end = findCloser(text, i + 3, isEscParen, null);
      if (end >= 0) { i = end + 2; handled = true; }
    }
    if (!handled && c === "\\" && ESCAPABLE.test(text[i + 1] ?? "")) {
      out += text[i + 1];
      i += 2;
      handled = true;
    } else if (c === "$") {
      if (text[i + 1] === "$") {
        const end = findCloser(text, i + 3, isDoubleDollar, null);
        if (end >= 0) { i = end + 2; handled = true; }
      }
      if (!handled && text[i + 1] !== undefined && text[i + 1] !== "$" && !SPACE.test(text[i + 1])) {
        const end = findCloser(text, i + 1, isDollar, NEWLINE);
        if (end >= i + 2 && !SPACE.test(text[end - 1]) && !DIGIT.test(text[end + 1] ?? "")) {
          i = end + 1;
          handled = true;
        }
      }
    } else if (c === "*" && text[i + 1] === "*") {
      const end = findCloser(text, i + 3, isStrongStar, LINE_BREAK);
      if (end >= 0 && !LINE_BREAK.test(text[i + 2] ?? "\n")) {
        out += cleanInline(text.slice(i + 2, end));
        i = end + 2;
        handled = true;
      }
    } else if (c === "*") {
      if ((i === 0 || !WORD.test(text[i - 1])) && text[i + 1] !== undefined && !SPACE.test(text[i + 1])) {
        const end = findCloser(text, i + 2, isEmStarClose, LINE_BREAK);
        if (end >= 0) { out += cleanInline(text.slice(i + 1, end)); i = end + 1; handled = true; }
      }
    } else if (c === "_" && text[i + 1] === "_") {
      const end = findCloser(text, i + 3, isStrongUnder, LINE_BREAK);
      if (end >= 0 && !LINE_BREAK.test(text[i + 2] ?? "\n")) {
        out += cleanInline(text.slice(i + 2, end));
        i = end + 2;
        handled = true;
      }
    } else if (c === "_") {
      if ((i === 0 || !WORD.test(text[i - 1])) && text[i + 1] !== undefined && !SPACE.test(text[i + 1])) {
        const end = findCloser(text, i + 2, isEmUnderClose, LINE_BREAK);
        if (end >= 0) { out += cleanInline(text.slice(i + 1, end)); i = end + 1; handled = true; }
      }
    } else if (c === "~" && text[i + 1] === "~") {
      const end = findCloser(text, i + 3, isDoubleTilde, NEWLINE);
      if (end >= 0) { out += cleanInline(text.slice(i + 2, end)); i = end + 2; handled = true; }
    } else if (c === "!" && text[i + 1] === "[") {
      const close = findCloser(text, i + 2, isBracketClose, NEWLINE);
      if (close >= 0 && text[close + 1] === "(") {
        const end = linkEnd(text, close + 2);
        if (end >= 0) {
          out += cleanInline(text.slice(i + 2, close));
          i = end + 1;
          handled = true;
        }
      }
    } else if (c === "[") {
      CITATION.lastIndex = i;
      let cite = CITATION.exec(text);
      if (cite) {
        out += formatCitation(cite[1]);
        i += cite[0].length;
        handled = true;
      } else if ((WEB_CITATION.lastIndex = i, cite = WEB_CITATION.exec(text))) {
        out += cite[1];
        i += cite[0].length;
        handled = true;
      } else {
        const close = findCloser(text, i + 1, isBracketClose, NEWLINE);
        if (close >= i + 2 && text[close + 1] === "(") {
          const end = linkEnd(text, close + 2);
          if (end >= 0) {
            out += cleanInline(text.slice(i + 1, close));
            i = end + 1;
            handled = true;
          }
        }
      }
    }
    if (!handled) {
      out += c;
      i++;
    }
  }
  return out;
}

/** Converts Markdown reply text into plain, speakable prose for speechSynthesis. */
export function markdownToSpeakableText(src) {
  if (!src || typeof src !== "string") return "";
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const kept = [];
  let sawCodeBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const fence = /^\s*(`{3,}|~{3,})(.*)$/.exec(lines[i]);
    if (fence) {
      const close = new RegExp(`^\\s*${fence[1][0]}{${fence[1].length},}\\s*$`);
      for (i++; i < lines.length && !close.test(lines[i]); i++) {}
      if (!sawCodeBlock) {
        kept.push("code block omitted.");
        sawCodeBlock = true;
      }
      continue;
    }
    let line = lines[i];
    if (HR_LINE.test(line) || TABLE_DELIM.test(line)) continue;
    line = line.replace(/^\s*#{1,6}\s+/, "");
    line = line.replace(/^\s*(?:>\s?)+/, "");
    line = line.replace(/^\s*[-*+]\s+/, "");
    if (/^\s*\|.*\|\s*$/.test(line)) {
      line = line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim()).filter(Boolean).join(", ");
    }
    kept.push(line);
  }
  const cleaned = cleanInline(kept.join("\n"));
  return cleaned
    .split("\n")
    .map((l) => l.replace(/[ \t]+([.,;:!?])/g, "$1").replace(/[ \t]{2,}/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

function splitLongSegment(segment, maxLen) {
  if (segment.length <= maxLen) return [segment];
  const out = [];
  let rest = segment;
  while (rest.length > maxLen) {
    let cut = -1;
    // Prefer clause punctuation within the window, then word boundaries.
    const window = rest.slice(0, maxLen + 1);
    const clause = /[,;:\u2014]\s+(?=[^\s])/g;
    let m;
    while ((m = clause.exec(window)) !== null) cut = m.index + 1;
    if (cut < Math.floor(maxLen / 3)) {
      const space = window.lastIndexOf(" ");
      cut = space > 0 ? space : maxLen;
    }
    const piece = rest.slice(0, cut).trim();
    if (piece) out.push(piece);
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/** Splits speakable text into sentence-sized chunks so Chrome does not cut off long utterances. */
export function chunkSpeechText(text, maxLen = 200) {
  if (!text || typeof text !== "string") return [];
  const chunks = [];
  for (const rawLine of text.split(/\n+/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const sentences = [];
    let start = 0;
    const boundary = /[.!?…]+["'”’)\]]*(?=\s+|$)/g;
    let match;
    while ((match = boundary.exec(line)) !== null) {
      const end = match.index + match[0].length;
      const part = line.slice(start, end).trim();
      if (part) sentences.push(part);
      start = end;
      while (start < line.length && /\s/.test(line[start])) start++;
      boundary.lastIndex = start;
    }
    if (start < line.length) {
      const tail = line.slice(start).trim();
      if (tail) sentences.push(tail);
    }
    for (const s of sentences) {
      chunks.push(...splitLongSegment(s, maxLen));
    }
  }
  return chunks;
}

/** Sorts voices with localService: true first, then matching language, default, and name. */
export function sortVoices(voices, preferredLang = "") {
  const fullLang = String(preferredLang || "").toLowerCase();
  const baseLang = fullLang.split("-")[0];
  const langRank = (v) => {
    const l = String(v?.lang || "").toLowerCase();
    if (fullLang && l === fullLang) return 0;
    if (baseLang && l.split("-")[0] === baseLang) return 1;
    return 2;
  };
  return [...(voices || [])].sort((a, b) => {
    const localDiff = Number(Boolean(b?.localService)) - Number(Boolean(a?.localService));
    if (localDiff !== 0) return localDiff;
    const langDiff = langRank(a) - langRank(b);
    if (langDiff !== 0) return langDiff;
    const defaultDiff = Number(Boolean(b?.default)) - Number(Boolean(a?.default));
    if (defaultDiff !== 0) return defaultDiff;
    return String(a?.name || "").localeCompare(String(b?.name || ""));
  });
}

export function formatVoiceLabel(voice) {
  const name = voice?.name || voice?.voiceURI || "Unknown voice";
  const lang = voice?.lang ? ` (${voice.lang})` : "";
  const local = voice?.localService ? " — local" : "";
  return `${name}${lang}${local}`;
}

export function pickPreferredVoice(voices, voiceURI = "", preferredLang = "") {
  const list = Array.isArray(voices) ? voices : [];
  if (!list.length) return null;
  if (voiceURI) {
    const exact = list.find((v) => v?.voiceURI === voiceURI || v?.name === voiceURI);
    if (exact) return exact;
  }
  return sortVoices(list, preferredLang)[0] ?? null;
}

/**
 * Feature-detects SpeechRecognition mode:
 * - "local": on-device recognition is already available
 * - "local-installable": on-device pack can be installed via SpeechRecognition.install()
 * - "cloud": only cloud recognition is available (or legacy webkitSpeechRecognition)
 * - "none": no speech recognition is available
 */
export async function detectRecognitionMode(win = globalThis, lang = "en-US") {
  const SR = win?.SpeechRecognition || win?.webkitSpeechRecognition || null;
  if (!SR) return { mode: "none", SR: null, lang };
  if (typeof SR.available === "function") {
    let local;
    try {
      local = await SR.available({ langs: [lang], processLocally: true });
    } catch {
      local = "unavailable";
    }
    if (local === "available") return { mode: "local", SR, lang };
    if ((local === "downloadable" || local === "downloading") && typeof SR.install === "function") {
      return { mode: "local-installable", SR, lang };
    }
    let cloud;
    try {
      cloud = await SR.available({ langs: [lang], processLocally: false });
    } catch {
      cloud = "unavailable";
    }
    if (cloud === "unavailable") return { mode: "none", SR: null, lang };
    return { mode: "cloud", SR, lang };
  }
  return { mode: "cloud", SR, lang };
}

/** Resolves start parameters (including installing an on-device pack or checking cloud consent). */
export async function resolveRecognitionStart(modeInfo, { consent = false } = {}) {
  if (!modeInfo || modeInfo.mode === "none" || !modeInfo.SR) return { status: "unavailable" };
  if (modeInfo.mode === "local") {
    return { status: "ready", processLocally: true, mode: "local", SR: modeInfo.SR, lang: modeInfo.lang };
  }
  if (modeInfo.mode === "local-installable") {
    let installed;
    try {
      installed = Boolean(await modeInfo.SR.install({ langs: [modeInfo.lang] }));
    } catch {
      installed = false;
    }
    if (installed) {
      return { status: "ready", processLocally: true, mode: "local", SR: modeInfo.SR, lang: modeInfo.lang };
    }
    let cloud = "available";
    if (typeof modeInfo.SR.available === "function") {
      try {
        cloud = await modeInfo.SR.available({ langs: [modeInfo.lang], processLocally: false });
      } catch {
        cloud = "unavailable";
      }
    }
    if (cloud === "unavailable") return { status: "unavailable" };
    if (!consent) return { status: "needs-consent" };
    return { status: "ready", processLocally: false, mode: "cloud", SR: modeInfo.SR, lang: modeInfo.lang };
  }
  if (!consent) return { status: "needs-consent" };
  return { status: "ready", processLocally: false, mode: "cloud", SR: modeInfo.SR, lang: modeInfo.lang };
}

export function createVoiceController({
  input,
  micBtn,
  statusEl,
  interimEl,
  announceEl,
  consentBar,
  consentAllowBtn,
  consentCancelBtn,
  onInputChanged,
  onSubmit,
  onError,
  canInteract = () => true,
  canAutoSend = () => true,
  win = globalThis,
  doc = globalThis.document,
  chromeApi = globalThis.chrome,
  getSpeechSynthesis = () => globalThis.speechSynthesis,
  getUtteranceCtor = () => globalThis.SpeechSynthesisUtterance,
} = {}) {
  const settings = { ...VOICE_DEFAULTS };
  const bubbleBtns = new WeakMap();
  let activeBtn = null;
  let speechGen = 0;

  let modeInfo = { mode: "none", SR: null, lang: win?.navigator?.language || "en-US" };
  let activeRec = null;
  let holdActive = false;
  let listenGen = 0;
  let stopMode = null; // "commit" | "cancel" | null
  let commitTimer = 0;
  let lastTranscript = "";
  let disabled = false;

  const settingsReady = (async () => {
    const sync = chromeApi?.storage?.sync;
    if (!sync?.get) return;
    try {
      const stored = await sync.get(VOICE_DEFAULTS);
      Object.assign(settings, stored);
    } catch {}
  })();

  if (chromeApi?.storage?.onChanged?.addListener) {
    chromeApi.storage.onChanged.addListener((changes, area) => {
      if (area !== "sync") return;
      for (const key of Object.keys(VOICE_DEFAULTS)) {
        if (key in changes) settings[key] = changes[key].newValue ?? VOICE_DEFAULTS[key];
      }
    });
  }

  const detectReady = (async () => {
    const lang = win?.navigator?.language || "en-US";
    modeInfo = await detectRecognitionMode(win, lang);
    if (micBtn) micBtn.hidden = modeInfo.mode === "none";
  })();

  function announce(text) {
    if (announceEl) announceEl.textContent = text;
  }

  function setBtnSpeaking(btn, speaking) {
    if (!btn) return;
    btn.textContent = speaking ? "Stop reading" : "Read aloud";
    btn.setAttribute("aria-label", speaking ? "Stop reading" : "Read aloud");
    btn.setAttribute("aria-pressed", String(speaking));
    btn.classList?.toggle("speaking", speaking);
  }

  function stopSpeaking() {
    speechGen++;
    if (activeBtn) {
      setBtnSpeaking(activeBtn, false);
      activeBtn = null;
    }
    try {
      getSpeechSynthesis()?.cancel?.();
    } catch {}
  }

  function speakMessage(btn, rawText) {
    const synth = getSpeechSynthesis();
    if (!synth?.speak) return;
    if (activeBtn && activeBtn === btn) {
      stopSpeaking();
      return;
    }
    stopSpeaking();
    const speakable = markdownToSpeakableText(rawText);
    const chunks = chunkSpeechText(speakable);
    if (!chunks.length) return;

    const gen = ++speechGen;
    activeBtn = btn;
    setBtnSpeaking(btn, true);

    const Utterance = getUtteranceCtor() || class {
      constructor(t) { this.text = t; }
    };
    const voices = synth.getVoices?.() || [];
    const voice = pickPreferredVoice(voices, settings.voiceURI, win?.navigator?.language || "en-US");
    const rate = Number(settings.voiceRate) || 1;
    let index = 0;

    const next = () => {
      if (gen !== speechGen) return;
      if (index >= chunks.length) {
        if (activeBtn === btn) setBtnSpeaking(btn, false);
        activeBtn = null;
        return;
      }
      const u = new Utterance(chunks[index++]);
      if (voice) u.voice = voice;
      u.rate = rate;
      u.onend = () => next();
      u.onerror = () => {
        if (gen !== speechGen) return;
        if (activeBtn === btn) setBtnSpeaking(btn, false);
        activeBtn = null;
      };
      try {
        synth.speak(u);
      } catch {
        if (gen === speechGen) stopSpeaking();
      }
    };
    next();
  }

  function addReadAloud(bubble, rawText) {
    if (!doc || !bubble || !rawText) return null;
    const row = bubble.querySelector?.(":scope > .msg-actions") || bubble.querySelector?.(".msg-actions") || (() => {
      const r = doc.createElement("div");
      r.className = "msg-actions";
      bubble.append(r);
      return r;
    })();
    const btn = doc.createElement("button");
    btn.className = "msg-action msg-read-aloud";
    btn.type = "button";
    setBtnSpeaking(btn, false);
    btn.onclick = () => speakMessage(btn, rawText);
    row.append(btn);
    bubbleBtns.set(bubble, btn);
    return btn;
  }

  async function onReplyFinished(bubble, rawText) {
    if (!rawText) return;
    const genAtEnd = speechGen;
    await settingsReady;
    if (genAtEnd !== speechGen || !settings.readAloud) return;
    const btn = bubbleBtns.get(bubble) ?? bubble?.querySelector?.(".msg-read-aloud") ?? null;
    speakMessage(btn, rawText);
  }

  // ---- push-to-talk ----
  function setListeningUi(listening, interim = "") {
    if (micBtn) {
      micBtn.setAttribute("aria-pressed", String(listening));
      micBtn.classList?.toggle("listening", listening);
    }
    if (statusEl) statusEl.hidden = !listening;
    if (interimEl) interimEl.textContent = interim;
  }

  function showConsent(show) {
    if (consentBar) consentBar.hidden = !show;
  }

  async function ensureMicPermission() {
    const perms = win?.navigator?.permissions;
    if (!perms?.query) return "unknown";
    try {
      const status = await perms.query({ name: "microphone" });
      return status?.state || "unknown";
    } catch {
      return "unknown";
    }
  }

  async function openMicPermissionPage() {
    const url = chromeApi?.runtime?.getURL?.("mic.html");
    if (!url) return;
    try {
      if (chromeApi?.windows?.create) {
        await chromeApi.windows.create({ url, type: "popup", width: 420, height: 240, focused: true });
        return;
      }
    } catch {}
    try {
      await chromeApi?.tabs?.create?.({ url });
    } catch {}
  }

  function finishRecognition(mode) {
    clearTimeout(commitTimer);
    commitTimer = 0;
    const rec = activeRec;
    activeRec = null;
    const text = lastTranscript.trim();
    lastTranscript = "";
    stopMode = null;
    setListeningUi(false, "");
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
    }
    if (mode === "commit" && text && input) {
      const cur = input.value || "";
      const sep = cur && !/\s$/.test(cur) ? " " : "";
      input.value = cur + sep + text;
      onInputChanged?.();
      input.focus?.();
      announce("Dictation inserted.");
      if (settings.sendAfterSpeaking && canAutoSend()) {
        void onSubmit?.();
      }
    } else if (mode === "cancel") {
      announce("Dictation cancelled.");
    } else {
      announce("Stopped listening.");
    }
  }

  function stopListening(mode = "cancel") {
    holdActive = false;
    listenGen++;
    if (!activeRec) {
      setListeningUi(false, "");
      return;
    }
    stopMode = mode;
    const rec = activeRec;
    try {
      if (mode === "cancel" && typeof activeRec.abort === "function") activeRec.abort();
      else activeRec.stop?.();
    } catch {
      finishRecognition(mode);
      return;
    }
    if (mode === "cancel") {
      finishRecognition("cancel");
    } else {
      clearTimeout(commitTimer);
      // Only this recognition: stop() may already have ended it, and a new hold may have started by then.
      commitTimer = setTimeout(() => { if (activeRec === rec) finishRecognition("commit"); }, 250);
    }
  }

  async function beginHold() {
    if (disabled || !canInteract() || activeRec || holdActive) return;
    holdActive = true;
    const gen = ++listenGen;
    await Promise.all([settingsReady, detectReady]);
    if (!holdActive || gen !== listenGen || modeInfo.mode === "none") {
      holdActive = false;
      return;
    }
    const resolved = await resolveRecognitionStart(modeInfo, { consent: Boolean(settings.cloudSpeechConsent) });
    if (!holdActive || gen !== listenGen) return;
    if (resolved.status === "unavailable") {
      holdActive = false;
      if (micBtn) micBtn.hidden = true;
      return;
    }
    if (resolved.status === "needs-consent") {
      holdActive = false;
      showConsent(true);
      consentAllowBtn?.focus?.();
      return;
    }
    const perm = await ensureMicPermission();
    if (!holdActive || gen !== listenGen) return;
    if (perm === "denied") {
      holdActive = false;
      onError?.("Microphone access is blocked. Allow microphone permission in Chrome site settings.");
      return;
    }
    if (perm === "prompt") {
      holdActive = false;
      announce("Allow microphone access in the window that opened.");
      void openMicPermissionPage();
      return;
    }

    stopSpeaking();
    let rec;
    try {
      rec = new resolved.SR();
    } catch (err) {
      holdActive = false;
      onError?.(`Could not start voice dictation: ${err?.message || err}`);
      return;
    }
    rec.lang = resolved.lang;
    rec.continuous = true;
    rec.interimResults = true;
    if (resolved.processLocally) rec.processLocally = true;

    activeRec = rec;
    lastTranscript = "";
    stopMode = null;
    setListeningUi(true, "");
    announce("Listening. Release to insert text.");

    rec.onresult = (e) => {
      if (activeRec !== rec) return;
      const parts = [];
      for (let i = 0; i < (e?.results?.length || 0); i++) {
        const t = e.results[i]?.[0]?.transcript;
        if (t) parts.push(t.trim());
      }
      lastTranscript = parts.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
      if (interimEl) interimEl.textContent = lastTranscript;
    };

    rec.onerror = (e) => {
      if (activeRec !== rec) return;
      const code = e?.error || "";
      if (code === "not-allowed" || code === "service-not-allowed") {
        finishRecognition("cancel");
        void openMicPermissionPage();
        return;
      }
      if (code && code !== "aborted" && code !== "no-speech") {
        onError?.(`Voice dictation error: ${code}`);
      }
      finishRecognition("cancel");
    };

    rec.onend = () => {
      if (activeRec !== rec) return;
      finishRecognition(stopMode || "commit");
    };

    try {
      rec.start();
    } catch (err) {
      if (activeRec === rec) finishRecognition("cancel");
      onError?.(`Could not start voice dictation: ${err?.message || err}`);
    }
  }

  function endHold() {
    if (!holdActive && !activeRec) return;
    stopListening("commit");
  }

  if (consentAllowBtn) {
    consentAllowBtn.onclick = async () => {
      settings.cloudSpeechConsent = true;
      showConsent(false);
      try {
        await chromeApi?.storage?.sync?.set?.({ cloudSpeechConsent: true });
      } catch {}
      announce("Voice dictation enabled. Hold the mic button or Alt+Space to speak.");
      micBtn?.focus?.();
    };
  }
  if (consentCancelBtn) {
    consentCancelBtn.onclick = () => {
      showConsent(false);
      micBtn?.focus?.();
    };
  }

  let keyHeldOnBtn = false;
  let shortcutHeld = false;
  const onWinPointerUp = () => {
    if (holdActive || activeRec) endHold();
  };
  const onWinBlur = () => {
    keyHeldOnBtn = false;
    shortcutHeld = false;
    if (holdActive || activeRec) stopListening("cancel");
  };
  const onWinKeyDown = (e) => {
    if (e.key === "Escape") {
      if (consentBar && !consentBar.hidden) {
        e.preventDefault();
        showConsent(false);
      }
      if (holdActive || activeRec) {
        e.preventDefault();
        stopListening("cancel");
      }
      if (activeBtn || getSpeechSynthesis()?.speaking) {
        e.preventDefault();
        stopSpeaking();
      }
      return;
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === "Space") {
      if (!micBtn || micBtn.hidden || disabled || !canInteract()) return;
      e.preventDefault();
      if (e.repeat || shortcutHeld) return;
      shortcutHeld = true;
      void beginHold();
    }
  };
  const onWinKeyUp = (e) => {
    if (shortcutHeld && (e.code === "Space" || e.key === "Alt")) {
      shortcutHeld = false;
      endHold();
    }
  };

  if (micBtn) {
    micBtn.addEventListener("pointerdown", (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault?.();
      try { micBtn.setPointerCapture?.(e.pointerId); } catch {}
      void beginHold();
    });
    micBtn.addEventListener("pointerup", () => endHold());
    micBtn.addEventListener("pointercancel", () => stopListening("cancel"));
    micBtn.addEventListener("keydown", (e) => {
      if (e.key !== " " && e.key !== "Enter") return;
      e.preventDefault();
      if (e.repeat || keyHeldOnBtn) return;
      keyHeldOnBtn = true;
      void beginHold();
    });
    micBtn.addEventListener("keyup", (e) => {
      if (e.key !== " " && e.key !== "Enter") return;
      e.preventDefault();
      keyHeldOnBtn = false;
      endHold();
    });
    micBtn.addEventListener("blur", () => {
      if (keyHeldOnBtn) {
        keyHeldOnBtn = false;
        stopListening("cancel");
      }
    });
  }

  win?.addEventListener?.("pointerup", onWinPointerUp);
  win?.addEventListener?.("pointercancel", onWinBlur);
  win?.addEventListener?.("blur", onWinBlur);
  win?.addEventListener?.("keydown", onWinKeyDown);
  win?.addEventListener?.("keyup", onWinKeyUp);

  return {
    addReadAloud,
    onReplyFinished,
    speakMessage,
    stopSpeaking,
    stopListening,
    setDisabled: (ro) => {
      disabled = Boolean(ro);
      if (micBtn) micBtn.disabled = disabled;
      if (disabled && (holdActive || activeRec)) stopListening("cancel");
    },
    dispose: () => {
      stopSpeaking();
      stopListening("cancel");
      win?.removeEventListener?.("pointerup", onWinPointerUp);
      win?.removeEventListener?.("pointercancel", onWinBlur);
      win?.removeEventListener?.("blur", onWinBlur);
      win?.removeEventListener?.("keydown", onWinKeyDown);
      win?.removeEventListener?.("keyup", onWinKeyUp);
    },
    _ready: Promise.all([settingsReady, detectReady]),
  };
}
