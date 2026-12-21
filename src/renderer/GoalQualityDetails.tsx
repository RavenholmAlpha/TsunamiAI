import { useCallback, useEffect, useRef, useState } from "react";
import type { Goal, HostMethod } from "../shared/contracts";
import { parseHostRequestFailure } from "../shared/request-policy";
import {
  formatDateTime,
  formatDuration,
  formatRelativeTime,
  formatTokens,
  runTone,
  type Tone,
} from "./format";
import {
  type GoalScheduleDialogField,
  GoalScheduleFormDialog,
} from "./GoalScheduleFormDialog";
import { GoalVerificationDialog } from "./ui/GoalVerificationDialog";
import {
  readVerificationOperation,
  VERIFICATION_OPERATION_EVENT,
} from "./ui/goalVerificationOperation";
import { Button } from "./ui/index";
import { describeFailure } from "./ui/TechnicalErrorDetails";
export type QualityRequest = (
  method: HostMethod,
  params: Record<string, unknown>,
) => Promise<unknown>;
export function goalStatusLabel(status: string, zh: boolean): string {
  const labels: Record<string, [string, string]> = {
    draft: ["草稿", "Draft"],
    active: ["执行中", "Active"],
    paused: ["已暂停", "Paused"],
    awaiting_approval: ["等待审批", "Awaiting approval"],
    blocked: ["受阻", "Blocked"],
    budget_exceeded: ["预算耗尽", "Budget exceeded"],
    completed: ["已结束", "Finished"],
    cancelled: ["已取消", "Cancelled"],
    failed: ["失败", "Failed"],
    pass: [
      "证据通过（版本由运行时复核）",
      "Evidence passed (runtime checks version)",
    ],
    fail: ["未通过", "Failed"],
    not_run: ["未验证", "Not verified"],
    needs_revision: ["需要修改", "Needs revision"],
    reject: ["拒绝", "Rejected"],
    queued: ["排队中", "Queued"],
    running: ["执行中", "Running"],
    waiting: ["等待处理", "Waiting"],
    succeeded: [
      "执行成功（尚未证明验收）",
      "Execution succeeded (not acceptance)",
    ],
    interrupted: ["已中断", "Interrupted"],
    unknown: ["结果未知", "Outcome unknown"],
    pending: ["待处理", "Pending"],
    skipped: ["已跳过", "Skipped"],
    prepared: ["已准备", "Prepared"],
    retrying: ["重试中", "Retrying"],
    validating: ["验证中", "Verifying"],
  };
  return (
    labels[status]?.[zh ? 0 : 1] ??
    (zh ? "未知状态：" : "Unknown status: ") + status
  );
}
/** Verification verdicts map to one dot tone; nothing else picks colors. */
function resultTone(result: string | undefined): Tone {
  if (result === "pass") return "ok";
  if (result === "fail" || result === "reject" || result === "needs_revision")
    return "error";
  if (!result || result === "not_run") return "idle";
  return runTone(result);
}
/** Where a verification came from is an enum; the row shows a label. */
function evidenceSourceLabel(source: string | undefined, zh: boolean): string {
  if (source === "run") return zh ? "运行记录" : "Run record";
  if (source === "manual") return zh ? "人工登记" : "Manual entry";
  return zh ? "来源未知" : "Unknown source";
}
export function GoalQualityDetails({
  goal,
  request,
  zh,
}: {
  goal: Goal;
  request: QualityRequest;
  zh: boolean;
}) {
  const [ledger, setLedger] = useState<{
    activeMs: number;
    chargedTokens: number;
    reservedTokens: number;
    reportedTokens?: number;
    overshootTokens?: number;
    calls: unknown[];
  }>();
  const [error, setError] = useState<string>();
  const [unknown, setUnknown] = useState(false);
  const [verificationOpen, setVerificationOpen] = useState(false);
  const [pendingVerification, setPendingVerification] = useState(() =>
    readVerificationOperation(goal.id),
  );
  const verificationTrigger = useRef<HTMLButtonElement>(null);
  const qualityRegion = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const sync = () =>
      setPendingVerification(readVerificationOperation(goal.id));
    sync();
    window.addEventListener(VERIFICATION_OPERATION_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(VERIFICATION_OPERATION_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, [goal.id]);
  const closeVerification = () => {
    setVerificationOpen(false);
    setPendingVerification(readVerificationOperation(goal.id));
    requestAnimationFrame(() => {
      if (document.activeElement === document.body)
        (verificationTrigger.current ?? qualityRegion.current)?.focus();
    });
  };
  const [operationId, setOperationId] = useState<string>();
  const [form, setForm] = useState<{
    method: HostMethod;
    title: string;
    fields: GoalScheduleDialogField[];
    kind?: "verification" | "review" | "budget";
  }>();
  const load = useCallback(async () => {
    try {
      setLedger(
        (await request("getGoalBudget", { goalId: goal.id })) as typeof ledger,
      );
    } catch (error) {
      setError(String(error));
    }
  }, [goal.id, request]);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [load]);
  const quality = goal.quality;
  const fields = (
    names: [string, string, string?][],
  ): GoalScheduleDialogField[] =>
    names.map(([name, label, value]) => ({ name, label, value }));
  const actions = goal.allowedActions ?? [];
  const openAudit = (method: HostMethod, title: string) =>
    setForm({
      method,
      title,
      fields: fields([
        ["actor", zh ? "操作人" : "Actor", "desktop-user"],
        [
          "reason",
          zh ? "原因（将保留审计记录）" : "Reason (retained in audit)",
        ],
      ]),
    });
  const language: "zh-CN" | "en-US" = zh ? "zh-CN" : "en-US";
  const criteria = quality?.criteria ?? [];
  const verifications = quality?.verifications ?? [];
  const reviews = quality?.reviews ?? [];
  return (
    <div className="goal-quality" ref={qualityRegion} tabIndex={-1}>
      {pendingVerification && (
        <section
          className="goal-quality-pending"
          role="status"
          aria-label={
            zh ? "验证登记待对账" : "Verification awaiting reconciliation"
          }
        >
          <strong>
            {zh
              ? "验证结果仍待对账"
              : "Verification outcome awaiting reconciliation"}
          </strong>
          <p title={pendingVerification.criterionText}>
            {pendingVerification.criterionText ??
              (zh ? "原验收项未知" : "Original criterion unknown")}
          </p>
          <p className="goal-quality-note">
            {[
              pendingVerification.goalId,
              pendingVerification.criterionId,
              pendingVerification.operationId,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setVerificationOpen(true)}
          >
            {zh ? "查询待对账验证" : "Query pending verification"}
          </Button>
        </section>
      )}
      <h3 className="goal-quality-title">
        {quality?.completionKind === "verified"
          ? zh
            ? "验证完成"
            : "Verified completion"
          : quality?.completionKind === "accepted_unverified"
            ? zh
              ? "人工接受（未验证）"
              : "Human accepted (unverified)"
            : goal.status === "completed"
              ? zh
                ? "历史完成（未验证）"
                : "Legacy completion (unverified)"
              : zh
                ? "验收与证据"
                : "Acceptance and evidence"}
      </h3>
      {!quality && (
        <p role="status" className="goal-quality-note">
          {zh
            ? "运行时未提供逐项质量状态，不能认定已验证。"
            : "No criterion quality state from runtime; verification is unknown."}
        </p>
      )}
      <section
        className="goal-criteria"
        aria-label={zh ? "验收标准" : "Acceptance criteria"}
      >
        {criteria.map((criterion) => {
          const record = quality?.verifications
            .filter(
              (item) =>
                item.criterionId === criterion.id &&
                item.criteriaRevision === quality.criteriaRevision,
            )
            .at(-1);
          const result = record?.result ?? "not_run";
          // A "not_run" stub carries no command or timing; show the explanation
          // instead of a grid of dashes.
          const hasEvidence = Boolean(
            record && (record.command || record.summary || record.startedAt),
          );
          return (
            <details
              key={criterion.id}
              className="goal-criterion"
              data-tone={resultTone(result)}
            >
              <summary>
                <span className="goal-dot" aria-hidden="true" />
                <span className="goal-criterion-text" title={criterion.text}>
                  {criterion.text}
                </span>
                <span className="goal-criterion-result">
                  {goalStatusLabel(result, zh)}
                </span>
              </summary>
              {record && hasEvidence ? (
                <dl className="goal-record">
                  <div>
                    <dt>{zh ? "命令" : "Command"}</dt>
                    <dd>
                      <code title={record.command}>
                        {record.command || "—"}
                      </code>
                    </dd>
                  </div>
                  <div>
                    <dt>{zh ? "退出码" : "Exit code"}</dt>
                    <dd>{record.exitCode ?? "—"}</dd>
                  </div>
                  <div>
                    <dt>{zh ? "摘要" : "Summary"}</dt>
                    <dd title={record.summary}>{record.summary || "—"}</dd>
                  </div>
                  <div>
                    <dt>{zh ? "记录时间" : "Recorded"}</dt>
                    <dd
                      title={formatDateTime(record.endedAt || record.startedAt)}
                    >
                      {formatRelativeTime(
                        record.endedAt || record.startedAt,
                        language,
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>{zh ? "证据引用" : "Evidence ref"}</dt>
                    <dd title={record.outputRef}>{record.outputRef || "—"}</dd>
                  </div>
                  <div>
                    <dt>{zh ? "来源" : "Source"}</dt>
                    <dd>{evidenceSourceLabel(record.source, zh)}</dd>
                  </div>
                </dl>
              ) : (
                <p className="goal-quality-note">
                  {zh
                    ? "该项还没有验证记录。登记验证时会读取权威执行证据。"
                    : "No verification recorded for this criterion yet."}
                </p>
              )}
            </details>
          );
        })}
        {criteria.length === 0 && (
          <p className="goal-quality-note">
            {zh
              ? "该目标没有验收标准。"
              : "This goal has no acceptance criteria."}
          </p>
        )}
      </section>
      {(verifications.length > 0 || reviews.length > 0) && (
        <section
          className="goal-records"
          aria-label={zh ? "验证与审查记录" : "Verification and review records"}
        >
          {verifications.length > 0 && (
            <div className="goal-record-group">
              <h4>{zh ? "验证记录" : "Verification records"}</h4>
              <table className="goal-record-table">
                <thead>
                  <tr>
                    <th scope="col">{zh ? "时间" : "Time"}</th>
                    <th scope="col">{zh ? "结果" : "Result"}</th>
                    <th scope="col">{zh ? "命令" : "Command"}</th>
                    <th scope="col">{zh ? "摘要" : "Summary"}</th>
                    <th scope="col">{zh ? "来源" : "Source"}</th>
                  </tr>
                </thead>
                <tbody>
                  {verifications.map((record) => (
                    <tr key={record.id} data-tone={resultTone(record.result)}>
                      <td>
                        <time
                          title={formatDateTime(
                            record.endedAt || record.startedAt,
                          )}
                        >
                          {formatRelativeTime(
                            record.endedAt || record.startedAt,
                            language,
                          )}
                        </time>
                      </td>
                      <td>
                        <span
                          className="goal-result"
                          data-tone={resultTone(record.result)}
                        >
                          <span className="goal-dot" aria-hidden="true" />
                          {goalStatusLabel(record.result, zh)}
                        </span>
                      </td>
                      <td>
                        <code className="goal-ellipsis" title={record.command}>
                          {record.command || "—"}
                        </code>
                      </td>
                      <td>
                        <span
                          className="goal-ellipsis"
                          title={record.summary || record.outputRef}
                        >
                          {record.summary || "—"}
                        </span>
                      </td>
                      <td>{evidenceSourceLabel(record.source, zh)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {reviews.length > 0 && (
            <div className="goal-record-group">
              <h4>{zh ? "审查记录" : "Review records"}</h4>
              <table className="goal-record-table">
                <thead>
                  <tr>
                    <th scope="col">{zh ? "时间" : "Time"}</th>
                    <th scope="col">{zh ? "结论" : "Verdict"}</th>
                    <th scope="col">{zh ? "审查人" : "Reviewer"}</th>
                    <th scope="col">{zh ? "问题" : "Findings"}</th>
                    <th scope="col">{zh ? "独立性" : "Independence"}</th>
                  </tr>
                </thead>
                <tbody>
                  {reviews.map((review) => (
                    <tr key={review.id} data-tone={resultTone(review.verdict)}>
                      <td>
                        <time title={formatDateTime(review.timestamp)}>
                          {formatRelativeTime(review.timestamp, language)}
                        </time>
                      </td>
                      <td>
                        <span
                          className="goal-result"
                          data-tone={resultTone(review.verdict)}
                        >
                          <span className="goal-dot" aria-hidden="true" />
                          {goalStatusLabel(review.verdict, zh)}
                        </span>
                      </td>
                      <td className="goal-ellipsis" title={review.reviewer}>
                        {review.reviewer}
                      </td>
                      <td>
                        <span
                          className="goal-ellipsis"
                          title={review.findings.join("; ")}
                        >
                          {review.findings.join("; ") ||
                            (zh ? "未记录问题" : "No findings")}
                        </span>
                      </td>
                      <td>
                        <span
                          className={
                            review.independent ? "goal-chip ok" : "goal-chip"
                          }
                        >
                          {review.independent
                            ? zh
                              ? "独立"
                              : "Independent"
                            : zh
                              ? "非独立"
                              : "Not independent"}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
      {quality?.acceptanceDecision && (
        <p className="goal-acceptance">
          <span className="goal-field-label">
            {zh ? "人工接受记录" : "Human acceptance"}
          </span>
          <b>{quality.acceptanceDecision.actor}</b>
          <span
            className="goal-ellipsis"
            title={quality.acceptanceDecision.reason}
          >
            {quality.acceptanceDecision.reason}
          </span>
          <time title={formatDateTime(quality.acceptanceDecision.timestamp)}>
            {formatRelativeTime(quality.acceptanceDecision.timestamp, language)}
          </time>
          {quality.acceptanceDecision.missingCriteria.length > 0 && (
            <span>
              {zh
                ? `缺失 ${quality.acceptanceDecision.missingCriteria.length} 项验收`
                : `${quality.acceptanceDecision.missingCriteria.length} missing criteria`}
            </span>
          )}
        </p>
      )}
      {goal.blockers.length > 0 && (
        <section
          className="goal-blockers"
          aria-label={zh ? "阻塞项" : "Blockers"}
        >
          <h4>
            <span className="goal-dot" data-tone="error" aria-hidden="true" />
            {zh ? "阻塞" : "Blocker"}
          </h4>
          <ul>
            {goal.blockers.map((blocker, index) => (
              <li key={index} role="status" title={blocker}>
                {blocker}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="goal-budget" aria-label={zh ? "预算" : "Budget"}>
        <h4>{zh ? "预算" : "Budget"}</h4>
        <div className="goal-budget-blocks">
          <div className="goal-budget-block">
            <span>{zh ? "运行次数" : "Runs"}</span>
            <b>{goal.budget.steps}</b>
            <small>{zh ? "上限" : "cap"}</small>
          </div>
          <div className="goal-budget-block">
            <span>{zh ? "Token" : "Tokens"}</span>
            <b>{formatTokens(goal.budget.tokens)}</b>
            <small>{zh ? "上限" : "cap"}</small>
          </div>
          <div className="goal-budget-block">
            <span>{zh ? "时长" : "Duration"}</span>
            <b>{formatDuration(goal.budget.timeMs)}</b>
            <small>{zh ? "上限" : "cap"}</small>
          </div>
          <div className="goal-budget-block">
            <span>{zh ? "并发" : "Parallel"}</span>
            <b>{goal.budget.concurrency}</b>
            <small>{zh ? "上限" : "cap"}</small>
          </div>
        </div>
        {ledger ? (
          <p className="goal-billing" role="status">
            <span>
              {zh ? "保守计费" : "Conservative charged"}{" "}
              <b>{formatTokens(ledger.chargedTokens)}</b>
            </span>
            <span>
              {zh ? "已预留" : "Reserved"}{" "}
              <b>{formatTokens(ledger.reservedTokens)}</b>
            </span>
            <span>
              {zh ? "剩余" : "Remaining"}{" "}
              <b>
                {formatTokens(
                  Math.max(
                    0,
                    goal.budget.tokens -
                      ledger.chargedTokens -
                      ledger.reservedTokens,
                  ),
                )}
              </b>
            </span>
            <span>
              {zh ? "实际报告" : "Reported"}{" "}
              <b>{formatTokens(ledger.reportedTokens)}</b>
            </span>
            <span>
              {zh ? "超额报告" : "Overshoot"}{" "}
              <b>{formatTokens(ledger.overshootTokens ?? 0)}</b>
            </span>
            <span>
              {zh ? "活跃时长" : "Active"}{" "}
              <b>{formatDuration(ledger.activeMs)}</b>
            </span>
          </p>
        ) : (
          <p className="goal-billing" role="status">
            {zh ? "正在查询预算…" : "Loading budget…"}
          </p>
        )}
      </section>
      <details className="goal-limits">
        <summary>{zh ? "预算与执行限制" : "Budget execution limits"}</summary>
        <p>
          {zh
            ? "每次调用保守预留模型完整 contextWindow 加最多 16384 输出 token，默认 100000 可能不足以启动 128k/200k 模型。单次推荐总额 = 已计费 + 已预留 + contextWindow + 16384，最低需再留 1 个输出 token。128000 上下文推荐至少 144384，200000 推荐至少 216384；可显式配置 500000 供多次调用。请在开始前配置足够预算或选择声明较小上下文的模型。未使用预留不会退还。金额硬上限不支持。Goal 的 Smooth 摘要与 Codex OAuth 暂不支持共享预算，会在启动前拒绝。"
            : "Each call conservatively reserves the full declared contextWindow plus up to 16384 output tokens. Default 100000 may not start a 128k/200k model. Recommended total = charged + reserved + contextWindow + 16384; minimum leaves at least 1 output token. Fresh 128000 context recommends 144384, 200000 recommends 216384; explicitly configure 500000 for multiple calls. Configure enough budget before starting or select a declared smaller-context model. Unused reservation is not refunded. Hard currency caps unsupported. Goal Smooth summaries and Codex OAuth are refused before launch without a shared broker."}
        </p>
        <pre>{ledger ? JSON.stringify(ledger.calls, null, 2) : ""}</pre>
      </details>
      {error && (
        <div role="alert" className="goal-quality-error">
          <span>
            {unknown
              ? zh
                ? "结果未知，必须查询后处理。"
                : "Outcome unknown. Reconcile before another action."
              : ""}
            {describeFailure(error, zh ? "zh-CN" : "en-US")}
          </span>
          <div className="goal-quality-error-actions">
            {unknown && operationId && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  void request("getOperation", { operationId })
                    .then(async (value) => {
                      const outcome = (value as { outcome: string }).outcome;
                      if (
                        ["succeeded", "failed", "not_started"].includes(outcome)
                      ) {
                        setUnknown(false);
                        setOperationId(undefined);
                        setError(undefined);
                        await load();
                      } else
                        setError(
                          (zh
                            ? "操作仍在处理中："
                            : "Operation remains pending: ") + outcome,
                        );
                    })
                    .catch((error) => setError(String(error)));
                }}
              >
                {zh ? "查询操作状态" : "Query operation status"}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                void load();
              }}
            >
              {zh ? "查询预算" : "Query budget"}
            </Button>
          </div>
        </div>
      )}
      <div className="goal-quality-actions">
        {goal.allowedActions?.includes("configure_budget") && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() =>
              setForm({
                method: "updateGoal",
                title: zh
                  ? "配置预算（保留已用额度）"
                  : "Configure budget (usage retained)",
                kind: "budget",
                fields: Object.entries(goal.budget).map(([name, value]) => ({
                  name,
                  label: (
                    {
                      steps: zh ? "运行次数上限" : "Run limit",
                      // The dialog is asserted by label; keep the field named
                      // "Tokens" in both languages.
                      tokens: "Tokens",
                      timeMs: zh ? "活跃时长上限（毫秒）" : "Active cap (ms)",
                      concurrency: zh ? "并发上限" : "Concurrency cap",
                    } as Record<string, string>
                  )[name]!,
                  value: String(value),
                  type: "number",
                })),
              })
            }
          >
            {zh ? "配置预算" : "Configure budget"}
          </Button>
        )}
        {actions.includes("resolve_blockers") && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() =>
              openAudit(
                "resolveGoalBlockers",
                zh ? "解除阻塞并暂停" : "Resolve blockers and pause",
              )
            }
          >
            {zh ? "解除阻塞" : "Resolve blockers"}
          </Button>
        )}
        {actions.includes("accept_unverified") && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              openAudit(
                "acceptGoalUnverified",
                zh ? "人工接受（未验证）" : "Accept without verification",
              )
            }
          >
            {zh ? "人工接受（未验证）" : "Accept unverified"}
          </Button>
        )}
        {actions.includes("verify") && quality && (
          <>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              ref={verificationTrigger}
              onClick={() => setVerificationOpen(true)}
            >
              {pendingVerification
                ? zh
                  ? "重开验证状态"
                  : "Reopen verification status"
                : zh
                  ? "登记验证"
                  : "Record verification"}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() =>
                setForm({
                  method: "recordGoalReview",
                  title: zh ? "登记审查" : "Record review",
                  kind: "review",
                  fields: [
                    ...fields([
                      ["reviewer", zh ? "审查人" : "Reviewer"],
                      [
                        "worktreeDigest",
                        zh ? "当前工作树摘要" : "Current worktree digest",
                      ],
                    ]),
                    {
                      name: "verdict",
                      label: zh ? "结论" : "Verdict",
                      value: "needs_revision",
                      options: [
                        {
                          value: "needs_revision",
                          label: zh ? "需要修改" : "Needs revision",
                        },
                        { value: "reject", label: zh ? "拒绝" : "Reject" },
                        { value: "pass", label: zh ? "通过" : "Pass" },
                      ],
                    },
                    {
                      name: "independent",
                      label: zh ? "审查独立性声明" : "Independence declaration",
                      value: "false",
                      options: [
                        {
                          value: "false",
                          label: zh ? "非独立" : "Not independent",
                        },
                        {
                          value: "true",
                          label: zh ? "独立审查人" : "Independent reviewer",
                        },
                      ],
                    },
                    {
                      name: "findings",
                      label: zh
                        ? "问题（无问题填 none）"
                        : "Findings (none if empty)",
                      value: "none",
                      multiline: true,
                    },
                  ],
                })
              }
            >
              {zh ? "登记审查" : "Record review"}
            </Button>
          </>
        )}
      </div>
      {verificationOpen && (
        <GoalVerificationDialog
          key={goal.id}
          goal={goal}
          request={request}
          zh={zh}
          onClose={closeVerification}
        />
      )}
      {form && (
        <GoalScheduleFormDialog
          title={form.title}
          cancelLabel={zh ? "取消" : "Cancel"}
          fields={form.fields}
          onClose={() => setForm(undefined)}
          onSave={async (values) => {
            if (unknown)
              throw new Error(
                zh
                  ? "前次结果未知，请关闭并查询权威状态，不要重放操作。"
                  : "Previous outcome unknown. Close and query authoritative state; do not replay.",
              );
            try {
              let params: Record<string, unknown> = {
                goalId: goal.id,
                ...values,
              };
              if (form.kind === "budget") {
                const budget = Object.fromEntries(
                  Object.entries(values).map(([key, value]) => [
                    key,
                    Number(value),
                  ]),
                );
                if (
                  !Object.values(budget).every(
                    (value) => Number.isSafeInteger(value) && value > 0,
                  )
                )
                  throw new Error("Budget requires positive safe integers");
                params = { goalId: goal.id, budget };
              }
              if (form.kind === "review")
                params = {
                  goalId: goal.id,
                  record: {
                    ...values,
                    id: crypto.randomUUID(),
                    independent: values.independent === "true",
                    findings:
                      values.findings === "none"
                        ? []
                        : values.findings!.split(/\r?\n/).filter(Boolean),
                    criteriaRevision: quality?.criteriaRevision,
                    timestamp: new Date().toISOString(),
                  },
                };
              await request(form.method, params);
              setUnknown(false);
              setError(undefined);
              await load();
            } catch (error) {
              const failure = parseHostRequestFailure(error);
              setUnknown(failure?.outcome === "unknown");
              setOperationId(failure?.operationId);
              setError(String(error));
              throw error;
            }
          }}
        />
      )}
    </div>
  );
}
