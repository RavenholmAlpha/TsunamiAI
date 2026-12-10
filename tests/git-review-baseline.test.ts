import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { GitService } from "../src/runtime/git.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

it("reviews committed, staged, unstaged and untracked changes against a stable baseline without modifying the index", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-review-tree-"));
  roots.push(root);
  const git = new GitService();
  const run = async (args: string[]) => {
    const result = await git.run(root, args);
    expect(result.ok, result.stderr).toBe(true);
    return result.stdout;
  };
  await run(["init", "-q"]);
  await run(["config", "user.name", "Fixture"]);
  await run(["config", "user.email", "fixture@example.invalid"]);
  await run(["config", "core.autocrlf", "false"]);
  await fs.writeFile(path.join(root, "tracked.txt"), "original\n");
  await fs.writeFile(path.join(root, ".gitignore"), "ignored.txt\n");
  await run(["add", "."]);
  await run(["commit", "-qm", "initial"]);
  const baseline = await git.worktreeTree(root);
  await fs.writeFile(path.join(root, "committed.txt"), "committed-change\n");
  await run(["add", "committed.txt"]);
  await run(["commit", "-qm", "worker commit"]);
  await fs.writeFile(path.join(root, "staged.txt"), "staged-change\n");
  await run(["add", "staged.txt"]);
  await fs.writeFile(path.join(root, "tracked.txt"), "unstaged-change\n");
  await fs.writeFile(path.join(root, "untracked.txt"), "untracked-change\n");
  await fs.writeFile(path.join(root, "ignored.txt"), "not-evidence\n");
  const status = await run(["status", "--porcelain"]);
  const before = await fs.readFile(path.join(root, ".git", "index"));
  const review = await git.diffFromBaseline(root, baseline);
  expect(review.ok, review.stderr).toBe(true);
  for (const marker of [
    "committed-change",
    "staged-change",
    "unstaged-change",
    "untracked-change",
  ])
    expect(review.stdout).toContain(marker);
  expect(review.stdout).not.toContain("not-evidence");
  expect(await fs.readFile(path.join(root, ".git", "index"))).toEqual(before);
  expect(await run(["status", "--porcelain"])).toBe(status);
  expect((await git.diffFromBaseline(root, undefined)).ok).toBe(false);
  expect((await git.diffFromBaseline(root, "--output=unsafe")).ok).toBe(false);
});
