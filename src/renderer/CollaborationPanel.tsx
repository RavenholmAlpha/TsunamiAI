import { useCallback, useEffect, useRef, useState } from "react";
import type {
  InteractionRequest,
  Language,
  PlanVersion,
  RunEvent,
} from "../shared/contracts";
import { parseHostRequestFailure } from "../shared/request-policy";
import {
  describeFailure,
  TechnicalErrorDetails,
  unknownOutcome,
} from "./ui/TechnicalErrorDetails";
import type { HistoryRequest } from "./useSessionHistory";

export function CollaborationPanel({
  projectId,
  sessionId,
  language,
  request: hostRequest,
  subscribe,
  onExecute,
}: {
  projectId: string;
  sessionId: string;
  language: Language;
  request: HistoryRequest;
  subscribe: (listener: (event: RunEvent) => void) => () => void;
  onExecute: (plan: PlanVersion, operationId?: string) => Promise<unknown>;
}) {
  const zh = language === "zh-CN";
  const [questions, setQuestions] = useState<InteractionRequest[]>([]);
  const [plan, setPlan] = useState<PlanVersion | null>(null);
  const [edit, setEdit] = useState<string>();
  const [answers, setAnswers] = useState<Record<string, string | string[]>>({});
  const [error, setError] = useState<string>();
  const storageKey = "tsunami.collaborationOperation:" + sessionId;
  const operation = useRef<string | undefined>(undefined);
  const sectionRef = useRef<HTMLElement | null>(null);
  const [unknown, setUnknown] = useState(() => {
    try {
      operation.current = localStorage.getItem(storageKey) ?? undefined;
      return Boolean(operation.current);
    } catch {
      return false;
    }
  });
  const unknownRef = useRef(unknown);
  unknownRef.current = unknown;
  const request = useCallback<HistoryRequest>(
    (method, params) =>
      hostRequest(method, {
        ...params,
        ...(["answerInteraction", "proposePlan", "decidePlan"].includes(
          method,
        ) && operation.current
          ? { operationId: operation.current }
          : {}),
      }),
    [hostRequest],
  );
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const generation = useRef(0);
  const reload = useCallback(async () => {
    const version = generation.current;
    try {
      const rawValues = await request("listInteractions");
      const values: InteractionRequest[] = Array.isArray(rawValues)
        ? (rawValues as InteractionRequest[])
        : Array.isArray((rawValues as { questions?: unknown })?.questions)
          ? (rawValues as { questions: InteractionRequest[] }).questions
          : [];
      const proposal = (await request("getPlan", {
        planId: "plan_" + sessionId,
      })) as PlanVersion | null;
      if (version !== generation.current) return;
      setQuestions(
        values.filter(
          (item) =>
            item &&
            item.projectId === projectId &&
            item.sessionId === sessionId,
        ),
      );
      setPlan(
        proposal &&
          proposal.projectId === projectId &&
          proposal.sessionId === sessionId
          ? proposal
          : null,
      );
      if (!unknownRef.current) setError(undefined);
    } catch (error) {
      if (version === generation.current) setError(String(error));
    }
  }, [request, projectId, sessionId]);
  useEffect(() => {
    generation.current++;
    setQuestions([]);
    setPlan(null);
    setEdit(undefined);
    setAnswers({});
    const unsubscribe = subscribe((event) => {
      if (
        event.sessionId === sessionId &&
        (event.type.startsWith("interaction.") ||
          event.type.startsWith("plan."))
      )
        void reload();
    });
    void reload();
    const timer = window.setInterval(() => void reload(), 15000);
    return () => {
      generation.current++;
      unsubscribe();
      window.clearInterval(timer);
    };
  }, [reload, subscribe, sessionId]);
  const decide = (current: PlanVersion, approved: boolean) =>
    request("decidePlan", {
      planId: current.id,
      version: current.version,
      digest: current.digest,
      approved,
      actor: "desktop-user",
    });
  async function mutate(action: () => Promise<unknown>) {
    if (lock.current || unknown) return;
    const version = generation.current;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    try {
      operation.current = crypto.randomUUID();
      localStorage.setItem(storageKey, operation.current);
      await action();
      localStorage.removeItem(storageKey);
      operation.current = undefined;
      if (version === generation.current) {
        setEdit(undefined);
        await reload();
      }
    } catch (error) {
      if (version === generation.current) {
        const failure = parseHostRequestFailure(error);
        const uncertain = !failure || failure.outcome === "unknown";
        if (failure?.operationId) operation.current = failure.operationId;
        setUnknown(uncertain);
        if (!uncertain) {
          localStorage.removeItem(storageKey);
          operation.current = undefined;
        }
        setError(String(error));
      }
    } finally {
      lock.current = false;
      if (version === generation.current) setBusy(false);
    }
  }
  async function reconcile() {
    try {
      if (operation.current) {
        const value = (await request("getOperation", {
          operationId: operation.current,
        })) as { outcome: string };
        if (!["succeeded", "failed", "not_started"].includes(value.outcome)) {
          setError((zh ? "操作状态：" : "Operation outcome: ") + value.outcome);
          return;
        }
      }
      localStorage.removeItem(storageKey);
      operation.current = undefined;
      setUnknown(false);
      unknownRef.current = false;
      await reload();
    } catch (error) {
      setError(String(error));
    }
  }
  /* A blocking decision must be visible: reveal it when it appears. */
  const pendingSignature =
    questions
      .filter((item) => item.status === "pending")
      .map((item) => item.id)
      .join("|") + (plan ? `|${plan.id}:${plan.version}` : "");
  const revealedSignature = useRef("");
  useEffect(() => {
    if (!pendingSignature || revealedSignature.current === pendingSignature)
      return;
    revealedSignature.current = pendingSignature;
    const el = sectionRef.current;
    const scroller = el?.closest<HTMLElement>(".conversation-scroll");
    if (!el || !scroller) return;
    const initialTop = scroller.scrollTop;
    let userScrolled = false;
    let lastTop = initialTop;
    const isAtBottom = () =>
      scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 48;
    const onScroll = () => {
      const current = scroller.scrollTop;
      if (current !== lastTop && !isAtBottom()) userScrolled = true;
      lastTop = current;
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    /* The transcript itself scrolls to the newest message in a parent effect
       (parent effects run after child effects); reveal on the next frame
       unless the user has already scrolled elsewhere. */
    const frame = window.requestAnimationFrame(() => {
      scroller.removeEventListener("scroll", onScroll);
      if (userScrolled || (scroller.scrollTop !== initialTop && !isAtBottom()))
        return;
      const node = sectionRef.current;
      if (!node) return;
      const nodeRect = node.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      if (
        nodeRect.top >= scrollerRect.top &&
        nodeRect.top < scrollerRect.bottom
      )
        return;
      const offset = nodeRect.top - scrollerRect.top + scroller.scrollTop - 8;
      scroller.scrollTop = Math.max(0, offset);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", onScroll);
    };
  }, [pendingSignature]);
  const pending = questions.filter((item) => item.status === "pending");
  /* Nothing to decide: do not pin an empty strip above the transcript. */
  if (pending.length === 0 && !plan && !unknown && !error) return null;
  return (
    <section
      ref={sectionRef}
      className="collaboration-panel"
      aria-label={zh ? "协作审阅" : "Collaboration review"}
      aria-busy={busy}
    >
      {unknown && !error && (
        <div role="status">
          {zh
            ? "前次操作结果未知，请查询后继续。"
            : "Previous operation outcome unknown. Query before continuing."}
          <button onClick={() => void reconcile()}>
            {zh ? "查询状态" : "Query status"}
          </button>
        </div>
      )}
      {error && (
        <div role="alert">
          {describeFailure(error, language)}
          {unknown && <div>{unknownOutcome(language)}</div>}
          <TechnicalErrorDetails value={error} language={language} />
          <button onClick={() => void reconcile()}>
            {zh ? "查询状态" : "Query status"}
          </button>
        </div>
      )}
      {pending.map((item) => (
        <form
          key={item.id}
          onSubmit={(event) => {
            event.preventDefault();
            void mutate(() =>
              request("answerInteraction", {
                interactionId: item.id,
                expectedRevision: item.revision,
                answer:
                  answers[item.id] ?? (item.method === "multiselect" ? [] : ""),
              }),
            );
          }}
        >
          <strong>{item.title}</strong>
          <div>
            {zh ? "来源运行" : "Source run"}: {item.runId} ·{" "}
            {zh ? "到期" : "Expires"}:{" "}
            {new Date(item.expiresAt).toLocaleString()}
          </div>
          {item.method === "input" ? (
            <label>
              {zh ? "回答" : "Answer"}
              <textarea
                required={item.required}
                value={String(answers[item.id] ?? "")}
                onChange={(event) =>
                  setAnswers((s) => ({ ...s, [item.id]: event.target.value }))
                }
              />
            </label>
          ) : (
            <fieldset>
              <legend>
                {item.method === "multiselect"
                  ? zh
                    ? "选择多项"
                    : "Select options"
                  : zh
                    ? "选择一项"
                    : "Select one"}
              </legend>
              {item.options.map((option) => (
                <label key={option}>
                  <input
                    type={item.method === "multiselect" ? "checkbox" : "radio"}
                    name={item.id}
                    checked={
                      item.method === "multiselect"
                        ? (answers[item.id] ?? []).includes(option)
                        : answers[item.id] === option
                    }
                    onChange={(event) =>
                      setAnswers((s) => ({
                        ...s,
                        [item.id]:
                          item.method === "select"
                            ? option
                            : event.target.checked
                              ? [
                                  ...((Array.isArray(s[item.id])
                                    ? s[item.id]
                                    : []) as string[]),
                                  option,
                                ]
                              : ((s[item.id] as string[]) ?? []).filter(
                                  (value) => value !== option,
                                ),
                      }))
                    }
                  />
                  {option}
                </label>
              ))}
            </fieldset>
          )}
          <button disabled={busy || unknown} type="submit">
            {zh ? "提交回答" : "Submit answer"}
          </button>
          <button
            disabled={busy || unknown}
            type="button"
            onClick={() =>
              void mutate(() =>
                request("answerInteraction", {
                  interactionId: item.id,
                  expectedRevision: item.revision,
                  cancelled: true,
                }),
              )
            }
          >
            {zh ? "取消此问题" : "Cancel question"}
          </button>
          <button
            type="button"
            onClick={() =>
              void request("abortRun", { runId: item.runId }).catch((error) =>
                setError(String(error)),
              )
            }
          >
            {zh ? "终止任务" : "Stop task"}
          </button>
        </form>
      ))}
      {questions.some((item) => item.status !== "pending") && (
        <details>
          <summary>{zh ? "历史问答" : "Past questions"}</summary>
          {questions
            .filter((item) => item.status !== "pending")
            .map((item) => (
              <p key={item.id}>
                {item.title} ·{" "}
                {
                  (
                    {
                      answered: zh ? "已回答" : "Answered",
                      cancelled: zh ? "已取消" : "Cancelled",
                      expired: zh ? "已到期" : "Expired",
                      interrupted: zh ? "已中断" : "Interrupted",
                    } as Record<string, string>
                  )[item.status]
                }{" "}
                · {String(item.answer ?? "")}
              </p>
            ))}
        </details>
      )}
      {plan && (
        <details
          open={plan.status === "proposed"}
          className="collaboration-plan"
          data-status={plan.status}
        >
          <summary>
            <span className="collaboration-plan-title">
              {zh ? "计划审阅" : "Plan review"}
            </span>
            <span className="collaboration-plan-chip">
              v{plan.version} ·{" "}
              {
                {
                  proposed: zh ? "待批准" : "Proposed",
                  approved: zh ? "已批准" : "Approved",
                  rejected: zh ? "已拒绝" : "Rejected",
                  consumed: zh
                    ? "已使用，重新执行需再次批准"
                    : "Consumed; reapproval required",
                }[plan.status]
              }
            </span>
          </summary>
          {plan.actor && (
            <div className="collaboration-plan-meta">
              {plan.actor}
              {plan.decidedAt ? ` · ${plan.decidedAt}` : ""}
            </div>
          )}
          {edit === undefined ? (
            <pre className="collaboration-plan-text">{plan.text}</pre>
          ) : (
            <label className="collaboration-plan-edit">
              {zh ? "修改计划" : "Edit plan"}
              <textarea
                aria-label={zh ? "修改计划" : "Edit plan"}
                value={edit}
                onChange={(event) => setEdit(event.target.value)}
              />
            </label>
          )}
          <div className="approval-actions collaboration-plan-actions">
            <button
              disabled={busy || unknown}
              onClick={() => setEdit(plan.text)}
            >
              {zh ? "修改" : "Edit"}
            </button>
            {edit !== undefined && (
              <button
                disabled={busy || unknown || !edit.trim()}
                onClick={() =>
                  void mutate(() =>
                    request("proposePlan", {
                      sessionId,
                      planId: plan.id,
                      text: edit,
                    }),
                  )
                }
              >
                {zh ? "保存新版本" : "Save new version"}
              </button>
            )}
            {plan.status === "proposed" && (
              <>
                <button
                  disabled={busy || unknown || edit !== undefined}
                  onClick={() => void mutate(() => decide(plan, false))}
                >
                  {zh ? "拒绝此版本" : "Reject version"}
                </button>
                <button
                  className="primary-button"
                  disabled={busy || unknown || edit !== undefined}
                  onClick={() => void mutate(() => decide(plan, true))}
                >
                  {zh ? "批准此版本" : "Approve version"}
                </button>
              </>
            )}
            {plan.status === "approved" && (
              <>
                <button
                  disabled={busy || unknown || edit !== undefined}
                  onClick={() => void mutate(() => decide(plan, false))}
                >
                  {zh ? "撤回批准" : "Withdraw approval"}
                </button>
                <button
                  disabled={busy || unknown || edit !== undefined}
                  onClick={() =>
                    void mutate(() => onExecute(plan, operation.current))
                  }
                >
                  {zh ? "执行批准版本" : "Execute approved version"}
                </button>
              </>
            )}
            {plan.status === "consumed" && (
              <button
                disabled={busy || unknown}
                onClick={() =>
                  void mutate(() =>
                    request("proposePlan", {
                      sessionId,
                      planId: plan.id,
                      text: plan.text,
                    }),
                  )
                }
              >
                {zh ? "重新提请批准" : "Propose for reapproval"}
              </button>
            )}
          </div>
        </details>
      )}
    </section>
  );
}
