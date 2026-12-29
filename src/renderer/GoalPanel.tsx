import { useEffect, useRef, useState } from "react";
import type {
  EffectiveExecutionConfig,
  Goal,
  GoalRunSummary,
  HostMethod,
  PermissionMode,
  RunEvent,
} from "../shared/contracts.js";
import {
  formatDateTime,
  formatDuration,
  formatRelativeTime,
  formatTokens,
  runTone,
} from "./format.js";
import { GoalQualityDetails, goalStatusLabel } from "./GoalQualityDetails";
import {
  type GoalScheduleDialogField,
  GoalScheduleFormDialog,
} from "./GoalScheduleFormDialog.js";
import { Button, EmptyState, type Status, StatusBadge } from "./ui/index.js";
import { describeFailure } from "./ui/TechnicalErrorDetails";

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
        // Trust the Host's explicit claim; events that omit it stay unverified.
        verified: payload.verified === true,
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
  method: HostMethod,
  params: Record<string, unknown>,
) => Promise<unknown>;

export function goalActionForStatus(
  status: Goal["status"],
): "startGoal" | "pauseGoal" | "resumeGoal" | "cancelGoal" | undefined {
  if (status === "draft") return "startGoal";
  if (status === "active" || status === "awaiting_approval") return "pauseGoal";
  if (status === "paused") return "resumeGoal";
  return undefined;
}

export interface GoalPanelProps {
  goals: Goal[];
  projectId?: string;
  defaultPermissionMode?: PermissionMode;
  runs?: Record<string, GoalRunSummary[]>;
  onRequest: GoalRequest;
  onMultiAgent?: (
    projectId: string,
    tasks: string[],
    permissionMode: PermissionMode,
    options?: { limits: { tokens: number } },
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
  verificationPending?: string;
  noChanges: string;
  taskStatus: Record<MultiAgentTaskStatus, string>;
  subagents?: string;
  mergeAgent?: string;
  mergeCleanupPending?: string;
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
  verificationPending: "Verification pending",
  noChanges: "No changes",
  subagents: "Sub-agents",
  mergeAgent: "Merge",
  mergeCleanupPending: "Merged; cleanup pending",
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

/** Badge tone for one status value; `runTone` stays the single mapping. */
function badgeStatus(status: string | undefined): Status {
  switch (runTone(status)) {
    case "running":
      return "running";
    case "waiting":
      return "waiting";
    case "ok":
      return "success";
    case "error":
      return "error";
    default:
      return "idle";
  }
}

/** Permission modes are enums; the UI never prints the raw value. */
function permissionModeLabel(mode: string, zh: boolean): string {
  const labels: Record<string, [string, string]> = {
    ask: ["人工审批", "Ask approval"],
    auto: ["自动审批", "Auto approval"],
    full: ["完全权限", "Full access"],
    yolo: ["YOLO（免确认）", "YOLO (auto-approve)"],
  };
  return labels[mode]?.[zh ? 0 : 1] ?? (zh ? "权限未知" : "Unknown permission");
}

function executionModeLabel(mode: string, zh: boolean): string {
  return mode === "isolated"
    ? zh
      ? "隔离执行"
      : "Isolated"
    : zh
      ? "可信本地"
      : "Trusted local";
}

/** "20 次运行 · 200k tokens · 1h · 2 并发" for a set of execution limits. */
function limitsSummary(
  limits:
    | { steps?: number; tokens?: number; timeMs?: number; concurrency?: number }
    | undefined,
  zh: boolean,
): string {
  if (!limits) return zh ? "未声明限制" : "No declared limits";
  const parts: string[] = [];
  if (typeof limits.steps === "number")
    parts.push(zh ? `${limits.steps} 次运行` : `${limits.steps} runs`);
  if (typeof limits.tokens === "number")
    parts.push(`${formatTokens(limits.tokens)} tokens`);
  if (typeof limits.timeMs === "number")
    parts.push(formatDuration(limits.timeMs));
  if (typeof limits.concurrency === "number")
    parts.push(
      zh ? `${limits.concurrency} 并发` : `${limits.concurrency} parallel`,
    );
  return parts.length > 0
    ? parts.join(" · ")
    : zh
      ? "未声明限制"
      : "No declared limits";
}

/** Sub-agent lifecycle values are enums; localize them for display. */
function subagentStatusLabel(status: string, zh: boolean): string {
  const labels: Record<string, [string, string]> = {
    running: ["执行中", "Running"],
    succeeded: ["成功", "Succeeded"],
    failed: ["失败", "Failed"],
    merged: ["已合并", "Merged"],
    discarded: ["已丢弃", "Discarded"],
    cancelled: ["已取消", "Cancelled"],
    interrupted: ["已中断", "Interrupted"],
  };
  return labels[status]?.[zh ? 0 : 1] ?? (zh ? "状态未知" : "Unknown status");
}

/** Durable goal controls. Every mutation is routed through the Host request API. */
export function GoalPanel({
  goals,
  projectId,
  defaultPermissionMode = "ask",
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
  const zh = /[\u3400-\u9fff]/.test(text.title);
  const language = zh ? "zh-CN" : "en-US";
  const [actionBusy, setActionBusy] = useState<string>();
  const actionLock = useRef(false);
  const [actionError, setActionError] = useState<string>();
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
        | {
            merged?: boolean;
            reason?: string;
            conflicts?: string[];
            cleanupWarning?: string;
          }
        | undefined;
      if (result?.merged === true && result.cleanupWarning)
        setAgentError(`${text.mergeCleanupPending}: ${result.cleanupWarning}`);
      if (result && result.merged === false)
        setAgentError(
          [result.reason, ...(result.conflicts ?? [])]
            .filter(Boolean)
            .join(" · "),
        );
    } catch (error) {
      setAgentError(describeFailure(error, language));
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
    if (actionLock.current) return;
    actionLock.current = true;
    setActionBusy(goalId);
    setActionError(undefined);
    try {
      await onRequest(method, { goalId, ...extra });
      await onChanged?.();
    } catch (error) {
      setActionError(String(error));
      throw error;
    } finally {
      actionLock.current = false;
      setActionBusy(undefined);
    }
  };
  const [form, setForm] = useState<{
    method: "goalEvidence" | "attachGoalRun" | "recordGoalRunProgress";
    goalId: string;
    title: string;
    fields: GoalScheduleDialogField[];
  }>();
  const [tasksText, setTasksText] = useState("");
  const [batchTokens, setBatchTokens] = useState(500000);
  const [batchConfig, setBatchConfig] = useState<EffectiveExecutionConfig>();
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
      const result = await onMultiAgent(
        projectId,
        tasks,
        defaultPermissionMode,
        {
          limits: { tokens: batchTokens },
        },
      );
      setBatchConfig(
        (result as { effectiveConfig?: EffectiveExecutionConfig })
          ?.effectiveConfig,
      );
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
      setAgentResult(describeFailure(reason, language));
    } finally {
      setAgentBusy(false);
    }
  };
  const running = goals.filter(
    (goal) => goal.status === "active" || goal.status === "awaiting_approval",
  ).length;
  // Only the statuses actually present get a summary chip; zeroes are noise.
  const statusCounts = (
    ["active", "paused", "blocked", "budget_exceeded", "completed"] as const
  )
    .map((status) => ({
      status,
      count: goals.filter((goal) => goal.status === status).length,
    }))
    .filter((entry) => entry.count > 0);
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
      <header className="goal-panel-head">
        <div className="goal-panel-heading">
          <h2>{text.title}</h2>
          <p className="goal-panel-summary">
            {zh
              ? `${goals.length} 个目标 · ${running} 个执行中`
              : `${goals.length} goal${goals.length === 1 ? "" : "s"} · ${running} running`}
          </p>
        </div>
        {statusCounts.length > 0 && (
          <ul
            className="goal-panel-legend"
            aria-label={zh ? "状态概览" : "Status overview"}
          >
            {statusCounts.map((entry) => (
              <li key={entry.status} data-tone={runTone(entry.status)}>
                <StatusBadge
                  status={badgeStatus(entry.status)}
                  label={goalStatusLabel(entry.status, zh)}
                />
                <b>{entry.count}</b>
              </li>
            ))}
          </ul>
        )}
      </header>
      {actionError && (
        <div role="alert" className="goal-panel-alert">
          {describeFailure(actionError, language)}
        </div>
      )}
      {goals.length === 0 && (
        <EmptyState
          className="goal-empty"
          title={text.empty}
          description={
            zh
              ? "目标会记录验收标准、证据和预算消耗；执行中可以暂停或恢复。"
              : "Goals record acceptance criteria, evidence and budget use; pause or resume while running."
          }
        />
      )}
      <div className="goal-cards">
        {goals.map((goal) => {
          const candidate =
            goal.status === "budget_exceeded" &&
            goal.allowedActions?.includes("resume")
              ? "resumeGoal"
              : goalActionForStatus(goal.status);
          const action =
            candidate &&
            goal.allowedActions?.includes(candidate.replace("Goal", ""))
              ? candidate
              : undefined;
          const goalRuns = loadedRuns[goal.id] ?? runs[goal.id] ?? [];
          // The primary action and the dialogs it opens stay visible on the
          // card; only bulk or destructive actions collapse into ⋯.
          const menuItems: Array<{
            key: string;
            label: string;
            danger?: boolean;
            onClick: () => void;
          }> = [];
          if (goal.allowedActions?.includes("complete"))
            menuItems.push({
              key: "complete",
              label: text.complete,
              onClick: () =>
                void act("completeGoal", goal.id, {
                  evidence: goal.evidence,
                }).catch(() => undefined),
            });
          if (goal.allowedActions?.includes("cancel"))
            menuItems.push({
              key: "cancel",
              label: text.cancel,
              danger: true,
              onClick: () =>
                void act("cancelGoal", goal.id).catch(() => undefined),
            });
          return (
            <article
              className="goal-card"
              data-tone={runTone(goal.status)}
              key={goal.id}
            >
              <header className="goal-card-head">
                <div className="goal-card-heading">
                  <StatusBadge
                    status={badgeStatus(goal.status)}
                    label={goalStatusLabel(goal.status, zh)}
                  />
                  <h3 className="goal-card-objective" title={goal.objective}>
                    {goal.objective}
                  </h3>
                </div>
                <div className="goal-card-actions">
                  {action && (
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={actionBusy === goal.id}
                      onClick={() =>
                        void act(action, goal.id).catch(() => undefined)
                      }
                    >
                      {
                        {
                          startGoal: zh ? "开始" : "Start",
                          pauseGoal: zh ? "暂停" : "Pause",
                          resumeGoal: zh ? "恢复" : "Resume",
                          cancelGoal: text.cancel,
                        }[action]
                      }
                    </Button>
                  )}
                  {(goal.status === "active" || goal.status === "paused") && (
                    <Button
                      variant="ghost"
                      size="sm"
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
                    </Button>
                  )}
                  {goal.status === "active" && (
                    <Button
                      variant="ghost"
                      size="sm"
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
                    </Button>
                  )}
                  {goal.status === "active" && goalRuns.length > 0 && (
                    <Button
                      variant="ghost"
                      size="sm"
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
                    </Button>
                  )}
                  {menuItems.length > 0 && (
                    <details className="goal-card-more">
                      <summary
                        aria-label={zh ? "更多目标操作" : "More goal actions"}
                      >
                        ⋯
                      </summary>
                      <div className="goal-card-menu" role="menu">
                        {menuItems.map((item) => (
                          <button
                            key={item.key}
                            type="button"
                            role="menuitem"
                            className={item.danger ? "danger" : undefined}
                            disabled={actionBusy === goal.id}
                            onClick={item.onClick}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              </header>
              <div className="goal-card-meta">
                <time
                  dateTime={goal.updatedAt}
                  title={formatDateTime(goal.updatedAt)}
                >
                  {formatRelativeTime(goal.updatedAt, zh ? "zh-CN" : "en-US")}
                </time>
                {goal.continuationCount > 0 && (
                  <span>
                    {zh
                      ? `已续接 ${goal.continuationCount} 次`
                      : `continued ${goal.continuationCount}×`}
                  </span>
                )}
                {goal.blockers.length > 0 && (
                  <span className="goal-card-blocked">
                    {zh
                      ? `${goal.blockers.length} 个阻塞项`
                      : `${goal.blockers.length} blocker${goal.blockers.length === 1 ? "" : "s"}`}
                  </span>
                )}
              </div>
              <p className="goal-card-progress">
                {goal.progress || text.noProgress}
              </p>
              {goal.evidence.length > 0 && (
                <div className="goal-card-evidence">
                  <span className="goal-field-label">{text.evidence}</span>
                  <ul>
                    {goal.evidence.map((item, index) => (
                      <li key={index} title={item}>
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <GoalQualityDetails goal={goal} request={onRequest} zh={zh} />
              {goalRuns.length > 0 && (
                <section className="goal-runs" aria-label={text.runs}>
                  <h4>{text.runs}</h4>
                  <ul>
                    {goalRuns.map((run) => (
                      <li key={run.runId} className="goal-run-row">
                        <time
                          className="goal-run-time"
                          dateTime={run.startedAt}
                          title={formatDateTime(run.startedAt)}
                        >
                          {formatRelativeTime(
                            run.startedAt,
                            zh ? "zh-CN" : "en-US",
                          )}
                        </time>
                        <StatusBadge
                          status={badgeStatus(run.status)}
                          label={goalStatusLabel(run.status, zh)}
                        />
                        <span
                          className="goal-run-progress"
                          title={run.progress || undefined}
                        >
                          {run.progress || "—"}
                        </span>
                        <span className="goal-run-usage">
                          <span>{formatTokens(run.tokens)} tokens</span>
                          <span>{formatDuration(run.durationMs)}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </article>
          );
        })}
      </div>
      {onMultiAgent && (
        <section className="goal-multi-agent" aria-label={text.multiAgent}>
          <header className="goal-section-head">
            <div>
              <span className="goal-eyebrow">{text.multiAgent}</span>
              <h3>{text.launchTasks}</h3>
              <p>{text.launchHint}</p>
            </div>
          </header>
          <p className="goal-note">
            {zh
              ? "权限、模型和执行环境由运行时继承父会话或项目，不自动提权。预算按完整模型上下文保守预留（128k+ 模型建议不低于 500000）。"
              : "Runtime inherits permissions, model and environment from parent/project without escalation. Budget reserves the full model context (500000+ recommended for 128k+ models)."}
          </p>
          <label className="goal-field">
            <span className="goal-field-label">
              {zh ? "共享 Token 预算" : "Shared token budget"}
            </span>
            <input
              type="number"
              min="1"
              max="1000000000"
              step="1"
              value={batchTokens}
              onChange={(event) => setBatchTokens(Number(event.target.value))}
            />
          </label>
          {batchConfig && (
            <div className="goal-runtime-config" role="status">
              <span className="goal-runtime-config-title">
                {zh ? "运行时最终配置" : "Effective runtime config"}
              </span>
              <ul>
                <li>
                  <span>{zh ? "权限" : "Permission"}</span>
                  <b>{permissionModeLabel(batchConfig.permissionMode, zh)}</b>
                </li>
                <li>
                  <span>{zh ? "模型" : "Model"}</span>
                  <b>{batchConfig.model ?? "—"}</b>
                </li>
                <li>
                  <span>{zh ? "执行模式" : "Mode"}</span>
                  <b>{executionModeLabel(batchConfig.executionMode, zh)}</b>
                </li>
                <li>
                  <span>{zh ? "限制" : "Limits"}</span>
                  <b>{limitsSummary(batchConfig.limits, zh)}</b>
                </li>
                <li title={batchConfig.projectRoot}>
                  <span>{zh ? "项目根" : "Project root"}</span>
                  <b>{batchConfig.projectRoot}</b>
                </li>
              </ul>
            </div>
          )}
          <textarea
            aria-label="Multi-agent tasks"
            value={tasksText}
            onChange={(event) => setTasksText(event.target.value)}
            placeholder={text.tasksPlaceholder}
            rows={3}
          />
          <Button
            variant="primary"
            disabled={
              agentBusy ||
              !projectId ||
              !tasksText.trim() ||
              !Number.isSafeInteger(batchTokens) ||
              batchTokens < 1 ||
              batchTokens > 1000000000
            }
            onClick={() => void launchAgents()}
          >
            {agentBusy ? text.launching : text.launchAgents}
          </Button>
          {agentResult && (
            <pre className="goal-output" aria-live="polite">
              {agentResult}
            </pre>
          )}
          {batches.map((batch, index) => (
            <section
              key={batch.batchId}
              className="goal-batch"
              aria-label={`${text.batch} ${index + 1}`}
            >
              <header>
                <strong>
                  {text.batch} {index + 1}
                </strong>
                <small>
                  {batch.tasks.length} {zh ? "个任务" : "tasks"}
                </small>
                <StatusBadge
                  status={batch.done ? "success" : "running"}
                  label={batch.done ? text.batchDone : text.batchRunning}
                />
              </header>
              {batch.error && (
                <p className="goal-error" role="alert">
                  {batch.error}
                </p>
              )}
              <ul className="goal-batch-tasks" aria-live="polite">
                {batch.tasks.map((task) => (
                  <li key={task.taskId} className="goal-batch-task">
                    <StatusBadge
                      status={badgeStatus(task.status)}
                      label={text.taskStatus[task.status]}
                    />
                    <span className="goal-batch-task-title" title={task.title}>
                      {task.title}
                    </span>
                    {task.status === "succeeded" && !task.verified && (
                      <small className="goal-batch-note">
                        {text.verificationPending}
                      </small>
                    )}
                    {task.verified && (
                      <small className="goal-batch-verified">
                        {text.verified}
                      </small>
                    )}
                    {task.diffSummary !== undefined && (
                      <small className="goal-batch-diff">
                        {task.diffSummary || text.noChanges}
                      </small>
                    )}
                    {task.error && (
                      <small className="goal-error">{task.error}</small>
                    )}
                    {task.worktreePath && (
                      <code
                        className="goal-batch-worktree"
                        title={task.worktreePath}
                      >
                        {task.worktreePath}
                      </code>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </section>
      )}
      {subagents.length > 0 && (
        <section className="goal-subagents" aria-label={text.subagents}>
          <header className="goal-section-head">
            <div>
              <h3>{text.subagents}</h3>
              <p>
                {zh
                  ? "模型派生的子代理；合并或丢弃就是批准动作。"
                  : "Model-dispatched workers; merging or discarding is the approval."}
              </p>
            </div>
          </header>
          {agentError && (
            <p className="goal-error" role="alert">
              {agentError}
            </p>
          )}
          <ul className="goal-batch-tasks" aria-live="polite">
            {subagents.map((agent) => {
              const mergeable =
                agent.status === "succeeded" && Boolean(agent.worktreePath);
              const busy = subagentBusy === agent.agentId;
              return (
                <li key={agent.agentId} className="goal-subagent">
                  <StatusBadge
                    status={badgeStatus(agent.status)}
                    label={subagentStatusLabel(agent.status, zh)}
                  />
                  <span
                    className="goal-batch-task-title"
                    title={agent.worktreePath ?? agent.role}
                  >
                    {agent.role || (zh ? "子代理" : "Sub-agent")}
                  </span>
                  {agent.diffSummary !== undefined && (
                    <small className="goal-batch-diff">
                      {summarizeDiff(agent.diffSummary) || text.noChanges}
                    </small>
                  )}
                  {agent.error && (
                    <small className="goal-error">{agent.error}</small>
                  )}
                  {agent.worktreePath && (
                    <code
                      className="goal-batch-worktree"
                      title={agent.worktreePath}
                    >
                      {agent.worktreePath}
                    </code>
                  )}
                  <div className="goal-subagent-actions">
                    {mergeable && onMergeAgent && (
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={busy}
                        onClick={() => void agentAction(onMergeAgent, agent)}
                      >
                        {text.mergeAgent}
                      </Button>
                    )}
                    {agent.worktreePath &&
                      agent.status !== "running" &&
                      onDiscardAgent && (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={() =>
                            void agentAction(onDiscardAgent, agent)
                          }
                        >
                          {text.discardAgent}
                        </Button>
                      )}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </section>
  );
}
