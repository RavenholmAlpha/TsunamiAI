import { useRef, useState } from "react";
import { approvalRisk } from "../shared/approval-risk";
import type {
  ApprovalSummary,
  Language,
  Project,
  RunEvent,
} from "../shared/contracts";
import { parseHostRequestFailure } from "../shared/request-policy";
import { AppIcon } from "./AppIcons";
import { ApprovalArguments } from "./ApprovalArguments";
import {
  describeFailure,
  TechnicalErrorDetails,
  unknownOutcome,
} from "./ui/TechnicalErrorDetails";

type Request = (
  method: string,
  params?: Record<string, unknown>,
) => Promise<unknown>;

function riskTone(risk: unknown): "high" | "medium" | "low" {
  const value = String(risk ?? "").toLowerCase();
  if (
    value.includes("high") ||
    value.includes("critical") ||
    value.includes("danger")
  )
    return "high";
  if (
    value.includes("low") ||
    value.includes("safe") ||
    value.includes("read-only")
  )
    return "low";
  return "medium";
}

export function ApprovalCenter({
  items,
  projects,
  activeSessionId,
  language,
  request,
  onResolved,
  onSource,
}: {
  items: readonly RunEvent[];
  projects: Project[];
  activeSessionId?: string;
  language: Language;
  request: Request;
  onResolved: (id: string) => void;
  onSource: (projectId: string, sessionId: string) => void;
}) {
  const zh = language === "zh-CN";
  const [states, setStates] = useState<
    Record<
      string,
      {
        phase: string;
        message?: string;
        operationId?: string;
        stopError?: string;
      }
    >
  >(() => {
    const result: Record<string, { phase: string; operationId?: string }> = {};
    try {
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index);
        if (!key?.startsWith("tsunami.approvalOperation:")) continue;
        const operationId = localStorage.getItem(key);
        if (operationId)
          result[key.slice("tsunami.approvalOperation:".length)] = {
            phase: "unknown",
            operationId,
          };
      }
    } catch {
      /* Existing runtime approvals remain queryable. */
    }
    return result;
  });
  const busy = useRef(new Set<string>());

  async function resolve(item: RunEvent, allowed: boolean, remember = false) {
    const id = String(item.payload.approvalId ?? "");
    if (!id || busy.current.has(id) || states[id]?.phase === "unknown") return;
    busy.current.add(id);
    const operationId = crypto.randomUUID();
    setStates((s) => ({ ...s, [id]: { phase: "submitting", operationId } }));
    let sent = false;
    try {
      localStorage.setItem("tsunami.approvalOperation:" + id, operationId);
      sent = true;
      const result = (await request("resolveApproval", {
        approvalId: id,
        expectedRevision: item.payload.revision,
        decision: allowed ? "approved" : "denied",
        operationId,
        remember,
      })) as { outcome: string; approval: ApprovalSummary | null };
      if (result.approval && result.approval.status !== "pending") {
        localStorage.removeItem("tsunami.approvalOperation:" + id);
        onResolved(id);
      } else
        setStates((s) => ({
          ...s,
          [id]: {
            phase: "error",
            message: zh
              ? "审批已变化，请查询最新状态。"
              : "Approval changed. Query current status.",
            operationId,
          },
        }));
    } catch (error) {
      const failure = parseHostRequestFailure(error);
      setStates((s) => ({
        ...s,
        [id]: {
          phase:
            !sent || ["not_started", "failed"].includes(failure?.outcome ?? "")
              ? "error"
              : "unknown",
          message: error instanceof Error ? error.message : String(error),
          operationId: failure?.operationId ?? operationId,
        },
      }));
    } finally {
      busy.current.delete(id);
    }
  }

  async function query(item: RunEvent) {
    const id = String(item.payload.approvalId);
    if (busy.current.has(id)) return;
    busy.current.add(id);
    setStates((s) => ({ ...s, [id]: { ...s[id], phase: "checking" } }));
    try {
      const operationId = states[id]?.operationId;
      const operation = operationId
        ? ((await request("getOperation", { operationId })) as {
            outcome: string;
          })
        : undefined;
      const value = (await request("getApproval", {
        approvalId: id,
      })) as ApprovalSummary | null;
      if (value && value.status !== "pending") {
        localStorage.removeItem("tsunami.approvalOperation:" + id);
        onResolved(id);
      } else
        setStates((s) => ({
          ...s,
          [id]: {
            operationId,
            phase:
              value &&
              (!operation ||
                ["not_started", "failed"].includes(operation.outcome))
                ? "pending"
                : "unknown",
            message: value
              ? undefined
              : zh
                ? "未找到权威记录，不能重放此操作。"
                : "No authoritative record. Do not replay this operation.",
          },
        }));
    } catch (error) {
      setStates((s) => ({
        ...s,
        [id]: { ...s[id], phase: "unknown", message: String(error) },
      }));
    } finally {
      busy.current.delete(id);
    }
  }

  if (!items.length) return null;

  return (
    <section
      className="approval-center"
      aria-label={zh ? "待我处理" : "Pending approvals"}
    >
      {items.length > 1 && (
        <div className="approval-tray-bar">
          <span className="approval-tray-title">
            <AppIcon name="shieldCheck" size={13} />
            {zh
              ? `当前有 ${items.length} 项待审批操作`
              : `${items.length} actions awaiting your approval`}
          </span>
        </div>
      )}
      {items.map((item, idx) => {
        const id = String(item.payload.approvalId);
        const state = states[id];
        const pending =
          state?.phase === "submitting" || state?.phase === "checking";
        const unknown = state?.phase === "unknown";
        const identity = Boolean(
          item.projectId &&
            item.sessionId &&
            item.runId &&
            item.payload.revision,
        );
        const tone = riskTone(item.payload.risk);
        const isForeignSession = Boolean(
          activeSessionId &&
            item.sessionId &&
            item.sessionId !== activeSessionId,
        );
        const projectName =
          projects.find((p) => p.id === item.projectId)?.name ??
          (zh ? "未知项目" : "Unknown project");
        const toolName = String(item.payload.tool ?? "");

        return (
          <article
            className={`approval-banner risk-${tone}${isForeignSession ? " is-foreign" : ""}`}
            key={id}
            aria-busy={pending}
          >
            {/* Risk, scope and source stay at the first level: the decision
                needs them, so nothing here may be collapsed. The only
                disclosure left is the full argument payload. */}
            <div className="approval-content">
              <div className="approval-header-row">
                <div className="approval-title-group">
                  <span
                    className={`approval-icon risk-${tone}`}
                    aria-hidden="true"
                  >
                    <AppIcon
                      name={tone === "high" ? "alert" : "shieldCheck"}
                      size={14}
                    />
                  </span>
                  <strong className="approval-heading">
                    {zh ? "待审批" : "Approval required"}
                  </strong>
                  {toolName && (
                    <code className="approval-tool-pill">{toolName}</code>
                  )}
                  <span className={`approval-risk-pill risk-${tone}`}>
                    {zh ? "风险：" : "Risk: "}
                    <strong>
                      {approvalRisk(String(item.payload.risk ?? "?"), language)}
                    </strong>
                  </span>
                  {isForeignSession && (
                    <span className="approval-foreign-pill">
                      {zh ? "来自其他会话" : "Other session"}
                    </span>
                  )}
                </div>
                {items.length > 1 && (
                  <span className="approval-queue-index">
                    {idx + 1} / {items.length}
                  </span>
                )}
              </div>

              <ApprovalArguments args={item.payload.args} language={language} />

              <div className="approval-scope-line">
                {zh
                  ? "授权范围：仅此操作；记住规则仅适用于来源会话。"
                  : "Scope: this operation; remembered rules apply only to the source session."}
              </div>

              <details className="approval-source-details">
                <summary className="approval-source-summary">
                  <span className="approval-source-compact">
                    {zh ? "来源" : "Source"}: {projectName}
                    {item.payload.cwd ? ` · ${String(item.payload.cwd)}` : ""} ·{" "}
                    {item.agentId ?? String(item.payload.agentId ?? "?")} ·{" "}
                    {item.runId ?? "?"}
                  </span>
                  <span className="approval-source-toggle" aria-hidden="true">
                    ▾
                  </span>
                </summary>
                <div className="approval-source-line">
                  <span className="approval-meta-chip">
                    {zh ? "项目 ID" : "Project"}: {item.projectId ?? "?"}
                  </span>
                  <span className="approval-meta-chip">
                    {zh ? "会话" : "Session"}: {item.sessionId ?? "?"}
                  </span>
                  <span className="approval-meta-chip">
                    {zh ? "代理" : "Agent"}:{" "}
                    {item.agentId ?? String(item.payload.agentId ?? "?")}
                  </span>
                  <span className="approval-meta-chip">
                    {zh ? "运行" : "Run"}: {item.runId ?? "?"}
                  </span>
                  {item.payload.parentSessionId ? (
                    <span className="approval-meta-chip">
                      parent: {String(item.payload.parentSessionId)}
                    </span>
                  ) : null}
                  <span
                    className="approval-meta-chip approval-meta-dir"
                    title={String(item.payload.cwd ?? "?")}
                  >
                    {zh ? "目录" : "Dir"}: {String(item.payload.cwd ?? "?")}
                  </span>
                </div>
              </details>

              {!identity && (
                <div className="approval-identity-warning" role="alert">
                  {zh
                    ? "来源身份不完整，禁止批准。"
                    : "Incomplete source identity. Approval disabled."}
                </div>
              )}
            </div>

            {state && (
              <div
                className="approval-feedback"
                role={state.message ? "alert" : "status"}
              >
                {pending
                  ? zh
                    ? "处理中…"
                    : "Processing…"
                  : state.message && describeFailure(state.message, language)}
                {unknown && <div>{unknownOutcome(language)}</div>}
                {state.message && (
                  <TechnicalErrorDetails
                    value={state.message}
                    language={language}
                  />
                )}
              </div>
            )}

            {state?.stopError && (
              <div className="approval-feedback" role="alert">
                {zh
                  ? "无法确认来源任务已停止："
                  : "Could not confirm that the source task stopped: "}
                {describeFailure(state.stopError, language)}
                <TechnicalErrorDetails
                  value={state.stopError}
                  language={language}
                />
              </div>
            )}

            <div className="approval-actions">
              <div className="approval-actions-decision">
                <button
                  type="button"
                  className="approval-btn-deny"
                  disabled={pending || unknown}
                  onClick={() => void resolve(item, false)}
                >
                  {zh ? "拒绝此操作" : "Deny operation"}
                </button>
                <button
                  type="button"
                  className="approval-btn-session"
                  disabled={!identity || pending || unknown}
                  onClick={() => void resolve(item, true, true)}
                >
                  {zh ? "本会话允许相同操作" : "Allow identical in session"}
                </button>
                <button
                  type="button"
                  className="primary-button approval-btn-allow"
                  disabled={!identity || pending || unknown}
                  onClick={() => void resolve(item, true)}
                >
                  {zh ? "允许一次" : "Allow once"}
                </button>
              </div>
              <div className="approval-actions-aux">
                <button
                  type="button"
                  className="approval-stop"
                  onClick={() => {
                    void request("abortRun", { runId: item.runId }).catch(
                      (error) =>
                        setStates((s) => ({
                          ...s,
                          [id]: {
                            ...s[id],
                            phase: s[id]?.phase ?? "pending",
                            stopError:
                              error instanceof Error
                                ? error.message
                                : String(error),
                          },
                        })),
                    );
                  }}
                >
                  {zh ? "终止来源任务" : "Stop source task"}
                </button>
                {item.projectId && item.sessionId && (
                  <button
                    type="button"
                    className="approval-btn-ghost"
                    onClick={() => onSource(item.projectId!, item.sessionId!)}
                  >
                    {zh ? "转到来源" : "Open source"}
                  </button>
                )}
                <button
                  type="button"
                  className="approval-btn-ghost"
                  disabled={pending}
                  onClick={() => void query(item)}
                >
                  {zh ? "查询状态" : "Query status"}
                </button>
              </div>
            </div>
          </article>
        );
      })}
    </section>
  );
}
