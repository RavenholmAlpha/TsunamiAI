import { useCallback, useEffect, useState } from "react";
import type {
  AitlBlackboardSnapshot,
  AitlDomain,
  AitlIsolationMode,
  AitlRun,
  AitlTask,
} from "../../shared/aitl-contracts.js";
import type { Language, RunEvent } from "../../shared/contracts.js";
import { AppIcon } from "../AppIcons";
import { formatRelativeTime } from "../format";
import type { DockRequest } from "../RightDock";
import { Button } from "../ui/primitives";
import { describeFailure } from "../ui/TechnicalErrorDetails";

type SwarmTab = "teams" | "contracts" | "audit";

export interface AitlSwarmPanelProps {
  projectId?: string;
  sessionId?: string;
  language: Language;
  request: DockRequest;
  subscribe: (listener: (event: RunEvent) => void) => () => void;
  onOpenSession?: (sessionId: string) => void;
  /** Optional prefilled objective coming from `/swarm <objective>`. */
  initialObjective?: string;
  initialDomain?: AitlDomain;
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

export function AitlSwarmPanel({
  projectId,
  sessionId,
  language,
  request,
  subscribe,
  onOpenSession,
  initialObjective,
  initialDomain,
}: AitlSwarmPanelProps) {
  const zh = language === "zh-CN";
  const [runs, setRuns] = useState<AitlRun[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string>();
  const [snapshot, setSnapshot] = useState<AitlBlackboardSnapshot>();
  const [tab, setTab] = useState<SwarmTab>("teams");
  const [showLauncher, setShowLauncher] = useState(false);
  const [objective, setObjective] = useState(initialObjective ?? "");
  const [domain, setDomain] = useState<AitlDomain>(initialDomain ?? "code");
  const [isolation, setIsolation] = useState<AitlIsolationMode>("leased");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [steerDrafts, setSteerDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    if (initialObjective) {
      setObjective(initialObjective);
      setShowLauncher(true);
    }
    if (initialDomain) setDomain(initialDomain);
  }, [initialObjective, initialDomain]);

  const reload = useCallback(async () => {
    if (!projectId) return;
    try {
      const list = (await request("aitlListRuns", { projectId })) as AitlRun[];
      const items = Array.isArray(list) ? list : [];
      setRuns(items);
      const targetId =
        selectedRunId && items.some((r) => r.runId === selectedRunId)
          ? selectedRunId
          : items[0]?.runId;
      if (targetId) {
        setSelectedRunId(targetId);
        const snap = (await request("aitlSnapshot", {
          runId: targetId,
        })) as AitlBlackboardSnapshot;
        setSnapshot(snap);
      } else {
        setSnapshot(undefined);
      }
      setError(undefined);
    } catch (caught) {
      setError(describeFailure(caught, language));
    }
  }, [projectId, selectedRunId, request, language]);

  useEffect(() => {
    void reload();
    const unsub = subscribe((event) => {
      if (event.type.startsWith("aitl.")) void reload();
    });
    return unsub;
  }, [reload, subscribe]);

  const handleLaunch = async (autoExecute: boolean) => {
    if (!projectId || !objective.trim() || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const created = (await request("aitlStartSwarm", {
        projectId,
        rootSessionId: sessionId,
        objective: objective.trim(),
        domain,
        isolation,
        autoExecute,
      })) as AitlBlackboardSnapshot;
      setSelectedRunId(created.run.runId);
      setSnapshot(created);
      setShowLauncher(false);
      setObjective("");
      await reload();
    } catch (caught) {
      setError(describeFailure(caught, language));
    } finally {
      setBusy(false);
    }
  };

  const handleWakeChief = async () => {
    if (!snapshot || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const launched = (await request("aitlLaunchChief", {
        runId: snapshot.run.runId,
      })) as { sessionId?: string };
      await reload();
      if (launched?.sessionId) onOpenSession?.(launched.sessionId);
    } catch (caught) {
      setError(describeFailure(caught, language));
    } finally {
      setBusy(false);
    }
  };

  const handleWakeLead = async (teamId: string) => {
    if (!snapshot || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const launched = (await request("aitlLaunchTeamLead", {
        runId: snapshot.run.runId,
        teamId,
      })) as { sessionId?: string };
      await reload();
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
    if (!snapshot || busy) return;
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
      await reload();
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
    if (!snapshot || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await request("aitlHumanTeamControl", {
        runId: snapshot.run.runId,
        teamId,
        action,
      });
      await reload();
    } catch (caught) {
      setError(describeFailure(caught, language));
    } finally {
      setBusy(false);
    }
  };

  const handleResolveBreaker = async (
    taskId: string,
    action: "reset_retries" | "cancel",
  ) => {
    if (!snapshot || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await request("aitlHumanResolveBreaker", {
        runId: snapshot.run.runId,
        taskId,
        action,
        guidance: steerDrafts[taskId]?.trim() || undefined,
        actor: "desktop-user",
      });
      await reload();
    } catch (caught) {
      setError(describeFailure(caught, language));
    } finally {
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
      await reload();
    } catch (caught) {
      setError(describeFailure(caught, language));
    } finally {
      setBusy(false);
    }
  };

  const handleCancelRun = async () => {
    if (!snapshot || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await request("aitlCancelRun", { runId: snapshot.run.runId });
      await reload();
    } catch (caught) {
      setError(describeFailure(caught, language));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dock-panel-body dock-scroll aitl-swarm-panel">
      <div className="aitl-toolbar">
        <div className="aitl-toolbar-row">
          <select
            className="aitl-run-select"
            aria-label={zh ? "选择 AITL 蜂群运行" : "Select AITL Swarm run"}
            value={selectedRunId ?? ""}
            onChange={(e) => setSelectedRunId(e.target.value || undefined)}
            disabled={runs.length === 0}
          >
            {runs.length === 0 ? (
              <option value="">
                {zh ? "暂无蜂群运行" : "No AITL swarm runs yet"}
              </option>
            ) : (
              runs.map((r) => (
                <option key={r.runId} value={r.runId}>
                  [{r.domain.toUpperCase()} · {r.status}]{" "}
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
                ? "输入跨模块多团队复杂目标（例如：后端契约+前端联调，或物理公式推导+数值验证绘图报告）…"
                : "Describe a multi-team objective (e.g. backend+UI contract build, or symbolic derivation + numerical plots)…"
            }
            value={objective}
            onChange={(e) => setObjective(e.target.value)}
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
          <div className="aitl-launcher-actions">
            <Button
              size="sm"
              variant="primary"
              disabled={!projectId || !objective.trim() || busy}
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

      {snapshot && (
        <>
          <section className="aitl-run-summary">
            <div className="aitl-run-head">
              <span
                className="aitl-badge"
                data-tone={
                  snapshot.run.status === "completed"
                    ? "success"
                    : snapshot.run.status === "blocked_hitl"
                      ? "danger"
                      : "info"
                }
              >
                {snapshot.run.status}
              </span>
              <span className="aitl-badge" data-tone="neutral">
                {snapshot.run.domain === "sci" ? "SCI" : "CODE"}
              </span>
              <span className="aitl-badge" data-tone="neutral">
                {snapshot.run.isolation}
              </span>
              {snapshot.run.status === "active" && (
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
            <p className="aitl-objective-text">{snapshot.run.objective}</p>
            {snapshot.run.hitlReason && (
              <div className="aitl-alert aitl-alert-warning" role="status">
                <strong>HITL:</strong> {snapshot.run.hitlReason}
              </div>
            )}
            <div className="aitl-metrics-strip">
              <div className="aitl-metric-pill">
                <span>{zh ? "任务" : "Tasks"}</span>
                <strong>
                  {snapshot.metrics.completedTasks}/
                  {snapshot.metrics.totalTasks}
                </strong>
              </div>
              <div className="aitl-metric-pill">
                <span>{zh ? "租约" : "Leases"}</span>
                <strong>{snapshot.metrics.activeLeases}</strong>
              </div>
              <div className="aitl-metric-pill">
                <span>Steer / Rewind</span>
                <strong>
                  {snapshot.metrics.tier1Steers} /{" "}
                  {snapshot.metrics.tier2Rewinds}
                </strong>
              </div>
              <div className="aitl-metric-pill">
                <span>{zh ? "拦截误报" : "FPR Guard"}</span>
                <strong>{snapshot.metrics.l1SuppressedFalseAlarms}</strong>
              </div>
              <div className="aitl-metric-pill">
                <span>Chief O(1)</span>
                <strong>~{snapshot.metrics.chiefSummaryTokensEst} tok</strong>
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
                ? `团队与 DAG (${snapshot.teams.length})`
                : `Teams & DAG (${snapshot.teams.length})`}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "contracts"}
              className={`aitl-subtab${tab === "contracts" ? " active" : ""}`}
              onClick={() => setTab("contracts")}
            >
              {zh
                ? `契约与 RFC (${snapshot.contracts.length})`
                : `Contracts & RFC (${snapshot.contracts.length})`}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "audit"}
              className={`aitl-subtab${tab === "audit" ? " active" : ""}`}
              onClick={() => setTab("audit")}
            >
              {zh
                ? `L0/L1/L2 审计 (${snapshot.interventions.length})`
                : `L0/L1/L2 Audit (${snapshot.interventions.length})`}
            </button>
          </nav>

          {tab === "teams" && (
            <div className="aitl-tab-content">
              {snapshot.teams.map((team) => {
                const teamTasks = snapshot.tasks.filter(
                  (t) => t.teamId === team.teamId && t.state !== "SUPERSEDED",
                );
                const teamLeases = snapshot.leases.filter(
                  (l) => l.teamId === team.teamId,
                );
                return (
                  <article className="aitl-team-card" key={team.teamId}>
                    <header className="aitl-team-head">
                      <div>
                        <strong>{team.name}</strong>
                        <span className="aitl-team-meta">
                          {team.teamId} · {team.isolation} ·{" "}
                          {team.summary.completed}/{team.summary.total}{" "}
                          {zh ? "完成" : "done"}
                        </span>
                      </div>
                      <div className="aitl-team-actions">
                        <span
                          className="aitl-badge"
                          data-tone={
                            team.status === "paused" ? "warning" : "success"
                          }
                        >
                          {team.status}
                        </span>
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
                      <code>{team.territoryGlobs.join(", ")}</code>
                    </div>
                    {team.sharedManifests.length > 0 && (
                      <div className="aitl-path-row">
                        <span>{zh ? "CRDT 清单:" : "CRDT Manifests:"}</span>
                        <code>{team.sharedManifests.join(", ")}</code>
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
                          const dPct = Math.round(
                            Math.min(1, Math.max(0, task.poisoningScore)) * 100,
                          );
                          const dStarPct = Math.round(
                            snapshot.run.poisoningThresholdDStar * 100,
                          );
                          const highPoison =
                            task.poisoningScore >=
                            snapshot.run.poisoningThresholdDStar;
                          return (
                            <div className="aitl-task-card" key={task.taskId}>
                              <div className="aitl-task-head">
                                <span
                                  className="aitl-badge"
                                  data-tone={
                                    TASK_STATE_TONE[task.state] ?? "neutral"
                                  }
                                >
                                  {task.state}
                                </span>
                                <strong className="aitl-task-title">
                                  {task.title}
                                </strong>
                                <span className="aitl-task-k">
                                  k={task.retryCount}/{task.maxRetries} · d=
                                  {task.redecomposeGen}/
                                  {snapshot.run.maxRedecomposeDepthD}
                                </span>
                              </div>
                              <div className="aitl-task-paths">
                                <code>{task.allowPaths.join(", ")}</code>
                                {task.workerSessionId && onOpenSession && (
                                  <button
                                    type="button"
                                    className="aitl-link-btn"
                                    onClick={() =>
                                      onOpenSession(task.workerSessionId!)
                                    }
                                  >
                                    {zh ? "查看会话" : "Session"}
                                  </button>
                                )}
                              </div>
                              <div className="aitl-poison-row">
                                <span>
                                  D = {task.poisoningScore.toFixed(2)} (D* ={" "}
                                  {snapshot.run.poisoningThresholdDStar})
                                </span>
                                <div className="aitl-poison-track">
                                  <div
                                    className={`aitl-poison-fill${highPoison ? " danger" : ""}`}
                                    style={{ width: `${dPct}%` }}
                                  />
                                  <div
                                    className="aitl-poison-threshold"
                                    style={{ left: `${dStarPct}%` }}
                                    title={`D* = ${snapshot.run.poisoningThresholdDStar}`}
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
                                        ? "输入人工纠偏指令或熔断恢复说明…"
                                        : "Manual steer guidance or breaker note…"
                                    }
                                    value={steerDrafts[task.taskId] ?? ""}
                                    onChange={(e) =>
                                      setSteerDrafts((cur) => ({
                                        ...cur,
                                        [task.taskId]: e.target.value,
                                      }))
                                    }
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
                                              task.taskId,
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
                                          variant="ghost"
                                          disabled={busy}
                                          onClick={() =>
                                            void handleResolveBreaker(
                                              task.taskId,
                                              "cancel",
                                            )
                                          }
                                        >
                                          {zh ? "取消任务" : "Cancel Task"}
                                        </Button>
                                      </>
                                    )}
                                  </div>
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
              {snapshot.contracts.length === 0 ? (
                <p className="aitl-muted-note">
                  {zh
                    ? "尚未发布全局契约。"
                    : "No global contracts published yet."}
                </p>
              ) : (
                snapshot.contracts.map((c) => (
                  <article className="aitl-contract-card" key={c.contractId}>
                    <header className="aitl-contract-head">
                      <strong>
                        {c.contractId} <small>@v{c.version}</small>
                      </strong>
                      <span className="aitl-badge" data-tone="info">
                        {c.domain.toUpperCase()}
                      </span>
                    </header>
                    <div className="aitl-contract-meta">
                      <span>
                        {zh ? "生产组:" : "Producer:"} {c.producerTeam}
                      </span>
                      <span>
                        {zh ? "消费组:" : "Consumers:"}{" "}
                        {c.consumerTeams.join(", ") || "—"}
                      </span>
                    </div>
                    {c.spec.sciSpec && (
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
                          {c.auditSciPayloads?.length ?? 0}
                        </span>
                      </div>
                    )}
                    <pre className="aitl-schema-preview">
                      {String(c.spec?.schemaText ?? "").slice(0, 480)}
                    </pre>
                  </article>
                ))
              )}

              <h4 className="aitl-subhead">
                {zh ? "CAS-RFC 变更提案队列" : "CAS-RFC Proposal Queue"}
              </h4>
              {snapshot.rfcs.length === 0 ? (
                <p className="aitl-muted-note">
                  {zh ? "暂无契约 RFC 提案。" : "No contract RFC proposals."}
                </p>
              ) : (
                snapshot.rfcs.map((rfc) => (
                  <article className="aitl-rfc-card" key={rfc.rfcId}>
                    <header className="aitl-contract-head">
                      <strong>
                        {rfc.contractId} v{rfc.baseVersion}→v{rfc.targetVersion}
                      </strong>
                      <span
                        className="aitl-badge"
                        data-tone={rfc.isSafeSubtyping ? "success" : "warning"}
                      >
                        {rfc.isSafeSubtyping
                          ? "SAFE_REFINEMENT"
                          : "BREAKING_CHANGE"}
                      </span>
                      <span className="aitl-badge" data-tone="neutral">
                        {rfc.state}
                      </span>
                    </header>
                    <p className="aitl-muted-note">{rfc.reason}</p>
                    {rfc.breakingFields.length > 0 && (
                      <div className="aitl-path-row">
                        <span>{zh ? "破坏切片:" : "Breaking slice:"}</span>
                        <code>{rfc.breakingFields.join(", ")}</code>
                      </div>
                    )}
                    {rfc.state === "pending" && (
                      <div className="aitl-human-btn-row">
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={busy}
                          onClick={() => void handleDecideRfc(rfc.rfcId, true)}
                        >
                          {zh ? "CAS 批准" : "Approve CAS"}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => void handleDecideRfc(rfc.rfcId, false)}
                        >
                          {zh ? "驳回" : "Reject"}
                        </Button>
                      </div>
                    )}
                  </article>
                ))
              )}
            </div>
          )}

          {tab === "audit" && (
            <div className="aitl-tab-content">
              <h4 className="aitl-subhead">
                {zh ? "免疫规则库 (Immunization Rules)" : "Immunization Rules"}
              </h4>
              {snapshot.immunizationRules.length === 0 ? (
                <p className="aitl-muted-note">
                  {zh
                    ? "暂无跨任务免疫规则。"
                    : "No immunization rules recorded."}
                </p>
              ) : (
                snapshot.immunizationRules.map((rule) => (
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
              {snapshot.interventions.length === 0 ? (
                <p className="aitl-muted-note">
                  {zh ? "暂无干预记录。" : "No interventions recorded yet."}
                </p>
              ) : (
                snapshot.interventions.map((item) => (
                  <div className="aitl-audit-row" key={item.id}>
                    <div className="aitl-audit-head">
                      <span
                        className="aitl-badge"
                        data-tone={
                          item.action === "L1_REJECTED_FALSE_ALARM"
                            ? "warning"
                            : item.action === "L2_PASS" ||
                                item.action === "CAS_RFC_SAFE_UPGRADE"
                              ? "success"
                              : item.layer === "CB"
                                ? "danger"
                                : "info"
                        }
                      >
                        {item.layer} · {item.action}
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
    </div>
  );
}
