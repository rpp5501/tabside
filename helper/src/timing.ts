import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

// Latency log for diagnosing slow starts on the user's machine: %LOCALAPPDATA%\ai-side-panel\timing.log
let queue: Promise<void> | undefined;
export function timing(line: string): void {
  if (!process.env.LOCALAPPDATA) return;
  const path = join(process.env.LOCALAPPDATA, "ai-side-panel", "timing.log");
  queue ??= mkdir(dirname(path), { recursive: true }).then(() => stat(path))
    .then(s => s.size > 1_000_000 ? rename(path, `${path}.old`) : undefined).catch(() => {}); // one older file is kept
  queue = queue.then(() => appendFile(path, `${new Date().toISOString()} ${line}\n`)).catch(() => {});
}

export const since = (start: number) => `${Math.round(performance.now() - start)}ms`;

export const TRACE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const TRACE_TOKEN_RE = /^[A-Za-z0-9_-]{1,32}$/;

export type TurnTracePhase = "receive" | "context_prepared" | "provider_request" | "first_words" | "done";

export interface TurnTraceMeta {
  provider?: string;
  dtMs?: number;
  stopReason?: string;
}

export const isValidTraceId = (value: unknown): value is string =>
  typeof value === "string" && TRACE_ID_RE.test(value);

export function formatTurnTrace(traceId: string, phase: TurnTracePhase, meta: TurnTraceMeta = {}): string | undefined {
  if (!isValidTraceId(traceId)) return undefined;
  const provider = meta.provider && TRACE_TOKEN_RE.test(meta.provider) ? meta.provider : "unknown";
  const parts = ["[turn_trace]", `trace=${traceId}`, "clock=helper", `phase=${phase}`, `provider=${provider}`];
  if (typeof meta.dtMs === "number" && Number.isFinite(meta.dtMs) && meta.dtMs >= 0) {
    parts.push(`dt_ms=${Math.round(meta.dtMs)}`);
  }
  if (meta.stopReason && TRACE_TOKEN_RE.test(meta.stopReason)) {
    parts.push(`stop=${meta.stopReason}`);
  }
  return parts.join(" ");
}

export function traceTiming(traceId: string | undefined, phase: TurnTracePhase, meta: TurnTraceMeta = {}): void {
  if (!traceId) return;
  const line = formatTurnTrace(traceId, phase, meta);
  if (line) timing(line);
}
