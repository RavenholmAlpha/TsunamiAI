import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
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
  it("keeps temporary index data owner-only and leaves the user's index unchanged", async () => {
    const dir = await repo(true);
    await fs.writeFile(path.join(dir, "tracked.txt"), "dirty snapshot\n");
    const indexBefore = await fs.readFile(path.join(dir, ".git", "index"));
    const original = git.run.bind(git);
    const observations: Array<{ directoryMode: number; indexMode?: number }> =
      [];
    const spy = vi
      .spyOn(git, "run")
      .mockImplementation(async (cwd, args, timeout, env) => {
        if (env?.GIT_INDEX_FILE) {
          const directory = path.dirname(env.GIT_INDEX_FILE);
          const directoryStat = await fs.stat(directory);
          const indexStat = await fs
            .stat(env.GIT_INDEX_FILE)
            .catch(() => undefined);
          observations.push({
            directoryMode: directoryStat.mode,
            ...(indexStat ? { indexMode: indexStat.mode } : {}),
          });
        }
        return original(cwd, args, timeout, env);
      });
    try {
      expect(await git.worktreeTree(dir)).toBeTruthy();
      expect(observations.length).toBeGreaterThan(0);
      if (process.platform !== "win32") {
        for (const observation of observations) {
          expect(observation.directoryMode & 0o077).toBe(0);
          if (observation.indexMode !== undefined)
            expect(observation.indexMode & 0o077).toBe(0);
        }
      }
      expect(await fs.readFile(path.join(dir, ".git", "index"))).toEqual(
        indexBefore,
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("restores tracked edits and untracked files and removes new files", async () => {
    const dir = await repo(true);
    await fs.writeFile(path.join(dir, "untracked.txt"), "keep me\n");
    await fs.writeFile(path.join(dir, "tracked.txt"), "dirty\n");
    const indexBefore = await git.run(dir, ["diff", "--cached", "--name-only"]);

    const configuredFilters = await git.run(dir, [
      "config",
      "--name-only",
      "--get-regexp",
      "^filter\\..*\\.(clean|process|smudge)$",
    ]);
    const expectedFiltersBypassed =
      configuredFilters.ok &&
      configuredFilters.stdout.split(/\r?\n/).some((line) => line.trim());
    const snap = await git.snapshot(dir, "run-1");
    expect(snap?.ref).toBe("refs/tsunami/checkpoints/run-1");
    expect(snap?.filtersBypassed ?? false).toBe(
      Boolean(expectedFiltersBypassed),
    );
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

  it.each([false, true])(
    "keeps tracked ignored files with split index=%s",
    async (splitIndex) => {
      const dir = await repo(true);
      await fs.appendFile(
        path.join(dir, ".gitignore"),
        "tracked.txt\nforced.txt\n",
      );
      await fs.writeFile(path.join(dir, "tracked.txt"), "tracked dirty\n");
      await fs.writeFile(path.join(dir, "forced.txt"), "forced dirty\n");
      await fs.writeFile(path.join(dir, "ignored.log"), "never capture\n");
      expect((await git.run(dir, ["add", "-f", "forced.txt"])).ok).toBe(true);
      if (splitIndex)
        expect((await git.run(dir, ["update-index", "--split-index"])).ok).toBe(
          true,
        );
      const before = await fs.readFile(path.join(dir, ".git", "index"));
      const snap = await git.snapshot(dir, "tracked-ignored");
      expect(snap).toBeDefined();
      expect(await fs.readFile(path.join(dir, ".git", "index"))).toEqual(
        before,
      );
      const tree = await git.run(dir, [
        "ls-tree",
        "-r",
        "--name-only",
        snap!.commit,
      ]);
      expect(tree.stdout).toContain("tracked.txt");
      expect(tree.stdout).toContain("forced.txt");
      expect(tree.stdout).not.toContain("ignored.log");
      await fs.writeFile(path.join(dir, "tracked.txt"), "agent overwrite\n");
      await fs.writeFile(path.join(dir, "forced.txt"), "agent overwrite\n");
      expect((await git.restoreSnapshot(dir, snap!.ref)).ok).toBe(true);
      expect(await read(dir, "tracked.txt")).toBe("tracked dirty\n");
      expect(await read(dir, "forced.txt")).toBe("forced dirty\n");
      expect(await read(dir, "ignored.log")).toBe("never capture\n");
    },
  );

  it("preserves unchanged CRLF working files when the index contains normalized LF", async () => {
    const dir = await repo(true);
    expect((await git.run(dir, ["config", "core.autocrlf", "true"])).ok).toBe(
      true,
    );
    await fs.writeFile(path.join(dir, "tracked.txt"), "windows\r\nline\r\n");
    expect((await git.run(dir, ["add", "tracked.txt"])).ok).toBe(true);
    const snap = await git.snapshot(dir, "raw-crlf");
    expect(snap).toBeDefined();
    expect(
      (await git.run(dir, ["show", `${snap!.commit}:tracked.txt`])).stdout,
    ).toBe("windows\r\nline\r\n");
    await git.run(dir, ["status", "--porcelain"]);
    await fs.writeFile(path.join(dir, "unrelated.txt"), "other\n");
    await git.run(dir, ["add", "unrelated.txt"]);
    const diff = await git.diffFromBaseline(dir, snap!.commit);
    expect(diff.ok, diff.stderr).toBe(true);
    expect(diff.stdout).not.toContain("tracked.txt");
    await fs.writeFile(path.join(dir, "tracked.txt"), "overwritten\n");
    expect((await git.restoreSnapshot(dir, snap!.ref)).ok).toBe(true);
    expect(await read(dir, "tracked.txt")).toBe("windows\r\nline\r\n");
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
