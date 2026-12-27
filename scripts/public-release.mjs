// Puts the committed files on the local branch public-release as one new commit, with none of the earlier history.
// Links to code at an old commit become links to the same files in that branch, moved to where those lines are now.
// Links to pull requests, runs and commits keep only their words: a new repository doesn't have them. The owner's preferences in AGENTS.md stay out.
//   node scripts/public-release.mjs "Tabside 0.1.0"
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";

const BRANCH = "public-release";
const LINK = /https:\/\/github\.com\/rpp5501\/ai-side-panel\/blob\/([0-9a-f]{40})\/([^)"\s#]+)(?:#L(\d+)(?:-L(\d+))?)?/g;

/** Where a line of the old file is in the new one, from the headers of `git diff -U0`. A removed line goes to the nearest one left. */
export function moveLine(line, hunks) {
  let shift = 0;
  for (const [, oldStart, oldCount = "1", newStart, newCount = "1"] of hunks) {
    const start = Number(oldStart), count = Number(oldCount), added = Number(newCount);
    if (count ? line < start : line <= start) break;
    if (line < start + count) return Number(newStart) + Math.max(0, Math.min(line - start, added - 1));
    shift += added - count;
  }
  return line + shift;
}

/** The text without the owner's own section and without links to what only the old repository has. */
export function forPublic(text) {
  return text.replace(/\n## Working with the project owner\n[\s\S]*?(?=\n## |$)/, "")
    .replace(/\[([^\]]+)\]\(https:\/\/github\.com\/rpp5501\/ai-side-panel\/(?:pull|actions\/runs|commit)\/[^)]*\)/g, "$1");
}

function main(message) {
  const root = join(fileURLToPath(import.meta.url), "../..");
  const dir = mkdtempSync(join(tmpdir(), "public-release-"));
  const git = (args, options) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28, env: { ...process.env, GIT_INDEX_FILE: join(dir, "index") }, ...options });
  try {
    const names = git(["grep", "-hioE", String.raw`[\\/]Users[\\/]+[a-z0-9._-]+`, "HEAD"]).split("\n").filter(Boolean).filter((path) => !/[\\/](you|me)$/i.test(path));
    if (names.length) throw new Error(`A Windows user name is in the files: ${[...new Set(names)].join(", ")}`);
    const files = new Set(git(["ls-tree", "-r", "--name-only", "HEAD"]).trim().split("\n"));
    const seen = new Map();
    const hunks = (commit, path) => {
      const id = `${commit}:${path}`;
      if (!seen.has(id)) seen.set(id, [...git(["diff", "-U0", commit, "HEAD", "--", path]).matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)]);
      return seen.get(id);
    };
    git(["read-tree", "HEAD"]);
    for (const file of git(["grep", "-lE", "ai-side-panel/(blob/[0-9a-f]{40}|pull|actions/runs|commit)/|^## Working with the project owner", "HEAD", "--", "*.md"]).trim().split("\n").map((f) => f.slice("HEAD:".length))) {
      const text = forPublic(git(["show", `HEAD:${file}`])).replace(new RegExp(String.raw`(?::(\d+)(?:-(\d+))?\]\()?${LINK.source}`, "g"), (_, shownFrom, shownTo, commit, path, from, to) => {
        if (!files.has(path)) throw new Error(`${file} links to ${path}, which is gone`);
        const [a, b] = [from, to].map((n) => n && moveLine(Number(n), hunks(commit, path)));
        const label = shownFrom ? `:${a}${shownTo ? `-${b}` : ""}](` : "";
        return `${label}${posix.relative(posix.dirname(file), path)}${a ? `#L${a}` : ""}${b ? `-L${b}` : ""}`;
      });
      const blob = git(["hash-object", "-w", "--stdin"], { input: text }).trim();
      git(["update-index", "--cacheinfo", `100644,${blob},${file}`]);
    }
    const tree = git(["write-tree"]).trim();
    const earlier = git(["for-each-ref", "--format=%(objectname)", `refs/heads/${BRANCH}`]).trim();
    const commit = git(["commit-tree", tree, ...(earlier ? ["-p", earlier] : []), "-m", message]).trim();
    git(["update-ref", `refs/heads/${BRANCH}`, commit]);
    console.log(`${BRANCH} is now ${commit}. Send it with: git push origin ${BRANCH}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('Give the commit a message, such as "Tabside 0.1.0"');
  main(process.argv[2]);
}
