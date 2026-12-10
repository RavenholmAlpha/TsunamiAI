import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentEngine } from "../src/runtime/agent-engine.js";
import { MultiAgentCoordinator } from "../src/runtime/multi-agent.js";
import { SecretStore } from "../src/runtime/secrets.js";
import { SkillsManager } from "../src/runtime/skills.js";
import { RuntimeStore } from "../src/runtime/store.js";
import { VaultAdapter } from "../src/runtime/vault-adapter.js";

const run = promisify(execFile);
const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

async function git(cwd: string, args: string[]): Promise<void> {
  await run(process.platform === "win32" ? "git.exe" : "git", args, { cwd });
}

describe("MultiAgentCoordinator", () => {
  it("runs independent tasks in separate worktrees and reports failed workers", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-multi-agent-"),
    );
    roots.push(root);
    const repo = path.join(root, "repo");
    await fs.mkdir(repo, { recursive: true });
    await git(repo, ["init", "-q"]);
    await git(repo, ["config", "user.email", "tsunami@example.invalid"]);
    await git(repo, ["config", "user.name", "TSUNAMI fixture"]);
    await fs.writeFile(path.join(repo, "README.md"), "fixture\n", "utf8");
    await git(repo, ["add", "README.md"]);
    await git(repo, ["commit", "-qm", "initial"]);
    const dataDir = path.join(root, "data");
    const store = new RuntimeStore(dataDir);
    const parent = store.createProject({ rootPath: repo, name: "Parent" });
    const events: Array<{ type: string; payload: Record<string, unknown> }> =
      [];
    const vault = new VaultAdapter(dataDir);
    const coordinator = new MultiAgentCoordinator(
      store,
      new SecretStore(dataDir),
      vault,
      new SkillsManager(store, dataDir),
      dataDir,
      (event) => events.push(event),
    );
    try {
      const results = await coordinator.run(parent.id, [
        { id: "writer", title: "Writer", prompt: "write fixture" },
        { id: "tester", title: "Tester", prompt: "test fixture" },
      ]);
      expect(results).toHaveLength(2);
      expect(new Set(results.map((result) => result.worktreePath)).size).toBe(
        2,
      );
      for (const result of results) {
        expect(await fs.stat(result.worktreePath)).toBeTruthy();
        expect(result.status).toBe("failed");
      }
      expect(
        events.filter((event) => event.type === "multi_agent.dispatched"),
      ).toHaveLength(2);
      expect(
        events.filter((event) => event.type === "multi_agent.failed"),
      ).toHaveLength(2);
      expect(
        events.every(
          (event) =>
            event.payload.projectId !== parent.id ||
            event.type !== "multi_agent.completed",
        ),
      ).toBe(true);
      vi.spyOn(AgentEngine.prototype, "start").mockImplementation(
        (sessionId) => {
          const run = store.createRun(sessionId, "fixture", "fixture");
          store.updateRun(run.id, "succeeded");
          return run;
        },
      );
      const completed = await coordinator.run(parent.id, [
        { id: "unchecked", title: "Unchecked", prompt: "fixture" },
      ]);
      expect(completed[0]).toMatchObject({
        status: "succeeded",
        verified: false,
        diffAvailable: true,
      });
      const completion = events.find(
        (event) =>
          event.type === "multi_agent.completed" &&
          event.payload.taskId === "unchecked",
      );
      expect(completion?.payload).toMatchObject({
        verified: false,
        diffAvailable: true,
      });
      const reviewed = await coordinator.review(
        String(completion?.payload.batchId),
        "unchecked",
      );
      expect(reviewed).toMatchObject({ verified: false, diffAvailable: true });
    } finally {
      store.close();
      vault.close();
    }
  });

  it("start() validates synchronously and returns a batch id without waiting", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-multi-agent-start-"),
    );
    roots.push(root);
    const dataDir = path.join(root, "data");
    const store = new RuntimeStore(dataDir);
    const parent = store.createProject({ rootPath: root, name: "Parent" });
    const vault = new VaultAdapter(dataDir);
    const events: string[] = [];
    const coordinator = new MultiAgentCoordinator(
      store,
      new SecretStore(dataDir),
      vault,
      new SkillsManager(store, dataDir),
      dataDir,
      (event) => events.push(event.type),
    );
    try {
      expect(() => coordinator.start(parent.id, [])).toThrow(/No multi-agent/);
      expect(() =>
        coordinator.start(parent.id, [
          { id: "a", title: "A", prompt: "a", dependsOn: ["b"] },
          { id: "b", title: "B", prompt: "b", dependsOn: ["a"] },
        ]),
      ).toThrow(/acyclic/);
      expect(() => coordinator.start("missing", [])).toThrow(/Project/);
      const started = coordinator.start(parent.id, [
        { id: "only", title: "Only", prompt: "noop" },
      ]);
      expect(started.batchId).toMatch(/^multi_/);
      expect(started.taskIds).toEqual(["only"]);
      // The root is not a Git repository, so the worker fails in the
      // background and the batch still finishes with a terminal event.
      const deadline = Date.now() + 20_000;
      while (!events.includes("multi_agent.finished") && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 50));
      expect(events).toContain("multi_agent.failed");
      expect(events).toContain("multi_agent.finished");
    } finally {
      store.close();
      vault.close();
    }
  });

  it("rejects duplicate task ids before creating any worktree", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-multi-agent-dup-"),
    );
    roots.push(root);
    const repo = path.join(root, "repo");
    await fs.mkdir(repo, { recursive: true });
    await git(repo, ["init", "-q"]);
    await git(repo, ["config", "user.email", "tsunami@example.invalid"]);
    await git(repo, ["config", "user.name", "TSUNAMI fixture"]);
    await fs.writeFile(path.join(repo, "README.md"), "fixture\n", "utf8");
    await git(repo, ["add", "README.md"]);
    await git(repo, ["commit", "-qm", "initial"]);
    const dataDir = path.join(root, "data");
    const store = new RuntimeStore(dataDir);
    const parent = store.createProject({ rootPath: repo, name: "Parent" });
    const vault = new VaultAdapter(dataDir);
    const coordinator = new MultiAgentCoordinator(
      store,
      new SecretStore(dataDir),
      vault,
      new SkillsManager(store, dataDir),
      dataDir,
      () => undefined,
    );
    try {
      await expect(
        coordinator.run(parent.id, [
          { id: "same", title: "One", prompt: "one" },
          { id: "same", title: "Two", prompt: "two" },
        ]),
      ).rejects.toThrow(/unique/i);
      expect(
        await fs.readdir(path.join(dataDir)).catch(() => []),
      ).not.toContain("worktrees");
    } finally {
      store.close();
      vault.close();
    }
  });

  it("keeps workers of concurrent batches with the same task id apart", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-multi-agent-batches-"),
    );
    roots.push(root);
    const repo = path.join(root, "repo");
    await fs.mkdir(repo, { recursive: true });
    await git(repo, ["init", "-q"]);
    await git(repo, ["config", "user.email", "tsunami@example.invalid"]);
    await git(repo, ["config", "user.name", "TSUNAMI fixture"]);
    await fs.writeFile(path.join(repo, "README.md"), "fixture\n", "utf8");
    await git(repo, ["add", "README.md"]);
    await git(repo, ["commit", "-qm", "initial"]);
    const dataDir = path.join(root, "data");
    const store = new RuntimeStore(dataDir);
    const parent = store.createProject({ rootPath: repo, name: "Parent" });
    const vault = new VaultAdapter(dataDir);
    const coordinator = new MultiAgentCoordinator(
      store,
      new SecretStore(dataDir),
      vault,
      new SkillsManager(store, dataDir),
      dataDir,
      () => undefined,
    );
    try {
      const [[a], [b]] = await Promise.all([
        coordinator.run(parent.id, [{ id: "t", title: "A", prompt: "a" }]),
        coordinator.run(parent.id, [{ id: "t", title: "B", prompt: "b" }]),
      ]);
      const pathA = a?.worktreePath ?? "";
      const pathB = b?.worktreePath ?? "";
      expect(pathA).toBeTruthy();
      expect(pathB).toBeTruthy();
      expect(pathA).not.toBe(pathB);
      expect(pathA).toContain(path.join("worktrees", parent.id));
      // Both worktrees were really created; neither batch lost its workspace.
      expect(await fs.stat(pathA)).toBeTruthy();
      expect(await fs.stat(pathB)).toBeTruthy();
    } finally {
      store.close();
      vault.close();
    }
  });
});
