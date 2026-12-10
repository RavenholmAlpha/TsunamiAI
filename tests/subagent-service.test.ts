import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RunOverrides } from "../src/runtime/agent-engine.js";
import { MultiAgentCoordinator } from "../src/runtime/multi-agent.js";
import { SecretStore } from "../src/runtime/secrets.js";
import { SkillsManager } from "../src/runtime/skills.js";
import { RuntimeStore } from "../src/runtime/store.js";
import {
  narrowPermission,
  type RunStarter,
  type SubagentResult,
  SubagentService,
} from "../src/runtime/subagent-service.js";
import { VaultAdapter } from "../src/runtime/vault-adapter.js";
import type { PermissionMode } from "../src/shared/contracts.js";

const exec = promisify(execFile);
const roots: string[] = [];
const closers: Array<() => void> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) close();
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

async function git(cwd: string, args: string[]): Promise<void> {
  await exec(process.platform === "win32" ? "git.exe" : "git", args, { cwd });
}

async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-subagent-"));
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
  const vault = new VaultAdapter(dataDir);
  closers.push(() => {
    store.close();
    vault.close();
  });
  const parent = store.createProject({ rootPath: repo, name: "Parent" });
  const parentSession = store.createSession(parent.id, "Parent");
  const coordinator = new MultiAgentCoordinator(
    store,
    new SecretStore(dataDir),
    vault,
    new SkillsManager(store, dataDir),
    dataDir,
    () => undefined,
  );
  return { store, dataDir, parent, parentSession, coordinator };
}

interface StartCall {
  sessionId: string;
  prompt: string;
  permissionMode: PermissionMode;
  overrides: RunOverrides;
}

function fakeRuns(
  store: RuntimeStore,
  answer = "done",
  calls: StartCall[] = [],
): RunStarter {
  return {
    start(sessionId, prompt, permissionMode, overrides) {
      calls.push({ sessionId, prompt, permissionMode, overrides });
      store.addMessage(sessionId, "user", prompt);
      const run = store.createRun(sessionId);
      setTimeout(() => {
        store.addMessage(sessionId, "assistant", answer);
        store.updateRun(run.id, "succeeded");
      }, 10);
      return { runId: run.id };
    },
    async abort(runId) {
      store.updateRun(runId, "cancelled");
    },
  };
}

describe("narrowPermission", () => {
  it("never widens beyond the parent", () => {
    expect(narrowPermission("auto", "yolo")).toBe("auto");
    expect(narrowPermission("full", "ask")).toBe("ask");
    expect(narrowPermission("auto")).toBe("auto");
  });
});

describe("SubagentService.spawn", () => {
  it("persists a baseline and includes committed and untracked files in the parent result", async () => {
    const env = await setup();
    const service = new SubagentService({
      store: env.store,
      dataDir: env.dataDir,
      coordinator: env.coordinator,
      runs: {
        start(sessionId) {
          const run = env.store.createRun(sessionId);
          env.store.updateRun(run.id, "running");
          return { runId: run.id };
        },
        async abort(runId) {
          env.store.updateRun(runId, "cancelled");
        },
      },
      emit: () => undefined,
      limits: { pollIntervalMs: 5, timeoutMs: 10000 },
    });
    const launched = await service.spawn(
      { sessionId: env.parentSession.id, permissionMode: "auto" },
      {
        description: "review evidence",
        prompt: "fixture",
        subagent_type: "general-purpose",
        run_in_background: true,
      },
    );
    const record = service.get(launched.id);
    if (!record?.worktreePath) throw new Error("missing worktree");
    try {
      expect(record.baselineRevision).toMatch(/^[a-f0-9]{40,64}$/);
      expect(env.store.listSubagents()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: record.id,
            baselineRevision: record.baselineRevision,
          }),
        ]),
      );
      await fs.writeFile(
        path.join(record.worktreePath, "committed.txt"),
        "committed evidence\n",
      );
      await git(record.worktreePath, ["add", "committed.txt"]);
      await git(record.worktreePath, ["commit", "-qm", "worker change"]);
      await fs.writeFile(
        path.join(record.worktreePath, "new file.txt"),
        "untracked evidence\n",
      );
      env.store.updateRun(record.runId, "succeeded");
      const [result] = await service.wait(env.parentSession.id, [record.id]);
      expect(result?.changedFiles.sort()).toEqual([
        "committed.txt",
        "new file.txt",
      ]);
      expect(result?.diffSummary).toContain("committed evidence");
      expect(result?.diffSummary).toContain("untracked evidence");
    } finally {
      env.store.updateRun(record.runId, "cancelled");
      await service.wait(env.parentSession.id, [record.id]);
    }
  });

  it("runs explore synchronously in the parent cwd, read-only", async () => {
    const env = await setup();
    const calls: StartCall[] = [];
    const service = new SubagentService({
      store: env.store,
      dataDir: env.dataDir,
      coordinator: env.coordinator,
      runs: fakeRuns(env.store, "found it", calls),
      emit: () => undefined,
      limits: { pollIntervalMs: 5 },
    });
    const result = (await service.spawn(
      { sessionId: env.parentSession.id, permissionMode: "auto" },
      { description: "look", prompt: "find X", subagent_type: "explore" },
    )) as SubagentResult;
    expect(result).toMatchObject({
      status: "succeeded",
      answer: "found it",
      role: "explore",
    });
    expect(result.worktreePath).toBeUndefined();
    expect(calls[0]?.overrides).toEqual({ readOnly: true });
    expect(calls[0]?.prompt).toContain("## Task\nfind X");
    const child = env.store.getSession(result.sessionId);
    expect(child?.projectId).toBe(env.parent.id);
    expect(child?.parentSessionId).toBe(env.parentSession.id);
  });

  it("gives general-purpose its own worktree", async () => {
    const env = await setup();
    const service = new SubagentService({
      store: env.store,
      dataDir: env.dataDir,
      coordinator: env.coordinator,
      runs: fakeRuns(env.store),
      emit: () => undefined,
      limits: { pollIntervalMs: 5 },
    });
    const result = (await service.spawn(
      { sessionId: env.parentSession.id, permissionMode: "full" },
      {
        description: "edit",
        prompt: "change",
        subagent_type: "general-purpose",
      },
    )) as SubagentResult;
    expect(result.worktreePath).toBeTruthy();
    expect(result.worktreePath).not.toBe(env.parent.rootPath);
    expect(result.branch).toMatch(/^tsunami-/);
    expect(await fs.stat(result.worktreePath ?? "")).toBeTruthy();
  });

  it("passes the role tool allowlist to the child run", async () => {
    const env = await setup();
    const rolesDir = path.join(env.parent.rootPath, ".tsunami", "agents");
    await fs.mkdir(rolesDir, { recursive: true });
    await fs.writeFile(
      path.join(rolesDir, "reader.md"),
      "---\nname: reader\ndescription: Restricted worker\ntools: read\nisolation: worktree\n---\nInspect only.",
    );
    const calls: StartCall[] = [];
    const service = new SubagentService({
      store: env.store,
      dataDir: env.dataDir,
      coordinator: env.coordinator,
      runs: fakeRuns(env.store, "done", calls),
      emit: () => undefined,
      limits: { pollIntervalMs: 5 },
    });
    await service.spawn(
      { sessionId: env.parentSession.id, permissionMode: "auto" },
      { description: "inspect", prompt: "read", subagent_type: "reader" },
    );
    expect(calls[0]?.overrides).toEqual({
      readOnly: false,
      allowedTools: ["read"],
    });
  });

  it("counts workers still preparing their workspaces toward the concurrency limit", async () => {
    const env = await setup();
    vi.spyOn(env.coordinator, "createWorkspace").mockImplementation(
      async () => {
        await Promise.resolve();
        return {
          projectId: env.parent.id,
          worktreePath: env.parent.rootPath,
          branch: "fixture",
        };
      },
    );
    let peak = 0;
    const service = new SubagentService({
      store: env.store,
      dataDir: env.dataDir,
      coordinator: env.coordinator,
      runs: {
        start(sessionId) {
          const run = env.store.createRun(sessionId);
          peak = Math.max(
            peak,
            env.store
              .listRuns()
              .filter((candidate) => candidate.status === "queued").length,
          );
          setTimeout(() => env.store.updateRun(run.id, "succeeded"), 30);
          return { runId: run.id };
        },
        async abort(runId) {
          env.store.updateRun(runId, "cancelled");
        },
      },
      emit: () => undefined,
      limits: { maxConcurrent: 1, pollIntervalMs: 5 },
    });
    const parent = {
      sessionId: env.parentSession.id,
      permissionMode: "auto" as const,
    };
    const results = await Promise.all(
      ["first", "second"].map((description) =>
        service.spawn(parent, {
          description,
          prompt: description,
          subagent_type: "general-purpose",
        }),
      ),
    );
    expect(results.map((result) => result.status)).toEqual([
      "succeeded",
      "succeeded",
    ]);
    expect(peak).toBe(1);
  });

  it("releases a reserved slot when workspace preparation fails", async () => {
    const env = await setup();
    vi.spyOn(env.coordinator, "createWorkspace").mockRejectedValueOnce(
      new Error("Workspace unavailable"),
    );
    const service = new SubagentService({
      store: env.store,
      dataDir: env.dataDir,
      coordinator: env.coordinator,
      runs: fakeRuns(env.store),
      emit: () => undefined,
      limits: { maxConcurrent: 1, pollIntervalMs: 5 },
    });
    const parent = {
      sessionId: env.parentSession.id,
      permissionMode: "auto" as const,
    };
    const input = {
      description: "worker",
      prompt: "work",
      subagent_type: "general-purpose",
    };
    await expect(service.spawn(parent, input)).rejects.toThrow(
      "Workspace unavailable",
    );
    expect(await service.spawn(parent, input)).toMatchObject({
      status: "succeeded",
    });
  });

  it("rejects unknown roles, explore spawning, and depth overflow", async () => {
    const env = await setup();
    const service = new SubagentService({
      store: env.store,
      dataDir: env.dataDir,
      coordinator: env.coordinator,
      runs: fakeRuns(env.store),
      emit: () => undefined,
      limits: { maxDepth: 1, pollIntervalMs: 5 },
    });
    const parent = {
      sessionId: env.parentSession.id,
      permissionMode: "auto" as const,
    };
    await expect(
      service.spawn(parent, {
        description: "x",
        prompt: "x",
        subagent_type: "nope",
      }),
    ).rejects.toThrow(/Unknown agent type/);
    const child = (await service.spawn(parent, {
      description: "x",
      prompt: "x",
      subagent_type: "explore",
    })) as SubagentResult;
    await expect(
      service.spawn(
        { sessionId: child.sessionId, permissionMode: "auto" },
        { description: "y", prompt: "y", subagent_type: "explore" },
      ),
    ).rejects.toThrow(/cannot spawn/);
    const worker = (await service.spawn(
      { sessionId: env.parentSession.id, permissionMode: "full" },
      { description: "w", prompt: "w", subagent_type: "general-purpose" },
    )) as SubagentResult;
    await expect(
      service.spawn(
        { sessionId: worker.sessionId, permissionMode: "full" },
        { description: "z", prompt: "z", subagent_type: "explore" },
      ),
    ).rejects.toThrow(/nesting limit/);
  });

  it("times out, aborts the run, and reports timed_out", async () => {
    const env = await setup();
    const aborted: string[] = [];
    const runs: RunStarter = {
      start(sessionId) {
        return { runId: env.store.createRun(sessionId).id };
      },
      async abort(runId) {
        aborted.push(runId);
        env.store.updateRun(runId, "cancelled");
      },
    };
    const service = new SubagentService({
      store: env.store,
      dataDir: env.dataDir,
      coordinator: env.coordinator,
      runs,
      emit: () => undefined,
      limits: { timeoutMs: 50, pollIntervalMs: 5 },
    });
    const result = (await service.spawn(
      { sessionId: env.parentSession.id, permissionMode: "auto" },
      { description: "slow", prompt: "slow", subagent_type: "explore" },
    )) as SubagentResult;
    expect(result.status).toBe("timed_out");
    expect(result.error).toBe("Sub-agent timed out");
    expect(aborted).toEqual([result.runId]);
  });
});

describe("SubagentService background and follow-ups", () => {
  const auto = "auto" as const;

  it("background agents notify the parent once and can be awaited", async () => {
    const env = await setup();
    const service = new SubagentService({
      store: env.store,
      dataDir: env.dataDir,
      coordinator: env.coordinator,
      runs: fakeRuns(env.store, "bg done"),
      emit: () => {},
      limits: { pollIntervalMs: 5 },
    });
    const parent = { sessionId: env.parentSession.id, permissionMode: auto };
    const started = await service.spawn(parent, {
      description: "bg",
      prompt: "p",
      subagent_type: "explore",
      run_in_background: true,
    });
    expect(started.status).toBe("running");
    const [result] = await service.wait(parent.sessionId, [started.id]);
    expect(result?.answer).toBe("bg done");
    // wait() already delivered the result, so no duplicate notification.
    expect(service.drainNotifications(parent.sessionId)).toEqual([]);
  });

  it("queues a notification when nobody waits", async () => {
    const env = await setup();
    const service = new SubagentService({
      store: env.store,
      dataDir: env.dataDir,
      coordinator: env.coordinator,
      runs: fakeRuns(env.store, "later"),
      emit: () => {},
      limits: { pollIntervalMs: 5 },
    });
    const parent = { sessionId: env.parentSession.id, permissionMode: auto };
    const started = await service.spawn(parent, {
      description: "bg",
      prompt: "p",
      subagent_type: "explore",
      run_in_background: true,
    });
    await vi.waitFor(
      () => expect(service.get(started.id)?.status).toBe("succeeded"),
      { timeout: 2_000 },
    );
    const notes = service.drainNotifications(parent.sessionId);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain(started.id);
    expect(notes[0]).toContain("later");
    expect(service.drainNotifications(parent.sessionId)).toEqual([]);
  });

  it("send_message continues the same session and is scoped to the parent", async () => {
    const env = await setup();
    const calls: StartCall[] = [];
    const service = new SubagentService({
      store: env.store,
      dataDir: env.dataDir,
      coordinator: env.coordinator,
      runs: fakeRuns(env.store, "again", calls),
      emit: () => {},
      limits: { pollIntervalMs: 5 },
    });
    const parent = { sessionId: env.parentSession.id, permissionMode: auto };
    const first = (await service.spawn(parent, {
      description: "a",
      prompt: "p",
      subagent_type: "explore",
    })) as SubagentResult;
    const second = (await service.sendMessage(
      parent.sessionId,
      first.id,
      "follow up",
    )) as SubagentResult;
    expect(calls[1]?.sessionId).toBe(first.sessionId);
    expect(calls[1]?.prompt).toBe("follow up");
    expect(calls[1]?.overrides.readOnly).toBe(true);
    expect(second.answer).toBe("again");
    await expect(
      service.sendMessage("other-session", first.id, "x"),
    ).rejects.toThrow(/not found/);
  });

  it("cancelChildren aborts running agents of a parent", async () => {
    const env = await setup();
    const { store } = env;
    const aborted: string[] = [];
    const runs: RunStarter = {
      start: (sessionId) => ({ runId: store.createRun(sessionId).id }),
      abort: async (runId) => {
        aborted.push(runId);
        store.updateRun(runId, "cancelled");
      },
    };
    const service = new SubagentService({
      store,
      dataDir: env.dataDir,
      coordinator: env.coordinator,
      runs,
      emit: () => {},
      limits: { pollIntervalMs: 5 },
    });
    const parent = { sessionId: env.parentSession.id, permissionMode: auto };
    const bg = await service.spawn(parent, {
      description: "a",
      prompt: "p",
      subagent_type: "explore",
      run_in_background: true,
    });
    await service.cancelChildren(parent.sessionId);
    expect(aborted).toContain(service.get(bg.id)?.runId);
    const [result] = await service.wait(parent.sessionId, [bg.id]);
    expect(result?.status).toBe("cancelled");
  });

  it("depends_on skips when a dependency failed and passes context otherwise", async () => {
    const env = await setup();
    const calls: StartCall[] = [];
    const service = new SubagentService({
      store: env.store,
      dataDir: env.dataDir,
      coordinator: env.coordinator,
      runs: fakeRuns(env.store, "dep answer", calls),
      emit: () => {},
      limits: { pollIntervalMs: 5 },
    });
    const parent = { sessionId: env.parentSession.id, permissionMode: auto };
    const dep = await service.spawn(parent, {
      description: "dep",
      prompt: "first",
      subagent_type: "explore",
      run_in_background: true,
    });
    await service.spawn(parent, {
      description: "next",
      prompt: "second",
      subagent_type: "explore",
      depends_on: [dep.id],
    });
    expect(calls[1]?.prompt).toContain("dep answer");
    expect(calls[1]?.prompt).toContain("second");
    await expect(
      service.spawn(parent, {
        description: "bad",
        prompt: "x",
        subagent_type: "explore",
        depends_on: ["agent_missing"],
      }),
    ).rejects.toThrow(/not found/);
  });
});
