import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  hunkPatch,
  parseFileDiff,
  sideBySide,
} from "../src/renderer/diffModel.js";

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
});
