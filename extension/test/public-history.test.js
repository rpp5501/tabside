import { test } from "node:test";
import assert from "node:assert/strict";
import { forPublic } from "../../scripts/public-history.mjs";

const OLD = "f0750606a6f91dfb4acb25cd0a4cf77e243a54ed", NEW = "0123456789abcdef0123456789abcdef01234567";
const rename = (commit) => (OLD.startsWith(commit) ? NEW : undefined);
const repo = "https://github.com/rpp5501/ai-side-panel";

test("forPublic points links and commit names at the copy's commits", () => {
  assert.equal(forPublic(`[run.mjs:1](${repo}/blob/${OLD}/e2e/run.mjs#L1) at \`f075060\`, \`1234567\``, rename),
    `[run.mjs:1](${repo}/blob/${NEW}/e2e/run.mjs#L1) at \`0123456\`, \`1234567\``);
  assert.throws(() => forPublic(`${repo}/blob/${"a".repeat(40)}/x`, rename), /not in this history/);
});

test("forPublic keeps only the words of links to pull requests, runs and commits", () => {
  assert.equal(forPublic(`[pull request 7](${repo}/pull/7), [GitHub](${repo}/actions/runs/1), [releases](${repo}/releases)`, rename),
    `pull request 7, GitHub, [releases](${repo}/releases)`);
});
