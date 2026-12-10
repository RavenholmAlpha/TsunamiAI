import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { GitService } from "../src/runtime/git.js";

it("respects repository pre-commit hooks instead of bypassing user policy", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-git-user-hook-"),
  );
  const git = new GitService();
  try {
    expect((await git.run(root, ["init", "-q"])).ok).toBe(true);
    expect((await git.run(root, ["config", "user.name", "Fixture"])).ok).toBe(
      true,
    );
    expect(
      (await git.run(root, ["config", "user.email", "fixture@example.test"]))
        .ok,
    ).toBe(true);
    await fs.writeFile(path.join(root, "file.txt"), "fixture\n");
    expect((await git.run(root, ["add", "."])).ok).toBe(true);
    const hook = path.join(root, ".git", "hooks", "pre-commit");
    expect(
      (await git.run(root, ["config", "core.hooksPath", path.dirname(hook)]))
        .ok,
    ).toBe(true);
    const stagedBefore = await git.run(root, ["ls-files", "--stage"]);
    expect(stagedBefore.ok).toBe(true);
    await fs.writeFile(hook, "#!/bin/sh\necho policy-denied >&2\nexit 1\n");
    await fs.chmod(hook, 0o755);
    const result = await git.run(root, ["commit", "-m", "must be denied"]);
    expect(result.ok).toBe(false);
    expect(result.stderr).toContain("policy-denied");
    expect((await git.run(root, ["rev-parse", "--verify", "HEAD"])).ok).toBe(
      false,
    );
    const stagedAfter = await git.run(root, ["ls-files", "--stage"]);
    expect(stagedAfter.ok).toBe(true);
    expect(stagedAfter.stdout).toBe(stagedBefore.stdout);
    expect(await fs.readFile(path.join(root, "file.txt"), "utf8")).toBe(
      "fixture\n",
    );
    await fs.writeFile(hook, "#!/bin/sh\nexit 0\n");
    const accepted = await git.run(root, ["commit", "-m", "policy permits"]);
    expect(accepted.ok, accepted.stderr).toBe(true);
    expect((await git.run(root, ["rev-parse", "--verify", "HEAD"])).ok).toBe(
      true,
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
