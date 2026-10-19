import { failed, scoreAnswer, bootstrapMean } from "./score.mjs";

export function coverage(cases, answers = {}) {
  const ids = cases.map(c => c.id);
  const rows = ids.flatMap(id => answers[id] ?? []);
  return { plannedCases: ids.length, answeredCases: ids.filter(id => answers[id]?.some(r => !failed(r))).length,
    attemptedCases: ids.filter(id => answers[id]?.length).length, completedSamples: rows.filter(r => !failed(r)).length,
    failedSamples: rows.filter(failed).length, missingCases: ids.filter(id => !answers[id]?.length).length,
    unversionedSamples: rows.filter(r => !r.suiteHash).length };
}

// Pair only the same case, repetition, and current fixture definition. Unknown model
// labels remain an explicit qualification; sharing a provider name does not prove parity.
export function geminiComparison(cases, systems, suiteHash) {
  const left = systems.gemini ?? {}, right = systems["gemini-in-chrome"] ?? {};
  const pairs = [];
  for (const c of cases) for (const a of left[c.id] ?? []) {
    const b = right[c.id]?.find(r => (r.sample ?? 0) === (a.sample ?? 0));
    if (!b || failed(a) || failed(b) || a.suiteHash !== suiteHash || b.suiteHash !== suiteHash) continue;
    const option = a.modelOptions?.find(o => o.category === "model" || o.id === "model");
    pairs.push({id:c.id, sample:a.sample ?? 0, cluster:c.tabs[0] ?? c.id,
      extensionScore:scoreAnswer(c,a.answer).score, chromeScore:scoreAnswer(c,b.answer).score,
      extensionModel: option?.currentValue ?? "unknown", chromeModel:b.metadata?.model ?? "unknown",
      chromeMode:b.metadata?.mode ?? "unknown"});
  }
  // Average within each case before bootstrap, so repeats do not give a case extra weight.
  const grouped = new Map();
  for (const p of pairs) { const v = grouped.get(p.id) ?? []; v.push(p); grouped.set(p.id,v); }
  const values = [...grouped.values()].map(rows => ({cluster:rows[0].cluster,v:rows.reduce((s,r)=>s+r.extensionScore-r.chromeScore,0)/rows.length}));
  return {status:pairs.length ? "exploratory_matched_pairs" : "pending_baseline", matchedCases:values.length, matchedSamples:pairs.length,
    difference:bootstrapMean(values), pairs,
    limitations:["Objective checks are incomplete proxies for correctness and answer quality.", "Model labels/modes must be verified manually; common provider does not establish identical models.", "Confidence intervals do not establish equivalence or absence of regressions.", "Manual Chrome timing and automated extension timing use different measurement methods."]};
}
