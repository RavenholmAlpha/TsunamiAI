import fs from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { acquireGitOperationLock } from "../src/runtime/git-operation-lock.js";
import { git, setup } from "./subagent-fixture.js";

it("serializes separate processes and linked worktrees through the common Git directory", async () => {
  const env = await setup();
  const worktree = path.join(env.dataDir, "operation-lock-worktree");
  await fs.mkdir(path.dirname(worktree), { recursive: true });
  await git(env.repo, ["worktree", "add", "--detach", worktree, "HEAD"]);
  const release = await acquireGitOperationLock(env.repo);
  try {
    await expect(acquireGitOperationLock(worktree)).rejects.toThrow(
      /another process/i,
    );
  } finally {
    await release();
  }
  const releaseFromWorktree = await acquireGitOperationLock(worktree);
  await releaseFromWorktree();
});

it("does not remove another process lock and surfaces abandoned lock state for inspection", async () => {
  const env = await setup();
  const common = (
    await git(env.repo, ["rev-parse", "--git-common-dir"])
  ).trim();
  const lock = path.resolve(env.repo, common, "tsunami-operation.lock");
  const lockRecord = {
    pid: 424242,
    token: "other-owner",
    acquiredAt: new Date().toISOString(),
  };
  await fs.writeFile(lock, JSON.stringify(lockRecord));
  await expect(acquireGitOperationLock(env.repo)).rejects.toThrow(/pid=424242/);
  await expect(acquireGitOperationLock(env.repo)).rejects.toThrow(
    new RegExp(path.basename(common)),
  );
  expect(JSON.parse(await fs.readFile(lock, "utf8")).token).toBe("other-owner");
});
