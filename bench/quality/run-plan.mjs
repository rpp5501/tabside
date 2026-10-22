// Reproducibility and conservative resume checks; never deletes historical answers.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const hash = (value) => createHash("sha256").update(value).digest("hex");
export function suiteFingerprint(cases, fixtureSources) {
  // Hash generator sources, rather than PDF bytes containing creation timestamps.
  return hash(JSON.stringify({ cases, fixtureSources }));
}
export function implementationFingerprint(root) {
  const files = [];
  const walk = (dir) => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(path);
      else if (/\.(js|ts|json|html|css)$/.test(path)) files.push([path, hash(readFileSync(join(root, path)))]);
    }
  };
  for (const dir of ["extension", "helper/src", "shared"]) walk(dir);
  return hash(JSON.stringify(files));
}
export function provenance(root, cases) {
  const dir = join(root, "bench/quality");
  const sources = readdirSync(dir).filter((n) => /^cases(?:-[\w-]+)?\.mjs$/.test(n)).sort().map((n) => [n, readFileSync(join(dir, n), "utf8")]);
  let revision = "unknown";
  try { revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", windowsHide: true }).trim(); } catch {}
  return { schemaVersion: 2, suiteHash: suiteFingerprint(cases, sources), implementationHash: implementationFingerprint(root), revision };
}
export function validateSelection(cases, ids, samples, providers) {
  if (!Number.isSafeInteger(samples) || samples < 1 || samples > 100) throw new Error("BENCH_SAMPLES must be an integer from 1 to 100");
  const allowed = new Set(["gemini", "claude", "codex", "nvidia", "openrouter"]);
  if (!providers.length || new Set(providers).size !== providers.length || providers.some((p) => !allowed.has(p))) throw new Error("Unknown or duplicate BENCH_PROVIDERS value");
  const known = new Set(cases.map((c) => c.id));
  if (ids?.some((id) => !known.has(id))) throw new Error("Unknown BENCH_CASES id");
}
// What one case puts in front of the AI: the fields the run sends and the built pages it opens, with any fixture files
// those pages name. Grading-only fields (reference, checks) are left out, so fixing a reference keeps the answers.
// A PDF embeds its build time, and a page that is not a built fixture can't be hashed, so either falls back to the suite hash.
export function caseFingerprint(c, fixturesDir, suiteHash) {
  const names = new Set(readdirSync(fixturesDir)), seen = new Set();
  const parts = [JSON.stringify([c.id, c.tabs, c.prompt, c.select, c.skill, c.slash])];
  const add = (name) => {
    const f = name.split("?")[0];
    if (seen.has(f)) return;
    seen.add(f);
    if (f.endsWith(".pdf") || !names.has(f)) { parts.push(suiteHash); return; }
    const text = readFileSync(join(fixturesDir, f), "latin1");
    parts.push(f, hash(text));
    for (const n of names) if (n !== f && text.includes(n)) add(n);
  };
  for (const t of c.tabs ?? []) add(t);
  return hash(JSON.stringify(parts));
}
export function reusable(record, current, { reuseLegacy = false } = {}) {
  if (!record.suiteHash || !record.implementationHash) return reuseLegacy;
  // A record that carries its case's own hash survives edits to other cases; older records need the whole suite unchanged.
  const sameCase = record.caseHash && current.caseHash ? record.caseHash === current.caseHash : record.suiteHash === current.suiteHash;
  // An A/B arm's extra helper config must match too (records from before configs ran with none).
  return sameCase && record.implementationHash === current.implementationHash
    && JSON.stringify(record.config ?? {}) === JSON.stringify(current.config ?? {});
}
export function orderedTrials(trials, seed) {
  return [...trials].sort(([a, sa], [b, sb]) => hash(`${seed}|${a.id}|${sa}`).localeCompare(hash(`${seed}|${b.id}|${sb}`)));
}
