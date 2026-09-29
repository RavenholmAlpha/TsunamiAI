import crypto from "node:crypto";
import type { PermissionMode } from "../shared/contracts.js";
import type { RunOverrides } from "./agent-engine.js";
import { GitService } from "./git.js";
import type { CoordinatorEvent, MultiAgentCoordinator } from "./multi-agent.js";
import type { RuntimeStore } from "./store.js";
import { loadRoles, type SubagentRole } from "./subagent-roles.js";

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
  branch?: string;
  status: SubagentStatus;
}

export interface SubagentResult extends SubagentRecord {
  answer: string;
  changedFiles: string[];
  diffSummary: string;
  error?: string;
}

export interface SpawnInput {
  description: string;
  prompt: string;
  subagent_type: string;
  run_in_background?: boolean;
  permission_mode?: PermissionMode;
  depends_on?: string[];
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
  private readonly git = new GitService();
  private readonly records = new Map<string, SubagentRecord>();
  private readonly completions = new Map<string, Promise<SubagentResult>>();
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

  async spawn(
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
        `Unknown agent type: ${input.subagent_type}. Available: ${[...roles.keys()].join(", ")}`,
      );
    const parentRecord = this.forSession(parent.sessionId);
    if (parentRecord && roles.get(parentRecord.role)?.canSpawn === false)
      throw new Error(
        `Agent type ${parentRecord.role} cannot spawn sub-agents`,
      );
    if (this.depthOf(parent.sessionId) + 1 > this.maxDepth)
      throw new Error(
        `Sub-agent nesting limit reached (max depth ${this.maxDepth})`,
      );
    // Over the limit, queue behind the oldest running sibling instead of failing.
    for (;;) {
      const running = this.list(parent.sessionId).filter(
        (record) => record.status === "running",
      );
      if (running.length < this.maxConcurrent) break;
      await this.completions.get(running[0]?.id ?? "");
    }
    const permissionMode = narrowPermission(
      parent.permissionMode,
      input.permission_mode,
    );
    const id = `agent_${crypto.randomUUID().slice(0, 8)}`;
    let projectId = project.id;
    let worktreePath: string | undefined;
    let branch: string | undefined;
    if (role.isolation === "worktree") {
      const workspace = await this.deps.coordinator.createWorkspace(
        project.id,
        id,
        "work",
        input.description,
        permissionMode,
      );
      ({ projectId, worktreePath, branch } = workspace);
    }
    const session = store.createSession(
      projectId,
      input.description,
      "execute",
      undefined,
      parent.sessionId,
    );
    const { runId } = this.deps.runs.start(
      session.id,
      `${role.instructions}\n\n## Task\n${input.prompt}`,
      permissionMode,
      { readOnly: role.readOnly },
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
      status: "running",
    };
    this.records.set(id, record);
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
      },
    });
    const done = this.finish(record);
    this.completions.set(id, done);
    if (input.run_in_background) return { id, status: "running" };
    return done;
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

  private async finish(record: SubagentRecord): Promise<SubagentResult> {
    const { store } = this.deps;
    const deadline = Date.now() + this.timeoutMs;
    let status = store.getRun(record.runId)?.status;
    while (!TERMINAL.has(status ?? "") && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
      status = store.getRun(record.runId)?.status;
    }
    let error: string | undefined;
    if (!TERMINAL.has(status ?? "")) {
      await this.deps.runs.abort(record.runId).catch(() => undefined);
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
    const answer =
      store
        .listMessages(record.sessionId)
        .filter((message) => message.role === "assistant" && !message.toolName)
        .at(-1)?.text ?? "";
    const { changedFiles, diffSummary } = record.worktreePath
      ? await this.summarizeDiff(record.worktreePath)
      : { changedFiles: [], diffSummary: "" };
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
      },
    });
    return {
      ...record,
      answer,
      changedFiles,
      diffSummary,
      ...(error ? { error } : {}),
    };
  }

  /** Uncommitted worker changes, read without touching the index. */
  private async summarizeDiff(
    worktreePath: string,
  ): Promise<{ changedFiles: string[]; diffSummary: string }> {
    const status = await this.git.run(worktreePath, ["status", "--porcelain"]);
    const changedFiles = status.ok
      ? status.stdout
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => line.slice(3))
      : [];
    const diff = await this.git.run(worktreePath, ["diff", "HEAD"]);
    const text = diff.ok ? diff.stdout : "";
    return {
      changedFiles,
      diffSummary:
        text.length > DIFF_BUDGET
          ? `${text.slice(0, DIFF_BUDGET)}\n[truncated]`
          : text,
    };
  }
}
