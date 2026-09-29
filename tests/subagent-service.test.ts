import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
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
