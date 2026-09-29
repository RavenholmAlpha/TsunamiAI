import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { GitService } from "../src/runtime/git.js";

const git = new GitService();
const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await fs.rm(dir, { recursive: true, force: true });
});

async function repo(commit: boolean): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-snap-"));
  dirs.push(dir);
  await git.run(dir, ["init", "-q"]);
  await fs.writeFile(path.join(dir, ".gitignore"), "ignored.log\n");
  await fs.writeFile(path.join(dir, "tracked.txt"), "v1\n");
  if (commit) {
    await git.run(dir, ["add", "-A"]);
    await git.run(dir, [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "-q",
      "-m",
      "init",
    ]);
  }
  return dir;
}

const read = (dir: string, file: string) =>
  fs.readFile(path.join(dir, file), "utf8");
const exists = (dir: string, file: string) =>
  fs.access(path.join(dir, file)).then(
    () => true,
    () => false,
  );

describe("git working-tree snapshots", () => {
  it("restores tracked edits and untracked files and removes new files", async () => {
    const dir = await repo(true);
    await fs.writeFile(path.join(dir, "untracked.txt"), "keep me\n");
    await fs.writeFile(path.join(dir, "tracked.txt"), "dirty\n");
    const indexBefore = await git.run(dir, ["diff", "--cached", "--name-only"]);

    const snap = await git.snapshot(dir, "run-1");
    expect(snap?.ref).toBe("refs/tsunami/checkpoints/run-1");
    // Snapshotting must not stage anything in the user's index.
    const indexAfter = await git.run(dir, ["diff", "--cached", "--name-only"]);
    expect(indexAfter.stdout).toBe(indexBefore.stdout);

    // Simulate an agent run.
    await fs.writeFile(path.join(dir, "tracked.txt"), "agent edit\n");
    await fs.writeFile(path.join(dir, "untracked.txt"), "overwritten\n");
    await fs.writeFile(path.join(dir, "created.txt"), "new\n");
    await fs.writeFile(path.join(dir, "ignored.log"), "log\n");

    const result = await git.restoreSnapshot(dir, snap!.ref);
    expect(result.ok).toBe(true);
    expect(result.removed).toEqual(["created.txt"]);
    expect(await read(dir, "tracked.txt")).toBe("dirty\n");
    expect(await read(dir, "untracked.txt")).toBe("keep me\n");
    expect(await exists(dir, "created.txt")).toBe(false);
    // Ignored files were never captured and are left alone.
    expect(await exists(dir, "ignored.log")).toBe(true);
  });

  it("snapshots a repository with no commits yet", async () => {
    const dir = await repo(false);
    const snap = await git.snapshot(dir, "unborn");
    expect(snap).toBeDefined();
    await fs.writeFile(path.join(dir, "tracked.txt"), "changed\n");
    const result = await git.restoreSnapshot(dir, snap!.ref);
    expect(result.ok).toBe(true);
    expect(await read(dir, "tracked.txt")).toBe("v1\n");
  });

  it("refuses refs outside the checkpoint namespace and non-repos", async () => {
    const dir = await repo(true);
    expect((await git.restoreSnapshot(dir, "refs/heads/master")).ok).toBe(
      false,
    );
    const plain = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-plain-"));
    dirs.push(plain);
    expect(await git.snapshot(plain, "x")).toBeUndefined();
  });
});
