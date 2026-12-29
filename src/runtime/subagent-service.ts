import crypto from "node:crypto";
import fs, { realpath } from "node:fs/promises";
import path from "node:path";
import type { PermissionMode } from "../shared/contracts.js";
import type { RunOverrides } from "./agent-engine.js";
import type { EngineAitlGuardOptions } from "./engine-adapter.js";
import { GitService } from "./git.js";
import { acquireGitOperationLock } from "./git-operation-lock.js";
import type { CoordinatorEvent, MultiAgentCoordinator } from "./multi-agent.js";
import type { RuntimeStore } from "./store.js";
import {
  isInternalAitlRole,
  loadRoles,
  type SubagentRole,
} from "./subagent-roles.js";
import { captureWorkspaceSnapshot } from "./workspace-digest.js";

export type SubagentStatus =
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "timed_out";

export interface SubagentRecord {
  id: string;
  parentSessionId: string;
  role: string;
  description: string;
  sessionId: string;
  runId: string;
  projectId: string;
  worktreePath?: string;
  scratchPath?: string;
  branch?: string;
  baselineRevision?: string;
  archivedReviewRevision?: string;
  mergeApplied?: boolean;
  mergedCommit?: string;
  cleanupWarning?: string;
  status: SubagentStatus;
  error?: string;
  /** Settings reused when send_message continues the same child session. */
  permissionMode: PermissionMode;
  readOnly: boolean;
  allowedTools?: string[];
  model?: string;
  /** Serializable overrides persisted across restarts for continueRun. */
  aitlGuard?: EngineAitlGuardOptions;
  cwdOverride?: string;
  /** Background results reach the parent as a notification, not a return. */
  background: boolean;
  /** The notification, as long as the parent has not had it. */
  note?: string;
}

export interface SubagentResult extends SubagentRecord {
  answer: string;
  changedFiles: string[];
  diffSummary: string;
  error?: string;
}

export type SubagentMergeResult =
  | { merged: true; commit: string; cleanupWarning?: string }
  | { merged: false; reason: string; conflicts?: string[] };

export interface SpawnInput {
  description: string;
  prompt: string;
  subagent_type: string;
  run_in_background?: boolean;
  permission_mode?: PermissionMode;
  depends_on?: string[];
  /** Optional AITL / Team-Worktree run overrides passed by AitlSupervisorService. */
  overrides?: RunOverrides;
}

export interface ParentContext {
  sessionId: string;
  permissionMode: PermissionMode;
}

/** Starts and stops sub-agent runs; the Host backs it with an AgentEngine. */
export interface RunStarter {
  start(
    sessionId: string,
    prompt: string,
    permissionMode: PermissionMode,
    overrides: RunOverrides,
    providerId?: string,
  ): { runId: string };
  abort(runId: string): Promise<void>;
}

const ORDER: PermissionMode[] = ["ask", "auto", "full", "yolo"];

/** A sub-agent may ask for less than its parent has, never more. */
export function narrowPermission(
  parent: PermissionMode,
  requested?: PermissionMode,
): PermissionMode {
  if (!requested || !ORDER.includes(requested)) return parent;
  return ORDER[
    Math.min(ORDER.indexOf(parent), ORDER.indexOf(requested))
  ] as PermissionMode;
}

const TERMINAL = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "interrupted",
  "unknown",
]);
const DIFF_BUDGET = 6_000;
const UNCERTAIN =
  "Sub-agent stopped during a tool call; its outcome is uncertain and it was not resumed";

export interface SubagentServiceDeps {
  store: RuntimeStore;
  dataDir: string;
  coordinator: MultiAgentCoordinator;
  runs: RunStarter;
  emit: (event: CoordinatorEvent) => void;
  limits?: {
    maxDepth?: number;
    maxConcurrent?: number;
    timeoutMs?: number;
    pollIntervalMs?: number;
  };
}

/**
 * Model-facing sub-agents. Each spawn creates a child session (linked by
 * parentSessionId) and runs it under a role; worktree roles get their own
 * git worktree through the coordinator.
 */
export class SubagentService {
  private stopping = false;
  private stopTask?: Promise<void>;
  private readonly lifetime = new Set<Promise<unknown>>();
  private readonly lifetimeErrors: unknown[] = [];
  private own<T>(task: Promise<T>): Promise<T> {
    this.lifetime.add(task);
    void task.then(
      () => {
        this.lifetime.delete(task);
      },
      (error) => {
        this.lifetime.delete(task);
        if (
          this.stopping &&
          !(
            error instanceof Error &&
            /^(Subagent service|Coordinator) stopping$/.test(error.message)
          ) &&
          !this.lifetimeErrors.includes(error)
        )
          this.lifetimeErrors.push(error);
      },
    );
    return task;
  }
  stopAdmission(): void {
    this.stopping = true;
  }
  shutdown(): Promise<void> {
    this.stopAdmission();
    this.stopTask ??= (async () => {
      const cancellations = await Promise.allSettled(
        [...this.records.values()]
          .filter((record) => record.status === "running")
          .map((record) => this.deps.runs.abort(record.runId)),
      );
      while (this.lifetime.size) await Promise.allSettled([...this.lifetime]);
      await Promise.allSettled([...this.completions.values()]);
      const failures = [
        ...this.lifetimeErrors,
        ...cancellations
          .filter(
            (result): result is PromiseRejectedResult =>
              result.status === "rejected",
          )
          .map((result) => result.reason),
      ];
      if (failures.length)
        throw new AggregateError(failures, "Subagent finalization failed");
    })();
    return this.stopTask;
  }
  private readonly git = new GitService();
  private readonly records = new Map<string, SubagentRecord>();
  private readonly recordOverrides = new Map<string, RunOverrides>();
  private readonly completions = new Map<string, Promise<SubagentResult>>();
  private readonly slots = new Map<string, Set<Promise<void>>>();
  private readonly mergingWorkspaces = new Set<string>();
  /** Finished background agents not yet seen by their parent, per parent session. */
  private readonly notifications = new Map<
    string,
    Array<{ id: string; text: string }>
  >();
  private readonly maxDepth: number;
  private readonly maxConcurrent: number;
  private readonly timeoutMs: number;
  private readonly pollIntervalMs: number;

  constructor(private readonly deps: SubagentServiceDeps) {
    this.maxDepth = Math.max(1, deps.limits?.maxDepth ?? 2);
    this.maxConcurrent = Math.max(1, deps.limits?.maxConcurrent ?? 3);
    this.timeoutMs = Math.max(1, deps.limits?.timeoutMs ?? 15 * 60_000);
    this.pollIntervalMs = Math.max(1, deps.limits?.pollIntervalMs ?? 50);
  }

  roles(projectRoot: string): SubagentRole[] {
    return [...loadRoles(projectRoot, this.deps.dataDir).values()];
  }

  get(id: string): SubagentRecord | undefined {
    return this.records.get(id);
  }

  list(parentSessionId: string): SubagentRecord[] {
    return [...this.records.values()].filter(
      (record) => record.parentSessionId === parentSessionId,
    );
  }

  /** The sub-agent that owns a child session, if any. */
  forSession(sessionId: string): SubagentRecord | undefined {
    for (const record of this.records.values())
      if (record.sessionId === sessionId) return record;
    return undefined;
  }

  spawn(
    ...args: Parameters<SubagentService["spawnOwned"]>
  ): ReturnType<SubagentService["spawnOwned"]> {
    if (this.stopping)
      return Promise.reject(new Error("Subagent service stopping"));
    return this.own(this.spawnOwned(...args));
  }
  private async spawnOwned(
    parent: ParentContext,
    input: SpawnInput,
  ): Promise<SubagentResult | { id: string; status: "running" }> {
    const { store } = this.deps;
    const parentSession = store.getSession(parent.sessionId);
    if (!parentSession) throw new Error("Parent session not found");
    const project = store
      .listProjects()
      .find((candidate) => candidate.id === parentSession.projectId);
    if (!project) throw new Error("Project not found");
    const roles = loadRoles(project.rootPath, this.deps.dataDir);
    const role = roles.get(input.subagent_type);
    if (!role)
      throw new Error(
        `Unknown agent type: ${input.subagent_type}. Available: ${[...roles.keys()].filter((name) => !isInternalAitlRole(name)).join(", ")}`,
      );
    if (isInternalAitlRole(role.name) && !input.overrides?.aitlGuard) {
      throw new Error(
        `Agent type ${role.name} is reserved for AITL Swarm orchestration and requires aitlGuard overrides`,
      );
    }
    const parentRecord = this.forSession(parent.sessionId);
    if (parentRecord && roles.get(parentRecord.role)?.canSpawn === false)
      throw new Error(
        `Agent type ${parentRecord.role} cannot spawn sub-agents`,
      );
    if (this.depthOf(parent.sessionId) + 1 > this.maxDepth)
      throw new Error(
        `Sub-agent nesting limit reached (max depth ${this.maxDepth})`,
      );
    const permissionMode = narrowPermission(
      parent.permissionMode,
      input.permission_mode,
    );
    const dependencyContext = await this.dependencyContext(
      parent.sessionId,
      input.depends_on ?? [],
    );
    const release = await this.reserveSlot(
      parent.sessionId,
      role.name === "aitl-team-lead",
    );
    try {
      const id = `agent_${crypto.randomUUID().slice(0, 8)}`;
      let projectId = project.id;
      let worktreePath: string | undefined;
      let scratchPath: string | undefined;
      let branch: string | undefined;
      if (role.isolation === "worktree") {
        const gitTree = await this.git
          .worktreeTree(project.rootPath)
          .catch(() => undefined);
        if (gitTree) {
          const workspace = await this.deps.coordinator.createWorkspace(
            project.id,
            id,
            "work",
            input.description,
            permissionMode,
          );
          ({ projectId, worktreePath, branch } = workspace);
        } else {
          // Non-Git research folder fallback: isolate into scratch directory
          scratchPath = path.join(this.deps.dataDir, "scratch", id);
          await fs.mkdir(scratchPath, { recursive: true });
        }
      } else if (role.isolation === "scratch") {
        scratchPath = path.join(this.deps.dataDir, "scratch", id);
        await fs.mkdir(scratchPath, { recursive: true });
      }
      // role.isolation === "leased" runs zero-copy on project root (or team worktree override)
      // under L0 exclusive Path Leases + CoW SnapshotVault.
      const baseline = worktreePath
        ? await this.git.snapshot(worktreePath, `${id}-review-base`)
        : undefined;
      if (worktreePath && !baseline)
        throw new Error("Cannot capture sub-agent review baseline");
      if (this.stopping) throw new Error("Subagent service stopping");
      const session = store.createSession(
        projectId,
        input.description,
        "execute",
        undefined,
        parent.sessionId,
      );
      const allowedTools = role.tools ? [...role.tools] : undefined;
      const scratchNote = scratchPath
        ? `\n\n## Scratch Workspace\nIsolated scratch directory (no Git required): ${scratchPath}\nStore intermediate notes, scripts, and exported figures in this scratch directory; do not overwrite the parent project's curated files unless explicitly instructed.`
        : "";
      const effectiveOverrides: RunOverrides = {
        readOnly: role.readOnly,
        ...(allowedTools ? { allowedTools } : {}),
        ...(input.overrides ?? {}),
      };
      const { runId } = this.deps.runs.start(
        session.id,
        `${role.instructions}${scratchNote}\n\n## Task\n${input.prompt}${dependencyContext}`,
        permissionMode,
        effectiveOverrides,
        role.model,
      );
      const record: SubagentRecord = {
        id,
        parentSessionId: parent.sessionId,
        role: role.name,
        description: input.description,
        sessionId: session.id,
        runId,
        projectId,
        ...(worktreePath ? { worktreePath, branch } : {}),
        ...(scratchPath ? { scratchPath } : {}),
        ...(baseline ? { baselineRevision: baseline.commit } : {}),
        status: "running",
        permissionMode,
        readOnly: effectiveOverrides.readOnly ?? role.readOnly,
        ...(effectiveOverrides.allowedTools
          ? { allowedTools: [...effectiveOverrides.allowedTools] }
          : {}),
        ...(effectiveOverrides.aitlGuard
          ? { aitlGuard: effectiveOverrides.aitlGuard }
          : {}),
        ...(effectiveOverrides.cwdOverride
          ? { cwdOverride: effectiveOverrides.cwdOverride }
          : {}),
        ...(role.model ? { model: role.model } : {}),
        background: input.run_in_background === true,
      };
      this.records.set(id, record);
      this.recordOverrides.set(id, effectiveOverrides);
      this.deps.store.saveSubagent(record);
      this.deps.emit({
        type: "multi_agent.dispatched",
        projectId: project.id,
        sessionId: session.id,
        runId,
        payload: {
          agentId: id,
          role: role.name,
          parentSessionId: parent.sessionId,
          ...(worktreePath ? { worktreePath } : {}),
          ...(scratchPath ? { scratchPath } : {}),
        },
      });
      const done = this.own(this.finish(record).finally(release));
      this.completions.set(id, done);
      if (input.run_in_background) return { id, status: "running" };
      return done;
    } catch (error) {
      release();
      throw error;
    }
  }

  /** A parent may only reach its own sub-agents. */
  private owned(parentSessionId: string, id: string): SubagentRecord {
    const record = this.records.get(id);
    if (!record || record.parentSessionId !== parentSessionId)
      throw new Error(`Sub-agent not found: ${id}`);
    return record;
  }

  async wait(
    parentSessionId: string,
    ids: string[],
    timeoutMs = this.timeoutMs,
  ): Promise<SubagentResult[]> {
    const pending = ids.map((id) => {
      const record = this.owned(parentSessionId, id);
      const completion = this.completions.get(id);
      if (completion) return completion;
      if (record.status !== "running") return this.readResult(record);
      throw new Error("Sub-agent has no active completion handle");
    });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), timeoutMs);
    });
    const results = await Promise.race([Promise.all(pending), timeout]).finally(
      () => clearTimeout(timer),
    );
    // Timed out waiting: report current state without aborting anything.
    if (!results)
      return ids.map((id) => ({
        ...this.owned(parentSessionId, id),
        answer: "",
        changedFiles: [],
        diffSummary: "",
      }));
    // The caller now holds these results; drop their queued notifications.
    for (const id of ids) this.forgetNote(id);
    const queue = this.notifications.get(parentSessionId);
    if (queue)
      this.notifications.set(
        parentSessionId,
        queue.filter((note) => !ids.includes(note.id)),
      );
    return results;
  }

  /** Read a review page; continuation must refer to the same captured worktree. */
  async reviewDiff(
    parentSessionId: string,
    id: string,
    offset = 0,
    limit = 6000,
    expectedTree?: string,
  ) {
    const record = this.owned(parentSessionId, id);
    if (!record.worktreePath && !record.archivedReviewRevision)
      throw new Error("Only worktree sub-agents have review diffs");
    if (record.status === "running")
      throw new Error("Wait for the sub-agent to finish before reviewing");
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 2 ||
      limit > 12000
    )
      throw new Error(
        "Review offset must be non-negative and limit must be 2..12000 characters",
      );
    if (offset > 0 && !expectedTree)
      throw new Error(
        "Continuation pages require expected_tree from the preceding page",
      );
    const diff = await this.reviewSource(record);
    if (!diff.ok || !diff.currentTree)
      throw new Error(diff.stderr || "Review diff unavailable");
    if (expectedTree && expectedTree !== diff.currentTree)
      throw new Error(
        "Review snapshot changed; restart at offset 0 without expected_tree",
      );
    const text = diff.stdout;
    if (offset > text.length)
      throw new Error("Review offset exceeds diff length");
    let end = Math.min(offset + limit, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    return {
      agentId: id,
      baselineRevision: record.baselineRevision,
      currentTree: diff.currentTree,
      offset,
      totalCharacters: text.length,
      diff: text.slice(offset, end),
      ...(end < text.length ? { nextOffset: end } : {}),
      verified: false,
    };
  }

  private forgetNote(id: string): void {
    const record = this.records.get(id);
    if (!record?.note) return;
    record.note = undefined;
    this.deps.store.saveSubagent(record);
  }

  /** Take and clear the notifications waiting for a parent session. */
  drainNotifications(parentSessionId: string): string[] {
    const queue = this.notifications.get(parentSessionId) ?? [];
    this.notifications.delete(parentSessionId);
    for (const { id } of queue) this.forgetNote(id);
    return queue.map((note) => note.text);
  }

  async cancel(
    parentSessionId: string,
    id: string,
    discard = false,
  ): Promise<SubagentRecord> {
    this.owned(parentSessionId, id);
    if (!discard) return this.cancelOwned(parentSessionId, id, false);
    const root = await realpath(this.projectRootOf(parentSessionId));
    const key = process.platform === "win32" ? root.toLowerCase() : root;
    if (this.mergingWorkspaces.has(key))
      throw new Error(
        "Another merge or worktree cleanup is in progress for this workspace",
      );
    this.mergingWorkspaces.add(key);
    let release: (() => Promise<void>) | undefined;
    try {
      release = await acquireGitOperationLock(root);
      return await this.cancelOwned(parentSessionId, id, true);
    } finally {
      await release?.();
      this.mergingWorkspaces.delete(key);
    }
  }

  private async cancelOwned(
    parentSessionId: string,
    id: string,
    discard: boolean,
  ): Promise<SubagentRecord> {
    const record = this.owned(parentSessionId, id);
    if (record.status === "running") await this.deps.runs.abort(record.runId);
    await this.completions.get(id);
    if (discard && record.worktreePath) {
      await this.removeWorkspace(parentSessionId, record);
      this.deps.emit({
        type: "multi_agent.discarded",
        sessionId: record.sessionId,
        payload: { agentId: id, parentSessionId },
      });
    }
    return record;
  }

  /**
   * Merge a worker's branch into the parent's working tree. The parent tree
   * must be clean; a conflict aborts the merge and reports the files.
   */
  async merge(
    parentSessionId: string,
    id: string,
    approve: () => Promise<boolean>,
  ): Promise<SubagentMergeResult> {
    this.owned(parentSessionId, id);
    const root = await realpath(this.projectRootOf(parentSessionId));
    const key = process.platform === "win32" ? root.toLowerCase() : root;
    if (this.mergingWorkspaces.has(key))
      return {
        merged: false,
        reason: "Another merge is in progress for this workspace",
      };
    this.mergingWorkspaces.add(key);
    let release: (() => Promise<void>) | undefined;
    try {
      release = await acquireGitOperationLock(root);
      return await this.mergeOwned(root, parentSessionId, id, approve);
    } catch (error) {
      return {
        merged: false,
        reason: error instanceof Error ? error.message : String(error),
      };
    } finally {
      await release?.();
      this.mergingWorkspaces.delete(key);
    }
  }

  private async mergeOwned(
    root: string,
    parentSessionId: string,
    id: string,
    approve: () => Promise<boolean>,
  ): Promise<SubagentMergeResult> {
    const record = this.owned(parentSessionId, id);
    if (record.mergeApplied)
      return {
        merged: true,
        commit: record.mergedCommit ?? "",
        ...(record.cleanupWarning
          ? { cleanupWarning: record.cleanupWarning }
          : {}),
      };
    if (!record.worktreePath || !record.branch)
      return { merged: false, reason: "Only worktree agents can be merged" };
    if (record.status === "running")
      return { merged: false, reason: "Sub-agent is still running" };
    if (record.status !== "succeeded")
      return {
        merged: false,
        reason: "Only successful sub-agents can be merged",
      };
    if (!(await this.git.isClean(root)))
      return {
        merged: false,
        reason:
          "Parent working tree has uncommitted changes; commit or stash them first",
      };
    const workerPath = record.worktreePath;
    const branch = record.branch;
    const beforeTree = await this.git.worktreeTree(workerPath);
    const beforeHead = await this.git.run(root, ["rev-parse", "HEAD"]);
    const beforeWorkerHead = await this.git.run(workerPath, [
      "rev-parse",
      "HEAD",
    ]);
    if (!beforeTree || !beforeHead.ok || !beforeWorkerHead.ok)
      return {
        merged: false,
        reason: "Cannot capture merge approval baseline",
      };
    if ((await approve()) !== true)
      return { merged: false, reason: "Merge was denied" };
    const afterHead = await this.git.run(root, ["rev-parse", "HEAD"]);
    const afterWorkerHead = await this.git.run(workerPath, [
      "rev-parse",
      "HEAD",
    ]);
    if (
      !afterWorkerHead.ok ||
      afterWorkerHead.stdout !== beforeWorkerHead.stdout ||
      record.status !== "succeeded" ||
      record.worktreePath !== workerPath ||
      record.branch !== branch ||
      !afterHead.ok ||
      afterHead.stdout !== beforeHead.stdout ||
      !(await this.git.isClean(root)) ||
      (await this.git.worktreeTree(workerPath)) !== beforeTree
    )
      return {
        merged: false,
        reason:
          "Workspace changed while awaiting approval; review and approve again",
      };
    // Stage and commit only after approval and the freshness check.
    if (!(await this.git.isClean(workerPath))) {
      const staged = await this.git.run(workerPath, ["add", "-A", "--", ":/"]);
      if (!staged.ok)
        return {
          merged: false,
          reason: staged.stderr.trim() || "Could not stage worker changes",
        };
      const commit = await this.git.run(workerPath, [
        "commit",
        "-qm",
        `tsunami: ${record.description}`,
      ]);
      if (!commit.ok)
        return {
          merged: false,
          reason: commit.stderr.trim() || "Could not commit worker changes",
        };
    }
    const out = await this.git.merge(root, branch);
    if (!out.ok)
      return {
        merged: false,
        reason: out.conflicts.length
          ? "Merge conflict; the merge was aborted"
          : out.error || "Merge failed",
        conflicts: out.conflicts,
      };
    const head = (
      await this.git.run(root, ["rev-parse", "HEAD"])
    ).stdout.trim();
    record.mergeApplied = true;
    record.mergedCommit = head;
    this.deps.store.saveSubagent(record);
    try {
      await this.removeWorkspace(parentSessionId, record);
      delete record.cleanupWarning;
    } catch (error) {
      record.cleanupWarning =
        error instanceof Error ? error.message : String(error);
    }
    this.deps.store.saveSubagent(record);
    this.deps.emit({
      type: "multi_agent.merged",
      sessionId: record.sessionId,
      payload: {
        agentId: id,
        parentSessionId,
        commit: head,
        ...(record.cleanupWarning
          ? { cleanupWarning: record.cleanupWarning }
          : {}),
      },
    });
    return {
      merged: true,
      commit: head,
      ...(record.cleanupWarning
        ? { cleanupWarning: record.cleanupWarning }
        : {}),
    };
  }

  private projectRootOf(sessionId: string): string {
    const session = this.deps.store.getSession(sessionId);
    const project = this.deps.store
      .listProjects()
      .find((candidate) => candidate.id === session?.projectId);
    if (!project) throw new Error("Project not found");
    return project.rootPath;
  }

  private async removeWorkspace(
    parentSessionId: string,
    record: SubagentRecord,
  ): Promise<void> {
    if (!record.worktreePath) return;
    const root = this.projectRootOf(parentSessionId);
    const archive = await this.git.snapshot(
      record.worktreePath,
      `${record.id}-archived-review`,
    );
    if (!archive)
      throw new Error(
        "Cannot archive review evidence; worktree was not removed",
      );
    record.archivedReviewRevision = archive.commit;
    this.deps.store.saveSubagent(record);
    const removed = await this.git.removeWorktree(
      root,
      record.worktreePath,
      true,
    );
    if (!removed.ok)
      throw new Error(removed.stderr || "Could not remove worker worktree");
    if (record.branch) await this.git.deleteBranch(root, record.branch);
    delete record.worktreePath;
    delete record.cleanupWarning;
    this.deps.store.saveSubagent(record);
  }

  /** Cancel every running descendant of a session, deepest last. */
  async cancelChildren(parentSessionId: string): Promise<void> {
    await Promise.all(
      this.list(parentSessionId).map(async (child) => {
        await this.cancelChildren(child.sessionId);
        if (child.status === "running") await this.deps.runs.abort(child.runId);
      }),
    );
  }

  async sendMessage(
    parentSessionId: string,
    id: string,
    message: string,
  ): Promise<SubagentResult | { id: string; status: "queued" }> {
    const record = this.owned(parentSessionId, id);
    if (record.status === "running") {
      // Delivered as the next turn once the current one ends.
      const next = (this.completions.get(id) ?? Promise.resolve()).then(() =>
        this.continueRun(record, message),
      );
      this.completions.set(id, this.own(next));
      return { id, status: "queued" };
    }
    return this.continueRun(record, message);
  }

  private async continueRun(
    record: SubagentRecord,
    message: string,
  ): Promise<SubagentResult> {
    if (this.stopping) throw new Error("Subagent service stopping");
    if (record.mergeApplied)
      throw new Error(
        "Sub-agent was already merged; start a new agent for further changes",
      );
    const release = await this.reserveSlot(
      record.parentSessionId,
      record.role === "aitl-team-lead",
    );
    try {
      if (this.stopping) throw new Error("Subagent service stopping");
      const savedOverrides = this.recordOverrides.get(record.id);
      const runConfigOverrides = this.deps.store.getRunConfig(
        record.runId,
      )?.overrides;
      const mergedOverrides: RunOverrides = {
        ...(runConfigOverrides ?? {}),
        ...(savedOverrides ?? {}),
        readOnly: savedOverrides?.readOnly ?? record.readOnly,
        ...(savedOverrides?.allowedTools
          ? { allowedTools: [...savedOverrides.allowedTools] }
          : record.allowedTools
            ? { allowedTools: [...record.allowedTools] }
            : {}),
        ...(savedOverrides?.aitlGuard
          ? { aitlGuard: savedOverrides.aitlGuard }
          : record.aitlGuard
            ? { aitlGuard: record.aitlGuard }
            : runConfigOverrides?.aitlGuard
              ? { aitlGuard: runConfigOverrides.aitlGuard }
              : {}),
        ...(savedOverrides?.cwdOverride
          ? { cwdOverride: savedOverrides.cwdOverride }
          : record.cwdOverride
            ? { cwdOverride: record.cwdOverride }
            : runConfigOverrides?.cwdOverride
              ? { cwdOverride: runConfigOverrides.cwdOverride }
              : {}),
      };
      if (isInternalAitlRole(record.role) && !mergedOverrides.aitlGuard) {
        throw new Error(
          `Cannot continue AITL sub-agent ${record.id} without preserved aitlGuard overrides`,
        );
      }
      const { runId } = this.deps.runs.start(
        record.sessionId,
        message,
        record.permissionMode,
        mergedOverrides,
        record.model,
      );
      record.runId = runId;
      record.status = "running";
      delete record.error;
      this.deps.store.saveSubagent(record);
      const done = this.own(this.finish(record).finally(release));
      this.completions.set(record.id, done);
      return done;
    } catch (error) {
      release();
      throw error;
    }
  }

  /** Wait for dependencies and hand their results to the dependent prompt. */
  private async dependencyContext(
    parentSessionId: string,
    ids: string[],
  ): Promise<string> {
    if (ids.length === 0) return "";
    const results = await Promise.all(
      ids.map((id) => {
        const record = this.owned(parentSessionId, id);
        const completion = this.completions.get(id);
        if (completion) return completion;
        if (record.status !== "running") return this.readResult(record);
        throw new Error(`Sub-agent ${id} has no active completion handle`);
      }),
    );
    const failed = results.find((result) => result.status !== "succeeded");
    if (failed)
      throw new Error(`A dependency failed: ${failed.id} (${failed.status})`);
    const budget = Math.floor(DIFF_BUDGET / results.length);
    const sections = results.map((result) =>
      `### ${result.id}: ${result.description}\n${result.answer}\n${result.diffSummary}`.slice(
        0,
        budget,
      ),
    );
    return `\n\n## Results from dependencies\n${sections.join("\n\n")}`;
  }

  /**
   * Reserve before any asynchronous workspace preparation can race another spawn.
   * When `maxConcurrent >= 2`, reserves 1 slot for Depth-1 supervisor resumes
   * (`isSupervisor = true`) so Depth-2 workers can never starve a Team Lead.
   */
  private async reserveSlot(
    parentSessionId: string,
    isSupervisor = false,
  ): Promise<() => void> {
    let slots = this.slots.get(parentSessionId);
    if (!slots) {
      slots = new Set();
      this.slots.set(parentSessionId, slots);
    }
    const effectiveLimit =
      !isSupervisor && this.maxConcurrent >= 2
        ? this.maxConcurrent - 1
        : this.maxConcurrent;
    while (slots.size >= effectiveLimit) await Promise.race(slots);
    let resolve!: () => void;
    const done = new Promise<void>((complete) => {
      resolve = complete;
    });
    slots.add(done);
    return () => {
      slots.delete(done);
      resolve();
    };
  }

  /** Sub-agent ancestors above a session; a top-level session is depth 0. */
  private depthOf(sessionId: string): number {
    let depth = 0;
    let record = this.forSession(sessionId);
    while (record) {
      depth += 1;
      record = this.forSession(record.parentSessionId);
    }
    return depth;
  }

  /**
   * Re-adopt sub-agents that were running when the Host stopped. Interrupted
   * runs resume; runs stopped mid-tool are failed rather than replayed.
   */
  recover(resume: (runId: string) => void): string[] {
    const recovered: string[] = [];
    for (const raw of this.deps.store.listSubagents()) {
      const record = raw as SubagentRecord;
      if (this.records.has(record.id)) continue;
      this.records.set(record.id, record);
      if (record.status !== "running") {
        // It had ended, but its parent was not told before the Host was gone.
        if (record.note)
          this.notifications.set(record.parentSessionId, [
            ...(this.notifications.get(record.parentSessionId) ?? []),
            { id: record.id, text: record.note },
          ]);
        continue;
      }
      const status = this.deps.store.getRun(record.runId)?.status;
      let completion: Promise<SubagentResult>;
      if (!status) {
        completion = this.finish(
          record,
          "Sub-agent run record is missing; execution was not resumed",
        );
      } else if (status === "unknown") {
        completion = this.finish(record, UNCERTAIN);
      } else {
        try {
          if (status === "interrupted") resume(record.runId);
          completion = this.finish(record);
        } catch (error) {
          completion = this.finish(
            record,
            "Sub-agent recovery failed: " +
              (error instanceof Error ? error.message : String(error)),
          );
        }
      }
      this.completions.set(record.id, this.own(completion));
      const slots =
        this.slots.get(record.parentSessionId) ?? new Set<Promise<void>>();
      this.slots.set(record.parentSessionId, slots);
      const occupied = completion.then(
        () => {
          slots.delete(occupied);
        },
        () => {
          slots.delete(occupied);
        },
      );
      slots.add(occupied);
      recovered.push(record.id);
    }
    return recovered;
  }

  private async finish(
    record: SubagentRecord,
    forcedError?: string,
  ): Promise<SubagentResult> {
    const { store } = this.deps;
    const deadline = Date.now() + this.timeoutMs;
    let status = forcedError ? "failed" : store.getRun(record.runId)?.status;
    while (!TERMINAL.has(status ?? "") && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
      status = store.getRun(record.runId)?.status;
    }
    let error: string | undefined = forcedError;
    if (!TERMINAL.has(status ?? "")) {
      await this.deps.runs.abort(record.runId);
      record.status = "timed_out";
      error = "Sub-agent timed out";
    } else {
      record.status =
        status === "succeeded"
          ? "succeeded"
          : status === "cancelled"
            ? "cancelled"
            : "failed";
    }
    if (error) record.error = error;
    else delete record.error;
    store.saveSubagent(record);
    const result = await this.readResult(record, error);
    const { answer, diffSummary } = result;
    this.deps.emit({
      type:
        record.status === "succeeded"
          ? "multi_agent.completed"
          : "multi_agent.failed",
      sessionId: record.sessionId,
      runId: record.runId,
      payload: {
        agentId: record.id,
        status: record.status,
        parentSessionId: record.parentSessionId,
        ...(diffSummary ? { diffSummary } : {}),
        ...(error ? { error } : {}),
      },
    });
    if (record.background) {
      const queue = this.notifications.get(record.parentSessionId) ?? [];
      record.note = `<subagent-notification agentId="${record.id}" status="${record.status}">\n${error ? `Error: ${error}\n` : ""}${answer.slice(0, 2_000)}\n</subagent-notification>`;
      this.deps.store.saveSubagent(record);
      queue.push({ id: record.id, text: record.note });
      this.notifications.set(record.parentSessionId, queue);
      this.deps.emit({
        type: "multi_agent.notification",
        sessionId: record.parentSessionId,
        payload: { agentId: record.id, status: record.status },
      });
    }
    return result;
  }

  private async readResult(
    record: SubagentRecord,
    error?: string,
  ): Promise<SubagentResult> {
    const answer =
      this.deps.store
        .listMessages(record.sessionId)
        .filter((message) => message.role === "assistant" && !message.toolName)
        .at(-1)?.text ?? "";
    const changes =
      record.worktreePath || record.archivedReviewRevision
        ? await this.summarizeDiff(record)
        : record.scratchPath
          ? await this.summarizeScratch(record.scratchPath)
          : { changedFiles: [], diffSummary: "" };
    return { ...record, answer, ...changes, ...(error ? { error } : {}) };
  }

  private async summarizeScratch(
    scratchPath: string,
  ): Promise<{ changedFiles: string[]; diffSummary: string }> {
    const snap = await captureWorkspaceSnapshot(scratchPath);
    const files = [...snap.keys()].sort();
    if (!files.length) return { changedFiles: [], diffSummary: "" };
    return {
      changedFiles: files,
      diffSummary: `Scratch workspace (${scratchPath}) artifacts:\n${files.map((f) => `+ ${f}`).join("\n")}`,
    };
  }

  private reviewSource(record: SubagentRecord) {
    return record.worktreePath
      ? this.git.diffFromBaseline(record.worktreePath, record.baselineRevision)
      : this.git.diffRevisions(
          this.projectRootOf(record.parentSessionId),
          record.baselineRevision,
          record.archivedReviewRevision ?? "",
        );
  }

  /** Full worker changes against launch revision, without touching the real index. */
  private async summarizeDiff(
    record: SubagentRecord,
  ): Promise<{ changedFiles: string[]; diffSummary: string }> {
    const diff = await this.reviewSource(record);
    if (!diff.ok || !diff.currentTree)
      return {
        changedFiles: [],
        diffSummary: `[Diff unavailable: ${diff.stderr || "cannot capture review evidence"}]`,
      };
    const names = await this.git.run(
      record.worktreePath ?? this.projectRootOf(record.parentSessionId),
      [
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--name-only",
        "-z",
        record.baselineRevision!,
        diff.currentTree,
        "--",
      ],
    );
    if (!names.ok)
      return {
        changedFiles: [],
        diffSummary: `[Diff unavailable: ${names.stderr}]`,
      };
    const changedFiles = names.stdout.split("\0").filter(Boolean);
    const text = diff.stdout;
    return {
      changedFiles,
      diffSummary:
        text.length > DIFF_BUDGET
          ? `${text.slice(0, DIFF_BUDGET)}\n[truncated]`
          : text,
    };
  }
}
