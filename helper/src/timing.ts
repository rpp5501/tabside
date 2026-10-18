import { appendFile, mkdir, stat, truncate } from "node:fs/promises";
import { dirname, join } from "node:path";

// Latency log for diagnosing slow starts on the user's machine: %LOCALAPPDATA%\ai-side-panel\timing.log
let queue: Promise<void> | undefined;
export function timing(line: string): void {
  if (!process.env.LOCALAPPDATA) return;
  const path = join(process.env.LOCALAPPDATA, "ai-side-panel", "timing.log");
  queue ??= mkdir(dirname(path), { recursive: true }).then(() => stat(path))
    .then(s => s.size > 1_000_000 ? truncate(path) : undefined, () => {});
  queue = queue.then(() => appendFile(path, `${new Date().toISOString()} ${line}\n`)).catch(() => {});
}

export const since = (start: number) => `${Math.round(performance.now() - start)}ms`;
