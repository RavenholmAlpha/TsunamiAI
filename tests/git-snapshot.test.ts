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
    const observations: Array<{ directory: string; mode: number }> = [];
    const spy = vi
      .spyOn(git, "run")
      .mockImplementation(async (cwd, args, timeout, env) => {
        if (env?.GIT_INDEX_FILE) {
          const directory = path.dirname(env.GIT_INDEX_FILE);
          observations.push({
            directory,
            mode: (await fs.stat(directory)).mode,
          });
        }
        return original(cwd, args, timeout, env);
      });
    try {
      expect(await git.worktreeTree(dir)).toBeTruthy();
      expect(observations.length).toBeGreaterThan(0);
      // Git replaces the index file and gives the new one the usual mode, so
      // its private folder is what keeps other users out, from start to end.
      for (const { directory, mode } of observations) {
        expect(directory).toBe(observations[0]!.directory);
        if (process.platform !== "win32") expect(mode & 0o077).toBe(0);
      }
      await expect(fs.stat(observations[0]!.directory)).rejects.toThrow(
        /ENOENT/,
      );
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

    const result = await git.restoreSnapshot(dir, snap!.ref, "before");
    expect(result.ok).toBe(true);
    expect(result.removed).toEqual(["created.txt"]);
    expect(await read(dir, "tracked.txt")).toBe("dirty\n");
    expect(await read(dir, "untracked.txt")).toBe("keep me\n");
    expect(await exists(dir, "created.txt")).toBe(false);
    // Ignored files were never captured and are left alone.
    expect(await exists(dir, "ignored.log")).toBe(true);
  });

  it("leaves the rest of the repository alone if the project is a subfolder", async () => {
    const dir = await repo(true);
    const project = path.join(dir, "论文");
    await fs.mkdir(project);
    await fs.writeFile(path.join(project, "text.md"), "v1\n");
    // Ignored, so no snapshot has a copy of it.
    await fs.writeFile(path.join(dir, ".gitignore"), "/论文/results.csv\n");
    await fs.writeFile(path.join(project, "results.csv"), "measured\n");
    const snap = await git.snapshot(project, "run-sub");

    await fs.writeFile(path.join(project, "text.md"), "agent edit\n");
    await fs.writeFile(path.join(project, "created.md"), "new\n");
    await fs.writeFile(path.join(dir, "results.csv"), "other work\n");
    await fs.writeFile(path.join(dir, "tracked.txt"), "other work\n");

    expect(await git.restoreSnapshot(project, snap!.ref, "back")).toMatchObject(
      { ok: true, removed: ["created.md"], restored: ["text.md"] },
    );
    expect(await read(project, "text.md")).toBe("v1\n");
    expect(await exists(project, "created.md")).toBe(false);
    expect(await read(project, "results.csv")).toBe("measured\n");
    expect(await read(dir, "results.csv")).toBe("other work\n");
    expect(await read(dir, "tracked.txt")).toBe("other work\n");
  });

  it("can give back everything that a restore took away", async () => {
    const dir = await repo(true);
    const snap = await git.snapshot(dir, "run-undo");
    await fs.writeFile(path.join(dir, "tracked.txt"), "an hour of writing\n");
    await fs.writeFile(path.join(dir, "我的笔记.md"), "my own notes\n");

    const away = await git.restoreSnapshot(dir, snap!.ref, "before-rewind");
    expect(away).toMatchObject({
      ok: true,
      removed: ["我的笔记.md"],
      restored: ["tracked.txt"],
      backup: "refs/tsunami/checkpoints/before-rewind",
    });
    expect(await exists(dir, "我的笔记.md")).toBe(false);

    await git.restoreSnapshot(dir, away.backup!, "before-undo");
    expect(await read(dir, "tracked.txt")).toBe("an hour of writing\n");
    expect(await read(dir, "我的笔记.md")).toBe("my own notes\n");
  });

  it.skipIf(process.platform === "win32")(
    "changes nothing if the present files cannot be saved first",
    async () => {
      const dir = await repo(true);
      const snap = await git.snapshot(dir, "run-unsaved");
      await fs.writeFile(path.join(dir, "tracked.txt"), "agent edit\n");
      await fs.writeFile(path.join(dir, "secret.md"), "mine\n", { mode: 0 });

      const result = await git.restoreSnapshot(dir, snap!.ref, "before-rewind");
      expect(result).toMatchObject({ ok: false, removed: [], restored: [] });
      expect(await read(dir, "tracked.txt")).toBe("agent edit\n");
      expect(await exists(dir, "secret.md")).toBe(true);
    },
  );

  it("keeps a repository that was put into the project", async () => {
    const dir = await repo(true);
    const snap = await git.snapshot(dir, "run-nested");
    await fs.writeFile(path.join(dir, "tracked.txt"), "agent edit\n");
    await fs.rename(await repo(true), path.join(dir, "cloned"));

    expect(await git.restoreSnapshot(dir, snap!.ref, "back")).toMatchObject({
      ok: true,
      removed: [],
    });
    expect(await read(dir, "tracked.txt")).toBe("v1\n");
    expect(await read(dir, "cloned/tracked.txt")).toBe("v1\n");
  });

  it("leaves the library, the run records and the reports of the project alone", async () => {
    const dir = await repo(true);
    await fs.writeFile(path.join(dir, "mathskill.json"), "{}\n");
    const snap = await git.snapshot(dir, "run-library");
    const own = ["catalog", "sources", "data/lancedb", "runs/reports"];
    for (const folder of [...own, "data"]) {
      await fs.mkdir(path.join(dir, folder), { recursive: true });
      await fs.writeFile(path.join(dir, folder, "new.json"), "{}\n");
    }

    expect(await git.restoreSnapshot(dir, snap!.ref, "back")).toMatchObject({
      ok: true,
      removed: ["data/new.json"],
    });
    for (const folder of own)
      expect(await exists(dir, `${folder}/new.json`), folder).toBe(true);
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
      expect((await git.restoreSnapshot(dir, snap!.ref, "before")).ok).toBe(
        true,
      );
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
    expect((await git.restoreSnapshot(dir, snap!.ref, "before")).ok).toBe(true);
    expect(await read(dir, "tracked.txt")).toBe("windows\r\nline\r\n");
  });

  it("snapshots a repository with no commits yet", async () => {
    const dir = await repo(false);
    const snap = await git.snapshot(dir, "unborn");
    expect(snap).toBeDefined();
    await fs.writeFile(path.join(dir, "tracked.txt"), "changed\n");
    const result = await git.restoreSnapshot(dir, snap!.ref, "before");
    expect(result.ok).toBe(true);
    expect(await read(dir, "tracked.txt")).toBe("v1\n");
  });

  it("refuses refs outside the checkpoint namespace and non-repos", async () => {
    const dir = await repo(true);
    expect(
      (await git.restoreSnapshot(dir, "refs/heads/master", "before")).ok,
    ).toBe(false);
    const plain = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-plain-"));
    dirs.push(plain);
    expect(await git.snapshot(plain, "x")).toBeUndefined();
  });
});
