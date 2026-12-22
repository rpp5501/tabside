import { pruneSupersededAutoImages, requestBytes, shouldPrune } from "../dist/helper/src/image-pruning.js";

const TOTAL_TURNS = 45;
const FAILED_AFTER_TURN = 17;
const RESTART_AFTER_TURN = 22;

function fakeJpegUrl(seed) {
  const buf = Buffer.alloc(30_000); // 40,000 base64 chars (~40 KB)
  let x = (seed * 0x9e3779b1) >>> 0 || 1;
  for (let i = 0; i < buf.length; i += 4) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    buf.writeUInt32LE(x >>> 0, i);
  }
  return `data:image/jpeg;base64,${buf.toString("base64")}`;
}

const imgPart = (url) => ({ type: "image_url", image_url: { url } });
const txtPart = (text) => ({ type: "text", text });

function makeTranscript() {
  const tab2Turns = new Set([6, 12, 18, 24, 30, 36, 41, 44]);
  const reuseNoImageTurns = new Set([4, 9, 22, 28, 34, 40]);
  const protectedUrls = {
    diagram: fakeJpegUrl(1001),
    before: fakeJpegUrl(1002),
    after: fakeJpegUrl(1003),
  };
  let seed = 1;
  const turns = [];
  for (let t = 1; t <= TOTAL_TURNS; t++) {
    if (t === 2) {
      turns.push({
        turn: t,
        message: { role: "user", content: [txtPart("Explain this architecture diagram."), imgPart(protectedUrls.diagram)] },
        tags: [undefined, undefined],
      });
    } else if (t === 10) {
      turns.push({
        turn: t,
        message: { role: "user", content: [txtPart("Before change (user upload)."), imgPart(protectedUrls.before)] },
        tags: [undefined, undefined],
      });
    } else if (t === 11) {
      turns.push({
        turn: t,
        message: { role: "user", content: [txtPart("After change (user upload)."), imgPart(protectedUrls.after)] },
        tags: [undefined, undefined],
      });
    } else if (t === 40) {
      turns.push({
        turn: t,
        message: { role: "user", content: [txtPart("Compare the current behavior with the diagram I uploaded at turn 2.")] },
        tags: undefined,
      });
    } else if (reuseNoImageTurns.has(t)) {
      turns.push({
        turn: t,
        message: { role: "user", content: [txtPart(`Follow-up on unchanged view at turn ${t}.`)] },
        tags: undefined,
      });
    } else if (tab2Turns.has(t)) {
      turns.push({
        turn: t,
        message: { role: "user", content: [txtPart(`Check tab 2 at turn ${t}.`), imgPart(fakeJpegUrl(seed++))] },
        tags: [undefined, { auto: "tab:2" }],
      });
    } else {
      turns.push({
        turn: t,
        message: { role: "user", content: [txtPart(`Check tab 1 at turn ${t}.`), imgPart(fakeJpegUrl(seed++))] },
        tags: [undefined, { auto: "tab:1" }],
      });
    }
  }
  const failedTurn = {
    message: { role: "user", content: [txtPart("This attempt fails with HTTP 429."), imgPart(fakeJpegUrl(9999))] },
  };
  return { turns, failedTurn, protectedUrls };
}

function reloadFromSavedJson(messages, tags) {
  const saved = JSON.parse(JSON.stringify(tags.some(Boolean) ? { messages, tags } : messages));
  if (Array.isArray(saved)) return { messages: saved, tags: new Array(saved.length).fill(undefined) };
  const loadedTags = saved.tags.map((msgTags) =>
    msgTags === null ? undefined : msgTags.map((t) => (t === null ? undefined : { auto: t.auto })),
  );
  return { messages: saved.messages, tags: loadedTags };
}

function hasImageUrl(messages, targetUrl) {
  return messages.some(
    (m) => Array.isArray(m.content) && m.content.some((p) => p.type === "image_url" && p.image_url.url === targetUrl),
  );
}

function runPolicy(label, every, transcript) {
  let messages = [];
  let tags = [];
  let totalBytes = 0;
  let boundaries = 0;
  let removed = 0;
  let pendingBoundary = null;
  const firstAfterBoundary = [];

  for (const step of transcript.turns) {
    const reqBytes = requestBytes([...messages, step.message]);
    totalBytes += reqBytes;
    if (pendingBoundary !== null) {
      firstAfterBoundary.push(`after t${pendingBoundary} (t${step.turn})=${reqBytes}`);
      pendingBoundary = null;
    }

    messages.push(step.message, { role: "assistant", content: `Reply ${step.turn}.` });
    tags.push(step.tags, undefined);

    const completedTurns = messages.length / 2;
    if (shouldPrune(completedTurns, every)) {
      const pruned = pruneSupersededAutoImages(messages, tags);
      if (pruned.removed > 0) {
        messages = pruned.messages;
        tags = tags.map((msgTags, i) => {
          const content = messages[i].content;
          if (!msgTags || !Array.isArray(content)) return undefined;
          const next = msgTags.map((t, j) => (content[j]?.type === "image_url" ? t : undefined));
          return next.some(Boolean) ? next : undefined;
        });
        boundaries++;
        removed += pruned.removed;
        pendingBoundary = completedTurns;
      }
    }

    if (step.turn === FAILED_AFTER_TURN) {
      // Failed turn counts toward outbound bytes but is not committed.
      totalBytes += requestBytes([...messages, transcript.failedTurn.message]);
    }
    if (step.turn === RESTART_AFTER_TURN) {
      const reloaded = reloadFromSavedJson(messages, tags);
      messages = reloaded.messages;
      tags = reloaded.tags;
    }
  }

  if (pendingBoundary !== null) {
    firstAfterBoundary.push(`after t${pendingBoundary} (next state)=${requestBytes(messages)}`);
  }

  const diagramKept = hasImageUrl(messages, transcript.protectedUrls.diagram);
  const beforeKept = hasImageUrl(messages, transcript.protectedUrls.before);
  const afterKept = hasImageUrl(messages, transcript.protectedUrls.after);
  if (!diagramKept || !beforeKept || !afterKept) {
    throw new Error(`Protected user image removed under policy ${label}`);
  }

  return {
    policy: label,
    totalBytes,
    boundaries,
    removed,
    firstAfter: firstAfterBoundary.length ? firstAfterBoundary.join("; ") : "n/a",
    protectedKept: `diagram=${diagramKept}, before=${beforeKept}, after=${afterKept}`,
  };
}

const transcript = makeTranscript();
const rows = [
  runPolicy("off", 0, transcript),
  runPolicy("15", 15, transcript),
  runPolicy("20", 20, transcript),
];

console.log(`Synthetic chat: ${TOTAL_TURNS} completed turns, 1 failed turn (after t${FAILED_AFTER_TURN}), 1 restart (after t${RESTART_AFTER_TURN}), ~40 KB JPEG payloads, exact-reuse applied.`);
console.log("");
console.log("policy | total request bytes | boundaries (prefix rewrites) | images removed | first request after boundary | protected images kept");
console.log("-------|---------------------|------------------------------|----------------|------------------------------|----------------------");
for (const r of rows) {
  console.log(`${r.policy.padEnd(6)} | ${String(r.totalBytes).padStart(19)} | ${String(r.boundaries).padStart(28)} | ${String(r.removed).padStart(14)} | ${r.firstAfter} | ${r.protectedKept}`);
}
console.log("");
console.log("evidence recall, latency and provider cached-input: not measured (needs live provider)");
