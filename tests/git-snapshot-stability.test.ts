import { expect, it, vi } from "vitest";
import { type GitResult, GitService } from "../src/runtime/git.js";

it.each([
  { ok: true, stdout: "filter.fixture.clean", stderr: "", exitCode: 0 },
  { ok: true, stdout: "unexpected.key\0", stderr: "", exitCode: 0 },
  { ok: false, stdout: "filter.fixture.clean\0", stderr: "", exitCode: 1 },
  { ok: false, stdout: "", stderr: "config failed", exitCode: 1 },
  { ok: false, stdout: "", stderr: "", exitCode: 2 },
])("does not capture after unsafe filter discovery %j", async (configured) => {
  const git = new GitService();
  const run = vi
    .spyOn(git, "run")
    .mockImplementation(async (_cwd, args): Promise<GitResult> => {
      if (args[0] === "config") return configured;
      return { ok: true, stdout: "true\n", stderr: "", exitCode: 0 };
    });
  await expect(
    git.snapshot("unused-repo", "invalid-config"),
  ).resolves.toBeUndefined();
  expect(run.mock.calls.map(([, args]) => args[0])).toEqual([
    "rev-parse",
    "config",
  ]);
});

it("allows a clean no-match filter result to reach snapshot capture", async () => {
  const git = new GitService();
  const run = vi
    .spyOn(git, "run")
    .mockImplementation(
      async (_cwd, args): Promise<GitResult> =>
        args[0] === "config"
          ? { ok: false, stdout: "", stderr: "", exitCode: 1 }
          : { ok: true, stdout: "true\n", stderr: "", exitCode: 0 },
    );
  const capture = vi.spyOn(git, "worktreeTree").mockResolvedValue(undefined);
  await expect(
    git.snapshot("unused-repo", "no-filters"),
  ).resolves.toBeUndefined();
  expect(capture).toHaveBeenCalledWith("unused-repo", []);
  expect(run).toHaveBeenCalledTimes(2);
});

it("fails closed if the worktree tree changes between snapshot passes", async () => {
  const git = new GitService();
  let writtenTrees = 0;
  const run = vi
    .spyOn(git, "run")
    .mockImplementation(async (_cwd, args): Promise<GitResult> => {
      if (args[0] === "rev-parse")
        return { ok: true, stdout: ".git/index", stderr: "", exitCode: 0 };
      if (args.includes("write-tree")) {
        writtenTrees++;
        return {
          ok: true,
          stdout: writtenTrees === 1 ? "tree-before" : "tree-after",
          stderr: "",
          exitCode: 0,
        };
      }
      return { ok: true, stdout: "", stderr: "", exitCode: 0 };
    });
  await expect(git.worktreeTree("unused-repo")).resolves.toBeUndefined();
  expect(writtenTrees).toBe(2);
  expect(run).toHaveBeenCalledWith(
    "unused-repo",
    expect.arrayContaining(["--renormalize"]),
    120000,
    expect.objectContaining({ GIT_INDEX_FILE: expect.any(String) }),
  );
});
