import { createHash } from "node:crypto";

const MAX_ENTRIES = 200;
const IGNORED_TOOLS = new Set(["highlight_elements", "fetch_document", "describe_action"]);
const SEARCH_TOOLS = new Set(["find_in_page", "doc_search", "search_history"]);
const STALE_REF_TOOLS = new Set(["click", "type", "scroll"]);
// Their results carry no page content: three "Next" or "Load more" clicks look identical even when the page moves on.
const NO_REPEAT_TOOLS = new Set(["click", "type"]);

const USER_REFUSAL_RE = /took over this tab|has not approved|doesn't allow the AI to act|never acts on|never types into|user\s+(?:refused|denied|declined|rejected|cancelled|canceled)/i;
const UNAVAILABLE_RE = /\bis not available\b|\bunknown (?:browser )?tool\b|acting on pages is turned off|acting on pages is not turned on/i;
const MODE_ACTION_RE = /acting on pages needs dry run or act mode/i;
const STALE_REF_RE = /is no longer on the page|changed: it was|was never shown by get_accessibility_tree|Read the page with get_accessibility_tree first/i;

interface RepeatEntry {
  resultHash: string;
  count: number;
}

interface SessionLedger {
  repeats: Map<string, RepeatEntry>;
  navHostFails: Map<string, number>;
  navFails: number;
  emptySearches: number;
  staleRefs: number;
  fired: Set<string>;
}

function createLedger(): SessionLedger {
  return {
    repeats: new Map(),
    navHostFails: new Map(),
    navFails: 0,
    emptySearches: 0,
    staleRefs: 0,
    fired: new Set(),
  };
}

function stableStringify(value: unknown, seen = new WeakSet<object>()): string {
  if (value === null) return "null";
  const t = typeof value;
  if (t === "number") return Number.isFinite(value) ? JSON.stringify(value) : String(value);
  if (t === "string" || t === "boolean") return JSON.stringify(value);
  if (t === "undefined") return "undefined";
  if (t === "bigint") return JSON.stringify((value as bigint).toString());
  if (t !== "object") return JSON.stringify(String(value));
  const obj = value as object;
  if (seen.has(obj)) return "<circular>";
  seen.add(obj);
  try {
    if (Array.isArray(obj)) {
      return `[${obj.map(item => item === undefined ? "null" : stableStringify(item, seen)).join(",")}]`;
    }
    const record = obj as Record<string, unknown>;
    const parts: string[] = [];
    for (const key of Object.keys(record).sort()) {
      const v = record[key];
      if (v === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${stableStringify(v, seen)}`);
    }
    return `{${parts.join(",")}}`;
  } finally {
    seen.delete(obj);
  }
}

const sha1 = (text: string): string => createHash("sha1").update(text).digest("hex");
const fingerprint = (value: unknown): string => sha1(stableStringify(value));

function hostHash(url: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  try {
    const hostname = new URL(url).hostname.replace(/\.$/, "").toLowerCase();
    return hostname ? sha1(hostname) : undefined;
  } catch {
    return undefined;
  }
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function isEmptySearchResult(tool: string, result: unknown): boolean {
  if (tool === "find_in_page") {
    return !!result && typeof result === "object" && !Array.isArray(result)
      && Array.isArray((result as { matches?: unknown }).matches)
      && (result as { matches: unknown[] }).matches.length === 0;
  }
  if (tool === "doc_search" || tool === "search_history") {
    return Array.isArray(result) && result.length === 0;
  }
  return false;
}

export class LoopGuard {
  private sessions = new Map<string, SessionLedger>();

  beginTurn(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  endSession(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  private ledger(sessionId: string): SessionLedger {
    let ledger = this.sessions.get(sessionId);
    if (!ledger) {
      ledger = createLedger();
      this.sessions.set(sessionId, ledger);
    }
    return ledger;
  }

  private fire(ledger: SessionLedger, key: string, hint: string): string | undefined {
    if (ledger.fired.has(key)) return undefined;
    while (ledger.fired.size >= MAX_ENTRIES) {
      const oldest = ledger.fired.values().next().value;
      if (oldest === undefined) break;
      ledger.fired.delete(oldest);
    }
    ledger.fired.add(key);
    return hint;
  }

  observe(
    sessionId: string,
    tool: string,
    args: Record<string, unknown>,
    outcome: { ok: true; result: unknown } | { ok: false; error: string },
  ): string | undefined {
    if (IGNORED_TOOLS.has(tool)) return undefined;
    const ledger = this.ledger(sessionId);

    if (!outcome.ok) {
      const error = outcome.error;
      if (USER_REFUSAL_RE.test(error)) {
        return this.fire(ledger, `refusal:${tool}`, "Loop guard: Stop and ask the user.");
      }
      if (UNAVAILABLE_RE.test(error)) {
        const text = MODE_ACTION_RE.test(error)
          ? `Loop guard: ${tool} is unavailable in the current mode; do not retry it or attempt the action another way. Explain to the user what they need to turn on.`
          : `Loop guard: ${tool} is unavailable here; do not retry it. Use another permitted tool, or explain to the user what they need to turn on.`;
        return this.fire(ledger, `unavailable:${tool}`, text);
      }
      if (tool === "navigate") {
        ledger.navFails += 1;
        const h = hostHash(args.url);
        let hostCount = 0;
        if (h) {
          hostCount = (ledger.navHostFails.get(h) ?? 0) + 1;
          setBounded(ledger.navHostFails, h, hostCount);
        }
        if (h && hostCount >= 2) {
          return this.fire(
            ledger,
            `nav_host:${h}`,
            `Loop guard: Navigating to this host failed ${hostCount} times in this turn. Stop retrying that page; say it could not be loaded and continue with other sources.`,
          );
        }
        if (ledger.navFails >= 3) {
          return this.fire(
            ledger,
            "nav_total",
            `Loop guard: ${ledger.navFails} navigation attempts failed in this turn. Stop retrying that page; say it could not be loaded and continue with other sources.`,
          );
        }
        return undefined;
      }
      if (STALE_REF_TOOLS.has(tool) && STALE_REF_RE.test(error)) {
        ledger.staleRefs += 1;
        if (ledger.staleRefs >= 2) {
          return this.fire(
            ledger,
            "stale_ref",
            `Loop guard: Element references became stale ${ledger.staleRefs} times in this turn. Read get_accessibility_tree once, act only on refs from that read, and if the element keeps changing, ask the user.`,
          );
        }
      }
      return undefined;
    }

    const callKey = `${tool}:${fingerprint(args)}`;
    let count = 0;
    if (!NO_REPEAT_TOOLS.has(tool)) {
      const resHash = fingerprint(outcome.result);
      const prev = ledger.repeats.get(callKey);
      count = prev && prev.resultHash === resHash ? prev.count + 1 : 1;
      setBounded(ledger.repeats, callKey, { resultHash: resHash, count });
    }

    if (SEARCH_TOOLS.has(tool) && isEmptySearchResult(tool, outcome.result)) {
      ledger.emptySearches += 1;
      if (ledger.emptySearches >= 3) {
        const hint = this.fire(
          ledger,
          "empty_search",
          `Loop guard: ${ledger.emptySearches} searches returned no matches in this turn. A search over partial coverage is not proof of absence; check the reported coverage, try other wording or read the relevant section directly, or report the term as not found in what was searched.`,
        );
        if (hint) return hint;
      }
    }

    if (count >= 3) {
      return this.fire(
        ledger,
        `repeat:${callKey}`,
        `Loop guard: ${tool} returned the same result ${count} times with identical arguments. Nothing new will come from repeating it; try a different source, query, range, or method, or finish the independent work and tell the user exactly what is missing.`,
      );
    }

    return undefined;
  }
}
