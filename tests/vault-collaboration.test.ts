import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { VaultAdapter } from "../src/runtime/vault-adapter.js";

/**
 * These tests intentionally use the generated Vault bundle. The adapter is
 * the production loading path, while the narrow structural cast lets the
 * fixture exercise Vault's real collaboration services without changing the
 * upstream source or adding an application-only fake implementation.
 */
type VaultServices = {
  task: {
    createTask(input: {
      title: string;
      goal?: string;
      acceptance_criteria?: string[];
    }): { id: string };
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
    heartbeatRun(id: string): { heartbeat_at: string };
    getRun(id: string): { heartbeat_at: string; status: string } | null;
  };
  scope: {
    claimScope(input: {
      task_id: string;
      run_id: string;
      workspace_id?: string;
      scope: string;
      ttl_seconds?: number;
    }): {
      lease: {
        id: string;
        run_id: string;
        status: string;
        expires_at: string;
        heartbeat_at: string;
      };
      conflicts: Array<{ scope: string; run_id: string; level: string }>;
    };
    heartbeatLease(id: string, ttlSeconds?: number): void;
    listActiveLeases(taskId: string): Array<{
      id: string;
      run_id: string;
      scope_name?: string;
      expires_at: string;
    }>;
  };
  commit: {
    appendCommit(input: {
      task_id: string;
      workspace_id?: string;
      run_id: string;
      agent_id: string;
      summary: string;
      idempotency_key: string;
      observed_snapshot_version?: number;
    }): { commit: { id: string }; created: boolean };
  };
  snapshot: {
    getSnapshot(input: {
      task_id: string;
      run_id: string;
      workspace_id?: string;
    }): {
      snapshot_version: number;
      active_leases: Array<{ id: string; run_id: string }>;
      recommended_commits: Array<{ id: string; summary: string }>;
    };
  };
  conflict: {
    listConflicts(taskId?: string): Array<{
      level: string;
      run_id_a: string;
      run_id_b: string;
    }>;
  };
};

type AdapterInternals = { services?: VaultServices };

const roots: string[] = [];
let adapter: VaultAdapter;
let services: VaultServices;
let taskId: string;
let workspaceId: string;
let runA: string;
let runB: string;

function embeddedServices(value: VaultAdapter): VaultServices {
  const loaded = (value as unknown as AdapterInternals).services;
  if (!loaded) throw new Error("embedded Vault services were not loaded");
  return loaded;
}

function vaultCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  return (error as { code?: unknown }).code as string | undefined;
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

beforeAll(async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-vault-collaboration-"),
  );
  roots.push(root);
  process.env.TSUNAMI_VAULT_DIST = path.resolve(
    "dist-electron",
    "vault-bundle.cjs",
  );
  adapter = new VaultAdapter(path.join(root, "data"));
  const status = adapter.initialize();
  if (!status.available) throw new Error(status.message);
  services = embeddedServices(adapter);

  const task = services.task.createTask({
    title: "Vault collaboration fixture",
    goal: "Exercise leases and snapshot commits",
    acceptance_criteria: [
      "lease conflict is observable",
      "commit is idempotent",
    ],
  });
  taskId = task.id;
  const workspace = services.workspace.createWorkspace({
    task_id: taskId,
    name: "fixture",
    repo_root: root,
  });
  workspaceId = workspace.id;
  runA = services.run.registerRun({
    task_id: taskId,
    workspace_id: workspaceId,
    logical_agent_id: "agent-a",
    session_id: "session-a",
  }).id;
  runB = services.run.registerRun({
    task_id: taskId,
    workspace_id: workspaceId,
    logical_agent_id: "agent-b",
    session_id: "session-b",
  }).id;
});

afterAll(async () => {
  adapter?.close();
  delete process.env.TSUNAMI_VAULT_DIST;
  await Promise.all(
    roots
      .splice(0)
      .map((root) =>
        fs.rm(root, { recursive: true, force: true, maxRetries: 5 }),
      ),
  );
});

describe("embedded Vault collaboration semantics", () => {
  it("blocks a competing scope, heartbeats an active lease, and reclaims it after TTL", async () => {
    const claimed = adapter.claimScope({
      taskId,
      workspaceId,
      runId: runA,
      scope: "src.runtime",
      ttlSeconds: 1,
    });
    expect(claimed.lease.status).toBe("active");
    expect(claimed.lease.run_id).toBe(runA);

    expect(() =>
      adapter.claimScope({
        taskId,
        workspaceId,
        runId: runB,
        scope: "src.runtime",
        ttlSeconds: 5,
      }),
    ).toThrow();
    try {
      adapter.claimScope({
        taskId,
        workspaceId,
        runId: runB,
        scope: "src.runtime",
        ttlSeconds: 5,
      });
    } catch (error) {
      expect(vaultCode(error)).toBe("SCOPE_CONFLICT");
    }

    const beforeHeartbeat = claimed.lease.expires_at;
    adapter.heartbeatScopeLease(taskId, claimed.lease.id, 2);
    const activeAfterHeartbeat = adapter.listActiveScopeLeases(
      taskId,
    ) as Array<{
      id: string;
      expires_at: string;
    }>;
    expect(activeAfterHeartbeat.map((lease) => lease.id)).toContain(
      claimed.lease.id,
    );
    expect(
      activeAfterHeartbeat.find((lease) => lease.id === claimed.lease.id)
        ?.expires_at,
    ).not.toBe(beforeHeartbeat);

    await sleep(2_150);
    expect(adapter.reapExpiredLeases()).toBeGreaterThanOrEqual(1);
    expect(
      adapter
        .listActiveScopeLeases(taskId)
        .some((lease) => lease.id === claimed.lease.id),
    ).toBe(false);
    try {
      adapter.heartbeatScopeLease(taskId, claimed.lease.id, 5);
      throw new Error("expired lease was unexpectedly revived");
    } catch (error) {
      expect(vaultCode(error)).toBe("LEASE_EXPIRED");
    }

    const reclaimed = adapter.claimScope({
      taskId,
      workspaceId,
      runId: runB,
      scope: "src.runtime",
      ttlSeconds: 60,
    });
    expect(reclaimed.lease.run_id).toBe(runB);
    expect(
      adapter
        .listActiveScopeLeases(taskId)
        .map((lease) => (lease as { run_id: string }).run_id),
    ).toEqual([runB]);
  }, 10_000);

  it("keeps run heartbeats observable and reports hierarchical conflicts", () => {
    const before = services.run.getRun(runA)?.heartbeat_at;
    const heartbeat = services.run.heartbeatRun(runA);
    expect(heartbeat.heartbeat_at).toBeTruthy();
    expect(heartbeat.heartbeat_at).not.toBe(before);
    expect(
      adapter
        .listActiveScopeLeases(taskId)
        .some((lease) => lease.run_id === runB),
    ).toBe(true);

    const child = adapter.claimScope({
      taskId,
      workspaceId,
      runId: runA,
      scope: "src.runtime.host",
      ttlSeconds: 5,
    });
    expect(child.conflicts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scope: "src.runtime", run_id: runB }),
      ]),
    );

    expect(
      services.conflict
        .listConflicts(taskId)
        .some(
          (conflict) =>
            (conflict.run_id_a === runB && conflict.run_id_b === runA) ||
            (conflict.run_id_a === runA && conflict.run_id_b === runB),
        ),
    ).toBe(true);
  });

  it("deduplicates the same commit key and rejects a stale snapshot", () => {
    const initial = services.snapshot.getSnapshot({
      task_id: taskId,
      workspace_id: workspaceId,
      run_id: runA,
    });
    const first = services.commit.appendCommit({
      task_id: taskId,
      workspace_id: workspaceId,
      run_id: runA,
      agent_id: "agent-a",
      summary: "first verified result",
      idempotency_key: "fixture-result-1",
      observed_snapshot_version: initial.snapshot_version,
    });
    expect(first.created).toBe(true);

    const retry = services.commit.appendCommit({
      task_id: taskId,
      workspace_id: workspaceId,
      run_id: runA,
      agent_id: "agent-a",
      summary: "first verified result (retry)",
      idempotency_key: "fixture-result-1",
      observed_snapshot_version: initial.snapshot_version,
    });
    expect(retry.created).toBe(false);
    expect(retry.commit.id).toBe(first.commit.id);

    const afterCommit = services.snapshot.getSnapshot({
      task_id: taskId,
      workspace_id: workspaceId,
      run_id: runA,
    });
    expect(afterCommit.snapshot_version).toBe(initial.snapshot_version + 1);
    expect(
      afterCommit.recommended_commits.some(
        (commit) => commit.id === first.commit.id,
      ),
    ).toBe(true);

    expect(() =>
      services.commit.appendCommit({
        task_id: taskId,
        workspace_id: workspaceId,
        run_id: runB,
        agent_id: "agent-b",
        summary: "stale concurrent result",
        idempotency_key: "fixture-result-stale",
        observed_snapshot_version: initial.snapshot_version,
      }),
    ).toThrow();
    try {
      services.commit.appendCommit({
        task_id: taskId,
        workspace_id: workspaceId,
        run_id: runB,
        agent_id: "agent-b",
        summary: "stale concurrent result",
        idempotency_key: "fixture-result-stale",
        observed_snapshot_version: initial.snapshot_version,
      });
    } catch (error) {
      expect(vaultCode(error)).toBe("STALE_SNAPSHOT");
    }
  });
});
