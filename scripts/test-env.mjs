// Loaded before the unit tests: gives them a temporary data folder, so they never write to the user's timing log or caches.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (!process.env.AISP_TEST_DATA) { // the test runner's child processes inherit it from the first one
  const dir = process.env.AISP_TEST_DATA = process.env.LOCALAPPDATA = mkdtempSync(join(tmpdir(), "aisp-unit-"));
  process.on("exit", () => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* a stopping helper may still hold a file */ } });
}
