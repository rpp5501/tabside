import { defineConfig } from "@playwright/test";

// One browser per test (see fixtures.ts), run serially: each test owns a Chromium + helper + stub agents.
export default defineConfig({
  testDir: "./tests",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"], ["./metrics-reporter.mjs"]],
  outputDir: "./test-results",
});
