import { useRef, useState } from "react";
import type {
  ApprovalSummary,
  Language,
  Project,
  RunEvent,
} from "../shared/contracts";
import { parseHostRequestFailure } from "../shared/request-policy";
import { ApprovalArguments } from "./ApprovalArguments";
import {
  TechnicalErrorDetails,
  userFacingError,
} from "./ui/TechnicalErrorDetails";

type Request = (
  method: string,
  params?: Record<string, unknown>,
) => Promise<unknown>;
export function ApprovalCenter({
  items,
  projects,
  language,
  request,
  onResolved,
  onSource,
}: {
  items: readonly RunEvent[];
  projects: Project[];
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
      {items.map((item) => {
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
        return (
          <article className="approval-banner" key={id} aria-busy={pending}>
            {/* Risk, scope and source stay at the first level: the decision
                needs them, so nothing here may be collapsed. The only
                disclosure left is the full argument payload. */}
            <div className="approval-content">
              <strong>
                {zh ? "待审批" : "Approval required"} ·{" "}
                {String(item.payload.tool ?? "")}
              </strong>
              <div>
                <span>
                  {zh ? "风险等级：" : "Risk: "}
                  <strong>{String(item.payload.risk ?? "?")}</strong>
                  {zh
                    ? " · 授权范围：仅此操作；记住规则仅适用于来源会话。"
                    : " · Scope: this operation; remembered rules apply only to the source session."}
                </span>
              </div>
              <div className="approval-source-line">
                {zh ? "来源" : "Source"}:{" "}
                {projects.find((p) => p.id === item.projectId)?.name ??
                  (zh ? "未知项目" : "Unknown project")}{" "}
                · {item.projectId ?? "?"} · {zh ? "会话" : "Session"}:{" "}
                {item.sessionId ?? "?"} · {zh ? "代理" : "Agent"}:{" "}
                {item.agentId ?? String(item.payload.agentId ?? "?")} ·{" "}
                {zh ? "运行" : "Run"}: {item.runId ?? "?"}
                {item.payload.parentSessionId
                  ? " · parent: " + String(item.payload.parentSessionId)
                  : ""}{" "}
                · {zh ? "目录" : "Dir"}: {String(item.payload.cwd ?? "?")}
              </div>
              {!identity && (
                <div role="alert">
                  {zh
                    ? "来源身份不完整，禁止批准。"
                    : "Incomplete source identity. Approval disabled."}
                </div>
              )}
              <ApprovalArguments args={item.payload.args} language={language} />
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
                  : unknown
                    ? userFacingError(state.message, language)
                    : state.message
                      ? userFacingError(
                          state.message,
                          language,
                          zh
                            ? "审批未完成。请查询状态后继续。"
                            : "The approval did not complete. Query its status before continuing.",
                        )
                      : ""}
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
                {userFacingError(
                  state.stopError,
                  language,
                  zh
                    ? "停止请求结果未确认。请查询当前运行。"
                    : "The stop request is not confirmed. Query the active run.",
                )}
                <TechnicalErrorDetails
                  value={state.stopError}
                  language={language}
                />
              </div>
            )}
            <div className="approval-actions">
              {item.projectId && item.sessionId && (
                <button
                  onClick={() => onSource(item.projectId!, item.sessionId!)}
                >
                  {zh ? "转到来源" : "Open source"}
                </button>
              )}
              <button disabled={pending} onClick={() => void query(item)}>
                {zh ? "查询状态" : "Query status"}
              </button>
              <button
                disabled={pending || unknown}
                onClick={() => void resolve(item, false)}
              >
                {zh ? "拒绝此操作" : "Deny operation"}
              </button>
              <button
                disabled={!identity || pending || unknown}
                onClick={() => void resolve(item, true, true)}
              >
                {zh ? "本会话允许相同操作" : "Allow identical in session"}
              </button>
              <button
                className="primary-button"
                disabled={!identity || pending || unknown}
                onClick={() => void resolve(item, true)}
              >
                {zh ? "允许一次" : "Allow once"}
              </button>
              <button
                className="approval-stop"
                onClick={() => {
                  void request("abortRun", { runId: item.runId }).catch(
                    (error) =>
                      setStates((s) => ({
                        ...s,
                        [id]: {
                          phase: s[id]?.phase ?? "unknown",
                          ...s[id],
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
            </div>
          </article>
        );
      })}
    </section>
  );
}
