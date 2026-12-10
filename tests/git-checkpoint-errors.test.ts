import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { GitService } from "../src/runtime/git.js";

it("rejects physically external checkpoint paths before reading or applying them", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-patch-boundary-"),
  );
  const workspace = path.join(root, "workspace");
  const outside = path.join(root, "outside");
  const git = new GitService();
  try {
    await fs.mkdir(workspace);
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, "secret.patch"), "private patch");
    await fs.symlink(
      outside,
      path.join(workspace, "external"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const read = vi.spyOn(fs, "readFile");
    const run = vi.spyOn(git, "run");
    try {
      const rejected = await git.revertCheckpoint(
        workspace,
        path.join(workspace, "external", "secret.patch"),
      );
      expect(rejected).toMatchObject({
        ok: false,
        message: "Checkpoint resolves outside the project",
      });
      expect(read).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
      expect(
        (
          await git.revertCheckpoint(
            workspace,
            path.join(workspace, "external"),
          )
        ).ok,
      ).toBe(false);
    } finally {
      read.mockRestore();
      run.mockRestore();
    }
    const inside = path.join(workspace, "inside");
    await fs.mkdir(inside);
    await fs.writeFile(path.join(inside, "empty.patch"), "");
    await fs.symlink(
      inside,
      path.join(workspace, "alias"),
      process.platform === "win32" ? "junction" : "dir",
    );
    expect(
      (
        await git.revertCheckpoint(
          workspace,
          path.join(workspace, "alias", "empty.patch"),
        )
      ).ok,
    ).toBe(true);
    expect((await git.revertCheckpoint(workspace, inside)).ok).toBe(false);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("uses the captured commit even when HEAD advances before diff", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-checkpoint-base-"),
  );
  const git = new GitService();
  const captured = "a".repeat(40);
  let head = captured;
  const run = vi.spyOn(git, "run").mockImplementation(async (_cwd, args) => {
    if (args[0] === "rev-parse") {
      head = "b".repeat(40);
      return { ok: true, stdout: captured + "\n", stderr: "", exitCode: 0 };
    }
    expect(args).toEqual([
      "diff",
      "--binary",
      "--no-color",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "--output-indicator-new=+",
      "--output-indicator-old=-",
      "--output-indicator-context= ",
      "--no-ext-diff",
      "--no-textconv",
      captured,
      "--",
    ]);
    return {
      ok: true,
      stdout: args.includes("HEAD")
        ? `patch from ${head}`
        : `patch from ${captured}`,
      stderr: "",
      exitCode: 0,
    };
  });
  try {
    const result = await git.checkpoint(root, "head-moved");
    expect(result.ok).toBe(true);
    expect(result.ref).toBe(captured);
    expect(await fs.readFile(result.message, "utf8")).toBe(
      `patch from ${captured}`,
    );
    expect(run).toHaveBeenCalledTimes(2);
  } finally {
    run.mockRestore();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("captures and reverses tracked binary file changes", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-checkpoint-binary-"),
  );
  const git = new GitService();
  const original = Buffer.from([0, 1, 2, 255, 0, 42]);
  const changed = Buffer.from([0, 9, 8, 128, 0, 77, 66]);
  try {
    expect((await git.run(root, ["init", "-q"])).ok).toBe(true);
    await fs.writeFile(path.join(root, "asset.bin"), original);
    expect((await git.run(root, ["add", "asset.bin"])).ok).toBe(true);
    expect(
      (
        await git.run(root, [
          "-c",
          "user.name=Fixture",
          "-c",
          "user.email=fixture@example.test",
          "commit",
          "-qm",
          "binary base",
        ])
      ).ok,
    ).toBe(true);
    await fs.writeFile(path.join(root, "asset.bin"), changed);
    const checkpoint = await git.checkpoint(root, "binary");
    expect(checkpoint.ok).toBe(true);
    expect(await fs.readFile(checkpoint.message, "utf8")).toContain(
      "GIT binary patch",
    );
    expect(await fs.readFile(path.join(root, "asset.bin"))).toEqual(changed);
    const reversed = await git.revertCheckpoint(root, checkpoint.message);
    expect(reversed.ok, reversed.message).toBe(true);
    expect(await fs.readFile(path.join(root, "asset.bin"))).toEqual(original);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("preserves two same-label checkpoints created at the same timestamp", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-checkpoint-collision-"),
  );
  const git = new GitService();
  const clock = vi.spyOn(Date, "now").mockReturnValue(123456789);
  let patchNumber = 0;
  const run = vi.spyOn(git, "run").mockImplementation(async (_cwd, args) => ({
    ok: true,
    stdout: args[0] === "diff" ? `patch-${++patchNumber}` : "a".repeat(40),
    stderr: "",
    exitCode: 0,
  }));
  try {
    const first = await git.checkpoint(root, "same-label");
    const second = await git.checkpoint(root, "same-label");
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(first.message).not.toBe(second.message);
    expect(await fs.readFile(first.message, "utf8")).toBe("patch-1");
    expect(await fs.readFile(second.message, "utf8")).toBe("patch-2");
    expect(await fs.readdir(path.dirname(first.message))).toHaveLength(2);
  } finally {
    clock.mockRestore();
    run.mockRestore();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it.each(["diff fixture failure", ""])(
  "does not publish a failed checkpoint diff (%s)",
  async (stderr) => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-checkpoint-error-"),
    );
    const git = new GitService();
    const run = vi
      .spyOn(git, "run")
      .mockResolvedValueOnce({
        ok: true,
        stdout: "a".repeat(40) + "\n",
        stderr: "",
        exitCode: 0,
      })
      .mockResolvedValueOnce({
        ok: false,
        stdout: "partial patch must not be saved",
        stderr,
        exitCode: 1,
      });
    try {
      const result = await git.checkpoint(root, "failure");
      expect(result.ok).toBe(false);
      expect(result.ref).toBeUndefined();
      expect(result.message).toBe(
        stderr || "Cannot create checkpoint: git diff failed",
      );
      await expect(fs.access(path.join(root, ".tsunami"))).rejects.toThrow();
      expect(run).toHaveBeenCalledTimes(2);
    } finally {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);

it("saves a successful real Git checkpoint diff", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-checkpoint-success-"),
  );
  const git = new GitService();
  try {
    expect((await git.run(root, ["init", "-q"])).ok).toBe(true);
    await fs.writeFile(path.join(root, "file.txt"), "context\noriginal\n");
    expect((await git.run(root, ["add", "file.txt"])).ok).toBe(true);
    expect(
      (
        await git.run(root, [
          "-c",
          "user.name=Fixture",
          "-c",
          "user.email=fixture@example.test",
          "commit",
          "-qm",
          "base",
        ])
      ).ok,
    ).toBe(true);
    await fs.writeFile(path.join(root, "file.txt"), "context\nchanged\n");
    for (const [key, value] of [
      ["color.ui", "always"],
      ["diff.noprefix", "true"],
      ["diff.srcPrefix", "old-custom/"],
      ["diff.dstPrefix", "new-custom/"],
      ["diff.outputIndicatorNew", ">"],
      ["diff.outputIndicatorOld", "<"],
      ["diff.outputIndicatorContext", "!"],
    ])
      expect((await git.run(root, ["config", key!, value!])).ok).toBe(true);
    const result = await git.checkpoint(root, "success");
    expect(result.ok).toBe(true);
    expect(result.ref).toMatch(/^[a-f0-9]{40,64}$/);
    const patch = await fs.readFile(result.message, "utf8");
    expect(patch).toContain("-original");
    expect(patch).toContain("+changed");
    expect(patch).toContain("--- a/file.txt");
    expect(patch).toContain("+++ b/file.txt");
    expect(patch).not.toContain("\u001b[");
    const reversed = await git.revertCheckpoint(root, result.message);
    expect(reversed.ok, reversed.message).toBe(true);
    expect(
      (await fs.readFile(path.join(root, "file.txt"), "utf8")).replaceAll(
        "\r\n",
        "\n",
      ),
    ).toBe("context\noriginal\n");
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
