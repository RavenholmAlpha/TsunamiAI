import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { GitService } from "../src/runtime/git.js";

const exists = async (target: string) =>
  fs.access(target).then(
    () => true,
    () => false,
  );

it("does not execute configured clean/process filters during raw snapshot capture", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-git-filter-"));
  const helper = path.join(root, "clean-filter.cjs");
  const marker = path.join(root, "filter-ran.txt");
  const git = new GitService();
  try {
    expect((await git.run(root, ["init", "-q"])).ok).toBe(true);
    await fs.writeFile(
      helper,
      `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran"); process.stdout.write("normalized\\n");`,
    );
    expect(
      (
        await git.run(root, [
          "config",
          "filter.fixture.clean",
          `node "${helper.replaceAll("\\", "/")}"`,
        ])
      ).ok,
    ).toBe(true);
    expect(
      (
        await git.run(root, [
          "config",
          "filter.fixture.process",
          `node "${helper.replaceAll("\\", "/")}"`,
        ])
      ).ok,
    ).toBe(true);
    expect(
      (
        await git.run(root, [
          "config",
          "filter.fixture.smudge",
          `node "${helper.replaceAll("\\", "/")}"`,
        ])
      ).ok,
    ).toBe(true);
    await fs.writeFile(
      path.join(root, ".gitattributes"),
      "*.fixture filter=fixture\n",
    );
    await fs.writeFile(path.join(root, "tracked.fixture"), "raw bytes\n");

    const tree = await git.worktreeTree(root);
    expect(tree).toBeTruthy();
    const raw = await git.run(root, ["show", `${tree}:tracked.fixture`]);
    expect(raw.stdout).toBe("raw bytes\n");
    expect(await exists(marker)).toBe(false);

    expect(
      (await git.run(root, ["config", "filter.fixture.required", "true"])).ok,
    ).toBe(true);
    const snapshot = await git.snapshot(root, "filter-raw");
    expect(snapshot).toBeDefined();
    expect(snapshot?.filtersBypassed).toBe(true);
    expect(await exists(marker)).toBe(false);
    await fs.writeFile(path.join(root, "tracked.fixture"), "later edit\\n");
    const restored = await git.restoreSnapshot(root, snapshot!.ref, "back");
    expect(restored.ok).toBe(true);
    expect(await fs.readFile(path.join(root, "tracked.fixture"), "utf8")).toBe(
      "raw bytes\n",
    );
    expect(await exists(marker)).toBe(false);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("does not execute repository-configured fsmonitor, external diff, or textconv helpers", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-git-helper-"));
  const helper = path.join(root, "git-helper.cjs");
  const marker = path.join(root, "helper-ran.txt");
  const git = new GitService();
  try {
    await fs.writeFile(
      helper,
      `require("node:fs").writeFileSync(${JSON.stringify(marker)}, process.argv.slice(2).join(" "));`,
    );
    expect((await git.run(root, ["init", "-q"])).ok).toBe(true);
    expect(
      (
        await git.run(root, [
          "config",
          "core.fsmonitor",
          `node "${helper.replaceAll("\\", "/")}"`,
        ])
      ).ok,
    ).toBe(true);
    expect(
      (
        await git.run(root, [
          "config",
          "diff.external",
          `node "${helper.replaceAll("\\", "/")}"`,
        ])
      ).ok,
    ).toBe(true);
    const textconv = `node "${helper.replaceAll("\\", "/")}"`;
    expect(
      (await git.run(root, ["config", "diff.fixture.textconv", textconv])).ok,
    ).toBe(true);
    await fs.writeFile(
      path.join(root, ".gitattributes"),
      "*.fixture diff=fixture\n",
    );
    await fs.writeFile(path.join(root, "file.txt"), "fixture\n");
    await fs.writeFile(path.join(root, "file.fixture"), "fixture\n");

    expect((await git.status(root)).ok).toBe(true);
    expect((await git.diff(root)).ok).toBe(true);
    expect(await exists(marker)).toBe(false);
    expect((await git.run(root, ["add", "file.txt"])).ok).toBe(true);
    const commit = await git.run(root, [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.test",
      "commit",
      "-m",
      "fixture",
    ]);
    expect(commit.ok, commit.stderr).toBe(true);
    expect(await exists(marker)).toBe(false);
    expect((await git.run(root, ["add", "file.fixture"])).ok).toBe(true);
    await fs.writeFile(path.join(root, "file.fixture"), "modified fixture\n");
    const converted = await git.run(root, [
      "diff",
      "--no-ext-diff",
      "--textconv",
      "--",
      "file.fixture",
    ]);
    expect(converted.ok, converted.stderr).toBe(true);
    expect(await exists(marker)).toBe(true);
    await fs.unlink(marker);
    const protectedDiff = await git.diff(root);
    expect(protectedDiff.ok, protectedDiff.stderr).toBe(true);
    expect(protectedDiff.stdout).toContain("+modified fixture");
    expect(await exists(marker)).toBe(false);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("preserves repository pre-commit and post-merge hooks", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-git-hooks-"));
  const hooks = path.join(root, ".git", "hooks");
  const marker = path.join(root, ".git", "hook-ran.txt");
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
    expect((await git.run(root, ["config", "core.hooksPath", hooks])).ok).toBe(
      true,
    );
    for (const name of ["pre-commit", "post-merge"]) {
      const hook = `#!/bin/sh\nprintf '${name}\\n' >> '${marker.replaceAll("\\", "/")}'\n`;
      const file = path.join(hooks, name);
      await fs.writeFile(file, hook);
      await fs.chmod(file, 0o755);
    }
    await fs.writeFile(path.join(root, "base.txt"), "base\n");
    expect((await git.run(root, ["add", "."])).ok).toBe(true);
    expect((await git.run(root, ["commit", "-m", "base"])).ok).toBe(true);
    const base = (
      await git.run(root, ["branch", "--show-current"])
    ).stdout.trim();
    expect((await git.run(root, ["switch", "-c", "fixture-feature"])).ok).toBe(
      true,
    );
    await fs.writeFile(path.join(root, "feature.txt"), "feature\n");
    expect((await git.run(root, ["add", "."])).ok).toBe(true);
    expect((await git.run(root, ["commit", "-m", "feature"])).ok).toBe(true);
    expect((await git.run(root, ["switch", base])).ok).toBe(true);
    await fs.writeFile(path.join(root, "main.txt"), "main\n");
    expect((await git.run(root, ["add", "."])).ok).toBe(true);
    expect((await git.run(root, ["commit", "-m", "main"])).ok).toBe(true);
    expect((await git.merge(root, "fixture-feature")).ok).toBe(true);
    const executed = await fs.readFile(marker, "utf8");
    expect(executed).toContain("pre-commit");
    expect(executed).toContain("post-merge");
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
