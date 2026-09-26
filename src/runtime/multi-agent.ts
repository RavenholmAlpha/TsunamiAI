import path from "node:path";
import type {
  AgentMode,
  PermissionMode,
  RunSummary,
} from "../shared/contracts.js";
import { AgentEngine } from "./agent-engine.js";
import { GitService } from "./git.js";
import type { CodexOAuthBridge } from "./oauth-bridge.js";
import type { SecretStore } from "./secrets.js";
import { SkillsManager } from "./skills.js";
import type { RuntimeStore } from "./store.js";
import type { VaultAdapter } from "./vault-adapter.js";

export interface AgentTaskSpec {
  id: string;
  title: string;
  prompt: string;
  role?: string;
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
}

interface CoordinatorEvent {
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

interface CoordinatorOptions {
  maxConcurrency?: number;
  runTimeoutMs?: number;
}

export class MultiAgentCoordinator {
  private readonly git = new GitService();
  private readonly workers = new Map<string, WorkerRecord>();
  private readonly batches = new Map<string, Set<string>>();
  private readonly options: Required<CoordinatorOptions>;

  constructor(
    private readonly store: RuntimeStore,
    private readonly secrets: SecretStore,
    private readonly vault: VaultAdapter,
    private readonly skills: SkillsManager,
    private readonly dataDir: string,
    private readonly emit: (event: CoordinatorEvent) => void,
    options: CoordinatorOptions = {},
    private readonly oauth?: CodexOAuthBridge,
  ) {
    this.options = {
      maxConcurrency: Math.max(
        1,
        Math.min(8, Math.floor(options.maxConcurrency ?? 2)),
      ),
      runTimeoutMs: Math.max(1_000, options.runTimeoutMs ?? 15 * 60_000),
    };
  }

  /**
   * Dispatches real AgentEngine instances in independent Git worktrees. Tasks
   * with no dependency start concurrently up to the configured cap; dependent
   * tasks are not launched until their predecessors reached a terminal state.
   * The promise resolves after all workers have completed and been reviewed.
   */
  async run(
    projectId: string,
    tasks: AgentTaskSpec[],
    permissionMode: PermissionMode = "auto",
  ): Promise<AgentTaskResult[]> {
    const parent = this.store
      .listProjects()
      .find((project) => project.id === projectId);
    if (!parent) throw new Error("Project not found");
    this.validateTasks(tasks);
    if (tasks.length === 0) return [];
    const batchId = `multi_${cryptoRandomId()}`;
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

    try {
      while (
        [...states.values()].some(
          (status) => status === "pending" || status === "running",
        )
      ) {
        let dispatched = false;
        for (const task of tasks) {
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
            task,
            projectId,
            permissionMode,
            batchId,
          );
          this.workers.set(task.id, worker);
          batchWorkers.add(task.id);
          states.set(task.id, "running");
          records.set(task.id, worker.result);
          const completion = worker.completion.then(() => {
            const status = worker.result.status;
            states.set(
              task.id,
              status === "succeeded"
                ? "succeeded"
                : status === "skipped"
                  ? "skipped"
                  : "failed",
            );
          });
          worker.completion = completion;
          active.add(completion);
          completion
            .finally(() => active.delete(completion))
            .catch(() => undefined);
          dispatched = true;
        }
        if (!dispatched && active.size > 0) await Promise.race(active);
        else if (!dispatched)
          throw new Error("Multi-agent scheduler made no progress");
      }
      const results = tasks.map((task) => records.get(task.id)!);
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
    } finally {
      this.batches.delete(batchId);
    }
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

  async review(taskId: string): Promise<AgentTaskResult> {
    const worker = this.workers.get(taskId);
    if (!worker) throw new Error("Task not found");
    const diff = await this.git.diff(worker.result.worktreePath);
    return {
      ...worker.result,
      diff: diff.ok ? diff.stdout : diff.stderr,
      verified: diff.ok && worker.result.status === "succeeded",
    };
  }

  private async dispatchTask(
    parent: { id: string; name: string; rootPath: string },
    task: AgentTaskSpec,
    parentProjectId: string,
    permissionMode: PermissionMode,
    batchId: string,
  ): Promise<WorkerRecord> {
    const worktreePath = path.join(
      this.dataDir,
      "worktrees",
      parent.id,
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
      const worktree = await this.git.createWorktree(
        parent.rootPath,
        worktreePath,
        task.branch ?? `tsunami-${safeName(task.id)}`,
      );
      const childProject = this.store.createProject({
        rootPath: worktree.path,
        name: `${parent.name} · ${task.title}`,
        permissionMode,
      });
      const session = this.store.createSession(
        childProject.id,
        task.title,
        "execute",
      );
      const engine = new AgentEngine(
        this.store,
        this.secrets,
        this.vault,
        this.skills,
        async () => true,
        (event) => this.emit(event),
        this.dataDir,
        this.oauth,
      );
      const run = engine.start(
        session.id,
        task.prompt,
        "execute" as AgentMode,
        permissionMode,
      );
      const result: AgentTaskResult = {
        taskId: task.id,
        projectId: childProject.id,
        sessionId: session.id,
        runId: run.id,
        worktreePath: worktree.path,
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
          worktreePath: worktree.path,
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
      const diff = await this.git.diff(result.worktreePath);
      result.status = status;
      result.diff = diff.ok ? diff.stdout : diff.stderr;
      result.verified = status === "succeeded" && diff.ok;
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
          diff: result.diff,
        },
      });
    })();
  }

  private async waitForTerminal(runId: string): Promise<RunSummary["status"]> {
    const deadline = Date.now() + this.options.runTimeoutMs;
    while (Date.now() < deadline) {
      const run = this.store
        .listRuns()
        .find((candidate) => candidate.id === runId);
      if (
        run &&
        ["succeeded", "failed", "cancelled", "interrupted", "unknown"].includes(
          run.status,
        )
      )
        return run.status;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return "unknown";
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

function safeName(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(0, 80) || "task";
}

function cryptoRandomId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
