import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import {
  VaultAdapter,
  type VaultProjectGraph,
} from "../src/runtime/vault-adapter.js";
import type { Project } from "../src/shared/contracts.js";

/**
 * The graph is read through the production adapter against the generated
 * Vault bundle. A narrow structural cast seeds real collaboration rows so the
 * aggregation is exercised without an application-only fake.
 */
type SeedServices = {
  task: {
    createTask(input: { title: string; goal?: string }): { id: string };
  };
  workspace: {
    createWorkspace(input: {
      task_id: string;
      name: string;
      repo_root: string;
    }): { id: string };
  };
  run: {
    registerRun(input: {
      task_id: string;
      workspace_id?: string;
      logical_agent_id: string;
      session_id?: string;
    }): { id: string };
  };
  scope: {
    claimScope(input: {
      task_id: string;
      run_id: string;
      workspace_id?: string;
      scope: string;
      ttl_seconds?: number;
    }): { lease: { id: string } };
  };
  commit: {
    appendCommit(input: {
      task_id: string;
      run_id: string;
      agent_id: string;
      summary: string;
      idempotency_key: string;
    }): { commit: { id?: string } };
  };
};

const roots: string[] = [];
const hosts: RuntimeHost[] = [];
const clients: HostClient[] = [];
const adapters: VaultAdapter[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const host of hosts.splice(0)) await host.stop();
  // The adapter holds an open SQLite handle; on Windows fs.rm blocks on it.
  for (const adapter of adapters.splice(0)) adapter.close();
  for (const dir of roots.splice(0)) {
    try {
      await fs.rm(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    } catch {
      // A leftover temp dir is harmless; the OS reclaims it.
    }
  }
});

function seedServices(adapter: VaultAdapter): SeedServices {
  const loaded = (adapter as unknown as { services?: SeedServices }).services;
  if (!loaded) throw new Error("embedded Vault services were not loaded");
  return loaded;
}

async function newAdapter(): Promise<{
  adapter: VaultAdapter;
  services: SeedServices;
  projectRoot: string;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-vault-graph-"));
  roots.push(dir);
  process.env.TSUNAMI_VAULT_DIST = path.resolve(
    "dist-electron",
    "vault-bundle.cjs",
  );
  const adapter = new VaultAdapter(path.join(dir, "data"));
  adapters.push(adapter);
  const status = adapter.initialize();
  if (!status.available) throw new Error(status.message);
  const projectRoot = path.join(dir, "project");
  await fs.mkdir(projectRoot, { recursive: true });
  return { adapter, services: seedServices(adapter), projectRoot };
}

describe("Vault project graph", () => {
  it("aggregates tasks, runs, locks and readable results for one project", async () => {
    const { adapter, services, projectRoot } = await newAdapter();
    const task = services.task.createTask({
      title: "Ship the graph",
      goal: "Visualise collaboration",
    });
    const workspace = services.workspace.createWorkspace({
      task_id: task.id,
      name: "project",
      repo_root: projectRoot,
    });
    const runA = services.run.registerRun({
      task_id: task.id,
      workspace_id: workspace.id,
      logical_agent_id: "agent-a",
      session_id: "session-a",
    });
    const runB = services.run.registerRun({
      task_id: task.id,
      workspace_id: workspace.id,
      logical_agent_id: "agent-b",
    });
    // Distinct scopes: both leases stay active, so the lock view is
    // deterministic regardless of the conflict policy.
    services.scope.claimScope({
      task_id: task.id,
      run_id: runA.id,
      workspace_id: workspace.id,
      scope: "src/a.ts",
      ttl_seconds: 900,
    });
    services.scope.claimScope({
      task_id: task.id,
      run_id: runB.id,
      workspace_id: workspace.id,
      scope: "src/b.ts",
      ttl_seconds: 900,
    });
    services.commit.appendCommit({
      task_id: task.id,
      run_id: runA.id,
      agent_id: "agent-a",
      summary: "wired the aggregation",
      idempotency_key: "graph-commit-1",
    });

    const graph = adapter.projectGraph(projectRoot);
    expect(graph.available).toBe(true);
    expect(graph.projectRoot).toBe(projectRoot);
    expect(graph.tasks.map((entry) => entry.id)).toEqual([task.id]);
    expect(graph.tasks[0]?.title).toBe("Ship the graph");
    expect(graph.tasks[0]?.workspaceName).toBe("project");
    // Both agents appear as run nodes, keyed to the task.
    expect(new Set(graph.runs.map((entry) => entry.agentId))).toEqual(
      new Set(["agent-a", "agent-b"]),
    );
    expect(graph.runs.every((entry) => entry.taskId === task.id)).toBe(true);
    // No live host session context exists for these seeded runs.
    expect(graph.runs.every((entry) => !entry.liveInThisHost)).toBe(true);
    expect(new Set(graph.leases.map((entry) => entry.scope))).toEqual(
      new Set(["src/a.ts", "src/b.ts"]),
    );
    expect(new Set(graph.leases.map((entry) => entry.runId))).toEqual(
      new Set([runA.id, runB.id]),
    );
    expect(graph.commits.map((entry) => entry.summary)).toContain(
      "wired the aggregation",
    );
    expect(Array.isArray(graph.conflicts)).toBe(true);
  });

  it("shares one project task so parallel sessions conflict on the same file", async () => {
    const { adapter, projectRoot } = await newAdapter();
    const a = adapter.startSession("session-a", "project-1", projectRoot, "A");
    const b = adapter.startSession("session-b", "project-1", projectRoot, "B");
    if (!a || !b) throw new Error("Vault session context missing");
    expect(b.taskId).toBe(a.taskId);
    expect(b.workspaceId).toBe(a.workspaceId);
    expect(b.runId).not.toBe(a.runId);

    const first = adapter.claimScope({
      taskId: a.taskId,
      runId: a.runId,
      workspaceId: a.workspaceId,
      scope: "src/shared.ts",
      ttlSeconds: 900,
    });
    expect(first.conflicts).toEqual([]);
    // Embedded Vault rejects an overlapping claim from another run outright.
    expect(() =>
      adapter.claimScope({
        taskId: b.taskId,
        runId: b.runId,
        workspaceId: b.workspaceId,
        scope: "src/shared.ts",
        ttlSeconds: 900,
      }),
    ).toThrow(/active lease/);

    // A different project keeps its own task.
    const other = adapter.startSession(
      "session-c",
      "project-2",
      projectRoot,
      "C",
    );
    expect(other?.taskId).not.toBe(a.taskId);
    expect(adapter.projectGraph(projectRoot).tasks.length).toBe(2);
  });

  it("joins multi-agent workers to the dispatcher's task so siblings conflict", async () => {
    const { adapter, projectRoot } = await newAdapter();
    const workerRootA = path.join(path.dirname(projectRoot), "wt-a");
    const workerRootB = path.join(path.dirname(projectRoot), "wt-b");
    const parent = { projectId: "parent", rootPath: projectRoot };
    const main = adapter.startSession("main", "parent", projectRoot, "Main");
    const a = adapter.startSession(
      "a",
      "child-a",
      workerRootA,
      "A",
      undefined,
      parent,
    );
    const b = adapter.startSession(
      "b",
      "child-b",
      workerRootB,
      "B",
      undefined,
      parent,
    );
    if (!main || !a || !b) throw new Error("Vault session context missing");
    expect(a.taskId).toBe(main.taskId);
    expect(b.taskId).toBe(main.taskId);
    // Each worktree root keeps its own workspace inside the shared task.
    expect(new Set([main.workspaceId, a.workspaceId, b.workspaceId]).size).toBe(
      3,
    );

    adapter.claimScope({
      taskId: a.taskId,
      runId: a.runId,
      workspaceId: a.workspaceId,
      scope: "src/shared.ts",
      ttlSeconds: 900,
    });
    expect(() =>
      adapter.claimScope({
        taskId: b.taskId,
        runId: b.runId,
        workspaceId: b.workspaceId,
        scope: "src/shared.ts",
        ttlSeconds: 900,
      }),
    ).toThrow(/active lease/);
  });

  it("rediscovers the project task after the adapter restarts", async () => {
    const { adapter, projectRoot } = await newAdapter();
    const first = adapter.startSession(
      "session-a",
      "project-1",
      projectRoot,
      "A",
    );
    const dataDir = (adapter as unknown as { dataDir: string }).dataDir;
    adapter.close();
    adapters.splice(adapters.indexOf(adapter), 1);
    const reopened = new VaultAdapter(dataDir);
    adapters.push(reopened);
    expect(reopened.initialize().available).toBe(true);
    const next = reopened.startSession(
      "session-b",
      "project-1",
      projectRoot,
      "B",
    );
    expect(next?.taskId).toBe(first?.taskId);
  });

  it("excludes tasks whose workspace belongs to another project root", async () => {
    const { adapter, services, projectRoot } = await newAdapter();
    const mine = services.task.createTask({ title: "Mine" });
    services.workspace.createWorkspace({
      task_id: mine.id,
      name: "project",
      repo_root: projectRoot,
    });
    const other = services.task.createTask({ title: "Someone else" });
    services.workspace.createWorkspace({
      task_id: other.id,
      name: "elsewhere",
      repo_root: path.join(path.dirname(projectRoot), "elsewhere"),
    });
    services.run.registerRun({
      task_id: other.id,
      logical_agent_id: "stranger",
    });

    const graph = adapter.projectGraph(projectRoot);
    // Vault has no project column, so repo_root is the only project
    // dimension; a foreign root must not leak into this graph.
    expect(graph.tasks.map((entry) => entry.title)).toEqual(["Mine"]);
    expect(graph.runs.map((entry) => entry.agentId)).not.toContain("stranger");
  });

  it("serves the graph over the host RPC for the requested project", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-graph-rpc-"));
    roots.push(dir);
    process.env.TSUNAMI_VAULT_DIST = path.resolve(
      "dist-electron",
      "vault-bundle.cjs",
    );
    const dataDir = path.join(dir, "data");
    const host = new RuntimeHost(dataDir, 3_600_000);
    hosts.push(host);
    await host.start();
    const client = new HostClient(dataDir);
    clients.push(client);
    await client.connect();

    const projectRoot = path.join(dir, "repo");
    await fs.mkdir(projectRoot, { recursive: true });
    const project = (await client.request("createProject", {
      rootPath: projectRoot,
      name: "repo",
    })) as Project;

    const graph = (await client.request("vaultProjectGraph", {
      projectId: project.id,
    })) as VaultProjectGraph;
    expect(graph.projectRoot).toBe(projectRoot);
    // A fresh project has no collaboration rows yet, but every collection
    // must still be present so the panel can render an empty state.
    expect(graph.tasks).toEqual([]);
    expect(graph.runs).toEqual([]);
    expect(graph.leases).toEqual([]);
    expect(graph.commits).toEqual([]);
    expect(graph.conflicts).toEqual([]);
  });

  it("reports an unconfigured project instead of throwing", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-graph-none-"));
    roots.push(dir);
    const dataDir = path.join(dir, "data");
    const host = new RuntimeHost(dataDir, 3_600_000);
    hosts.push(host);
    await host.start();
    const client = new HostClient(dataDir);
    clients.push(client);
    await client.connect();

    const graph = (await client.request(
      "vaultProjectGraph",
      {},
    )) as VaultProjectGraph;
    expect(graph.available).toBe(false);
    expect(graph.reason).toBeDefined();
    expect(graph.tasks).toEqual([]);
  });
});
