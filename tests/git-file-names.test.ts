import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { parseGitStatus } from "../src/renderer/gitUtils.js";
import { RuntimeHost } from "../src/runtime/host.js";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const step of cleanup.splice(0).reverse()) await step();
});

async function project(repository: boolean) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ts-"));
  cleanup.push(() =>
    fs.rm(root, { recursive: true, force: true, maxRetries: 5 }),
  );
  const folder = path.join(root, "project");
  await fs.mkdir(folder);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: folder, encoding: "utf8" });
  if (repository) git("init", "-q");
  const host = new RuntimeHost(path.join(root, "data"));
  const client = new HostClient(host.dataDir);
  cleanup.push(async () => {
    client.close();
    await host.stop();
  });
  await host.start();
  const { id } = (await client.request("createProject", {
    rootPath: folder,
  })) as { id: string };
  const ask = <T>(method: string, params: Record<string, unknown> = {}) =>
    client.request(method as "gitStatus", {
      projectId: id,
      ...params,
    }) as Promise<T>;
  return { folder, git, ask };
}

it("shows and opens changed files with Chinese names", async () => {
  const { folder, git, ask } = await project(true);
  await fs.writeFile(path.join(folder, "论文.md"), "旧\n");
  git("add", "-A");
  git(
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.invalid",
    "commit",
    "-qm",
    "初稿",
  );
  await fs.writeFile(path.join(folder, "论文.md"), "新\n");
  await fs.writeFile(path.join(folder, "数据 一.csv"), "1\n");

  const status = parseGitStatus(await ask<string>("gitStatus"));
  expect(status.files.map((file) => file.path).sort()).toEqual([
    "数据 一.csv",
    "论文.md",
  ]);
  for (const [filePath, line] of [
    ["论文.md", "+新"],
    ["数据 一.csv", "+1"],
  ])
    expect(await ask<string>("gitDiff", { filePath })).toContain(line);
  const commit = await ask<{ files: { path: string; added: number }[] }>(
    "gitShowCommit",
    { hash: git("rev-parse", "HEAD").trim() },
  );
  expect(commit.files).toEqual([
    { path: "论文.md", status: "A", added: 1, removed: 0 },
  ]);
}, 60_000);

it("does not list an error of a missing Git as a changed file", async () => {
  const { ask } = await project(false);
  vi.stubEnv("PATH", "");
  vi.stubEnv("DEVELOPER_DIR", "/nonexistent");
  const status = parseGitStatus(await ask<string>("gitStatus"));
  expect(status).toMatchObject({ isGitRepo: false, files: [] });
}, 60_000);

it.skipIf(process.platform === "win32")(
  "understands a git that speaks the user's language",
  async () => {
    const { folder, ask } = await project(false);
    // Git with translations, as from Homebrew, follows gettext's variables.
    const bin = path.join(folder, "..", "bin");
    await fs.mkdir(bin);
    await fs.writeFile(
      path.join(bin, "git"),
      '#!/bin/sh\nif [ "$LANGUAGE" = en ]; then echo "fatal: not a git repository (or any of the parent directories): .git" >&2\nelse echo "fatal: 不是 git 仓库（或者任何父目录）：.git" >&2; fi\nexit 128\n',
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    expect(await ask<string>("gitStatus")).toBe("fatal: not a git repository");
  },
  60_000,
);
