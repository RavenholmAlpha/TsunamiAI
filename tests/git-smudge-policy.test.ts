import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { GitService } from "../src/runtime/git.js";

it("preserves spaced and dotted filter names when discovering snapshot overrides", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-filter-key-"));
  const git = new GitService();
  const filter = "fixture name.with.dots";
  try {
    expect((await git.run(root, ["init", "-q"])).ok).toBe(true);
    const configured = await git.run(root, [
      "config",
      `filter.${filter}.clean`,
      "unused-filter-command",
    ]);
    expect(configured.ok, configured.stderr).toBe(true);
    await fs.writeFile(path.join(root, "file.txt"), "raw\n");
    const commands: string[][] = [];
    const originalRun = git.run.bind(git);
    git.run = async (...args) => {
      commands.push(args[1]);
      return originalRun(...args);
    };
    const snapshot = await git.snapshot(root, "special-key");
    expect(snapshot).toBeDefined();
    const captures = commands.filter(
      (args) => args.includes("add") || args.includes("write-tree"),
    );
    expect(captures).toHaveLength(6);
    for (const args of captures) {
      expect(args).toContain(`filter.${filter}.clean=`);
      expect(args).toContain(`filter.${filter}.process=`);
      expect(args).toContain(`filter.${filter}.smudge=`);
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("bypasses a proven clean filter without changing the user index", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-clean-control-"),
  );
  const repo = path.join(root, "repo");
  const marker = path.join(root, "clean-ran.txt");
  const helper = path.join(root, "clean helper.cjs");
  const git = new GitService();
  try {
    await fs.mkdir(repo);
    await fs.writeFile(
      helper,
      `const fs = require('node:fs'); fs.readFileSync(0); fs.writeFileSync(${JSON.stringify(marker)}, 'ran'); process.stdout.write('converted\\n');`,
    );
    expect((await git.run(repo, ["init", "-q"])).ok).toBe(true);
    expect(
      (
        await git.run(repo, [
          "config",
          "filter.fixture.clean",
          `node "${helper.replaceAll("\\", "/")}"`,
        ])
      ).ok,
    ).toBe(true);
    await fs.writeFile(
      path.join(repo, ".gitattributes"),
      "*.fixture filter=fixture\n",
    );
    await fs.writeFile(path.join(repo, "file.fixture"), "original worktree\n");
    const added = await git.run(repo, ["add", "."]);
    expect(added.ok, added.stderr).toBe(true);
    expect(await fs.readFile(marker, "utf8")).toBe("ran");
    expect((await git.run(repo, ["show", ":file.fixture"])).stdout).toBe(
      "converted\n",
    );
    await fs.unlink(marker);
    await fs.writeFile(path.join(repo, "file.fixture"), "raw modified bytes\n");
    const indexBefore = await fs.readFile(path.join(repo, ".git", "index"));
    const originalRun = git.run.bind(git);
    git.run = async (...args) => {
      const result = await originalRun(...args);
      const executed = await fs.access(marker).then(
        () => true,
        () => false,
      );
      expect(
        executed,
        `clean helper executed during ${args[1].join(" ")}`,
      ).toBe(false);
      return result;
    };
    const snapshot = await git.snapshot(repo, "clean-control");
    if (!snapshot) throw new Error("Snapshot missing");
    expect(snapshot.filtersBypassed).toBe(true);
    const captured = await git.run(repo, [
      "show",
      `${snapshot.commit}:file.fixture`,
    ]);
    expect(captured.ok).toBe(true);
    expect(captured.stdout).toBe("raw modified bytes\n");
    expect(await fs.readFile(path.join(repo, ".git", "index"))).toEqual(
      indexBefore,
    );
    await expect(fs.access(marker)).rejects.toThrow();
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 15000);

it("suppresses smudge-only filters on snapshot restore with an executable positive control", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-smudge-"));
  const repo = path.join(root, "repo");
  const marker = path.join(root, "smudge-ran.txt");
  const helper = path.join(root, "smudge.cjs");
  const git = new GitService();
  try {
    await fs.mkdir(repo);
    await fs.writeFile(
      helper,
      `const fs = require('node:fs'); fs.writeFileSync(${JSON.stringify(marker)}, 'ran'); process.stdout.write(fs.readFileSync(0));`,
    );
    expect((await git.run(repo, ["init", "-q"])).ok).toBe(true);
    const command = `node "${helper.replaceAll("\\", "/")}"`;
    expect(
      (await git.run(repo, ["config", "filter.fixture.smudge", command])).ok,
    ).toBe(true);
    await fs.writeFile(
      path.join(repo, ".gitattributes"),
      "*.fixture filter=fixture\n",
    );
    await fs.writeFile(path.join(repo, "file.fixture"), "original bytes\n");
    expect((await git.run(repo, ["add", "."])).ok).toBe(true);
    await fs.writeFile(path.join(repo, "file.fixture"), "changed\n");
    const ordinary = await git.run(repo, [
      "checkout-index",
      "--force",
      "--all",
    ]);
    expect(ordinary.ok, ordinary.stderr).toBe(true);
    expect(await fs.readFile(marker, "utf8")).toBe("ran");
    await fs.unlink(marker);
    const before = await fs.readFile(path.join(repo, "file.fixture"));
    const snapshot = await git.snapshot(repo, "smudge-only");
    expect(snapshot?.filtersBypassed).toBe(true);
    if (!snapshot) throw new Error("Snapshot missing");
    await fs.writeFile(path.join(repo, "file.fixture"), "later edit\n");
    const restored = await git.restoreSnapshot(repo, snapshot.ref, "back");
    expect(restored.ok, restored.message).toBe(true);
    expect(await fs.readFile(path.join(repo, "file.fixture"))).toEqual(before);
    await expect(fs.access(marker)).rejects.toThrow();
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 15000);
