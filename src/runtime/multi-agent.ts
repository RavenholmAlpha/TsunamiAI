import path from "node:path";
import type {
  AgentMode,
  EffectiveExecutionConfig,
  PermissionMode,
  RunSummary,
} from "../shared/contracts.js";
import { AgentEngine, type ApprovalRequest } from "./agent-engine.js";
import {
  resolveExecutionConfig,
  validateExecutionConfig,
} from "./execution-config.js";
import { GitService } from "./git.js";
import type { CodexOAuthBridge } from "./oauth-bridge.js";
import type { SciRuntimeManager } from "./sci/sci-runtime.js";
import type { SecretStore } from "./secrets.js";
import { SkillsManager } from "./skills.js";
import type { RuntimeStore } from "./store.js";
import type { VaultAdapter } from "./vault-adapter.js";
import { computeWorkspaceDigest } from "./workspace-digest.js";

export interface AgentTaskSpec {
  executionConfig?: EffectiveExecutionConfig;
  id: string;
  title: string;
  prompt: string;
  role?: string;
  isolation?: "worktree" | "scratch" | "shared";
  branch?: string;
  dependsOn?: string[];
}

export interface AgentTaskResult {
  taskId: string;
  projectId: string;
  sessionId: string;
  runId: string;
  worktreePath: string;
  status?: RunSummary["status"] | "skipped";
  error?: string;
  diff?: string;
  verified?: boolean;
  diffAvailable?: boolean;
  baselineTree?: string;
}

export interface CoordinatorEvent {
  type: string;
  projectId?: string;
  sessionId?: string;
  runId?: string;
  payload: Record<string, unknown>;
}

interface WorkerRecord {
  task: AgentTaskSpec;
  result: AgentTaskResult;
  engine?: AgentEngine;
  completion: Promise<void>;
}

export type WorkerApproval = (
  input: ApprovalRequest & { runId: string; sessionId: string },
) => Promise<boolean>;

interface CoordinatorOptions {
  maxConcurrency?: number;
  runTimeoutMs?: number;
  /** Maximum sub-agent nesting below a top-level session (default 2). */
  maxDepth?: number;
  /** How often a worker's run status is re-read (default 50ms). */
  pollIntervalMs?: number;
  /**
   * Resolves a worker's permission request. Without one, every request is
   * denied: a worker must never be granted more than the human approved.
   */
  approval?: WorkerApproval;
}

/** Upper bound on predecessor context forwarded into a dependent task. */
const DEPENDENCY_CONTEXT_CHARS = 6_000;

/**
 * Turn loosely shaped task input (for example one prompt per line from the UI)
 * into complete specs. Missing ids and titles are derived deterministically so
 * validateTasks can still reject genuine duplicates and cycles.
 */
export function normalizeTaskSpecs(raw: readonly unknown[]): AgentTaskSpec[] {
  return raw.map((value, index) => {
    const input =
      typeof value === "string"
        ? { prompt: value }
        : value && typeof value === "object"
          ? (value as Record<string, unknown>)
          : {};
    const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
    const id =
      typeof input.id === "string" && input.id.trim()
        ? input.id.trim()
        : `task-${index + 1}`;
    const firstLine = prompt.split(/\r?\n/, 1)[0] ?? "";
    const title =
      typeof input.title === "string" && input.title.trim()
        ? input.title.trim()
        : firstLine.length > 60
          ? `${firstLine.slice(0, 57)}...`
          : firstLine || id;
    const dependsOn = Array.isArray(input.dependsOn)
      ? input.dependsOn.filter(
          (item): item is string => typeof item === "string",
        )
      : undefined;
    return {
      id,
      title,
      prompt,
      ...(typeof input.role === "string" ? { role: input.role } : {}),
      ...(typeof input.branch === "string" ? { branch: input.branch } : {}),
      ...(dependsOn?.length ? { dependsOn } : {}),
    };
  });
}

export class MultiAgentCoordinator {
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
            error instanceof Error && error.message === "Coordinator stopping"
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
        [...this.workers.values()].map((worker) =>
          worker.engine?.abort(worker.result.runId),
        ),
      );
      while (this.lifetime.size) await Promise.allSettled([...this.lifetime]);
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
        throw new AggregateError(failures, "Coordinator finalization failed");
    })();
    return this.stopTask;
  }
  private readonly git = new GitService();
  private readonly workers = new Map<string, WorkerRecord>();
  private readonly batches = new Map<string, Set<string>>();
  private readonly options: Required<Omit<CoordinatorOptions, "approval">>;
  private readonly approval: WorkerApproval;

  constructor(
    private readonly store: RuntimeStore,
    private readonly secrets: SecretStore,
    private readonly vault: VaultAdapter,
    private readonly skills: SkillsManager,
    private readonly dataDir: string,
    private readonly emit: (event: CoordinatorEvent) => void,
    options: CoordinatorOptions = {},
    private readonly oauth?: CodexOAuthBridge,
    private readonly getOAuthBridge?: (
      credentialRef?: string,
    ) => CodexOAuthBridge,
  ) {
    this.options = {
      maxConcurrency: Math.max(
        1,
        Math.min(8, Math.floor(options.maxConcurrency ?? 2)),
      ),
      runTimeoutMs: Math.max(1_000, options.runTimeoutMs ?? 15 * 60_000),
      maxDepth: Math.max(1, Math.floor(options.maxDepth ?? 2)),
      pollIntervalMs: Math.max(1, options.pollIntervalMs ?? 50),
    };
    this.approval = options.approval ?? (async () => false);
  }

  /**
   * Dispatches real AgentEngine instances in independent Git worktrees. Tasks
   * with no dependency start concurrently up to the configured cap; dependent
   * tasks are not launched until their predecessors reached a terminal state.
   * The promise resolves after all workers have completed and been reviewed.
   */
  run(
    ...args: Parameters<MultiAgentCoordinator["runOwned"]>
  ): Promise<AgentTaskResult[]> {
    if (this.stopping) return Promise.reject(new Error("Coordinator stopping"));
    return this.own(this.runOwned(...args));
  }

  private async runOwned(
    projectId: string,
    tasks: AgentTaskSpec[],
    permissionMode?: PermissionMode,
    /** Session that dispatched this batch; each worker becomes its child. */
    parentSessionId?: string,
    batchId = `multi_${cryptoRandomId()}`,
    /** Task results recovered from a previous Host process. */
    restored?: Map<string, AgentTaskResult>,
  ): Promise<AgentTaskResult[]> {
    const parent = this.requireProject(projectId);
    const config = resolveExecutionConfig(this.store, projectId, {
      permissionMode,
      parentSessionId,
    });
    const effectivePermissionMode = config.permissionMode;
    tasks = tasks.map((task) => ({
      ...task,
      executionConfig: task.executionConfig ?? config,
    }));
    this.validateTasks(tasks);
    if (tasks.length === 0) return [];
    const depth = this.checkDepth(parentSessionId);
    const taskMap = new Map(tasks.map((task) => [task.id, task]));
    const states = new Map<
      string,
      "pending" | "running" | "succeeded" | "failed" | "skipped"
    >();
    const records = new Map<string, AgentTaskResult>();
    const active = new Set<Promise<void>>();
    const batchWorkers = new Set<string>();
    this.batches.set(batchId, batchWorkers);
    this.emit({
      type: "multi_agent.started",
      projectId,
      payload: { batchId, taskCount: tasks.length },
    });
    for (const task of tasks) states.set(task.id, "pending");
    this.store.saveAgentGroup({
      id: batchId,
      projectId,
      ...(parentSessionId ? { parentSessionId } : {}),
      permissionMode: effectivePermissionMode,
      depth,
      status: "running",
      tasks,
    });
    const persist = (
      taskId: string,
      status: string,
      result?: AgentTaskResult,
    ) =>
      this.store.saveAgentGroupTask(
        batchId,
        taskId,
        status,
        result ? { ...result, diff: undefined } : undefined,
      );
    const track = (task: AgentTaskSpec, worker: WorkerRecord) => {
      const key = workerKey(batchId, task.id);
      this.workers.set(key, worker);
      batchWorkers.add(key);
      states.set(task.id, "running");
      records.set(task.id, worker.result);
      persist(task.id, "running", worker.result);
      const completion = worker.completion.then(() => {
        const status = worker.result.status;
        const state =
          status === "succeeded"
            ? "succeeded"
            : status === "skipped"
              ? "skipped"
              : "failed";
        states.set(task.id, state);
        persist(task.id, state, worker.result);
      });
      worker.completion = completion;
      active.add(completion);
      completion
        .finally(() => active.delete(completion))
        .catch(() => undefined);
    };
    for (const [taskId, result] of restored ?? []) {
      const task = taskMap.get(taskId);
      if (!task) continue;
      const status = result.status;
      if (
        status === "succeeded" ||
        status === "skipped" ||
        status === "failed"
      ) {
        states.set(taskId, status);
        records.set(taskId, result);
      } else if (result.runId) {
        track(task, this.adoptWorker(task, result, projectId, batchId));
      }
    }

    try {
      while (
        [...states.values()].some(
          (status) => status === "pending" || status === "running",
        )
      ) {
        let dispatched = false;
        for (const task of tasks) {
          if (this.stopping) throw new Error("Coordinator stopping");
          if (
            states.get(task.id) !== "pending" ||
            active.size >= this.options.maxConcurrency
          )
            continue;
          const dependencies = task.dependsOn ?? [];
          if (dependencies.some((dependency) => !taskMap.has(dependency)))
            throw new Error(`Task ${task.id} depends on an unknown task`);
          if (
            dependencies.some(
              (dependency) =>
                states.get(dependency) === "failed" ||
                states.get(dependency) === "skipped",
            )
          ) {
            states.set(task.id, "skipped");
            const skipped = this.skippedResult(
              task,
              projectId,
              "A dependency failed or was skipped",
            );
            records.set(task.id, skipped);
            persist(task.id, "skipped", skipped);
            this.emit({
              type: "multi_agent.skipped",
              projectId,
              payload: { batchId, taskId: task.id, reason: skipped.error },
            });
            dispatched = true;
            continue;
          }
          if (
            !dependencies.every(
              (dependency) =>
                states.get(dependency) === "succeeded" ||
                states.get(dependency) === "failed" ||
                states.get(dependency) === "skipped",
            )
          )
            continue;
          const worker = await this.dispatchTask(
            parent,
            this.withDependencyContext(task, records),
            projectId,
            effectivePermissionMode,
            batchId,
            parentSessionId,
          );
          track(task, worker);
          dispatched = true;
        }
        if (!dispatched && active.size > 0) await Promise.race(active);
        else if (!dispatched)
          throw new Error("Multi-agent scheduler made no progress");
      }
      const results = tasks.map((task) => records.get(task.id)!);
      this.store.setAgentGroupStatus(batchId, "finished");
      this.emit({
        type: "multi_agent.finished",
        projectId,
        payload: {
          batchId,
          statuses: results.map((result) => ({
            taskId: result.taskId,
            status: result.status,
          })),
        },
      });
      return results;
    } catch (error) {
      this.store.setAgentGroupStatus(batchId, "aborted");
      throw error;
    } finally {
      this.batches.delete(batchId);
    }
  }

  /**
   * Continue every batch a previous Host process left running. Finished
   * workers keep their results, interrupted workers resume in their own
   * session and worktree, and pending tasks are scheduled normally. A worker
   * that was mid-tool (unknown) is reported failed: its side effect is
   * uncertain and needs a human decision.
   */
  recover(): string[] {
    const recovered: string[] = [];
    for (const group of this.store.listUnfinishedAgentGroups()) {
      // This Host takes requests before it comes to its recovery: the batch is one of its own.
      if (this.batches.has(group.id)) continue;
      const tasks = normalizeTaskSpecs(group.tasks);
      const restored = new Map<string, AgentTaskResult>();
      for (const state of group.taskStates) {
        const result = state.result as AgentTaskResult | undefined;
        if (!result) continue;
        restored.set(state.taskId, {
          ...result,
          ...(state.status === "running"
            ? {}
            : { status: state.status as AgentTaskResult["status"] }),
        });
      }
      this.own(
        this.run(
          group.projectId,
          tasks,
          group.permissionMode,
          group.parentSessionId,
          group.id,
          restored,
        ).catch((error: unknown) => {
          this.emit({
            type: "multi_agent.aborted",
            projectId: group.projectId,
            payload: {
              batchId: group.id,
              error: error instanceof Error ? error.message : String(error),
            },
          });
        }),
      );
      this.emit({
        type: "multi_agent.recovered",
        projectId: group.projectId,
        payload: { batchId: group.id, restoredTasks: restored.size },
      });
      recovered.push(group.id);
    }
    return recovered;
  }

  /** Pick up a worker whose run was started by a previous Host process. */
  private adoptWorker(
    task: AgentTaskSpec,
    result: AgentTaskResult,
    parentProjectId: string,
    batchId: string,
  ): WorkerRecord {
    const run = this.store.getRun(result.runId);
    if (run?.status === "interrupted") {
      const engine = this.createEngine();
      try {
        engine.resume(result.runId);
        return {
          task,
          result,
          engine,
          completion: this.monitor(task, result, parentProjectId, batchId),
        };
      } catch (error) {
        result.error = error instanceof Error ? error.message : String(error);
      }
    }
    if (run?.status === "unknown")
      result.error =
        "Worker stopped during a tool call; its outcome is uncertain and it was not resumed";
    return {
      task,
      result,
      completion: this.monitor(task, result, parentProjectId, batchId),
    };
  }

  private sciRuntime?: SciRuntimeManager;
  private getGlobalKbRoot?: () => string;
  private resolveEmbeddingApiKey?: (
    projectRoot: string,
    profileId?: string,
  ) => Promise<string | undefined>;

  setSciRuntime(
    runtime: SciRuntimeManager | undefined,
    getGlobalKbRoot?: () => string,
    resolveEmbeddingApiKey?: (
      projectRoot: string,
      profileId?: string,
    ) => Promise<string | undefined>,
  ): void {
    this.sciRuntime = runtime;
    this.getGlobalKbRoot = getGlobalKbRoot;
    this.resolveEmbeddingApiKey = resolveEmbeddingApiKey;
  }

  private createEngine(): AgentEngine {
    const engine = new AgentEngine(
      this.store,
      this.secrets,
      this.vault,
      this.skills,
      (input) => this.approval(input),
      (event) => this.emit(event),
      this.dataDir,
      this.oauth,
      undefined,
      undefined,
      this.getOAuthBridge,
    );
    engine.setSciRuntime(
      this.sciRuntime,
      this.getGlobalKbRoot,
      this.resolveEmbeddingApiKey,
    );
    return engine;
  }

  /**
   * Depth of a new batch: 0 under a top-level session. Workers of a batch at
   * depth d live at depth d + 1, which may not exceed maxDepth.
   */
  private checkDepth(parentSessionId?: string): number {
    let depth = 0;
    const seen = new Set<string>();
    let current = parentSessionId
      ? this.store.getSession(parentSessionId)
      : undefined;
    while (current?.parentSessionId && !seen.has(current.id)) {
      seen.add(current.id);
      depth += 1;
      current = this.store.getSession(current.parentSessionId);
    }
    if (depth + 1 > this.options.maxDepth)
      throw new Error(
        `Sub-agent nesting limit reached (max depth ${this.options.maxDepth})`,
      );
    return depth;
  }

  /**
   * Validate a batch synchronously and run it in the background. A batch can
   * take many minutes, so an RPC caller must not be held open for it; progress
   * and results arrive as multi_agent.* events carrying the returned batchId.
   */
  start(
    projectId: string,
    tasks: AgentTaskSpec[],
    permissionMode?: PermissionMode,
    parentSessionId?: string,
  ): { batchId: string; taskIds: string[] } {
    if (this.stopping) throw new Error("Coordinator stopping");
    this.requireProject(projectId);
    this.validateTasks(tasks);
    if (tasks.length === 0) throw new Error("No multi-agent tasks to run");
    this.checkDepth(parentSessionId);
    const batchId = `multi_${cryptoRandomId()}`;
    this.own(
      this.run(
        projectId,
        tasks,
        permissionMode,
        parentSessionId,
        batchId,
      ).catch((error: unknown) => {
        this.emit({
          type: "multi_agent.aborted",
          projectId,
          payload: {
            batchId,
            error: error instanceof Error ? error.message : String(error),
          },
        });
      }),
    );
    return { batchId, taskIds: tasks.map((task) => task.id) };
  }

  async abortRun(runId: string): Promise<boolean> {
    const worker = [...this.workers.values()].find(
      (record) => record.result.runId === runId,
    );
    if (!worker?.engine) return false;
    await worker.engine.abort(runId);
    return true;
  }

  private requireProject(projectId: string): {
    id: string;
    name: string;
    rootPath: string;
  } {
    const parent = this.store
      .listProjects()
      .find((project) => project.id === projectId);
    if (!parent) throw new Error("Project not found");
    return parent;
  }

  cancel(runId: string): boolean {
    const worker = [...this.workers.values()].find(
      (candidate) => candidate.result.runId === runId,
    );
    if (!worker?.engine) return false;
    worker.engine.abort(runId);
    this.emit({
      type: "multi_agent.cancelled",
      projectId: worker.result.projectId,
      sessionId: worker.result.sessionId,
      runId,
      payload: { taskId: worker.result.taskId },
    });
    return true;
  }

  async review(batchId: string, taskId: string): Promise<AgentTaskResult> {
    const worker = this.workers.get(workerKey(batchId, taskId));
    if (!worker) throw new Error("Task not found");
    const diff = await this.git.diffFromBaseline(
      worker.result.worktreePath,
      worker.result.baselineTree,
    );
    return {
      ...worker.result,
      diff: diff.ok ? diff.stdout : diff.stderr,
      verified: false,
      diffAvailable: diff.ok,
    };
  }

  /**
   * Create an isolated git worktree plus the child project that owns it.
   * The batch is part of the path and branch: two batches may reuse a task id.
   */
  createWorkspace(
    ...args: Parameters<MultiAgentCoordinator["createWorkspaceOwned"]>
  ): ReturnType<MultiAgentCoordinator["createWorkspaceOwned"]> {
    if (this.stopping) return Promise.reject(new Error("Coordinator stopping"));
    return this.own(this.createWorkspaceOwned(...args));
  }
  private async createWorkspaceOwned(
    parentProjectId: string,
    batchId: string,
    taskId: string,
    title: string,
    permissionMode: PermissionMode,
    branch?: string,
  ): Promise<{ projectId: string; worktreePath: string; branch: string }> {
    const parent = this.store
      .listProjects()
      .find((project) => project.id === parentProjectId);
    if (!parent) throw new Error("Project not found");
    const branchName =
      branch ?? `tsunami-${safeName(batchId)}-${safeName(taskId)}`;
    const worktree = await this.git.createWorktree(
      parent.rootPath,
      path.join(this.dataDir, "worktrees", parent.id, batchId, taskId),
      branchName,
    );
    if (this.stopping) throw new Error("Coordinator stopping");
    const childProject = this.store.createProject({
      rootPath: worktree.path,
      name: `${parent.name} · ${title}`,
      permissionMode,
    });
    this.store.registerWorkerProject(childProject.id, parent.id);
    return {
      projectId: childProject.id,
      worktreePath: worktree.path,
      branch: branchName,
    };
  }

  private async dispatchTask(
    parent: { id: string; name: string; rootPath: string },
    task: AgentTaskSpec,
    parentProjectId: string,
    permissionMode: PermissionMode,
    batchId: string,
    parentSessionId?: string,
  ): Promise<WorkerRecord> {
    // Batch in the path and branch: two batches may reuse a task id.
    const worktreePath = path.join(
      this.dataDir,
      "worktrees",
      parent.id,
      batchId,
      task.id,
    );
    const resultBase = {
      taskId: task.id,
      projectId: "",
      sessionId: "",
      runId: "",
      worktreePath,
    };
    try {
      if (task.executionConfig?.providerId)
        validateExecutionConfig(this.store, task.executionConfig);
      permissionMode = task.executionConfig?.permissionMode ?? permissionMode;
      const isNonGitScratch =
        task.isolation === "scratch" ||
        task.isolation === "shared" ||
        (task.isolation === undefined &&
          !(await this.git
            .worktreeTree(parent.rootPath)
            .catch(() => undefined)));
      let childProjectId = parent.id;
      let effectivePath = parent.rootPath;
      if (!isNonGitScratch) {
        const workspace = await this.createWorkspace(
          parent.id,
          batchId,
          task.id,
          task.title,
          permissionMode,
          task.branch,
        );
        childProjectId = workspace.projectId;
        effectivePath = workspace.worktreePath;
      }
      if (this.stopping) throw new Error("Coordinator stopping");
      const session = this.store.createSession(
        childProjectId,
        task.title,
        "execute",
        undefined,
        parentSessionId,
      );
      const baselineTree = await computeWorkspaceDigest(
        effectivePath,
        this.git,
      );
      if (!baselineTree)
        throw new Error("Cannot capture worker review baseline");
      const engine = this.createEngine();
      const run = engine.start(
        session.id,
        task.prompt,
        "execute" as AgentMode,
        permissionMode,
        task.executionConfig?.providerId,
      );
      const result: AgentTaskResult = {
        taskId: task.id,
        projectId: childProjectId,
        sessionId: session.id,
        runId: run.id,
        worktreePath: effectivePath,
        baselineTree,
      };
      this.emit({
        type: "multi_agent.dispatched",
        projectId: parentProjectId,
        sessionId: session.id,
        runId: run.id,
        payload: {
          batchId,
          taskId: task.id,
          role: task.role,
          worktreePath: effectivePath,
        },
      });
      return {
        task,
        result,
        engine,
        completion: this.monitor(task, result, parentProjectId, batchId),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const result: AgentTaskResult = {
        ...resultBase,
        status: "failed",
        error: message,
      };
      this.emit({
        type: "multi_agent.failed",
        projectId: parentProjectId,
        payload: { batchId, taskId: task.id, error: message },
      });
      return { task, result, completion: Promise.resolve() };
    }
  }

  private monitor(
    task: AgentTaskSpec,
    result: AgentTaskResult,
    parentProjectId: string,
    batchId: string,
  ): Promise<void> {
    return (async () => {
      const status = await this.waitForTerminal(result.runId);
      const diff = await this.git.diffFromBaseline(
        result.worktreePath,
        result.baselineTree,
      );
      result.status = status;
      result.diff = diff.ok ? diff.stdout : diff.stderr;
      // A successful run and readable diff are not test or review evidence.
      result.verified = false;
      result.diffAvailable = diff.ok;
      this.emit({
        type:
          status === "succeeded"
            ? "multi_agent.completed"
            : "multi_agent.failed",
        projectId: parentProjectId,
        sessionId: result.sessionId,
        runId: result.runId,
        payload: {
          batchId,
          taskId: task.id,
          status,
          worktreePath: result.worktreePath,
          verified: result.verified,
          diffAvailable: result.diffAvailable,
          baselineTree: result.baselineTree,
          diff: result.diff,
        },
      });
    })();
  }

  private async waitForTerminal(runId: string): Promise<RunSummary["status"]> {
    const deadline = Date.now() + this.options.runTimeoutMs;
    while (Date.now() < deadline) {
      const run = this.store.getRun(runId);
      if (
        run &&
        ["succeeded", "failed", "cancelled", "interrupted", "unknown"].includes(
          run.status,
        )
      )
        return run.status;
      await new Promise((resolve) =>
        setTimeout(resolve, this.options.pollIntervalMs),
      );
    }
    // A timed-out worker must not keep running unobserved.
    const worker = [...this.workers.values()].find(
      (candidate) => candidate.result.runId === runId,
    );
    await worker?.engine?.abort(runId);
    if (worker) worker.result.error = "Sub-agent timed out";
    return "unknown";
  }

  /**
   * Workers of a dependent task start from the parent's HEAD in their own
   * worktree, so they cannot see what a predecessor did. Forward each
   * predecessor's final answer and diff as bounded, explicit context.
   */
  private withDependencyContext(
    task: AgentTaskSpec,
    records: Map<string, AgentTaskResult>,
  ): AgentTaskSpec {
    const dependencies = task.dependsOn ?? [];
    if (dependencies.length === 0) return task;
    const budget = Math.floor(DEPENDENCY_CONTEXT_CHARS / dependencies.length);
    const sections = dependencies.map((dependencyId) => {
      const result = records.get(dependencyId);
      const answer = result?.sessionId
        ? (this.store
            .listMessages(result.sessionId)
            .filter(
              (message) => message.role === "assistant" && !message.toolName,
            )
            .at(-1)?.text ?? "")
        : "";
      const body = [
        `Status: ${result?.status ?? "unknown"}`,
        result?.worktreePath ? `Worktree: ${result.worktreePath}` : "",
        answer ? `Final answer:\n${answer}` : "",
        result?.diff?.trim() ? `Diff:\n${result.diff}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      const clipped =
        body.length > budget ? `${body.slice(0, budget)}\n[truncated]` : body;
      return `### Predecessor task ${dependencyId}\n${clipped}`;
    });
    return {
      ...task,
      prompt: [
        task.prompt,
        "",
        "Context from the tasks this one depends on. Their changes live in their own worktrees and are NOT present in yours:",
        ...sections,
      ].join("\n"),
    };
  }

  private skippedResult(
    task: AgentTaskSpec,
    projectId: string,
    reason: string,
  ): AgentTaskResult {
    return {
      taskId: task.id,
      projectId,
      sessionId: "",
      runId: "",
      worktreePath: "",
      status: "skipped",
      error: reason,
      verified: false,
    };
  }

  private validateTasks(tasks: AgentTaskSpec[]): void {
    const ids = new Set<string>();
    for (const task of tasks) {
      if (!task.id.trim() || !task.title.trim() || !task.prompt.trim())
        throw new Error("Each multi-agent task requires id, title and prompt");
      if (ids.has(task.id))
        throw new Error("Multi-agent task ids must be unique");
      ids.add(task.id);
      if (task.dependsOn?.includes(task.id))
        throw new Error(`Task ${task.id} cannot depend on itself`);
      if (task.branch && /[\\/]/.test(task.branch))
        throw new Error(`Invalid branch for task ${task.id}`);
    }
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (id: string): void => {
      if (visiting.has(id))
        throw new Error("Multi-agent task dependencies must be acyclic");
      if (visited.has(id)) return;
      const task = byId.get(id);
      if (!task) throw new Error(`Task dependency not found: ${id}`);
      visiting.add(id);
      for (const dependency of task.dependsOn ?? []) visit(dependency);
      visiting.delete(id);
      visited.add(id);
    };
    for (const task of tasks) visit(task.id);
  }
}

function workerKey(batchId: string, taskId: string): string {
  return `${batchId}:${taskId}`;
}

function safeName(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80) || "task";
}

function cryptoRandomId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
