import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  diffStats,
  hunkPatch,
  parseFileDiff,
  sideBySide,
  unifiedLines,
} from "../src/renderer/diffModel.js";
import {
  buildFileTree,
  parseGitLog,
  parseGitStatus,
} from "../src/renderer/gitUtils.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs)
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" });

describe("diff model", () => {
  it("pairs changed lines side by side with line numbers", () => {
    const diff = parseFileDiff(
      "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n",
    );
    expect(diff.hunks).toHaveLength(1);
    const rows = sideBySide(diff.hunks[0]!);
    expect(rows[1]).toEqual({
      left: { num: 2, text: "b", kind: "del" },
      right: { num: 2, text: "B", kind: "add" },
    });
    expect(rows[2]?.left?.num).toBe(3);
  });

  it("stages exactly one hunk with git apply --cached", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-hunk-"));
    dirs.push(dir);
    git(dir, "init", "-q");
    git(dir, "config", "user.email", "t@t");
    git(dir, "config", "user.name", "t");
    git(dir, "config", "core.autocrlf", "false");
    const lines = Array.from({ length: 30 }, (_, i) => `line${i}`);
    await fs.writeFile(path.join(dir, "f.txt"), `${lines.join("\n")}\n`);
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "init");
    lines[1] = "CHANGED-TOP";
    lines[28] = "CHANGED-BOTTOM";
    await fs.writeFile(path.join(dir, "f.txt"), `${lines.join("\n")}\n`);
    const diff = parseFileDiff(git(dir, "diff", "--", "f.txt"));
    expect(diff.hunks).toHaveLength(2);
    const patchFile = path.join(dir, "..", `${path.basename(dir)}.patch`);
    await fs.writeFile(patchFile, hunkPatch(diff, 0));
    git(dir, "apply", "--cached", "--recount", patchFile);
    await fs.rm(patchFile);
    const staged = git(dir, "diff", "--cached");
    expect(staged).toContain("+CHANGED-TOP");
    expect(staged).not.toContain("CHANGED-BOTTOM");
  });

  it("computes unified dual line numbers and diff stats", () => {
    const diff = parseFileDiff(
      "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -10,3 +10,4 @@\n ctx\n-old\n+new1\n+new2\n end\n",
    );
    expect(diffStats(diff)).toEqual({ added: 2, removed: 1, hunks: 1 });
    const rows = unifiedLines(diff.hunks[0]!);
    expect(rows[0]).toMatchObject({ oldNum: 10, newNum: 10, kind: "ctx" });
    expect(rows[1]).toMatchObject({ oldNum: 11, kind: "del" });
    expect(rows[1]?.newNum).toBeUndefined();
    expect(rows[2]).toMatchObject({ newNum: 11, kind: "add" });
    expect(rows[2]?.oldNum).toBeUndefined();
    expect(rows[3]).toMatchObject({ newNum: 12, kind: "add" });
    expect(rows[4]).toMatchObject({ oldNum: 12, newNum: 13, kind: "ctx" });
  });

  it("parses conflicts, extended log metadata, and builds compact folder trees", () => {
    const status = parseGitStatus(
      [
        "## main...origin/main [ahead 2, behind 1]",
        "UU src/a/b/conflict.ts",
        "M  src/renderer/ui/Slider.tsx",
        " M src/renderer/ui/Switch.tsx",
      ].join("\n"),
    );
    expect(status.ahead).toBe(2);
    expect(status.behind).toBe(1);
    expect(status.conflictFiles.map((f) => f.path)).toEqual([
      "src/a/b/conflict.ts",
    ]);
    const tree = buildFileTree([
      ...status.stagedFiles,
      ...status.unstagedFiles,
    ]);
    expect(tree).toHaveLength(1);
    expect(tree[0]?.label).toBe("src/renderer/ui");
    expect(tree[0]?.children.map((c) => c.label)).toEqual([
      "Slider.tsx",
      "Switch.tsx",
    ]);

    const log = parseGitLog(
      "a1b2c3d|Alice|feat: test| (HEAD -> main, origin/main, tag: v1.0)|5 minutes ago|a1b2c3d0000",
    );
    expect(log[0]).toMatchObject({
      hash: "a1b2c3d",
      fullHash: "a1b2c3d0000",
      relativeDate: "5 minutes ago",
      branchName: "main",
      upstreamName: "origin/main",
      tags: ["v1.0"],
    });
  });
});
