import { useCallback, useEffect, useState } from "react";
import type { Language, RunEvent } from "../../shared/contracts.js";
import type {
  SciJobRecord,
  SciPlotSpec,
  SciRunDetail,
  SciRunSummary,
} from "../../shared/sci-contracts.js";
import { renderLatexHtml } from "../../shared/sci-inline-math.js";
import { normalizeSciPlotSpec } from "../../shared/sci-plot-normalize.js";
import type { DockRequest } from "../RightDock";
import { describeFailure } from "../ui/TechnicalErrorDetails";
import { LoadFailure } from "./LoadFailure";
import { useLoaded } from "./libraryData";
import { SciChart } from "./SciChart";

/** How many of the latest runs are listed; the archive may hold more. */
const LISTED_RUNS = 50;
const JOB_POLL_MS = 2000;

const JOB_STATUS: Record<SciJobRecord["status"], [string, string]> = {
  queued: ["等待中", "Waiting"],
  running: ["运行中", "Running"],
  succeeded: ["已完成", "Done"],
  failed: ["失败", "Failed"],
  cancelled: ["已取消", "Cancelled"],
};

export interface ComputeAuditPanelProps {
  projectId?: string;
  language: Language;
  request: DockRequest;
  subscribe?: (listener: (event: RunEvent) => void) => () => void;
  focusRunId?: string;
  focusSeq?: number;
  onChatSend?: (prompt: string) => Promise<boolean>;
  onInsertPrompt?: (text: string) => void;
}

function formatSciStatus(status: string | undefined, zh: boolean): string {
  if (!status) return zh ? "已完成" : "Done";
  const map: Record<string, [string, string]> = {
    computed_not_independently_validated: ["待独立核查", "Unverified"],
    symbolically_verified: ["符号已验证", "Verified"],
    supported_under_assumptions: ["假设下成立", "Supported"],
    partially_checked: ["部分核验", "Partial"],
    disputed: ["存在争议", "Disputed"],
    cancelled: ["已取消", "Cancelled"],
    failed: ["失败", "Failed"],
  };
  return map[status]?.[zh ? 0 : 1] ?? status;
}

function formatOperationLabel(op: string | undefined, zh: boolean): string {
  if (!op) return "compute";
  const map: Record<string, [string, string]> = {
    run_scientific_script: ["Python 科学脚本", "Sci Script"],
    param_sweep: ["参数扫描绘图", "Param Sweep"],
    simplify: ["符号化简", "Simplify"],
    integrate: ["符号积分", "Integrate"],
    solve: ["方程求解", "Solve"],
  };
  return map[op]?.[zh ? 0 : 1] ?? op;
}

export function ComputeAuditPanel({
  projectId,
  language,
  request,
  subscribe,
  focusRunId,
  focusSeq,
  onChatSend,
  onInsertPrompt,
}: ComputeAuditPanelProps) {
  const zh = language === "zh-CN";
  const [tab, setTab] = useState<"runs" | "plot">("runs");
  const [detailTab, setDetailTab] = useState<"output" | "code" | "env">(
    "output",
  );
  const [copiedCode, setCopiedCode] = useState(false);
  const [selected, setSelected] = useState<SciRunDetail>();
  const [busy, setBusy] = useState(false);
  const [liveActivity, setLiveActivity] = useState<string>();
  const [error, setError] = useState<string>();

  // Quick interactive plot workbench
  const [plotExpr, setPlotExpr] = useState("besselj(0, x)");
  const [plotExpr2, setPlotExpr2] = useState("besselj(1, x)");
  const [plotVar, setPlotVar] = useState("x");
  const [plotMin, setPlotMin] = useState("0");
  const [plotMax, setPlotMax] = useState("15");
  const [plotScale, setPlotScale] = useState<"linear" | "log">("linear");
  const [plotTitle, setPlotTitle] = useState("Bessel Functions J0 & J1");
  const [livePlot, setLivePlot] = useState<SciPlotSpec>();

  const runs = useLoaded(
    useCallback(async () => {
      const res = (await request("sciRuns", {
        projectId,
        limit: LISTED_RUNS,
      })) as { runs?: SciRunSummary[] } | undefined;
      return Array.isArray(res?.runs) ? res.runs : [];
    }, [projectId, request]),
    Boolean(projectId),
  );
  const jobs = useLoaded(
    useCallback(async () => {
      const res = (await request("sciJobStatus", { projectId })) as
        | { jobs?: SciJobRecord[] }
        | undefined;
      return Array.isArray(res?.jobs) ? res.jobs : [];
    }, [projectId, request]),
    Boolean(projectId),
  );
  const { reload: reloadRuns } = runs;
  const { reload: reloadJobs } = jobs;
  const refresh = useCallback(
    () => Promise.all([reloadRuns(), reloadJobs()]),
    [reloadRuns, reloadJobs],
  );
  const activeJobs = jobs.data
    ?.filter((job) => job.status === "queued" || job.status === "running")
    .map((job) => job.job_id)
    .join(" ");
  useEffect(() => {
    if (activeJobs === undefined) return;
    // A job that is not active any more has left a run.
    void reloadRuns();
    if (!activeJobs) return;
    const timer = window.setInterval(() => void reloadJobs(), JOB_POLL_MS);
    return () => window.clearInterval(timer);
  }, [activeJobs, reloadJobs, reloadRuns]);
  const showFailure = useCallback(
    (reason: unknown) => setError(describeFailure(reason, language)),
    [language],
  );

  const rerunSelected = async (detail: SciRunDetail) => {
    if (!projectId) return;
    setBusy(true);
    setError(undefined);
    try {
      const op = detail.operation;
      if (
        op === "run_scientific_script" &&
        typeof detail.task?.code === "string"
      ) {
        await request("sciRunScript", {
          projectId,
          title: String(detail.task.title ?? "Re-run Script"),
          code: detail.task.code,
          sourceBlocks: Array.isArray(detail.task.source_blocks)
            ? detail.task.source_blocks
            : [],
        });
      } else if (detail.task) {
        await request("sciCompute", {
          projectId,
          task: detail.task,
        });
      }
      await refresh();
    } catch (err) {
      showFailure(err);
    } finally {
      setBusy(false);
    }
  };

  const cancelJob = async (jobId: string) => {
    if (!projectId) return;
    try {
      await request("sciJobCancel", { projectId, jobId });
      await refresh();
    } catch (err) {
      showFailure(err);
    }
  };

  const openRun = useCallback(
    async (runId: string) => {
      if (!projectId) return;
      setBusy(true);
      setError(undefined);
      try {
        const detail = (await request("sciReadRun", {
          projectId,
          runId,
        })) as SciRunDetail | undefined;
        if (detail && typeof detail === "object") {
          setSelected(detail);
          setCopiedCode(false);
          if (typeof detail.task?.code !== "string") {
            setDetailTab((prev) => (prev === "code" ? "output" : prev));
          }
        }
        setTab("runs");
      } catch (err) {
        showFailure(err);
      } finally {
        setBusy(false);
      }
    },
    [projectId, request, showFailure],
  );

  useEffect(() => {
    if (!focusRunId || !projectId) return;
    setTab("runs");
    void refresh();
    void openRun(focusRunId);
  }, [focusRunId, focusSeq, projectId, refresh, openRun]);

  useEffect(() => {
    if (!subscribe || !projectId) return;
    return subscribe((event) => {
      if (event.projectId && event.projectId !== projectId) return;
      if (event.type === "tool.running" || event.type === "tool.prepared") {
        const tool = String(event.payload.tool ?? "");
        if (
          tool === "sci_plot" ||
          tool === "sci_compute" ||
          tool === "sci_run_script"
        ) {
          setLiveActivity(
            tool === "sci_plot"
              ? zh
                ? "代理正在生成交互式科学图表…"
                : "Agent is generating a scientific plot…"
              : tool === "sci_run_script"
                ? zh
                  ? "代理正在运行 Python 科学脚本…"
                  : "Agent is running a scientific Python script…"
                : zh
                  ? "代理正在执行符号/数值计算…"
                  : "Agent is running symbolic/numeric computation…",
          );
        }
      }
      if (
        event.type === "sci.plot.completed" ||
        event.type === "sci.compute.completed" ||
        event.type === "sci.script.completed"
      ) {
        setLiveActivity(undefined);
        void refresh();
        const runId =
          typeof event.payload.runId === "string"
            ? event.payload.runId
            : typeof event.payload.run_id === "string"
              ? event.payload.run_id
              : undefined;
        if (runId) void openRun(runId);
      }
      if (
        event.type === "tool.failed" ||
        event.type === "run.finished" ||
        event.type === "run.failed" ||
        event.type === "run.cancelled"
      ) {
        setLiveActivity(undefined);
      }
    });
  }, [subscribe, projectId, zh, refresh, openRun]);

  const runQuickPlot = async () => {
    if (!projectId || !plotExpr.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      const expressions = [
        { name: plotExpr.trim(), expression: plotExpr.trim() },
      ];
      if (plotExpr2.trim()) {
        expressions.push({
          name: plotExpr2.trim(),
          expression: plotExpr2.trim(),
        });
      }
      const res = (await request("sciPlot", {
        projectId,
        task: {
          title: plotTitle.trim() || plotExpr.trim(),
          symbols: { [plotVar.trim() || "x"]: { real: true } },
          variable: plotVar.trim() || "x",
          range: [Number(plotMin), Number(plotMax)],
          n_points: 250,
          x_scale: plotScale,
          expressions,
          render_image: true,
        },
      })) as { result?: { plot_spec?: SciPlotSpec } };
      if (res.result?.plot_spec) {
        const normalized = normalizeSciPlotSpec(res.result.plot_spec);
        if (normalized) setLivePlot(normalized);
      }
      await refresh();
    } catch (err) {
      showFailure(err);
    } finally {
      setBusy(false);
    }
  };

  if (!projectId) {
    return (
      <div className="sci-panel">
        <p className="dock-artifact-hint">
          {zh
            ? "请先选择项目以查看计算留档或执行交互式科学绘图。"
            : "Select a project to inspect calculation runs or run scientific plots."}
        </p>
      </div>
    );
  }

  const selectedInner =
    selected?.result &&
    typeof (selected.result as Record<string, unknown>).result === "object"
      ? ((selected.result as Record<string, unknown>).result as Record<
          string,
          unknown
        >)
      : (selected?.result as Record<string, unknown> | undefined);
  const selectedPlotSpec =
    normalizeSciPlotSpec(selectedInner?.plot_spec) ??
    (Array.isArray(selectedInner?.plot_specs)
      ? normalizeSciPlotSpec(selectedInner.plot_specs[0])
      : undefined);

  return (
    <div className="sci-panel">
      <div className="sci-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "runs"}
          className={`sci-tab${tab === "runs" ? " active" : ""}`}
          onClick={() => setTab("runs")}
        >
          {zh ? "计算留档" : "Runs Archive"}
          {runs.data &&
            ` (${runs.data.length}${runs.data.length === LISTED_RUNS ? "+" : ""})`}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "plot"}
          className={`sci-tab${tab === "plot" ? " active" : ""}`}
          onClick={() => setTab("plot")}
        >
          {zh ? "快速科学绘图" : "Quick Sci Plot"}
        </button>
      </div>

      {liveActivity && (
        <div className="sci-live-banner" role="status">
          <span className="spinner" aria-hidden="true" />
          <span>{liveActivity}</span>
        </div>
      )}

      {error && (
        <div className="sci-card" role="alert">
          <span className="sci-pill err">{error}</span>
        </div>
      )}

      {tab === "plot" && (
        <form
          className="sci-form-stack"
          onSubmit={(e) => {
            e.preventDefault();
            void runQuickPlot();
          }}
        >
          <input
            className="sci-input"
            value={plotTitle}
            onChange={(e) => setPlotTitle(e.target.value)}
            placeholder={zh ? "图标题" : "Figure title"}
          />
          <input
            className="sci-input"
            value={plotExpr}
            onChange={(e) => setPlotExpr(e.target.value)}
            placeholder={
              zh ? "曲线 1 表达式（AST 安全数学语法）" : "Curve 1 expression"
            }
          />
          <input
            className="sci-input"
            value={plotExpr2}
            onChange={(e) => setPlotExpr2(e.target.value)}
            placeholder={
              zh
                ? "曲线 2 表达式（可选对比曲线）"
                : "Curve 2 expression (optional)"
            }
          />
          <div className="sci-row">
            <input
              className="sci-input"
              style={{ width: 52 }}
              value={plotVar}
              onChange={(e) => setPlotVar(e.target.value)}
              title="variable"
            />
            <input
              className="sci-input"
              style={{ width: 72 }}
              value={plotMin}
              onChange={(e) => setPlotMin(e.target.value)}
              placeholder="min"
            />
            <input
              className="sci-input"
              style={{ width: 72 }}
              value={plotMax}
              onChange={(e) => setPlotMax(e.target.value)}
              placeholder="max"
            />
            <select
              className="sci-select"
              style={{ width: 78 }}
              value={plotScale}
              onChange={(e) => setPlotScale(e.target.value as "linear" | "log")}
            >
              <option value="linear">linear</option>
              <option value="log">log</option>
            </select>
            <button
              type="submit"
              className="sci-mini-btn primary"
              disabled={busy}
            >
              {busy
                ? zh
                  ? "绘图中…"
                  : "Plotting…"
                : zh
                  ? "生成交互图 + PNG/SVG"
                  : "Plot & Save"}
            </button>
          </div>
          {livePlot && (
            <SciChart
              spec={livePlot}
              language={language}
              height={300}
              publicationFrame
            />
          )}
        </form>
      )}

      {tab === "runs" && (
        <>
          <div className="sci-row">
            <button
              type="button"
              className="sci-mini-btn"
              onClick={() => {
                setError(undefined);
                void refresh();
              }}
            >
              {zh ? "刷新留档与作业" : "Refresh runs & jobs"}
            </button>
          </div>

          <LoadFailure
            loaded={jobs}
            what={zh ? "后台作业" : "The background jobs"}
            language={language}
          />
          {jobs.data && jobs.data.length > 0 && (
            <div className="sci-card">
              <div className="sci-card-head">
                <strong>
                  {zh
                    ? `后台异步计算作业 (${jobs.data.length})`
                    : `Async Compute Jobs (${jobs.data.length})`}
                </strong>
              </div>
              {jobs.data.slice(0, 6).map((job) => {
                const statusLabel =
                  JOB_STATUS[job.status]?.[zh ? 0 : 1] ??
                  String(job.status ?? "unknown");
                const elapsedSec =
                  typeof job.elapsed_ms === "number" &&
                  Number.isFinite(job.elapsed_ms)
                    ? Math.round(job.elapsed_ms / 100) / 10
                    : 0;
                return (
                  <div key={job.job_id} className="sci-row">
                    <code className="sci-badge-mono">{job.job_id}</code>
                    <span style={{ flex: 1, fontSize: 11.5 }}>
                      {job.title ?? job.kind} ({elapsedSec}s)
                      {job.error && (
                        <span className="sci-card-meta">{job.error}</span>
                      )}
                    </span>
                    <span
                      className={`sci-pill ${job.status === "succeeded" ? "ok" : job.status === "failed" ? "err" : "warn"}`}
                    >
                      {statusLabel}
                    </span>
                    {(job.status === "queued" || job.status === "running") && (
                      <button
                        type="button"
                        className="sci-mini-btn"
                        onClick={() => void cancelJob(job.job_id)}
                      >
                        {zh ? "取消" : "Cancel"}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {selected && (
            <div className="sci-verbatim-box">
              <div className="sci-card-head">
                <strong>
                  <code className="sci-badge-mono">{selected.run_id}</code>
                </strong>
                <div className="sci-row">
                  <button
                    type="button"
                    className="sci-mini-btn"
                    disabled={busy}
                    onClick={() => void rerunSelected(selected)}
                  >
                    {zh ? "复跑" : "Re-run"}
                  </button>
                  {(onInsertPrompt || onChatSend) && (
                    <button
                      type="button"
                      className="sci-mini-btn primary"
                      onClick={() => {
                        const prompt = zh
                          ? `请派发独立科学核查员 (sci-verifier) 复核计算留档 run_id="${selected.run_id}"，检查量纲一致性、极限情形、误差边界及引用来源约定。`
                          : `Please dispatch an independent scientific verifier (sci-verifier) to audit calculation run_id="${selected.run_id}", checking dimensional consistency, asymptotic limits, error bounds, and source conventions.`;
                        if (onInsertPrompt) onInsertPrompt(prompt);
                        else void onChatSend?.(prompt);
                      }}
                    >
                      {zh ? "派发独立核查" : "Verify with sci-verifier"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="sci-mini-btn"
                    onClick={() => setSelected(undefined)}
                  >
                    ×
                  </button>
                </div>
              </div>
              {typeof selectedInner?.result_latex === "string" && (
                <div
                  className="sci-math-block"
                  dangerouslySetInnerHTML={{
                    __html: renderLatexHtml(selectedInner.result_latex, true),
                  }}
                />
              )}
              {selectedPlotSpec && (
                <SciChart
                  spec={selectedPlotSpec}
                  language={language}
                  height={250}
                  compact
                  publicationFrame
                />
              )}
              {(() => {
                const scriptCode =
                  typeof selected.task?.code === "string"
                    ? selected.task.code
                    : undefined;
                const stdoutText =
                  typeof selectedInner?.stdout === "string"
                    ? selectedInner.stdout.trim()
                    : undefined;
                const stderrText =
                  typeof selectedInner?.stderr === "string"
                    ? selectedInner.stderr.trim()
                    : undefined;
                const envEntries =
                  selected.environment &&
                  typeof selected.environment === "object"
                    ? Object.entries(
                        selected.environment as Record<string, unknown>,
                      ).filter(
                        ([, v]) =>
                          typeof v === "string" || typeof v === "number",
                      )
                    : [];

                return (
                  <div className="sci-provenance-box">
                    <div className="sci-provenance-tabs" role="tablist">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={detailTab === "output"}
                        className={`sci-prov-tab${detailTab === "output" ? " active" : ""}`}
                        onClick={() => setDetailTab("output")}
                      >
                        {zh ? "输出与摘要" : "Output"}
                      </button>
                      {scriptCode && (
                        <button
                          type="button"
                          role="tab"
                          aria-selected={detailTab === "code"}
                          className={`sci-prov-tab${detailTab === "code" ? " active" : ""}`}
                          onClick={() => setDetailTab("code")}
                        >
                          {zh ? "Python 脚本" : "Script"}
                        </button>
                      )}
                      <button
                        type="button"
                        role="tab"
                        aria-selected={detailTab === "env"}
                        className={`sci-prov-tab${detailTab === "env" ? " active" : ""}`}
                        onClick={() => setDetailTab("env")}
                      >
                        {zh ? "环境与溯源" : "Env & JSON"}
                      </button>
                      {detailTab === "code" && scriptCode && (
                        <button
                          type="button"
                          className="sci-mini-btn"
                          style={{ marginLeft: "auto" }}
                          onClick={() => {
                            void navigator.clipboard?.writeText(scriptCode);
                            setCopiedCode(true);
                            setTimeout(() => setCopiedCode(false), 1400);
                          }}
                        >
                          {copiedCode
                            ? zh
                              ? "已复制"
                              : "Copied"
                            : zh
                              ? "复制代码"
                              : "Copy"}
                        </button>
                      )}
                    </div>

                    {detailTab === "output" && (
                      <div className="sci-prov-body">
                        {stdoutText || stderrText ? (
                          <>
                            {stdoutText && (
                              <pre className="sci-verbatim-pre">
                                {stdoutText}
                              </pre>
                            )}
                            {stderrText && (
                              <div className="sci-stderr-block">
                                {stdoutText && (
                                  <div className="sci-stderr-label">stderr</div>
                                )}
                                <pre className="sci-verbatim-pre sci-stderr-pre">
                                  {stderrText}
                                </pre>
                              </div>
                            )}
                          </>
                        ) : (
                          <div className="sci-prov-empty">
                            {zh
                              ? `操作：${formatOperationLabel(selected.operation, zh)} · 状态：${formatSciStatus(selected.scientific_status, zh)}`
                              : `Operation: ${selected.operation} · Status: ${formatSciStatus(selected.scientific_status, zh)}`}
                          </div>
                        )}
                      </div>
                    )}

                    {detailTab === "code" && scriptCode && (
                      <div className="sci-prov-body">
                        <pre className="sci-verbatim-pre">{scriptCode}</pre>
                      </div>
                    )}

                    {detailTab === "env" && (
                      <div className="sci-prov-body">
                        {envEntries.length > 0 && (
                          <div className="sci-env-chips">
                            {envEntries.map(([k, v]) => (
                              <span key={k} className="sci-pill">
                                {k}: {String(v)}
                              </span>
                            ))}
                          </div>
                        )}
                        <details className="sci-raw-json-details">
                          <summary>
                            {zh
                              ? "查看原始留档 JSON"
                              : "View raw JSON provenance"}
                          </summary>
                          <pre className="sci-verbatim-pre">
                            {(
                              JSON.stringify(
                                {
                                  task: selected.task,
                                  result: selected.result,
                                  environment: selected.environment,
                                },
                                null,
                                2,
                              ) ?? "{}"
                            ).slice(0, 12_000)}
                          </pre>
                        </details>
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          )}

          <LoadFailure
            loaded={runs}
            what={zh ? "计算留档" : "The archived runs"}
            language={language}
          />
          {!runs.data ? (
            runs.loading && (
              <p className="dock-artifact-hint">
                {zh ? "正在加载…" : "Loading…"}
              </p>
            )
          ) : runs.data.length === 0 ? (
            <p className="dock-artifact-hint">
              {zh
                ? "暂无计算留档。所有 sci_compute / sci_plot / sci_run_script 执行都会自动保存在 runs/。"
                : "No archived runs yet. Every sci_compute / sci_plot / sci_run_script execution is archived in runs/."}
            </p>
          ) : (
            runs.data.map((run) => (
              <div key={run.run_id} className="sci-card">
                <div className="sci-card-head">
                  <strong className="sci-card-title" title={run.operation}>
                    {formatOperationLabel(run.operation, zh)}
                  </strong>
                  <span
                    className={`sci-pill ${run.status === "success" ? "ok" : "err"}`}
                    title={run.scientific_status}
                  >
                    {formatSciStatus(run.scientific_status, zh)}
                  </span>
                </div>
                <div className="sci-card-meta">
                  <code className="sci-badge-mono">{run.run_id}</code>
                  {run.domain && <span>{run.domain}</span>}
                  {run.has_plot && <span className="sci-pill ok">plot</span>}
                  {Array.isArray(run.source_blocks) &&
                    run.source_blocks.length > 0 && (
                      <span>
                        {run.source_blocks.length} {zh ? "来源锚点" : "sources"}
                      </span>
                    )}
                </div>
                {run.result_latex && (
                  <div
                    style={{ overflowX: "auto", padding: "2px 0" }}
                    dangerouslySetInnerHTML={{
                      __html: renderLatexHtml(run.result_latex, false),
                    }}
                  />
                )}
                <div className="sci-row">
                  <button
                    type="button"
                    className="sci-mini-btn"
                    onClick={() => void openRun(run.run_id)}
                  >
                    {zh ? "查看完整留档与图表" : "Inspect provenance & chart"}
                  </button>
                </div>
              </div>
            ))
          )}
        </>
      )}
    </div>
  );
}
