import { useEffect, useState } from "react";
import type {
  Goal,
  GoalRunSummary,
  PermissionMode,
  RunEvent,
} from "../shared/contracts.js";
import {
  type GoalScheduleDialogField,
  GoalScheduleFormDialog,
} from "./GoalScheduleFormDialog.js";

export type MultiAgentTaskStatus =
  | "pending"
  | "running"
  | "succeeded"
  | "failed"
  | "skipped"
  | "cancelled"
  | "interrupted"
  | "unknown";

export interface MultiAgentTaskView {
  taskId: string;
  title: string;
  status: MultiAgentTaskStatus;
  runId?: string;
  worktreePath?: string;
  verified?: boolean;
  diffSummary?: string;
  error?: string;
}

export interface MultiAgentBatchView {
  batchId: string;
  done: boolean;
  error?: string;
  tasks: MultiAgentTaskView[];
}

/** "3 files, +12 −4" from a unified diff; empty string when nothing changed. */
export function summarizeDiff(diff: string): string {
  if (!diff.trim()) return "";
  let files = 0;
  let added = 0;
  let removed = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) files += 1;
    else if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
  }
  return `${Math.max(files, 1)} file${files === 1 ? "" : "s"}, +${added} −${removed}`;
}

const TASK_STATUSES = new Set<MultiAgentTaskStatus>([
  "pending",
  "running",
  "succeeded",
  "failed",
  "skipped",
  "cancelled",
  "interrupted",
  "unknown",
]);

/**
 * Fold one Host event into the batch list. Pure so it can be tested without a
 * renderer. Task events are matched by batchId, except multi_agent.cancelled,
 * which carries only the worker's runId.
 */
export function reduceMultiAgentBatches(
  batches: MultiAgentBatchView[],
  event: RunEvent,
): MultiAgentBatchView[] {
  if (!event.type.startsWith("multi_agent.")) return batches;
  const payload = event.payload;
  const batchId =
    typeof payload.batchId === "string" ? payload.batchId : undefined;
  const taskId =
    typeof payload.taskId === "string" ? payload.taskId : undefined;
  const index = batches.findIndex((batch) =>
    batchId
      ? batch.batchId === batchId
      : Boolean(event.runId) &&
        batch.tasks.some((task) => task.runId === event.runId),
  );
  if (index < 0) return batches;
  const batch = batches[index]!;
  const patchTask = (
    match: (task: MultiAgentTaskView) => boolean,
    patch: Partial<MultiAgentTaskView>,
  ): MultiAgentBatchView => ({
    ...batch,
    tasks: batch.tasks.map((task) =>
      match(task) ? { ...task, ...patch } : task,
    ),
  });
  let next: MultiAgentBatchView = batch;
  switch (event.type) {
    case "multi_agent.dispatched":
      if (taskId)
        next = patchTask((task) => task.taskId === taskId, {
          status: "running",
          ...(event.runId ? { runId: event.runId } : {}),
          ...(typeof payload.worktreePath === "string"
            ? { worktreePath: payload.worktreePath }
            : {}),
        });
      break;
    case "multi_agent.completed":
    case "multi_agent.failed": {
      if (!taskId) break;
      const reported =
        typeof payload.status === "string" &&
        TASK_STATUSES.has(payload.status as MultiAgentTaskStatus)
          ? (payload.status as MultiAgentTaskStatus)
          : event.type === "multi_agent.completed"
            ? "succeeded"
            : "failed";
      next = patchTask((task) => task.taskId === taskId, {
        status: reported,
        ...(typeof payload.verified === "boolean"
          ? { verified: payload.verified }
          : {}),
        ...(typeof payload.diff === "string"
          ? { diffSummary: summarizeDiff(payload.diff) }
          : {}),
        ...(typeof payload.error === "string" ? { error: payload.error } : {}),
      });
      break;
    }
    case "multi_agent.skipped":
      if (taskId)
        next = patchTask((task) => task.taskId === taskId, {
          status: "skipped",
          ...(typeof payload.reason === "string"
            ? { error: payload.reason }
            : {}),
        });
      break;
    case "multi_agent.cancelled":
      next = patchTask((task) => task.runId === event.runId, {
        status: "cancelled",
      });
      break;
    case "multi_agent.finished":
      next = { ...batch, done: true };
      break;
    case "multi_agent.aborted":
      next = {
        ...batch,
        done: true,
        ...(typeof payload.error === "string" ? { error: payload.error } : {}),
      };
      break;
    default:
      return batches;
  }
  return batches.map((item, position) => (position === index ? next : item));
}

export interface SubagentView {
  agentId: string;
  role: string;
  parentSessionId: string;
  status: string;
  worktreePath?: string;
  diffSummary?: string;
  error?: string;
}

/**
 * Fold model-launched sub-agent events (keyed by agentId, no batchId) into a
 * list. Pure so it can be tested without a renderer.
 */
export function reduceSubagents(
  list: SubagentView[],
  event: RunEvent,
): SubagentView[] {
  const payload = event.payload;
  const agentId =
    typeof payload.agentId === "string" ? payload.agentId : undefined;
  if (!agentId || !event.type.startsWith("multi_agent.")) return list;
  if (event.type === "multi_agent.dispatched") {
    if (list.some((item) => item.agentId === agentId)) return list;
    return [
      ...list,
      {
        agentId,
        role: typeof payload.role === "string" ? payload.role : "",
        parentSessionId:
          typeof payload.parentSessionId === "string"
            ? payload.parentSessionId
            : "",
        ...(typeof payload.worktreePath === "string"
          ? { worktreePath: payload.worktreePath }
          : {}),
        status: "running",
      },
    ];
  }
  const index = list.findIndex((item) => item.agentId === agentId);
  if (index < 0) return list;
  const current = list[index] as SubagentView;
  let next: SubagentView;
  switch (event.type) {
    case "multi_agent.completed":
    case "multi_agent.failed":
      next = {
        ...current,
        status:
          typeof payload.status === "string"
            ? payload.status
            : event.type === "multi_agent.completed"
              ? "succeeded"
              : "failed",
        ...(typeof payload.diffSummary === "string"
          ? { diffSummary: payload.diffSummary }
          : {}),
        ...(typeof payload.error === "string" ? { error: payload.error } : {}),
      };
      break;
    case "multi_agent.merged":
    case "multi_agent.discarded": {
      const { worktreePath: _removed, ...rest } = current;
      next = {
        ...rest,
        status: event.type === "multi_agent.merged" ? "merged" : "discarded",
      };
      break;
    }
    default:
      return list;
  }
  return list.map((item, position) => (position === index ? next : item));
}

export type GoalRequest = (
  method:
    | "startGoal"
    | "pauseGoal"
    | "resumeGoal"
    | "cancelGoal"
    | "goalEvidence"
    | "completeGoal"
    | "attachGoalRun"
    | "recordGoalRunProgress"
    | "listGoalRuns",
  params: Record<string, unknown>,
) => Promise<unknown>;

export function goalActionForStatus(
  status: Goal["status"],
): "startGoal" | "pauseGoal" | "resumeGoal" | "cancelGoal" | undefined {
  if (status === "draft" || status === "blocked") return "startGoal";
  if (status === "active" || status === "awaiting_approval") return "pauseGoal";
  if (status === "paused") return "resumeGoal";
  return undefined;
}

export interface GoalPanelProps {
  goals: Goal[];
  projectId?: string;
  runs?: Record<string, GoalRunSummary[]>;
  onRequest: GoalRequest;
  onMultiAgent?: (
    projectId: string,
    tasks: string[],
    permissionMode: PermissionMode,
  ) => Promise<unknown>;
  onChanged?: () => Promise<void>;
  /** Merge or discard a model-launched worker; the click is the approval. */
  onMergeAgent?: (parentSessionId: string, agentId: string) => Promise<unknown>;
  onDiscardAgent?: (
    parentSessionId: string,
    agentId: string,
  ) => Promise<unknown>;
  /** Subscribe to Host events; returns an unsubscribe function. */
  subscribe?: (listener: (event: RunEvent) => void) => () => void;
  labels?: Partial<GoalPanelCopy>;
  copy?: Partial<GoalPanelCopy>;
}

export interface GoalPanelCopy {
  ariaLabel: string;
  title: string;
  empty: string;
  noProgress: string;
  evidence: string;
  cancel: string;
  addEvidence: string;
  runId: string;
  attachRun: string;
  progress: string;
  recordProgress: string;
  complete: string;
  runs: string;
  multiAgent: string;
  launchTasks: string;
  launchHint: string;
  tasksPlaceholder: string;
  launching: string;
  launchAgents: string;
  batch: string;
  batchRunning: string;
  batchDone: string;
  verified: string;
  noChanges: string;
  taskStatus: Record<MultiAgentTaskStatus, string>;
  subagents?: string;
  mergeAgent?: string;
  discardAgent?: string;
}

export const defaultGoalPanelCopy: GoalPanelCopy = {
  ariaLabel: "Goal lifecycle",
  title: "Persistent goals",
  empty: "No goals yet. Create one from the composer.",
  noProgress: "No progress recorded",
  evidence: "Evidence",
  cancel: "Cancel",
  addEvidence: "Add evidence",
  runId: "Run ID",
  attachRun: "Attach run",
  progress: "Progress",
  recordProgress: "Record progress",
  complete: "Complete",
  runs: "Runs",
  multiAgent: "MULTI-AGENT",
  launchTasks: "Launch parallel tasks",
  launchHint:
    "One task per line. Results and failures are returned by the Host.",
  tasksPlaceholder: "Inspect tests\nReview implementation",
  launching: "Launching…",
  launchAgents: "Launch agents",
  batch: "Batch",
  batchRunning: "Running",
  batchDone: "Finished",
  verified: "Verified",
  noChanges: "No changes",
  subagents: "Sub-agents",
  mergeAgent: "Merge",
  discardAgent: "Discard",
  taskStatus: {
    pending: "Pending",
    running: "Running",
    succeeded: "Succeeded",
    failed: "Failed",
    skipped: "Skipped",
    cancelled: "Cancelled",
    interrupted: "Interrupted",
    unknown: "Unknown",
  },
};

/** Durable goal controls. Every mutation is routed through the Host request API. */
export function GoalPanel({
  goals,
  projectId,
  runs = {},
  onRequest,
  onMultiAgent,
  onChanged,
  onMergeAgent,
  onDiscardAgent,
  subscribe,
  labels,
  copy,
}: GoalPanelProps) {
  const text = { ...defaultGoalPanelCopy, ...labels, ...copy };
  const [batches, setBatches] = useState<MultiAgentBatchView[]>([]);
  const [subagents, setSubagents] = useState<SubagentView[]>([]);
  const [subagentBusy, setSubagentBusy] = useState<string>();
  const [agentError, setAgentError] = useState<string>();
  useEffect(() => {
    if (!subscribe) return;
    return subscribe((event) => {
      setBatches((current) => reduceMultiAgentBatches(current, event));
      setSubagents((current) => reduceSubagents(current, event));
    });
  }, [subscribe]);
  const agentAction = async (
    action: typeof onMergeAgent,
    agent: SubagentView,
  ) => {
    if (!action) return;
    setSubagentBusy(agent.agentId);
    setAgentError(undefined);
    try {
      const result = (await action(agent.parentSessionId, agent.agentId)) as
        | { merged?: boolean; reason?: string; conflicts?: string[] }
        | undefined;
      if (result && result.merged === false)
        setAgentError(
          [result.reason, ...(result.conflicts ?? [])]
            .filter(Boolean)
            .join(" · "),
        );
    } catch (error) {
      setAgentError(error instanceof Error ? error.message : String(error));
    } finally {
      setSubagentBusy(undefined);
    }
  };
  const [loadedRuns, setLoadedRuns] =
    useState<Record<string, GoalRunSummary[]>>(runs);
  useEffect(() => {
    let active = true;
    void Promise.all(
      goals.map(async (goal) => {
        try {
          const value = await onRequest("listGoalRuns", { goalId: goal.id });
          return [
            goal.id,
            Array.isArray(value) ? (value as GoalRunSummary[]) : [],
          ] as const;
        } catch {
          return [goal.id, []] as const;
        }
      }),
    ).then((entries) => {
      if (active) setLoadedRuns(Object.fromEntries(entries));
    });
    return () => {
      active = false;
    };
  }, [goals, onRequest]);
  const act = async (
    method: Parameters<GoalRequest>[0],
    goalId: string,
    extra: Record<string, unknown> = {},
  ) => {
    await onRequest(method, { goalId, ...extra });
    await onChanged?.();
  };
  const [form, setForm] = useState<{
    method: "goalEvidence" | "attachGoalRun" | "recordGoalRunProgress";
    goalId: string;
    title: string;
    fields: GoalScheduleDialogField[];
  }>();
  const [tasksText, setTasksText] = useState("");
  const [agentBusy, setAgentBusy] = useState(false);
  const [agentResult, setAgentResult] = useState<string>();
  const launchAgents = async () => {
    if (!projectId || !onMultiAgent) return;
    const tasks = tasksText
      .split(/\r?\n/)
      .map((task) => task.trim())
      .filter(Boolean);
    if (tasks.length === 0) return;
    setAgentBusy(true);
    setAgentResult(undefined);
    try {
      const result = await onMultiAgent(projectId, tasks, "auto");
      const started = result as { batchId?: unknown; taskIds?: unknown };
      if (
        typeof started?.batchId === "string" &&
        Array.isArray(started.taskIds)
      ) {
        const batchId = started.batchId;
        const taskIds = started.taskIds.map(String);
        setBatches((current) => [
          {
            batchId,
            done: false,
            tasks: taskIds.map((taskId, index) => ({
              taskId,
              title: tasks[index] ?? taskId,
              status: "pending" as const,
            })),
          },
          ...current.filter((batch) => batch.batchId !== batchId).slice(0, 4),
        ]);
      } else {
        setAgentResult(
          typeof result === "string" ? result : JSON.stringify(result, null, 2),
        );
      }
      setTasksText("");
    } catch (reason) {
      setAgentResult(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setAgentBusy(false);
    }
  };
  return (
    <section className="product-panel goal-panel" aria-label={text.ariaLabel}>
      {form && (
        <GoalScheduleFormDialog
          title={form.title}
          cancelLabel={text.cancel}
          fields={form.fields}
          onClose={() => setForm(undefined)}
          onSave={(values) => act(form.method, form.goalId, values)}
        />
      )}
      <div className="product-panel-head">
        <div>
          <span className="eyebrow">GOALS</span>
          <h2>{text.title}</h2>
        </div>
      </div>
      {goals.length === 0 && <p className="panel-empty-text">{text.empty}</p>}
      <div className="product-list">
        {goals.map((goal) => {
          const action = goalActionForStatus(goal.status);
          const goalRuns = loadedRuns[goal.id] ?? runs[goal.id] ?? [];
          return (
            <article className="product-row goal-row" key={goal.id}>
              <div className="product-row-main">
                <strong>{goal.objective}</strong>
                <small>
                  <span className={`tag ${goal.status}`}>{goal.status}</span>{" "}
                  {goal.progress || text.noProgress}
                </small>
                {goal.evidence.length > 0 && (
                  <small>
                    {text.evidence}: {goal.evidence.join(" · ")}
                  </small>
                )}
              </div>
              <div className="product-row-actions">
                {action && (
                  <button onClick={() => void act(action, goal.id)}>
                    {action.replace("Goal", "")}
                  </button>
                )}
                {goal.status === "active" && (
                  <button onClick={() => void act("cancelGoal", goal.id)}>
                    {text.cancel}
                  </button>
                )}
                {(goal.status === "active" || goal.status === "paused") && (
                  <button
                    onClick={() =>
                      setForm({
                        method: "goalEvidence",
                        goalId: goal.id,
                        title: text.addEvidence,
                        fields: [{ name: "evidence", label: text.evidence }],
                      })
                    }
                  >
                    {text.addEvidence}
                  </button>
                )}
                {goal.status === "active" && (
                  <button
                    onClick={() =>
                      setForm({
                        method: "attachGoalRun",
                        goalId: goal.id,
                        title: text.attachRun,
                        fields: [{ name: "runId", label: text.runId }],
                      })
                    }
                  >
                    {text.attachRun}
                  </button>
                )}
                {goal.status === "active" && goalRuns.length > 0 && (
                  <button
                    onClick={() =>
                      setForm({
                        method: "recordGoalRunProgress",
                        goalId: goal.id,
                        title: text.recordProgress,
                        fields: [
                          {
                            name: "runId",
                            label: text.runId,
                            value: goalRuns[0]?.runId,
                          },
                          {
                            name: "progress",
                            label: text.progress,
                            multiline: true,
                          },
                        ],
                      })
                    }
                  >
                    {text.recordProgress}
                  </button>
                )}
                {goal.status === "active" && goal.evidence.length > 0 && (
                  <button
                    onClick={() =>
                      void act("completeGoal", goal.id, {
                        evidence: goal.evidence,
                      })
                    }
                  >
                    {text.complete}
                  </button>
                )}
              </div>
              {goalRuns.length > 0 && (
                <div className="goal-runs">
                  <small>{text.runs}</small>
                  {goalRuns.map((run) => (
                    <span key={run.runId} className="tag">
                      {run.runId} · {run.status} · {run.progress || "—"}
                    </span>
                  ))}
                </div>
              )}
            </article>
          );
        })}
      </div>
      {onMultiAgent && (
        <div className="multi-agent-compose">
          <div>
            <span className="eyebrow">{text.multiAgent}</span>
            <h3>{text.launchTasks}</h3>
            <small>{text.launchHint}</small>
          </div>
          <textarea
            aria-label="Multi-agent tasks"
            value={tasksText}
            onChange={(event) => setTasksText(event.target.value)}
            placeholder={text.tasksPlaceholder}
            rows={3}
          />
          <button
            className="primary-button"
            disabled={agentBusy || !projectId || !tasksText.trim()}
            onClick={() => void launchAgents()}
          >
            {agentBusy ? text.launching : text.launchAgents}
          </button>
          {agentResult && (
            <pre className="panel-output" aria-live="polite">
              {agentResult}
            </pre>
          )}
          {batches.map((batch) => (
            <section
              key={batch.batchId}
              className="multi-agent-batch"
              aria-label={`${text.batch} ${batch.batchId}`}
            >
              <header>
                <strong>{text.batch}</strong>
                <code>{batch.batchId}</code>
                <span
                  className={`multi-agent-status ${batch.done ? "succeeded" : "running"}`}
                >
                  {batch.done ? text.batchDone : text.batchRunning}
                </span>
              </header>
              {batch.error && (
                <p className="multi-agent-error" role="alert">
                  {batch.error}
                </p>
              )}
              <ul aria-live="polite">
                {batch.tasks.map((task) => (
                  <li key={task.taskId} className="multi-agent-task">
                    <span className={`multi-agent-status ${task.status}`}>
                      {text.taskStatus[task.status]}
                    </span>
                    <span className="multi-agent-task-title" title={task.title}>
                      {task.title}
                    </span>
                    {task.verified && (
                      <span className="multi-agent-verified">
                        {text.verified}
                      </span>
                    )}
                    {task.diffSummary !== undefined && (
                      <small>{task.diffSummary || text.noChanges}</small>
                    )}
                    {task.worktreePath && (
                      <code
                        className="multi-agent-worktree"
                        title={task.worktreePath}
                      >
                        {task.worktreePath}
                      </code>
                    )}
                    {task.error && (
                      <small className="multi-agent-error">{task.error}</small>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      {subagents.length > 0 && (
        <section className="multi-agent-batch" aria-label={text.subagents}>
          <header>
            <strong>{text.subagents}</strong>
          </header>
          {agentError && (
            <p className="multi-agent-error" role="alert">
              {agentError}
            </p>
          )}
          <ul aria-live="polite">
            {subagents.map((agent) => {
              const mergeable =
                agent.status === "succeeded" && Boolean(agent.worktreePath);
              const busy = subagentBusy === agent.agentId;
              return (
                <li key={agent.agentId} className="multi-agent-task">
                  <span className={`multi-agent-status ${agent.status}`}>
                    {agent.status}
                  </span>
                  <span
                    className="multi-agent-task-title"
                    title={agent.agentId}
                  >
                    {agent.role} · {agent.agentId}
                  </span>
                  {agent.diffSummary !== undefined && (
                    <small>
                      {summarizeDiff(agent.diffSummary) || text.noChanges}
                    </small>
                  )}
                  {agent.worktreePath && (
                    <code
                      className="multi-agent-worktree"
                      title={agent.worktreePath}
                    >
                      {agent.worktreePath}
                    </code>
                  )}
                  {agent.error && (
                    <small className="multi-agent-error">{agent.error}</small>
                  )}
                  {mergeable && onMergeAgent && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void agentAction(onMergeAgent, agent)}
                    >
                      {text.mergeAgent}
                    </button>
                  )}
                  {agent.worktreePath &&
                    agent.status !== "running" &&
                    onDiscardAgent && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void agentAction(onDiscardAgent, agent)}
                      >
                        {text.discardAgent}
                      </button>
                    )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </section>
  );
}
