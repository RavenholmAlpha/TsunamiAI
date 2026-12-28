import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import {
  type AttachArtifactInput,
  type MemoryArtifact,
  type MemoryEntry,
  type MemoryQuery,
  type MemorySearchQuery,
  type MemoryService,
  type MemorySnapshot,
  MemoryStore,
  type MemoryUpdate,
  type RememberInput,
} from "./memory.js";

interface VaultServices {
  task: {
    createTask(input: {
      title: string;
      description?: string;
      goal?: string;
      constraints?: string[];
      acceptance_criteria?: string[];
    }): VaultTask;
    getTask(id: string): VaultTask | null;
    listTasks(status?: string): VaultTaskRow[];
  };
  workspace: {
    createWorkspace(input: {
      task_id: string;
      name: string;
      repo_root: string;
      branch?: string;
      base_revision?: string;
    }): VaultWorkspace;
    listWorkspaces(taskId: string): VaultWorkspaceRow[];
  };
  run: {
    registerRun(input: {
      task_id: string;
      workspace_id?: string;
      logical_agent_id: string;
      session_id?: string;
    }): VaultRun;
    heartbeatRun(id: string): VaultRun;
    endRun(id: string, status?: string): VaultRun;
    listRuns(taskId: string, status?: string): VaultRunRow[];
  };
  snapshot: {
    getSnapshot(input: {
      task_id: string;
      run_id?: string;
      workspace_id?: string;
      scopes?: string[];
    }): unknown;
  };
  scope: {
    claimScope(input: {
      task_id: string;
      run_id: string;
      workspace_id?: string;
      scope: string;
      scope_kind?: string;
      ttl_seconds?: number;
    }): {
      lease: {
        id: string;
        task_id: string;
        scope_id: string;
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
      task_id: string;
      scope_id: string;
      run_id: string;
      status: string;
      heartbeat_at: string;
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
      scopes?: string[];
      artifacts?: Array<{
        kind: string;
        title?: string;
        content: string;
        mime_type?: string;
      }>;
      risks?: string[];
      next_actions?: string[];
    }): { commit: { id?: string } & Record<string, unknown>; created: boolean };
    listCommits(taskId: string, limit?: number): VaultCommitRow[];
  };
  conflict: {
    listConflicts(taskId?: string): VaultConflictRow[];
  };
  closeDb?: () => void;
}
interface VaultTask {
  id: string;
}
/** Rows mirror vault/src/core/types.ts; only fields the graph reads. */
export interface VaultTaskRow {
  id: string;
  title: string;
  description?: string | null;
  status: string;
  goal?: string | null;
  created_at: string;
  updated_at: string;
}
export interface VaultWorkspaceRow {
  id: string;
  task_id: string;
  name: string;
  repo_root: string;
  branch?: string | null;
  created_at: string;
}
export interface VaultRunRow {
  id: string;
  task_id: string;
  workspace_id?: string | null;
  logical_agent_id: string;
  session_id?: string | null;
  status: string;
  started_at: string;
  heartbeat_at: string;
  ended_at?: string | null;
}
export interface VaultCommitRow {
  id: string;
  task_id: string;
  run_id: string;
  agent_id: string;
  summary: string;
  status: string;
  created_at: string;
}
export interface VaultConflictRow {
  scope_a: string;
  scope_b: string;
  run_id_a: string;
  run_id_b: string;
  level: "high" | "medium";
  lease_id_a: string;
  lease_id_b: string;
}

/** One task shown as a column in the project graph. */
export interface VaultGraphTask {
  id: string;
  title: string;
  status: string;
  goal?: string;
  updatedAt: string;
  workspaceName: string;
  branch?: string;
}
/** An agent run: the graph node that owns leases and produces commits. */
export interface VaultGraphRun {
  id: string;
  taskId: string;
  agentId: string;
  sessionId?: string;
  status: string;
  startedAt: string;
  heartbeatAt: string;
  endedAt?: string;
  /** True when this host still holds a live session context for the run. */
  liveInThisHost: boolean;
}
/** An active scope lock held by a run. */
export interface VaultGraphLease {
  id: string;
  taskId: string;
  runId: string;
  scope: string;
  status: string;
  acquiredAt: string;
  heartbeatAt: string;
  expiresAt: string;
}
/** A readable result other agents can inherit. */
export interface VaultGraphCommit {
  id: string;
  taskId: string;
  runId: string;
  agentId: string;
  summary: string;
  status: string;
  createdAt: string;
}
export interface VaultProjectGraph {
  available: boolean;
  /** Why the graph is empty when Vault could not be loaded. */
  reason?: string;
  projectRoot: string;
  tasks: VaultGraphTask[];
  runs: VaultGraphRun[];
  leases: VaultGraphLease[];
  conflicts: VaultConflictRow[];
  commits: VaultGraphCommit[];
}
interface VaultWorkspace {
  id: string;
}
interface VaultRun {
  id: string;
}

export interface VaultRunContext {
  taskId: string;
  workspaceId: string;
  runId: string;
  snapshotVersion: number;
}

export interface VaultScopeClaimInput {
  taskId: string;
  runId: string;
  workspaceId?: string;
  scope: string;
  scopeKind?: string;
  ttlSeconds?: number;
}

export interface VaultScopeLease {
  id: string;
  task_id: string;
  scope_id: string;
  run_id: string;
  status: string;
  expires_at: string;
  heartbeat_at: string;
}

export interface VaultScopeClaim {
  lease: VaultScopeLease;
  conflicts: Array<{ scope: string; run_id: string; level: string }>;
}

export interface VaultAdapterOptions {
  /** Explicit workspace root used by dev builds and tests. */
  workspaceRoot?: string;
}

export function findVaultEntrypoint(
  dataDir: string,
  options: VaultAdapterOptions = {},
): string | undefined {
  const entry = path.join("vault", "dist", "src", "core", "index.js");
  const roots = [
    options.workspaceRoot,
    process.cwd(),
    path.dirname(fileURLToPath(import.meta.url)),
    path.resolve(dataDir, ".."),
    path.resolve(dataDir, "..", ".."),
  ].filter((root): root is string => Boolean(root));
  const configured = process.env.TSUNAMI_VAULT_DIST;
  const candidates = configured
    ? [
        path.resolve(configured),
        path.join(path.resolve(configured), "src", "core", "index.js"),
      ]
    : [];
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string })
    .resourcesPath;
  if (resourcesPath) {
    candidates.push(
      path.resolve(
        resourcesPath,
        "app.asar",
        "dist-electron",
        "vault-bundle.cjs",
      ),
      path.resolve(
        resourcesPath,
        "app.asar.unpacked",
        "dist-electron",
        "vault-bundle.cjs",
      ),
    );
  }
  // Prefer the installer-owned bundle whenever Electron exposes a resources
  // directory. This prevents a packaged app launched from a checkout from
  // accidentally loading a source Vault (and its Node ABI) via process.cwd().
  candidates.push(
    path.resolve(process.cwd(), "dist-electron", "vault-bundle.cjs"),
  );
  for (const root of roots) {
    candidates.push(path.resolve(root, entry));
    candidates.push(path.resolve(root, "vault", "src", "core", "index.js"));
    candidates.push(
      path.resolve(
        root,
        "..",
        "..",
        "vault",
        "dist",
        "src",
        "core",
        "index.js",
      ),
    );
  }
  for (const candidate of new Set(candidates)) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

/** Durable tag identifying the shared Vault task of one TSUNAMI project. */
export function projectTaskMarker(projectId: string): string {
  return `[TSUNAMI_PROJECT] ${projectId}`;
}

function withSqliteRetry<T>(work: () => T): T {
  for (let attempt = 0; ; attempt++) {
    try {
      return work();
    } catch (error) {
      const code = (error as { code?: string }).code ?? "";
      if (
        attempt >= 10 ||
        (!code.startsWith("SQLITE_IOERR") && code !== "SQLITE_BUSY")
      )
        throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

export class VaultAdapter implements MemoryService {
  private services?: VaultServices;
  private contextBySession = new Map<string, VaultRunContext>();
  /** Project-level Vault task/workspace shared by every session of a project. */
  private taskByProject = new Map<
    string,
    { taskId: string; workspaceId: string }
  >();
  private initialized = false;
  private vaultDbPath?: string;
  private readonly memory: MemoryStore;
  private readonly workspaceRoot?: string;

  constructor(
    private readonly dataDir: string,
    options: VaultAdapterOptions = {},
  ) {
    this.workspaceRoot = options.workspaceRoot;
    this.memory = new MemoryStore(path.join(dataDir, "memory"));
  }

  close(): void {
    try {
      this.services?.closeDb?.();
    } catch {
      /* best effort */
    }
    this.memory.close();
  }

  /** Reconcile leases whose TTL elapsed while the embedded Vault process was
   * offline or before a new claim. Vault's service query hides these rows, but
   * its partial unique index still requires an explicit terminal status. */
  reapExpiredLeases(): number {
    const dbPath = this.vaultDbPath ?? process.env.VAULT_DB_PATH;
    if (!dbPath || !fs.existsSync(dbPath)) return 0;
    const db = new Database(dbPath);
    try {
      db.pragma("busy_timeout = 5000");
      const result = db
        .prepare(
          "UPDATE leases SET status = 'expired', released_at = ? WHERE status = 'active' AND expires_at <= ?",
        )
        .run(new Date().toISOString(), new Date().toISOString());
      return Number(result.changes);
    } finally {
      db.close();
    }
  }

  initialize(): { available: boolean; message: string } {
    if (this.initialized)
      return this.services
        ? { available: true, message: "Embedded Vault ready" }
        : { available: false, message: "Embedded Vault unavailable" };
    this.initialized = true;
    const candidate = findVaultEntrypoint(this.dataDir, {
      workspaceRoot: this.workspaceRoot,
    });
    if (!candidate)
      return {
        available: false,
        message:
          "Vault build not found; local runtime continues without embedded collaboration state",
      };
    try {
      process.env.VAULT_DATA_DIR = path.join(this.dataDir, "vault");
      process.env.VAULT_DB_PATH = path.join(
        this.dataDir,
        "vault",
        "sqlite",
        "vault.db",
      );
      this.vaultDbPath = process.env.VAULT_DB_PATH;
      process.env.VAULT_ARTIFACT_DIR = path.join(
        this.dataDir,
        "vault",
        "artifacts",
      );
      const loaded = createRequire(import.meta.url)(candidate) as {
        services?: VaultServices;
        closeDb?: () => void;
      };
      if (!loaded.services) throw new Error("Vault services export is missing");
      this.services = loaded.closeDb
        ? { ...loaded.services, closeDb: loaded.closeDb }
        : loaded.services;
      return {
        available: true,
        message: `Embedded Vault loaded from ${candidate}`,
      };
    } catch (error) {
      return {
        available: false,
        message: `Vault initialization failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  remember(input: RememberInput): MemoryEntry {
    this.initialize();
    const entry = this.memory.remember(input);
    return this.mirrorMemory(entry, "remember");
  }

  recall(query: MemoryQuery = {}): MemoryEntry[] {
    return this.memory.recall(query);
  }

  search(query: MemorySearchQuery): MemoryEntry[] {
    return this.memory.search(query);
  }

  update(id: string, patch: MemoryUpdate): MemoryEntry {
    this.initialize();
    const entry = this.memory.update(id, patch);
    return this.mirrorMemory(entry, "update");
  }

  forget(id: string): MemoryEntry {
    this.initialize();
    const entry = this.memory.forget(id);
    return this.mirrorMemory(entry, "forget");
  }

  snapshot(query: MemoryQuery = {}): MemorySnapshot {
    return this.memory.snapshot(query);
  }

  attachArtifact(memoryId: string, input: AttachArtifactInput): MemoryArtifact {
    this.initialize();
    const artifact = this.memory.attachArtifact(memoryId, input);
    if (!this.services) return artifact;
    try {
      const entry = this.memory.get(memoryId);
      if (!entry) return artifact;
      const context = this.ensureMemoryContext(
        entry.projectId,
        entry.sessionId,
      );
      const result = this.services.commit.appendCommit({
        task_id: context.taskId,
        workspace_id: context.workspaceId,
        run_id: context.runId,
        agent_id: "tsunami-memory",
        summary: `[TSUNAMI_MEMORY_ARTIFACT] ${entry.key}`,
        idempotency_key: `memory-artifact-${artifact.id}`,
        observed_snapshot_version: context.snapshotVersion,
        scopes: entry.scope ? [entry.scope] : undefined,
        artifacts: [
          {
            kind: input.kind,
            title: input.title,
            content: Buffer.isBuffer(input.content)
              ? input.content.toString("utf8")
              : input.content,
            mime_type: input.mimeType,
          },
        ],
      });
      context.snapshotVersion += 1;
      this.memory.markVault(memoryId, result.commit.id);
      return this.memory.markArtifactVault(artifact.id);
    } catch {
      return artifact;
    }
  }

  startSession(
    sessionId: string,
    projectId: string,
    projectRoot: string,
    title: string,
    objective?: string,
    /**
     * The project that dispatched this one as a multi-agent worker. Workers
     * join the dispatcher's task (with their own workspace for the worktree
     * root) so siblings and the dispatcher conflict on the same scopes.
     */
    collaborationParent?: { projectId: string; rootPath: string },
  ): VaultRunContext | undefined {
    if (!this.services) return undefined;
    // Upstream Vault enables WAL before setting busy_timeout; retry transient
    // lock errors right after an abrupt Host restart on Windows.
    return withSqliteRetry(() => {
      const services = this.services!;
      // Leases, snapshots and commits are all partitioned by Vault task, so
      // every session of a project must share one task. Each session still gets
      // its own run, which is what makes parallel sessions conflict on a scope.
      const shared = collaborationParent
        ? (() => {
            const parent = this.ensureProjectTask(
              collaborationParent.projectId,
              collaborationParent.rootPath,
              title,
            );
            return {
              taskId: parent.taskId,
              workspaceId: this.ensureWorkspace(parent.taskId, projectRoot),
            };
          })()
        : this.ensureProjectTask(projectId, projectRoot, title);
      const run = services.run.registerRun({
        task_id: shared.taskId,
        workspace_id: shared.workspaceId,
        logical_agent_id: "tsunami-main",
        session_id: sessionId,
      });
      const snapshot = services.snapshot.getSnapshot({
        task_id: shared.taskId,
        run_id: run.id,
        workspace_id: shared.workspaceId,
      }) as { snapshot_version?: number };
      const context: VaultRunContext = {
        taskId: shared.taskId,
        workspaceId: shared.workspaceId,
        runId: run.id,
        snapshotVersion: snapshot.snapshot_version ?? 0,
      };
      this.contextBySession.set(sessionId, context);
      void objective;
      return context;
    });
  }

  /**
   * Find or create the single Vault task for a project. The task is tagged
   * with a marker description so it is rediscovered after a host restart.
   */
  private ensureProjectTask(
    projectId: string,
    projectRoot: string,
    title: string,
  ): { taskId: string; workspaceId: string } {
    if (!this.services) throw new Error("Vault unavailable");
    const cached = this.taskByProject.get(projectId);
    if (cached) return cached;
    const marker = projectTaskMarker(projectId);
    const root = path.resolve(projectRoot);
    let taskId = this.services.task
      .listTasks()
      .find((task) => task.description === marker)?.id;
    if (!taskId)
      taskId = this.services.task.createTask({
        title: `Project ${path.basename(root) || title}`,
        description: marker,
        acceptance_criteria: [],
      }).id;
    const shared = { taskId, workspaceId: this.ensureWorkspace(taskId, root) };
    this.taskByProject.set(projectId, shared);
    return shared;
  }

  /** Find or create the workspace of a task for one repository root. */
  private ensureWorkspace(taskId: string, projectRoot: string): string {
    if (!this.services) throw new Error("Vault unavailable");
    const root = path.resolve(projectRoot);
    return (
      this.services.workspace
        .listWorkspaces(taskId)
        .find((workspace) => path.resolve(workspace.repo_root) === root)?.id ??
      this.services.workspace.createWorkspace({
        task_id: taskId,
        name: path.basename(root),
        repo_root: root,
      }).id
    );
  }

  getSessionContext(sessionId: string): VaultRunContext | undefined {
    return this.contextBySession.get(sessionId);
  }

  heartbeat(sessionId: string): void {
    const context = this.contextBySession.get(sessionId);
    if (context && this.services) this.services.run.heartbeatRun(context.runId);
  }

  /**
   * Aggregate the collaboration graph for one project.
   *
   * Vault stores no project id: startSession discards it and creates a task
   * per session. The only project dimension is Workspace.repo_root, so tasks
   * are matched by resolving that path against the requested root.
   */
  projectGraph(projectRoot: string, taskLimit = 12): VaultProjectGraph {
    const status = this.initialize();
    const empty: VaultProjectGraph = {
      available: false,
      reason: status.message,
      projectRoot,
      tasks: [],
      runs: [],
      leases: [],
      conflicts: [],
      commits: [],
    };
    if (!this.services || !status.available) return empty;
    this.reapExpiredLeases();
    const target = path.resolve(projectRoot);
    const liveRunIds = new Set(
      [...this.contextBySession.values()].map((context) => context.runId),
    );
    const graph: VaultProjectGraph = {
      available: true,
      projectRoot,
      tasks: [],
      runs: [],
      leases: [],
      conflicts: [],
      commits: [],
    };
    for (const task of this.services.task.listTasks()) {
      if (graph.tasks.length >= taskLimit) break;
      const owned = this.services.workspace
        .listWorkspaces(task.id)
        .find((workspace) => path.resolve(workspace.repo_root) === target);
      if (!owned) continue;
      graph.tasks.push({
        id: task.id,
        title: task.title,
        status: task.status,
        ...(task.goal ? { goal: task.goal } : {}),
        updatedAt: task.updated_at,
        workspaceName: owned.name,
        ...(owned.branch ? { branch: owned.branch } : {}),
      });
      for (const run of this.services.run.listRuns(task.id))
        graph.runs.push({
          id: run.id,
          taskId: run.task_id,
          agentId: run.logical_agent_id,
          ...(run.session_id ? { sessionId: run.session_id } : {}),
          status: run.status,
          startedAt: run.started_at,
          heartbeatAt: run.heartbeat_at,
          ...(run.ended_at ? { endedAt: run.ended_at } : {}),
          liveInThisHost: liveRunIds.has(run.id),
        });
      for (const lease of this.services.scope.listActiveLeases(task.id))
        graph.leases.push({
          id: lease.id,
          taskId: lease.task_id,
          runId: lease.run_id,
          scope:
            (lease as { scope_name?: string }).scope_name ?? lease.scope_id,
          status: lease.status,
          acquiredAt:
            (lease as { acquired_at?: string }).acquired_at ??
            lease.heartbeat_at,
          heartbeatAt: lease.heartbeat_at,
          expiresAt: lease.expires_at,
        });
      for (const commit of this.services.commit.listCommits(task.id, 8))
        graph.commits.push({
          id: commit.id,
          taskId: commit.task_id,
          runId: commit.run_id,
          agentId: commit.agent_id,
          summary: commit.summary,
          status: commit.status,
          createdAt: commit.created_at,
        });
      graph.conflicts.push(...this.services.conflict.listConflicts(task.id));
    }
    return graph;
  }

  /**
   * Claim a logical collaboration scope through embedded Vault. The upstream
   * service filters expired leases when listing but intentionally leaves their
   * rows active; reclaim them at the adapter boundary before claiming so its
   * partial unique index cannot strand a scope after worker loss.
   */
  claimScope(input: VaultScopeClaimInput): VaultScopeClaim {
    this.initialize();
    if (!this.services?.scope)
      throw new Error("Vault scope service is unavailable");
    this.reapExpiredLeases();
    return this.services.scope.claimScope({
      task_id: input.taskId,
      run_id: input.runId,
      workspace_id: input.workspaceId,
      scope: input.scope,
      scope_kind: input.scopeKind,
      ttl_seconds: input.ttlSeconds,
    });
  }

  /**
   * Heartbeats are accepted only for leases that are still live. This avoids
   * reviving a lease after its TTL and makes stale worker writes fail closed.
   */
  heartbeatScopeLease(
    taskId: string,
    leaseId: string,
    ttlSeconds?: number,
  ): void {
    this.initialize();
    if (!this.services?.scope)
      throw new Error("Vault scope service is unavailable");
    this.reapExpiredLeases();
    if (
      !this.services.scope
        .listActiveLeases(taskId)
        .some((lease) => lease.id === leaseId)
    ) {
      const error = new Error(`Lease ${leaseId} is expired or inactive`);
      Object.assign(error, { code: "LEASE_EXPIRED" });
      throw error;
    }
    this.services.scope.heartbeatLease(leaseId, ttlSeconds);
  }

  listActiveScopeLeases(taskId: string): VaultScopeLease[] {
    this.initialize();
    if (!this.services?.scope)
      throw new Error("Vault scope service is unavailable");
    this.reapExpiredLeases();
    return this.services.scope.listActiveLeases(taskId);
  }

  /**
   * Record a run's final answer. Best effort: appendCommit is synchronous, so
   * it is guarded here; a Vault failure must never fail a finished run. Sibling
   * sub-agents share a task, so a stale snapshot is refreshed and retried once.
   */
  appendResult(sessionId: string, summary: string, diff?: string): void {
    const context = this.contextBySession.get(sessionId);
    const services = this.services;
    if (!context || !services) return;
    const commit = () =>
      services.commit.appendCommit({
        task_id: context.taskId,
        workspace_id: context.workspaceId,
        run_id: context.runId,
        agent_id: "tsunami-main",
        summary,
        idempotency_key: `run-${sessionId}-${context.runId}-result`,
        observed_snapshot_version: context.snapshotVersion,
        ...(diff
          ? {
              artifacts: [
                {
                  kind: "diff",
                  title: "Agent result",
                  content: diff,
                  mime_type: "text/plain",
                },
              ],
            }
          : {}),
      });
    try {
      commit();
      context.snapshotVersion += 1;
    } catch (error) {
      if (!isStaleSnapshot(error)) return;
      try {
        context.snapshotVersion = this.currentSnapshotVersion(context);
        commit();
        context.snapshotVersion += 1;
      } catch {
        /* preserve application result */
      }
    }
  }

  /** The task's live snapshot version, for retrying a stale commit. */
  private currentSnapshotVersion(context: VaultRunContext): number {
    const snapshot = this.services?.snapshot.getSnapshot({
      task_id: context.taskId,
      run_id: context.runId,
      workspace_id: context.workspaceId,
    }) as { snapshot_version?: number } | undefined;
    return snapshot?.snapshot_version ?? context.snapshotVersion;
  }

  endSession(sessionId: string, status: string): void {
    const context = this.contextBySession.get(sessionId);
    if (context && this.services) {
      try {
        this.services.run.endRun(context.runId, status);
      } catch {
        /* preserve application result */
      }
    }
  }

  private mirrorMemory(entry: MemoryEntry, operation: string): MemoryEntry {
    if (!this.services) return entry;
    try {
      const context = this.ensureMemoryContext(
        entry.projectId,
        entry.sessionId,
      );
      const result = this.services.commit.appendCommit({
        task_id: context.taskId,
        workspace_id: context.workspaceId,
        run_id: context.runId,
        agent_id: "tsunami-memory",
        summary: `[TSUNAMI_MEMORY] ${operation} ${entry.key} v${entry.version} (${entry.status})`,
        idempotency_key: `memory-${entry.id}-v${entry.version}-${operation}`,
        observed_snapshot_version: context.snapshotVersion,
        scopes: entry.scope ? [entry.scope] : undefined,
        artifacts: [
          {
            kind: "memory",
            title: entry.key,
            content: JSON.stringify({
              key: entry.key,
              content: entry.content,
              kind: entry.kind,
              scope: entry.scope,
              confidence: entry.confidence,
              confirmationStatus: entry.confirmationStatus,
              status: entry.status,
              metadata: entry.metadata,
            }),
            mime_type: "application/json",
          },
        ],
      });
      context.snapshotVersion += 1;
      return this.memory.markVault(entry.id, result.commit.id);
    } catch {
      return this.memory.markLocal(entry.id);
    }
  }

  private ensureMemoryContext(
    projectId?: string,
    sessionId?: string,
  ): VaultRunContext {
    if (!this.services) throw new Error("Vault unavailable");
    const sessionContext = sessionId
      ? this.contextBySession.get(sessionId)
      : undefined;
    if (sessionContext) return sessionContext;
    const key = projectId
      ? `__tsunami_memory_project__${projectId}`
      : (sessionId ?? "__tsunami_memory__global");
    const existing = this.contextBySession.get(key);
    if (existing) return existing;
    const task = this.services.task.createTask({
      title: "TSUNAMI long-term memory",
      goal: projectId
        ? `Memory for project ${projectId}`
        : "TSUNAMI memory index",
      acceptance_criteria: [],
    });
    const workspace = this.services.workspace.createWorkspace({
      task_id: task.id,
      name: "tsunami-memory",
      repo_root: this.dataDir,
    });
    const run = this.services.run.registerRun({
      task_id: task.id,
      workspace_id: workspace.id,
      logical_agent_id: "tsunami-memory",
      session_id: key,
    });
    const snapshot = this.services.snapshot.getSnapshot({
      task_id: task.id,
      run_id: run.id,
      workspace_id: workspace.id,
    }) as { snapshot_version?: number };
    const context: VaultRunContext = {
      taskId: task.id,
      workspaceId: workspace.id,
      runId: run.id,
      snapshotVersion: snapshot.snapshot_version ?? 0,
    };
    this.contextBySession.set(key, context);
    if (sessionId) this.contextBySession.set(sessionId, context);
    return context;
  }
}

function isStaleSnapshot(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return (
    code === "STALE_SNAPSHOT" ||
    (error instanceof Error && /is stale \(current/.test(error.message))
  );
}
