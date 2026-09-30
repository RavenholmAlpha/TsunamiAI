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
  /** Settings reused when send_message continues the same child session. */
  permissionMode: PermissionMode;
  readOnly: boolean;
  allowedTools?: string[];
  model?: string;
  /** Background results reach the parent as a notification, not a return. */
  background: boolean;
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
  private readonly git = new GitService();
  private readonly records = new Map<string, SubagentRecord>();
  private readonly completions = new Map<string, Promise<SubagentResult>>();
  private readonly slots = new Map<string, Set<Promise<void>>>();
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
    const permissionMode = narrowPermission(
      parent.permissionMode,
      input.permission_mode,
    );
    const dependencyContext = await this.dependencyContext(
      parent.sessionId,
      input.depends_on ?? [],
    );
    const release = await this.reserveSlot(parent.sessionId);
    try {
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
      const allowedTools = role.tools ? [...role.tools] : undefined;
      const { runId } = this.deps.runs.start(
        session.id,
        `${role.instructions}\n\n## Task\n${input.prompt}${dependencyContext}`,
        permissionMode,
        {
          readOnly: role.readOnly,
          ...(allowedTools ? { allowedTools } : {}),
        },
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
        permissionMode,
        readOnly: role.readOnly,
        ...(allowedTools ? { allowedTools } : {}),
        ...(role.model ? { model: role.model } : {}),
        background: input.run_in_background === true,
      };
      this.records.set(id, record);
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
        },
      });
      const done = this.finish(record).finally(release);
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
      this.owned(parentSessionId, id);
      return this.completions.get(id) as Promise<SubagentResult>;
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
    const queue = this.notifications.get(parentSessionId);
    if (queue)
      this.notifications.set(
        parentSessionId,
        queue.filter((note) => !ids.includes(note.id)),
      );
    return results;
  }

  /** Take and clear the notifications waiting for a parent session. */
  drainNotifications(parentSessionId: string): string[] {
    const queue = this.notifications.get(parentSessionId) ?? [];
    this.notifications.delete(parentSessionId);
    return queue.map((note) => note.text);
  }

  async cancel(
    parentSessionId: string,
    id: string,
    discard = false,
  ): Promise<SubagentRecord> {
    const record = this.owned(parentSessionId, id);
    if (record.status === "running")
      await this.deps.runs.abort(record.runId).catch(() => undefined);
    await this.completions.get(id)?.catch(() => undefined);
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
  ): Promise<
    | { merged: true; commit: string }
    | { merged: false; reason: string; conflicts?: string[] }
  > {
    const record = this.owned(parentSessionId, id);
    if (!record.worktreePath || !record.branch)
      return { merged: false, reason: "Only worktree agents can be merged" };
    if (record.status === "running")
      return { merged: false, reason: "Sub-agent is still running" };
    const root = this.projectRootOf(parentSessionId);
    if (!(await this.git.isClean(root)))
      return {
        merged: false,
        reason:
          "Parent working tree has uncommitted changes; commit or stash them first",
      };
    // The worker leaves its edits uncommitted; commit them on its branch.
    if (!(await this.git.isClean(record.worktreePath))) {
      await this.git.run(record.worktreePath, ["add", "-A"]);
      const commit = await this.git.run(record.worktreePath, [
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
    if (!(await approve()))
      return { merged: false, reason: "Merge was denied" };
    const out = await this.git.merge(root, record.branch);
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
    await this.removeWorkspace(parentSessionId, record);
    this.deps.emit({
      type: "multi_agent.merged",
      sessionId: record.sessionId,
      payload: { agentId: id, parentSessionId, commit: head },
    });
    return { merged: true, commit: head };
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
    await this.git.removeWorktree(root, record.worktreePath, true);
    if (record.branch) await this.git.deleteBranch(root, record.branch);
    delete record.worktreePath;
    this.deps.store.saveSubagent(record);
  }

  /** Cancel every running descendant of a session, deepest last. */
  async cancelChildren(parentSessionId: string): Promise<void> {
    await Promise.all(
      this.list(parentSessionId).map(async (child) => {
        await this.cancelChildren(child.sessionId);
        if (child.status === "running")
          await this.deps.runs.abort(child.runId).catch(() => undefined);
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
      const next = (this.completions.get(id) ?? Promise.resolve())
        .catch(() => undefined)
        .then(() => this.continueRun(record, message));
      this.completions.set(id, next);
      return { id, status: "queued" };
    }
    return this.continueRun(record, message);
  }

  private continueRun(
    record: SubagentRecord,
    message: string,
  ): Promise<SubagentResult> {
    const { runId } = this.deps.runs.start(
      record.sessionId,
      message,
      record.permissionMode,
      {
        readOnly: record.readOnly,
        ...(record.allowedTools ? { allowedTools: record.allowedTools } : {}),
      },
      record.model,
    );
    record.runId = runId;
    record.status = "running";
    this.deps.store.saveSubagent(record);
    const done = this.finish(record);
    this.completions.set(record.id, done);
    return done;
  }

  /** Wait for dependencies and hand their results to the dependent prompt. */
  private async dependencyContext(
    parentSessionId: string,
    ids: string[],
  ): Promise<string> {
    if (ids.length === 0) return "";
    for (const id of ids) this.owned(parentSessionId, id);
    const results = await Promise.all(
      ids.map((id) => this.completions.get(id) as Promise<SubagentResult>),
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

  /** Reserve before any asynchronous workspace preparation can race another spawn. */
  private async reserveSlot(parentSessionId: string): Promise<() => void> {
    let slots = this.slots.get(parentSessionId);
    if (!slots) {
      slots = new Set();
      this.slots.set(parentSessionId, slots);
    }
    while (slots.size >= this.maxConcurrent) await Promise.race(slots);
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
    for (const raw of this.deps.store.listSubagents({ status: "running" })) {
      const record = raw as SubagentRecord;
      if (this.records.has(record.id)) continue;
      this.records.set(record.id, record);
      const status = this.deps.store.getRun(record.runId)?.status;
      if (status === "unknown") {
        this.completions.set(record.id, this.finish(record, UNCERTAIN));
      } else {
        if (status === "interrupted") resume(record.runId);
        this.completions.set(record.id, this.finish(record));
      }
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
    store.saveSubagent(record);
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
        ...(diffSummary ? { diffSummary } : {}),
        ...(error ? { error } : {}),
      },
    });
    const result: SubagentResult = {
      ...record,
      answer,
      changedFiles,
      diffSummary,
      ...(error ? { error } : {}),
    };
    if (record.background) {
      const queue = this.notifications.get(record.parentSessionId) ?? [];
      queue.push({
        id: record.id,
        text: `<subagent-notification agentId="${record.id}" status="${record.status}">\n${error ? `Error: ${error}\n` : ""}${answer.slice(0, 2_000)}\n</subagent-notification>`,
      });
      this.notifications.set(record.parentSessionId, queue);
      this.deps.emit({
        type: "multi_agent.notification",
        sessionId: record.parentSessionId,
        payload: { agentId: record.id, status: record.status },
      });
    }
    return result;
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
