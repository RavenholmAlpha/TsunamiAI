import { useCallback, useEffect, useRef, useState } from "react";
import {
  AITL_DEFAULTS,
  type AitlBlackboardSnapshot,
  type AitlDomain,
  type AitlIsolationMode,
  type AitlRun,
  type AitlTask,
} from "../../shared/aitl-contracts.js";
import type { Language, RunEvent } from "../../shared/contracts.js";
import { AppIcon } from "../AppIcons";
import { formatRelativeTime } from "../format";
import type { DockRequest } from "../RightDock";
import { useConfirm } from "../ui/index.js";
import { Button } from "../ui/primitives";
import { describeFailure } from "../ui/TechnicalErrorDetails";

type SwarmTab = "teams" | "contracts" | "audit";

export interface AitlProviderOption {
  id: string;
  name: string;
  modelId: string;
  enabled: boolean;
}

export interface AitlSwarmPanelProps {
  projectId?: string;
  sessionId?: string;
  /** Active Goal ID to link launched swarms to Goal budgets, blockers, and quality checks. */
  goalId?: string;
  /** Active Solve Report ID to link scientific swarms to structured report output. */
  reportId?: string;
  /** Available provider configurations for optional per-tier layered model routing. */
  providers?: AitlProviderOption[];
  language: Language;
  request: DockRequest;
  subscribe: (listener: (event: RunEvent) => void) => () => void;
  onOpenSession?: (sessionId: string) => void;
  /** Optional prefilled objective coming from `/swarm <objective>`. */
  initialObjective?: string;
  initialDomain?: AitlDomain;
  /** Default domain for current workspace context (e.g. `"sci"` in Solve mode). */
  defaultDomain?: AitlDomain;
  /** Monotonic sequence incremented each time `/swarm` is invoked so identical objectives reopen the launcher. */
  launchSeq?: number;
}

interface RedecomposeChildDraft {
  id: string;
  title: string;
  prompt: string;
  allowPathsText: string;
}

function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 10_000) return `${(tokens / 1_000).toFixed(1)}k`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(2)}k`;
  return String(Math.round(tokens));
}

function formatRatioPercent(ratio: number | undefined): string {
  if (typeof ratio !== "number" || !Number.isFinite(ratio)) return "—";
  const clamped = Math.min(1, Math.max(0, ratio));
  return `${(clamped * 100).toFixed(1)}%`;
}

function parsePositiveInt(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return undefined;
  return parsed;
}

function makeDefaultRedecomposeChildren(
  task: AitlTask,
  zh: boolean,
): RedecomposeChildDraft[] {
  const basePaths = Array.isArray(task.allowPaths)
    ? task.allowPaths.join(", ")
    : "";
  return [
    {
      id: `child-${Date.now()}-1`,
      title: zh ? `${task.title} (子任务 1)` : `${task.title} (Part 1)`,
      prompt: "",
      allowPathsText: basePaths,
    },
    {
      id: `child-${Date.now()}-2`,
      title: zh ? `${task.title} (子任务 2)` : `${task.title} (Part 2)`,
      prompt: "",
      allowPathsText: basePaths,
    },
  ];
}

const TASK_STATE_TONE: Record<string, string> = {
  PENDING: "neutral",
  QUEUED_SLOT: "neutral",
  QUEUED_LEASE: "warning",
  IN_PROGRESS: "info",
  L2_VERIFYING: "info",
  COMPLETED: "success",
  CIRCUIT_BROKEN: "danger",
  SUSPENDED_UPSTREAM: "warning",
  SUPERSEDED: "neutral",
  CANCELLED: "neutral",
};

function formatRunStatus(status: string | undefined, zh: boolean): string {
  const map: Record<string, [string, string]> = {
    active: ["运行中", "Active"],
    paused: ["已暂停", "Paused"],
    completed: ["已完成", "Completed"],
    blocked_hitl: ["等待人工介入", "Awaiting Human"],
    cancelled: ["已取消", "Cancelled"],
    failed: ["失败", "Failed"],
  };
  const key = status ?? "";
  return map[key]?.[zh ? 0 : 1] ?? (key || (zh ? "未知" : "Unknown"));
}

function formatTeamStatus(status: string | undefined, zh: boolean): string {
  const map: Record<string, [string, string]> = {
    active: ["运行中", "Active"],
    paused: ["已暂停", "Paused"],
    completed: ["已完成", "Completed"],
    degraded: ["降级", "Degraded"],
  };
  const key = status ?? "";
  return map[key]?.[zh ? 0 : 1] ?? (key || (zh ? "未知" : "Unknown"));
}

function formatTaskState(state: string | undefined, zh: boolean): string {
  const map: Record<string, [string, string]> = {
    PENDING: ["待派发", "Pending"],
    QUEUED_SLOT: ["等待并发槽", "Queued Slot"],
    QUEUED_LEASE: ["等待路径租约", "Waiting Lease"],
    IN_PROGRESS: ["执行中", "In Progress"],
    L2_VERIFYING: ["L2 校验中", "L2 Verifying"],
    COMPLETED: ["已完成", "Completed"],
    CIRCUIT_BROKEN: ["已熔断", "Circuit Broken"],
    SUSPENDED_UPSTREAM: ["上游阻塞挂起", "Upstream Blocked"],
    SUPERSEDED: ["已重拆替代", "Superseded"],
    CANCELLED: ["已取消", "Cancelled"],
  };
  const key = state ?? "";
  return map[key]?.[zh ? 0 : 1] ?? (key || (zh ? "未知" : "Unknown"));
}

function formatIsolation(mode: string | undefined, zh: boolean): string {
  if (mode === "leased") return zh ? "路径租约" : "Path Lease";
  if (mode === "team-worktree") return zh ? "团队 Worktree" : "Team Worktree";
  return mode ?? "";
}

function formatRfcState(state: string | undefined, zh: boolean): string {
  const map: Record<string, [string, string]> = {
    pending: ["待审批", "Pending"],
    approved: ["已批准", "Approved"],
    rejected: ["已驳回", "Rejected"],
    cas_conflict: ["版本冲突", "Version Conflict"],
  };
  const key = state ?? "";
  return map[key]?.[zh ? 0 : 1] ?? key;
}

function formatInterventionAction(
  action: string | undefined,
  zh: boolean,
): string {
  const map: Record<string, [string, string]> = {
    L0_DENY: ["L0 路径越界拦截", "L0 Lease Denied"],
    L0_ESCALATION: ["L0 连续越界升级 Lead", "L0 Streak Escalated"],
    L1_REJECTED_FALSE_ALARM: ["L1 误报已拦截", "L1 False Alarm Suppressed"],
    TIER1_STEER: ["L1 纠偏引导", "Tier-1 Steer"],
    TIER2_BIFURCATION_REWIND: ["L2 分叉回滚", "Tier-2 Rewind"],
    TIER2_COLD_RESPAWN: ["L2 冷重启", "Tier-2 Cold Respawn"],
    L2_PASS: ["L2 校验通过", "L2 Passed"],
    L2_REJECT: ["L2 校验未过", "L2 Rejected"],
    CAS_RFC_SAFE_UPGRADE: ["契约安全升级", "Safe Contract Upgrade"],
    CAS_RFC_BREAKING_CASCADE: ["契约破坏级联重算", "Breaking Contract Cascade"],
    CIRCUIT_BREAK: ["触发熔断", "Circuit Breaker Tripped"],
    REDECOMPOSE: ["任务自动重拆", "Task Redecomposed"],
    HITL_ESCALATION: ["升级人工介入", "Escalated to Human"],
    TURN_STOPPING_INTERCEPT: ["提前停轮拦截", "Turn-Stop Intercepted"],
    HUMAN_STEER: ["人工纠偏", "Human Steer"],
    HUMAN_REWIND: ["人工分叉回滚", "Human Rewind"],
    HUMAN_RESOLVE_BREAKER: ["人工解除熔断", "Human Breaker Resolved"],
  };
  const key = action ?? "";
  return map[key]?.[zh ? 0 : 1] ?? key;
}

export function AitlSwarmPanel({
  projectId,
  sessionId,
  goalId,
  reportId,
  providers,
  language,
  request,
  subscribe,
  onOpenSession,
  initialObjective,
  initialDomain,
  defaultDomain,
  launchSeq,
}: AitlSwarmPanelProps) {
  const zh = language === "zh-CN";
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [runs, setRuns] = useState<AitlRun[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string>();
  const selectedRunIdRef = useRef<string | undefined>(selectedRunId);
  selectedRunIdRef.current = selectedRunId;
  const reloadSeqRef = useRef(0);
  const redecomposeSeqRef = useRef(0);
  const eventTimerRef = useRef<number | undefined>(undefined);
  const [snapshot, setSnapshot] = useState<AitlBlackboardSnapshot>();
  const [tab, setTab] = useState<SwarmTab>("teams");
  const [showLauncher, setShowLauncher] = useState(false);
  const [objective, setObjective] = useState(initialObjective ?? "");
  const [domain, setDomain] = useState<AitlDomain>(
    initialDomain ?? defaultDomain ?? "code",
  );
  const [isolation, setIsolation] = useState<AitlIsolationMode>("leased");
  // Optional per-tier layered model routing (empty = follow active model)
  const [chiefProviderId, setChiefProviderId] = useState("");
  const [teamLeadProviderId, setTeamLeadProviderId] = useState("");
  const [workerProviderId, setWorkerProviderId] = useState("");
  // Optional concurrency slot caps (empty = AITL defaults 3 / 2 / 4)
  const [maxConcurrentTeams, setMaxConcurrentTeams] = useState("");
  const [maxWorkersPerTeam, setMaxWorkersPerTeam] = useState("");
  const [maxTotalWorkers, setMaxTotalWorkers] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [steerDrafts, setSteerDrafts] = useState<Record<string, string>>({});
  // Inline Human Redecompose form for CIRCUIT_BROKEN tasks
  const [redecomposeTaskId, setRedecomposeTaskId] = useState<string | null>(
    null,
  );
  const [redecomposeChildren, setRedecomposeChildren] = useState<
    RedecomposeChildDraft[]
  >([]);
  const [redecomposeError, setRedecomposeError] = useState<string>();
  const [redecomposing, setRedecomposing] = useState(false);

  // Sync launcher when `/swarm` is invoked (including repeated identical objectives via launchSeq)
  useEffect(() => {
    if (initialObjective) {
      setObjective(initialObjective);
      setShowLauncher(true);
    } else if (launchSeq !== undefined && launchSeq > 0) {
      setShowLauncher(true);
    }
    if (initialDomain) {
      setDomain(initialDomain);
    } else if (defaultDomain) {
      setDomain(defaultDomain);
    }
  }, [initialObjective, initialDomain, defaultDomain, launchSeq]);

  const reload = useCallback(
    async (preferredRunId?: string) => {
      const seq = ++reloadSeqRef.current;
      if (!projectId) {
        setRuns([]);
        setSelectedRunId(undefined);
        setSnapshot(undefined);
        return;
      }
      try {
        const list = (await request("aitlListRuns", { projectId })) as
          | AitlRun[]
          | undefined;
        if (seq !== reloadSeqRef.current) return;
        const items = Array.isArray(list) ? list : [];
        setRuns(items);
        const desiredId = preferredRunId ?? selectedRunIdRef.current;
        const targetId =
          desiredId && items.some((r) => r.runId === desiredId)
            ? desiredId
            : items[0]?.runId;
        if (targetId) {
          selectedRunIdRef.current = targetId;
          setSelectedRunId(targetId);
          const snap = (await request("aitlSnapshot", {
            runId: targetId,
          })) as AitlBlackboardSnapshot | undefined;
          if (seq !== reloadSeqRef.current) return;
          setSnapshot(snap && typeof snap === "object" ? snap : undefined);
        } else {
          selectedRunIdRef.current = undefined;
          setSelectedRunId(undefined);
          setSnapshot(undefined);
        }
        setError(undefined);
      } catch (caught) {
        if (seq !== reloadSeqRef.current) return;
        setError(describeFailure(caught, language));
      }
    },
    [projectId, request, language],
  );

  // Clear stale state when switching projects and fetch fresh runs
  useEffect(() => {
    selectedRunIdRef.current = undefined;
    setSelectedRunId(undefined);
    setSnapshot(undefined);
    setRedecomposeTaskId(null);
    setRedecomposeChildren([]);
    setRedecomposeError(undefined);
    setError(undefined);
    void reload();
  }, [projectId, reload]);

  // Reload snapshot when the user picks a different run from the dropdown
  const handleSelectRun = useCallback(
    (nextRunId: string | undefined) => {
      selectedRunIdRef.current = nextRunId;
      setSelectedRunId(nextRunId);
      setRedecomposeTaskId(null);
      setRedecomposeChildren([]);
      setRedecomposeError(undefined);
      void reload(nextRunId);
    },
    [reload],
  );

  // Subscribe only to AITL events belonging to this project, with trailing debounce
  useEffect(() => {
    const unsub = subscribe((event) => {
      if (!event.type.startsWith("aitl.")) return;
      if (event.projectId && projectId && event.projectId !== projectId) return;
      window.clearTimeout(eventTimerRef.current);
      eventTimerRef.current = window.setTimeout(() => {
        void reload();
      }, 120);
    });
    return () => {
      unsub();
      window.clearTimeout(eventTimerRef.current);
    };
  }, [projectId, reload, subscribe]);

  const handleLaunch = async (autoExecute: boolean) => {
    if (!projectId || !objective.trim() || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const modelRoutes: {
        chief?: string;
        teamLead?: string;
        worker?: string;
      } = {};
      if (chiefProviderId.trim()) modelRoutes.chief = chiefProviderId.trim();
      if (teamLeadProviderId.trim())
        modelRoutes.teamLead = teamLeadProviderId.trim();
      if (workerProviderId.trim()) modelRoutes.worker = workerProviderId.trim();

      const concurrency: {
        maxConcurrentTeams?: number;
        maxWorkersPerTeam?: number;
        maxTotalWorkers?: number;
      } = {};
      const parsedTeams = parsePositiveInt(maxConcurrentTeams);
      const parsedPerTeam = parsePositiveInt(maxWorkersPerTeam);
      const parsedTotal = parsePositiveInt(maxTotalWorkers);
      if (parsedTeams !== undefined)
        concurrency.maxConcurrentTeams = parsedTeams;
      if (parsedPerTeam !== undefined)
        concurrency.maxWorkersPerTeam = parsedPerTeam;
      if (parsedTotal !== undefined) concurrency.maxTotalWorkers = parsedTotal;

      const created = (await request("aitlStartSwarm", {
        projectId,
        rootSessionId: sessionId,
        ...(goalId ? { goalId } : {}),
        ...(reportId ? { reportId } : {}),
        objective: objective.trim(),
        domain,
        isolation,
        ...(Object.keys(modelRoutes).length > 0 ? { modelRoutes } : {}),
        ...(Object.keys(concurrency).length > 0 ? { concurrency } : {}),
        autoExecute,
      })) as AitlBlackboardSnapshot;
      const newRunId = created?.run?.runId;
      if (newRunId) {
        selectedRunIdRef.current = newRunId;
        setSelectedRunId(newRunId);
      }
      setSnapshot(created);
      setShowLauncher(false);
      setObjective("");
      await reload(newRunId);
    } catch (caught) {
      setError(describeFailure(caught, language));
    } finally {
      setBusy(false);
    }
  };

  const handleWakeChief = async () => {
    if (!snapshot?.run?.runId || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const launched = (await request("aitlLaunchChief", {
        runId: snapshot.run.runId,
      })) as { sessionId?: string } | undefined;
      await reload(snapshot.run.runId);
      if (launched?.sessionId) onOpenSession?.(launched.sessionId);
    } catch (caught) {
      setError(describeFailure(caught, language));
    } finally {
      setBusy(false);
    }
  };

  const handleWakeLead = async (teamId: string) => {
    if (!snapshot?.run?.runId || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const launched = (await request("aitlLaunchTeamLead", {
        runId: snapshot.run.runId,
        teamId,
      })) as { sessionId?: string } | undefined;
      await reload(snapshot.run.runId);
      if (launched?.sessionId) onOpenSession?.(launched.sessionId);
    } catch (caught) {
      setError(describeFailure(caught, language));
    } finally {
      setBusy(false);
    }
  };

  const handleHumanPreempt = async (
    task: AitlTask,
    mode: "steer" | "rewind",
  ) => {
    if (!snapshot?.run?.runId || busy) return;
    if (mode === "rewind") {
      const ok = await confirm({
        title: zh ? "确认触发分叉回滚？" : "Confirm Bifurcation Rewind?",
        description: zh
          ? `将把任务「${task.title}」的修改回滚到只读探索快照并重新执行。未提交到 L2 的代码改动将被撤销。`
          : `Rewind "${task.title}" back to its read-only prefix via CoW snapshot. Unverified edits from the current attempt will be rolled back.`,
        confirmLabel: zh ? "分叉回滚" : "Rewind",
        cancelLabel: zh ? "取消" : "Cancel",
        danger: true,
      });
      if (!ok) return;
    }
    const msg =
      (steerDrafts[task.taskId] ?? "").trim() ||
      (mode === "steer"
        ? zh
          ? "请对照最新契约修正当前实现后提交 L2 校验。"
          : "Align implementation with active contract and submit for L2 verification."
        : zh
          ? "已人工触发分叉回滚，请基于只读探索前缀重新实现。"
          : "Manual bifurcation rewind triggered; re-implement cleanly from read-only prefix.");
    setBusy(true);
    setError(undefined);
    try {
      await request("aitlHumanPreempt", {
        runId: snapshot.run.runId,
        taskId: task.taskId,
        mode,
        message: msg,
        actor: "desktop-user",
      });
      setSteerDrafts((cur) => ({ ...cur, [task.taskId]: "" }));
      await reload(snapshot.run.runId);
    } catch (caught) {
      setError(describeFailure(caught, language));
    } finally {
      setBusy(false);
    }
  };

  const handleTeamToggle = async (
    teamId: string,
    action: "pause" | "resume",
  ) => {
    if (!snapshot?.run?.runId || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await request("aitlHumanTeamControl", {
        runId: snapshot.run.runId,
        teamId,
        action,
      });
      await reload(snapshot.run.runId);
    } catch (caught) {
      setError(describeFailure(caught, language));
    } finally {
      setBusy(false);
    }
  };

  const handleResolveBreaker = async (
    task: AitlTask,
    action: "reset_retries" | "cancel",
  ) => {
    if (!snapshot?.run?.runId || busy) return;
    if (action === "cancel") {
      const ok = await confirm({
        title: zh ? "确认取消该任务？" : "Cancel this task?",
        description: zh
          ? `将永久取消已熔断任务「${task.title}」并释放其路径租约。依赖该任务的下游任务可能需要重新拆解。`
          : `Permanently cancel circuit-broken task "${task.title}" and release its leases. Downstream dependent tasks may need redecomposition.`,
        confirmLabel: zh ? "取消任务" : "Cancel Task",
        cancelLabel: zh ? "返回" : "Back",
        danger: true,
      });
      if (!ok) return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await request("aitlHumanResolveBreaker", {
        runId: snapshot.run.runId,
        taskId: task.taskId,
        action,
        guidance: steerDrafts[task.taskId]?.trim() || undefined,
        actor: "desktop-user",
      });
      await reload(snapshot.run.runId);
    } catch (caught) {
      setError(describeFailure(caught, language));
    } finally {
      setBusy(false);
    }
  };

  const toggleRedecomposeForm = (task: AitlTask) => {
    if (redecomposeTaskId === task.taskId) {
      setRedecomposeTaskId(null);
      setRedecomposeChildren([]);
      setRedecomposeError(undefined);
      return;
    }
    setRedecomposeTaskId(task.taskId);
    setRedecomposeChildren(makeDefaultRedecomposeChildren(task, zh));
    setRedecomposeError(undefined);
  };

  const addRedecomposeChild = (task: AitlTask) => {
    const basePaths = Array.isArray(task.allowPaths)
      ? task.allowPaths.join(", ")
      : "";
    const nextId = `child-${Date.now()}-${++redecomposeSeqRef.current}`;
    setRedecomposeChildren((cur) => [
      ...cur,
      {
        id: nextId,
        title: zh
          ? `${task.title} (子任务 ${cur.length + 1})`
          : `${task.title} (Part ${cur.length + 1})`,
        prompt: "",
        allowPathsText: basePaths,
      },
    ]);
    setRedecomposeError(undefined);
  };

  const updateRedecomposeChild = (
    id: string,
    patch: Partial<Omit<RedecomposeChildDraft, "id">>,
  ) => {
    setRedecomposeChildren((cur) =>
      cur.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );
    if (redecomposeError) setRedecomposeError(undefined);
  };

  const removeRedecomposeChild = (id: string) => {
    setRedecomposeChildren((cur) =>
      cur.length <= 2 ? cur : cur.filter((item) => item.id !== id),
    );
  };

  const handleSubmitRedecompose = async (task: AitlTask) => {
    if (!snapshot?.run?.runId || busy || redecomposing) return;
    if (redecomposeChildren.length < 2) {
      setRedecomposeError(
        zh
          ? "重分解至少需要定义 2 个子任务。"
          : "Redecomposition requires at least 2 child subtasks.",
      );
      return;
    }
    const parsedChildren: Array<{
      title: string;
      prompt: string;
      allowPaths: string[];
    }> = [];
    for (const [i, child] of redecomposeChildren.entries()) {
      const title = child.title.trim();
      const prompt = child.prompt.trim();
      const allowPaths = child.allowPathsText
        .split(/[,\n]/)
        .map((p) => p.trim())
        .filter(Boolean);
      if (!title || !prompt || allowPaths.length === 0) {
        setRedecomposeError(
          zh
            ? `第 ${i + 1} 个子任务必须填写标题、任务指令以及至少一个路径模式 (allowPaths)。`
            : `Subtask #${i + 1} requires a title, prompt, and at least one allowPath glob.`,
        );
        return;
      }
      parsedChildren.push({ title, prompt, allowPaths });
    }
    setBusy(true);
    setRedecomposing(true);
    setRedecomposeError(undefined);
    setError(undefined);
    try {
      await request("aitlHumanResolveBreaker", {
        runId: snapshot.run.runId,
        taskId: task.taskId,
        action: "redecompose",
        guidance: steerDrafts[task.taskId]?.trim() || undefined,
        children: parsedChildren,
        actor: "desktop-user",
      });
      setRedecomposeTaskId(null);
      setRedecomposeChildren([]);
      await reload(snapshot.run.runId);
    } catch (caught) {
      const msg = describeFailure(caught, language);
      setRedecomposeError(msg);
      setError(msg);
    } finally {
      setRedecomposing(false);
      setBusy(false);
    }
  };

  const handleDecideRfc = async (rfcId: string, approve: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await request("aitlHumanDecideRfc", {
        rfcId,
        approve,
        actor: "desktop-user",
      });
      await reload(snapshot?.run?.runId);
    } catch (caught) {
      setError(describeFailure(caught, language));
    } finally {
      setBusy(false);
    }
  };

  const handleCancelRun = async () => {
    if (!snapshot?.run?.runId || busy) return;
    const ok = await confirm({
      title: zh ? "中止整个 AITL 蜂群运行？" : "Cancel entire AITL Swarm run?",
      description: zh
        ? "将立即停止 Chief、Team Lead 与所有运行中的 Worker，取消尚未完成的任务并释放路径租约。"
        : "This will abort the Chief, Team Leads, and active Workers, cancel remaining tasks, and release all path leases.",
      confirmLabel: zh ? "中止运行" : "Cancel Run",
      cancelLabel: zh ? "继续运行" : "Keep Running",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setError(undefined);
    try {
      await request("aitlCancelRun", { runId: snapshot.run.runId });
      await reload(snapshot.run.runId);
    } catch (caught) {
      setError(describeFailure(caught, language));
    } finally {
      setBusy(false);
    }
  };

  const run = snapshot?.run;
  const chiefSessionId = run?.chiefSessionId;
  const teams = Array.isArray(snapshot?.teams) ? snapshot.teams : [];
  const tasks = Array.isArray(snapshot?.tasks) ? snapshot.tasks : [];
  const leases = Array.isArray(snapshot?.leases) ? snapshot.leases : [];
  const contracts = Array.isArray(snapshot?.contracts)
    ? snapshot.contracts
    : [];
  const rfcs = Array.isArray(snapshot?.rfcs) ? snapshot.rfcs : [];
  const immunizationRules = Array.isArray(snapshot?.immunizationRules)
    ? snapshot.immunizationRules
    : [];
  const interventions = Array.isArray(snapshot?.interventions)
    ? snapshot.interventions
    : [];
  const metrics = snapshot?.metrics;
  const enabledProviders = (Array.isArray(providers) ? providers : []).filter(
    (p): p is AitlProviderOption =>
      Boolean(p && typeof p.id === "string" && p.id && p.enabled !== false),
  );
  const advancedOverrideCount = [
    chiefProviderId,
    teamLeadProviderId,
    workerProviderId,
    maxConcurrentTeams,
    maxWorkersPerTeam,
    maxTotalWorkers,
  ].filter((v) => v.trim().length > 0).length;
  const chiefPeakTokens =
    typeof metrics?.chiefPeakPromptTokens === "number" &&
    Number.isFinite(metrics.chiefPeakPromptTokens)
      ? metrics.chiefPeakPromptTokens
      : 0;
  const chiefEstTokens =
    typeof metrics?.chiefSummaryTokensEst === "number" &&
    Number.isFinite(metrics.chiefSummaryTokensEst)
      ? metrics.chiefSummaryTokensEst
      : 0;
  const totalInputTokens =
    typeof metrics?.totalInputTokens === "number" &&
    Number.isFinite(metrics.totalInputTokens)
      ? metrics.totalInputTokens
      : 0;
  const totalCachedTokens =
    typeof metrics?.totalCachedTokens === "number" &&
    Number.isFinite(metrics.totalCachedTokens)
      ? metrics.totalCachedTokens
      : 0;
  const kvCacheHitDisplay =
    totalInputTokens > 0 ||
    (typeof metrics?.kvCacheHitRate === "number" && metrics.kvCacheHitRate > 0)
      ? formatRatioPercent(metrics?.kvCacheHitRate)
      : "—";
  const queuedSlotCount =
    typeof metrics?.queuedSlotTasks === "number" &&
    Number.isFinite(metrics.queuedSlotTasks)
      ? metrics.queuedSlotTasks
      : tasks.filter((t) => t.state === "QUEUED_SLOT").length;
  const l0EscalationCount =
    typeof metrics?.l0Escalations === "number" &&
    Number.isFinite(metrics.l0Escalations)
      ? metrics.l0Escalations
      : 0;
  const thresholdDStar =
    typeof run?.poisoningThresholdDStar === "number" &&
    Number.isFinite(run.poisoningThresholdDStar)
      ? run.poisoningThresholdDStar
      : 0.42;

  return (
    <div className="dock-panel-body dock-scroll aitl-swarm-panel">
      <div className="aitl-toolbar">
        <div className="aitl-toolbar-row">
          <select
            className="aitl-run-select"
            aria-label={zh ? "选择 AITL 蜂群运行" : "Select AITL Swarm run"}
            value={selectedRunId ?? ""}
            onChange={(e) => handleSelectRun(e.target.value || undefined)}
            disabled={runs.length === 0}
          >
            {runs.length === 0 ? (
              <option value="">
                {zh ? "暂无蜂群运行" : "No AITL swarm runs yet"}
              </option>
            ) : (
              runs.map((r) => (
                <option key={r.runId} value={r.runId}>
                  [{String(r.domain ?? "code").toUpperCase()} ·{" "}
                  {formatRunStatus(r.status, zh)}]{" "}
                  {String(r.objective ?? "").slice(0, 42)}
                </option>
              ))
            )}
          </select>
          <Button
            size="sm"
            variant="primary"
            onClick={() => setShowLauncher((v) => !v)}
          >
            <AppIcon name="plus" size={12} />
            {zh ? "新建蜂群" : "New Swarm"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void reload()}
            title={zh ? "刷新黑板" : "Refresh blackboard"}
          >
            <AppIcon name="refresh" size={13} />
          </Button>
        </div>
      </div>

      {error && (
        <div className="aitl-alert aitl-alert-danger" role="alert">
          {error}
        </div>
      )}

      {(showLauncher || (!snapshot && runs.length === 0)) && (
        <section
          className="aitl-launcher-card"
          aria-label={zh ? "启动 3-Tier AITL 蜂群" : "Launch 3-Tier AITL Swarm"}
        >
          <div className="aitl-section-title">
            <AppIcon name="layers" size={14} />
            <strong>
              {zh
                ? "3-Tier AITL 多组契约编排（Chief → Team Lead → Worker）"
                : "3-Tier AITL Orchestration (Chief → Team Lead → Worker)"}
            </strong>
          </div>
          <p className="aitl-muted-note">
            {zh
              ? "默认零拷贝 Path Lease + CoW SnapshotVault + CRDT 清单半格，支持通用软件工程与科研推导契约。"
              : "Zero-copy Path Leases + CoW SnapshotVault + CRDT manifests by default; supports both software engineering and TSUNAMI Sci derivation contracts."}
          </p>
          <textarea
            className="aitl-launcher-textarea"
            rows={3}
            placeholder={
              zh
                ? "输入跨模块多团队复杂目标（Ctrl/Cmd+Enter 快速启动）…"
                : "Describe a multi-team objective (Ctrl/Cmd+Enter to start)…"
            }
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
            onKeyDown={(e) => {
              if (
                (e.ctrlKey || e.metaKey) &&
                e.key === "Enter" &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                void handleLaunch(true);
              }
            }}
          />
          <div className="aitl-launcher-options">
            <label className="aitl-option-group">
              <span>{zh ? "契约域" : "Domain"}</span>
              <select
                value={domain}
                onChange={(e) => setDomain(e.target.value as AitlDomain)}
              >
                <option value="code">
                  {zh ? "通用软件工程 (Code)" : "Software Engineering (Code)"}
                </option>
                <option value="sci">
                  {zh
                    ? "TSUNAMI Sci 科研推导 (Sci)"
                    : "TSUNAMI Sci Derivation (Sci)"}
                </option>
              </select>
            </label>
            <label className="aitl-option-group">
              <span>{zh ? "隔离模式" : "Isolation"}</span>
              <select
                value={isolation}
                onChange={(e) =>
                  setIsolation(e.target.value as AitlIsolationMode)
                }
              >
                <option value="leased">
                  {zh
                    ? "零拷贝路径租约 (Leased · 默认)"
                    : "Zero-Copy Path Lease (Leased · Default)"}
                </option>
                <option value="team-worktree">
                  {zh
                    ? "团队级 Git Worktree (Team-Worktree)"
                    : "Team-Level Git Worktree"}
                </option>
              </select>
            </label>
          </div>
          {(goalId || reportId) && (
            <div className="aitl-path-row">
              <span>{zh ? "自动关联:" : "Linked:"}</span>
              {goalId && (
                <span className="aitl-badge" data-tone="info" title={goalId}>
                  Goal · {goalId.slice(0, 10)}
                </span>
              )}
              {reportId && (
                <span className="aitl-badge" data-tone="info" title={reportId}>
                  Report · {reportId.slice(0, 10)}
                </span>
              )}
            </div>
          )}
          <details className="aitl-advanced-details">
            <summary>
              <span>
                {zh ? "高级模型路由与并发槽上限" : "Advanced Routing & Slots"}
              </span>
              {advancedOverrideCount > 0 && (
                <span className="aitl-badge" data-tone="info">
                  {advancedOverrideCount}
                </span>
              )}
            </summary>
            <div className="aitl-advanced-body">
              <div className="aitl-routing-grid">
                {(
                  [
                    [
                      zh ? "Chief 路由模型" : "Chief Model",
                      chiefProviderId,
                      setChiefProviderId,
                    ],
                    [
                      zh ? "Team Lead 模型" : "Team Lead Model",
                      teamLeadProviderId,
                      setTeamLeadProviderId,
                    ],
                    [
                      zh ? "Worker 执行模型" : "Worker Model",
                      workerProviderId,
                      setWorkerProviderId,
                    ],
                  ] as const
                ).map(([label, val, setter]) => (
                  <label key={label} className="aitl-option-group">
                    <span>{label}</span>
                    <select
                      value={val}
                      onChange={(e) => setter(e.target.value)}
                      disabled={enabledProviders.length === 0}
                    >
                      <option value="">
                        {zh ? "跟随当前模型" : "Follow active model"}
                      </option>
                      {enabledProviders.map((prov) => (
                        <option key={prov.id} value={prov.id}>
                          {prov.name} ({prov.modelId})
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
              <div className="aitl-slots-grid">
                <label className="aitl-option-group">
                  <span>{zh ? "并发团队上限" : "Max Teams"}</span>
                  <input
                    type="number"
                    min={1}
                    max={16}
                    className="aitl-steer-input"
                    placeholder={String(
                      AITL_DEFAULTS.defaultMaxConcurrentTeams,
                    )}
                    value={maxConcurrentTeams}
                    onChange={(e) => setMaxConcurrentTeams(e.target.value)}
                  />
                </label>
                <label className="aitl-option-group">
                  <span>{zh ? "单组 Worker" : "Workers / Team"}</span>
                  <input
                    type="number"
                    min={1}
                    max={16}
                    className="aitl-steer-input"
                    placeholder={String(AITL_DEFAULTS.defaultMaxWorkersPerTeam)}
                    value={maxWorkersPerTeam}
                    onChange={(e) => setMaxWorkersPerTeam(e.target.value)}
                  />
                </label>
                <label className="aitl-option-group">
                  <span>{zh ? "总 Worker 上限" : "Total Workers"}</span>
                  <input
                    type="number"
                    min={1}
                    max={32}
                    className="aitl-steer-input"
                    placeholder={String(AITL_DEFAULTS.defaultMaxTotalWorkers)}
                    value={maxTotalWorkers}
                    onChange={(e) => setMaxTotalWorkers(e.target.value)}
                  />
                </label>
              </div>
            </div>
          </details>
          <div className="aitl-launcher-actions">
            <Button
              size="sm"
              variant="primary"
              disabled={!projectId || !objective.trim() || busy}
              title={
                zh
                  ? "启动 3-Tier 蜂群 (Ctrl/Cmd+Enter)"
                  : "Start 3-Tier Swarm (Ctrl/Cmd+Enter)"
              }
              onClick={() => void handleLaunch(true)}
            >
              {zh ? "启动 3-Tier 蜂群执行" : "Start 3-Tier Swarm"}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={!projectId || !objective.trim() || busy}
              onClick={() => void handleLaunch(false)}
            >
              {zh ? "仅初始化黑板" : "Init Blackboard Only"}
            </Button>
            {snapshot && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setShowLauncher(false)}
              >
                {zh ? "收起" : "Close"}
              </Button>
            )}
          </div>
        </section>
      )}

      {snapshot && run && (
        <>
          <section className="aitl-run-summary">
            <div className="aitl-run-head">
              <span
                className="aitl-badge"
                title={run.status}
                data-tone={
                  run.status === "completed"
                    ? "success"
                    : run.status === "blocked_hitl" || run.status === "failed"
                      ? "danger"
                      : "info"
                }
              >
                {formatRunStatus(run.status, zh)}
              </span>
              <span className="aitl-badge" data-tone="neutral">
                {run.domain === "sci" ? "SCI" : "CODE"}
              </span>
              <span
                className="aitl-badge"
                data-tone="neutral"
                title={run.isolation}
              >
                {formatIsolation(run.isolation, zh)}
              </span>
              {run.goalId && (
                <span
                  className="aitl-badge"
                  data-tone="info"
                  title={`Goal: ${run.goalId}`}
                >
                  Goal
                </span>
              )}
              {run.reportId && (
                <span
                  className="aitl-badge"
                  data-tone="info"
                  title={`Report: ${run.reportId}`}
                >
                  Report
                </span>
              )}
              {chiefSessionId && onOpenSession && (
                <button
                  type="button"
                  className="aitl-link-btn"
                  onClick={() => onOpenSession(chiefSessionId)}
                  title={
                    zh
                      ? "只读查看 Chief 编排会话记录"
                      : "Inspect Chief orchestrator session (read-only)"
                  }
                >
                  {zh ? "Chief 会话" : "Chief Session"}
                </button>
              )}
              {run.status === "active" && (
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void handleWakeChief()}
                    disabled={busy}
                  >
                    {zh ? "唤醒 Chief 编排" : "Run Chief"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void handleCancelRun()}
                    disabled={busy}
                  >
                    {zh ? "中止运行" : "Cancel"}
                  </Button>
                </>
              )}
            </div>
            <p className="aitl-objective-text">{run.objective}</p>
            {run.hitlReason && (
              <div className="aitl-alert aitl-alert-warning" role="status">
                <strong>{zh ? "人工介入：" : "HITL:"}</strong> {run.hitlReason}
              </div>
            )}
            <div className="aitl-metrics-strip">
              <div className="aitl-metric-pill">
                <span>{zh ? "任务" : "Tasks"}</span>
                <strong>
                  {metrics?.completedTasks ?? 0}/{metrics?.totalTasks ?? 0}
                </strong>
              </div>
              <div className="aitl-metric-pill">
                <span>{zh ? "租约" : "Leases"}</span>
                <strong>{metrics?.activeLeases ?? 0}</strong>
              </div>
              <div
                className="aitl-metric-pill"
                title={
                  zh
                    ? `受并发槽上限限制正在排队的任务数 (QUEUED_SLOT · 上限 ${run.concurrency?.maxConcurrentTeams ?? AITL_DEFAULTS.defaultMaxConcurrentTeams} 组 / ${run.concurrency?.maxWorkersPerTeam ?? AITL_DEFAULTS.defaultMaxWorkersPerTeam} 每组 / ${run.concurrency?.maxTotalWorkers ?? AITL_DEFAULTS.defaultMaxTotalWorkers} 总并发)`
                    : `Tasks waiting for concurrency slots (QUEUED_SLOT · caps ${run.concurrency?.maxConcurrentTeams ?? AITL_DEFAULTS.defaultMaxConcurrentTeams} teams / ${run.concurrency?.maxWorkersPerTeam ?? AITL_DEFAULTS.defaultMaxWorkersPerTeam} per team / ${run.concurrency?.maxTotalWorkers ?? AITL_DEFAULTS.defaultMaxTotalWorkers} total)`
                }
              >
                <span>{zh ? "槽位排队" : "Slot Queue"}</span>
                <strong>{queuedSlotCount}</strong>
              </div>
              <div className="aitl-metric-pill">
                <span>Steer / Rewind</span>
                <strong>
                  {metrics?.tier1Steers ?? 0} / {metrics?.tier2Rewinds ?? 0}
                </strong>
              </div>
              <div className="aitl-metric-pill">
                <span>{zh ? "拦截误报" : "FPR Guard"}</span>
                <strong>{metrics?.l1SuppressedFalseAlarms ?? 0}</strong>
              </div>
              <div
                className="aitl-metric-pill"
                title={
                  zh
                    ? "连续触发 L0 隔离拦截后自动升级 Team Lead 的次数"
                    : "L0 consecutive denial streaks escalated to Team Lead"
                }
              >
                <span>{zh ? "L0 升级" : "L0 Escalations"}</span>
                <strong>{l0EscalationCount}</strong>
              </div>
              <div
                className="aitl-metric-pill"
                title={
                  chiefPeakTokens > 0
                    ? zh
                      ? `Chief 实测单轮峰值输入：${chiefPeakTokens.toLocaleString(language)} tok（O(1) 摘要估算 ~${chiefEstTokens} tok）`
                      : `Measured Chief peak prompt: ${chiefPeakTokens.toLocaleString(language)} tok (O(1) digest est ~${chiefEstTokens} tok)`
                    : zh
                      ? `Chief O(1) 摘要估算 ~${chiefEstTokens} tok（实测峰值在 Chief 运行后更新）`
                      : `Chief O(1) digest estimate ~${chiefEstTokens} tok (measured peak updates after Chief turns)`
                }
              >
                <span>{zh ? "Chief 峰值" : "Chief Peak"}</span>
                <strong>
                  {chiefPeakTokens > 0
                    ? `${formatTokenCount(chiefPeakTokens)} tok`
                    : `~${formatTokenCount(chiefEstTokens)} tok`}
                </strong>
              </div>
              <div
                className="aitl-metric-pill"
                title={
                  totalInputTokens > 0
                    ? zh
                      ? `缓存命中 ${totalCachedTokens.toLocaleString(language)} / ${totalInputTokens.toLocaleString(language)} tok${typeof metrics?.retryPrefixReuseRate === "number" && metrics.retryPrefixReuseRate > 0 ? ` · 重试前缀复用 ${formatRatioPercent(metrics.retryPrefixReuseRate)}` : ""}`
                      : `Cached ${totalCachedTokens.toLocaleString(language)} / ${totalInputTokens.toLocaleString(language)} input tok${typeof metrics?.retryPrefixReuseRate === "number" && metrics.retryPrefixReuseRate > 0 ? ` · Retry prefix reuse ${formatRatioPercent(metrics.retryPrefixReuseRate)}` : ""}`
                    : zh
                      ? "KV-Cache 命中率将在代理完成回合后按实测用量统计"
                      : "Measured KV-Cache hit rate updates after agent turns complete"
                }
              >
                <span>{zh ? "KV 缓存命中" : "KV-Cache Hit"}</span>
                <strong>{kvCacheHitDisplay}</strong>
              </div>
            </div>
          </section>

          <nav className="aitl-subtabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "teams"}
              className={`aitl-subtab${tab === "teams" ? " active" : ""}`}
              onClick={() => setTab("teams")}
            >
              {zh
                ? `团队与 DAG (${teams.length})`
                : `Teams & DAG (${teams.length})`}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "contracts"}
              className={`aitl-subtab${tab === "contracts" ? " active" : ""}`}
              onClick={() => setTab("contracts")}
            >
              {zh
                ? `契约与 RFC (${contracts.length})`
                : `Contracts & RFC (${contracts.length})`}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "audit"}
              className={`aitl-subtab${tab === "audit" ? " active" : ""}`}
              onClick={() => setTab("audit")}
            >
              {zh
                ? `L0/L1/L2 审计 (${interventions.length})`
                : `L0/L1/L2 Audit (${interventions.length})`}
            </button>
          </nav>

          {tab === "teams" && (
            <div className="aitl-tab-content">
              {teams.map((team) => {
                const teamTasks = tasks.filter(
                  (t) => t.teamId === team.teamId && t.state !== "SUPERSEDED",
                );
                const teamLeases = leases.filter(
                  (l) => l.teamId === team.teamId,
                );
                const territoryGlobs = Array.isArray(team.territoryGlobs)
                  ? team.territoryGlobs
                  : [];
                const sharedManifests = Array.isArray(team.sharedManifests)
                  ? team.sharedManifests
                  : [];
                return (
                  <article className="aitl-team-card" key={team.teamId}>
                    <header className="aitl-team-head">
                      <div>
                        <strong>{team.name}</strong>
                        <span className="aitl-team-meta">
                          {team.teamId} · {formatIsolation(team.isolation, zh)}{" "}
                          · {team.summary?.completed ?? 0}/
                          {team.summary?.total ?? 0} {zh ? "完成" : "done"}
                        </span>
                      </div>
                      <div className="aitl-team-actions">
                        <span
                          className="aitl-badge"
                          title={team.status}
                          data-tone={
                            team.status === "paused"
                              ? "warning"
                              : team.status === "degraded"
                                ? "danger"
                                : "success"
                          }
                        >
                          {formatTeamStatus(team.status, zh)}
                        </span>
                        {team.leadSessionId && onOpenSession && (
                          <button
                            type="button"
                            className="aitl-link-btn"
                            onClick={() => onOpenSession(team.leadSessionId!)}
                            title={
                              zh
                                ? "只读查看 Team Lead 会话记录"
                                : "Inspect Team Lead session (read-only)"
                            }
                          >
                            {zh ? "Lead 会话" : "Lead Session"}
                          </button>
                        )}
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={busy || team.status === "paused"}
                          onClick={() => void handleWakeLead(team.teamId)}
                        >
                          {zh ? "唤醒 Lead" : "Run Lead"}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() =>
                            void handleTeamToggle(
                              team.teamId,
                              team.status === "paused" ? "resume" : "pause",
                            )
                          }
                        >
                          {team.status === "paused"
                            ? zh
                              ? "恢复"
                              : "Resume"
                            : zh
                              ? "暂停"
                              : "Pause"}
                        </Button>
                      </div>
                    </header>

                    <div className="aitl-path-row">
                      <span>{zh ? "领地:" : "Territory:"}</span>
                      <code>{territoryGlobs.join(", ") || "—"}</code>
                    </div>
                    {sharedManifests.length > 0 && (
                      <div className="aitl-path-row">
                        <span>{zh ? "CRDT 清单:" : "CRDT Manifests:"}</span>
                        <code>{sharedManifests.join(", ")}</code>
                      </div>
                    )}
                    {teamLeases.length > 0 && (
                      <div className="aitl-path-row">
                        <span>{zh ? "活跃租约:" : "Active Leases:"}</span>
                        <code>
                          {teamLeases
                            .map((l) => `${l.taskId}:${l.normalizedPattern}`)
                            .join(" | ")}
                        </code>
                      </div>
                    )}

                    <div className="aitl-task-list">
                      {teamTasks.length === 0 ? (
                        <p className="aitl-muted-note">
                          {zh
                            ? "等待 Team Lead 拆分具体子任务…"
                            : "Waiting for Team Lead to decompose tasks…"}
                        </p>
                      ) : (
                        teamTasks.map((task) => {
                          const poisonScore =
                            typeof task.poisoningScore === "number" &&
                            Number.isFinite(task.poisoningScore)
                              ? task.poisoningScore
                              : 0;
                          const dPct = Math.round(
                            Math.min(1, Math.max(0, poisonScore)) * 100,
                          );
                          const dStarPct = Math.round(
                            Math.min(1, Math.max(0, thresholdDStar)) * 100,
                          );
                          const highPoison = poisonScore >= thresholdDStar;
                          const allowPaths = Array.isArray(task.allowPaths)
                            ? task.allowPaths
                            : [];
                          return (
                            <div className="aitl-task-card" key={task.taskId}>
                              <div className="aitl-task-head">
                                <span
                                  className="aitl-badge"
                                  title={task.state}
                                  data-tone={
                                    TASK_STATE_TONE[task.state] ?? "neutral"
                                  }
                                >
                                  {formatTaskState(task.state, zh)}
                                </span>
                                <strong className="aitl-task-title">
                                  {task.title}
                                </strong>
                                <span
                                  className="aitl-task-k"
                                  title={
                                    zh
                                      ? "k = 当前重试次数/上限（满触发熔断）；d = 自动重拆代数/最大深度"
                                      : "k = retries / max retries before circuit break; d = redecomposition generation / max depth"
                                  }
                                >
                                  k={task.retryCount ?? 0}/
                                  {task.maxRetries ?? 3} · d=
                                  {task.redecomposeGen ?? 0}/
                                  {run.maxRedecomposeDepthD ?? 1}
                                </span>
                              </div>
                              <div className="aitl-task-paths">
                                <code>{allowPaths.join(", ") || "—"}</code>
                                {task.workerSessionId && onOpenSession && (
                                  <button
                                    type="button"
                                    className="aitl-link-btn"
                                    onClick={() =>
                                      onOpenSession(task.workerSessionId!)
                                    }
                                    title={
                                      zh
                                        ? "只读查看 Worker 执行会话"
                                        : "Inspect Worker session (read-only)"
                                    }
                                  >
                                    {zh ? "查看会话" : "Inspect Session"}
                                  </button>
                                )}
                              </div>
                              <div
                                className="aitl-poison-row"
                                title={
                                  zh
                                    ? "D = 上下文污染偏离度；D < D* 执行轻纠偏 (Steer)，D ≥ D* 触发分叉回滚 (Rewind)"
                                    : "D = context poisoning score; D < D* uses Tier-1 Steer, D ≥ D* triggers Tier-2 Rewind"
                                }
                              >
                                <span>
                                  D = {poisonScore.toFixed(2)} (D* ={" "}
                                  {thresholdDStar})
                                </span>
                                <div className="aitl-poison-track">
                                  <div
                                    className={`aitl-poison-fill${highPoison ? " danger" : ""}`}
                                    style={{ width: `${dPct}%` }}
                                  />
                                  <div
                                    className="aitl-poison-threshold"
                                    style={{ left: `${dStarPct}%` }}
                                    title={`D* = ${thresholdDStar}`}
                                  />
                                </div>
                              </div>
                              {task.lastFailureReason && (
                                <p className="aitl-task-error">
                                  {task.lastFailureReason}
                                </p>
                              )}
                              {(task.state === "IN_PROGRESS" ||
                                task.state === "CIRCUIT_BROKEN") && (
                                <div className="aitl-human-controls">
                                  <input
                                    type="text"
                                    className="aitl-steer-input"
                                    placeholder={
                                      zh
                                        ? "输入人工纠偏指令或熔断恢复说明（按 Enter 提交）…"
                                        : "Manual steer guidance or breaker note (Enter to send)…"
                                    }
                                    value={steerDrafts[task.taskId] ?? ""}
                                    onChange={(e) =>
                                      setSteerDrafts((cur) => ({
                                        ...cur,
                                        [task.taskId]: e.target.value,
                                      }))
                                    }
                                    onKeyDown={(e) => {
                                      if (
                                        e.key === "Enter" &&
                                        !e.nativeEvent.isComposing &&
                                        e.keyCode !== 229
                                      ) {
                                        e.preventDefault();
                                        if (task.state === "IN_PROGRESS") {
                                          void handleHumanPreempt(
                                            task,
                                            "steer",
                                          );
                                        } else {
                                          void handleResolveBreaker(
                                            task,
                                            "reset_retries",
                                          );
                                        }
                                      }
                                    }}
                                  />
                                  <div className="aitl-human-btn-row">
                                    {task.state === "IN_PROGRESS" && (
                                      <>
                                        <Button
                                          size="sm"
                                          variant="secondary"
                                          disabled={busy}
                                          onClick={() =>
                                            void handleHumanPreempt(
                                              task,
                                              "steer",
                                            )
                                          }
                                        >
                                          {zh ? "人工 Steer" : "Steer"}
                                        </Button>
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          disabled={busy}
                                          onClick={() =>
                                            void handleHumanPreempt(
                                              task,
                                              "rewind",
                                            )
                                          }
                                        >
                                          {zh ? "分叉回滚" : "Rewind"}
                                        </Button>
                                      </>
                                    )}
                                    {task.state === "CIRCUIT_BROKEN" && (
                                      <>
                                        <Button
                                          size="sm"
                                          variant="primary"
                                          disabled={busy}
                                          onClick={() =>
                                            void handleResolveBreaker(
                                              task,
                                              "reset_retries",
                                            )
                                          }
                                        >
                                          {zh
                                            ? "重置熔断并恢复"
                                            : "Reset & Resume"}
                                        </Button>
                                        <Button
                                          size="sm"
                                          variant="secondary"
                                          disabled={busy}
                                          onClick={() =>
                                            toggleRedecomposeForm(task)
                                          }
                                        >
                                          {redecomposeTaskId === task.taskId
                                            ? zh
                                              ? "收起重分解"
                                              : "Hide Form"
                                            : zh
                                              ? "重分解"
                                              : "Redecompose"}
                                        </Button>
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          disabled={busy}
                                          onClick={() =>
                                            void handleResolveBreaker(
                                              task,
                                              "cancel",
                                            )
                                          }
                                        >
                                          {zh ? "取消任务" : "Cancel Task"}
                                        </Button>
                                      </>
                                    )}
                                  </div>
                                  {task.state === "CIRCUIT_BROKEN" &&
                                    redecomposeTaskId === task.taskId && (
                                      <form
                                        className="aitl-redecompose-box"
                                        onSubmit={(e) => {
                                          e.preventDefault();
                                          void handleSubmitRedecompose(task);
                                        }}
                                      >
                                        <div className="aitl-redecompose-head">
                                          <strong>
                                            {zh
                                              ? "人工重分解子任务（至少 2 项）"
                                              : "Human Redecompose (2+ subtasks)"}
                                          </strong>
                                          <Button
                                            size="sm"
                                            variant="ghost"
                                            type="button"
                                            disabled={busy}
                                            onClick={() =>
                                              addRedecomposeChild(task)
                                            }
                                          >
                                            {zh
                                              ? "+ 添加子任务"
                                              : "+ Add Child"}
                                          </Button>
                                        </div>
                                        {redecomposeChildren.map(
                                          (child, idx) => (
                                            <div
                                              key={child.id}
                                              className="aitl-redecompose-child"
                                            >
                                              <div className="aitl-redecompose-child-head">
                                                <span>
                                                  {zh
                                                    ? `子任务 #${idx + 1}`
                                                    : `Subtask #${idx + 1}`}
                                                </span>
                                                {redecomposeChildren.length >
                                                  2 && (
                                                  <button
                                                    type="button"
                                                    className="aitl-link-btn"
                                                    disabled={busy}
                                                    onClick={() =>
                                                      removeRedecomposeChild(
                                                        child.id,
                                                      )
                                                    }
                                                  >
                                                    {zh ? "移除" : "Remove"}
                                                  </button>
                                                )}
                                              </div>
                                              <input
                                                type="text"
                                                className="aitl-steer-input"
                                                placeholder={
                                                  zh
                                                    ? "子任务标题"
                                                    : "Subtask title"
                                                }
                                                value={child.title}
                                                onChange={(e) =>
                                                  updateRedecomposeChild(
                                                    child.id,
                                                    { title: e.target.value },
                                                  )
                                                }
                                              />
                                              <textarea
                                                className="aitl-launcher-textarea"
                                                rows={2}
                                                placeholder={
                                                  zh
                                                    ? "子任务执行指令（明确输入/输出与验证要求）"
                                                    : "Subtask prompt (clear scope & verification)"
                                                }
                                                value={child.prompt}
                                                onChange={(e) =>
                                                  updateRedecomposeChild(
                                                    child.id,
                                                    { prompt: e.target.value },
                                                  )
                                                }
                                              />
                                              <input
                                                type="text"
                                                className="aitl-steer-input"
                                                placeholder={
                                                  zh
                                                    ? "允许写入路径 globs（逗号分隔，如 src/a.ts, src/b.ts）"
                                                    : "allowPaths globs (comma-separated, e.g. src/a.ts, src/b.ts)"
                                                }
                                                value={child.allowPathsText}
                                                onChange={(e) =>
                                                  updateRedecomposeChild(
                                                    child.id,
                                                    {
                                                      allowPathsText:
                                                        e.target.value,
                                                    },
                                                  )
                                                }
                                              />
                                            </div>
                                          ),
                                        )}
                                        {redecomposeError && (
                                          <p
                                            className="aitl-task-error"
                                            role="alert"
                                          >
                                            {redecomposeError}
                                          </p>
                                        )}
                                        <div className="aitl-human-btn-row">
                                          <Button
                                            size="sm"
                                            variant="primary"
                                            type="submit"
                                            disabled={busy || redecomposing}
                                          >
                                            {redecomposing
                                              ? zh
                                                ? "提交中…"
                                                : "Submitting…"
                                              : zh
                                                ? "提交重分解"
                                                : "Submit Redecompose"}
                                          </Button>
                                          <Button
                                            size="sm"
                                            variant="ghost"
                                            type="button"
                                            disabled={busy}
                                            onClick={() =>
                                              toggleRedecomposeForm(task)
                                            }
                                          >
                                            {zh ? "取消" : "Cancel"}
                                          </Button>
                                        </div>
                                      </form>
                                    )}
                                </div>
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {tab === "contracts" && (
            <div className="aitl-tab-content">
              <h4 className="aitl-subhead">
                {zh
                  ? "Layer-1 全局契约与编译孪生 (Mock_c / Audit_c)"
                  : "Layer-1 Global Contracts & Dual Twins (Mock_c / Audit_c)"}
              </h4>
              {contracts.length === 0 ? (
                <p className="aitl-muted-note">
                  {zh
                    ? "尚未发布全局契约。"
                    : "No global contracts published yet."}
                </p>
              ) : (
                contracts.map((c) => {
                  const consumers = Array.isArray(c.consumerTeams)
                    ? c.consumerTeams
                    : [];
                  return (
                    <article className="aitl-contract-card" key={c.contractId}>
                      <header className="aitl-contract-head">
                        <strong>
                          {c.contractId} <small>@v{c.version}</small>
                        </strong>
                        <span className="aitl-badge" data-tone="info">
                          {String(c.domain ?? "code").toUpperCase()}
                        </span>
                      </header>
                      <div className="aitl-contract-meta">
                        <span>
                          {zh ? "生产组:" : "Producer:"} {c.producerTeam}
                        </span>
                        <span>
                          {zh ? "消费组:" : "Consumers:"}{" "}
                          {consumers.join(", ") || "—"}
                        </span>
                      </div>
                      {c.spec?.sciSpec && (
                        <div className="aitl-sci-meta">
                          {c.spec.sciSpec.metricSignature && (
                            <span>
                              Metric:{" "}
                              <code>{c.spec.sciSpec.metricSignature}</code>
                            </span>
                          )}
                          {c.spec.sciSpec.fourierConvention && (
                            <span>
                              Fourier:{" "}
                              <code>{c.spec.sciSpec.fourierConvention}</code>
                            </span>
                          )}
                          <span>
                            {zh ? "神谕校验项:" : "Audit_c checks:"}{" "}
                            {Array.isArray(c.auditSciPayloads)
                              ? c.auditSciPayloads.length
                              : 0}
                          </span>
                        </div>
                      )}
                      <pre className="aitl-schema-preview">
                        {String(c.spec?.schemaText ?? "").slice(0, 480)}
                      </pre>
                    </article>
                  );
                })
              )}

              <h4 className="aitl-subhead">
                {zh ? "CAS-RFC 变更提案队列" : "CAS-RFC Proposal Queue"}
              </h4>
              {rfcs.length === 0 ? (
                <p className="aitl-muted-note">
                  {zh ? "暂无契约 RFC 提案。" : "No contract RFC proposals."}
                </p>
              ) : (
                rfcs.map((rfc) => {
                  const breakingFields = Array.isArray(rfc.breakingFields)
                    ? rfc.breakingFields
                    : [];
                  return (
                    <article className="aitl-rfc-card" key={rfc.rfcId}>
                      <header className="aitl-contract-head">
                        <strong>
                          {rfc.contractId} v{rfc.baseVersion}→v
                          {rfc.targetVersion}
                        </strong>
                        <span
                          className="aitl-badge"
                          title={
                            rfc.isSafeSubtyping
                              ? "SAFE_REFINEMENT"
                              : "BREAKING_CHANGE"
                          }
                          data-tone={
                            rfc.isSafeSubtyping ? "success" : "warning"
                          }
                        >
                          {rfc.isSafeSubtyping
                            ? zh
                              ? "安全兼容扩展"
                              : "Safe Refinement"
                            : zh
                              ? "破坏性变更"
                              : "Breaking Change"}
                        </span>
                        <span
                          className="aitl-badge"
                          data-tone="neutral"
                          title={rfc.state}
                        >
                          {formatRfcState(rfc.state, zh)}
                        </span>
                      </header>
                      <p className="aitl-muted-note">{rfc.reason}</p>
                      {breakingFields.length > 0 && (
                        <div className="aitl-path-row">
                          <span>{zh ? "破坏切片:" : "Breaking slice:"}</span>
                          <code>{breakingFields.join(", ")}</code>
                        </div>
                      )}
                      {rfc.state === "pending" && (
                        <div className="aitl-human-btn-row">
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={busy}
                            onClick={() =>
                              void handleDecideRfc(rfc.rfcId, true)
                            }
                          >
                            {zh ? "CAS 批准" : "Approve CAS"}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            onClick={() =>
                              void handleDecideRfc(rfc.rfcId, false)
                            }
                          >
                            {zh ? "驳回" : "Reject"}
                          </Button>
                        </div>
                      )}
                    </article>
                  );
                })
              )}
            </div>
          )}

          {tab === "audit" && (
            <div className="aitl-tab-content">
              <h4 className="aitl-subhead">
                {zh ? "免疫规则库 (Immunization Rules)" : "Immunization Rules"}
              </h4>
              {immunizationRules.length === 0 ? (
                <p className="aitl-muted-note">
                  {zh
                    ? "暂无跨任务免疫规则。"
                    : "No immunization rules recorded."}
                </p>
              ) : (
                immunizationRules.map((rule) => (
                  <div className="aitl-imm-row" key={rule.ruleId}>
                    <span className="aitl-badge" data-tone="info">
                      {rule.scope}
                    </span>
                    <span>{rule.ruleText}</span>
                  </div>
                ))
              )}

              <h4 className="aitl-subhead">
                {zh
                  ? "L0/L1/L2 干预与见证审计时间线"
                  : "L0/L1/L2 Intervention & Witness Timeline"}
              </h4>
              {interventions.length === 0 ? (
                <p className="aitl-muted-note">
                  {zh ? "暂无干预记录。" : "No interventions recorded yet."}
                </p>
              ) : (
                interventions.map((item) => (
                  <div className="aitl-audit-row" key={item.id}>
                    <div className="aitl-audit-head">
                      <span
                        className="aitl-badge"
                        title={`${item.layer} · ${item.action}`}
                        data-tone={
                          item.action === "L1_REJECTED_FALSE_ALARM" ||
                          item.action === "L0_ESCALATION"
                            ? "warning"
                            : item.action === "L2_PASS" ||
                                item.action === "CAS_RFC_SAFE_UPGRADE"
                              ? "success"
                              : item.layer === "CB"
                                ? "danger"
                                : "info"
                        }
                      >
                        {item.layer} ·{" "}
                        {formatInterventionAction(item.action, zh)}
                      </span>
                      <time>
                        {formatRelativeTime(item.createdAt, language)}
                      </time>
                    </div>
                    <p className="aitl-audit-reason">{item.reason}</p>
                  </div>
                ))
              )}
            </div>
          )}
        </>
      )}
      {confirmDialog}
    </div>
  );
}
