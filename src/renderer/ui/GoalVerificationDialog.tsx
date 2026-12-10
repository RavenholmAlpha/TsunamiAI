import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Goal } from "../../shared/contracts";
import { parseHostRequestFailure } from "../../shared/request-policy";
import type { QualityRequest } from "../GoalQualityDetails";
import {
  clearVerificationOperation,
  persistVerificationOperation,
  readVerificationOperation,
} from "./goalVerificationOperation";
import { Select, useModalDialog } from "./index";
import {
  TechnicalErrorDetails,
  userFacingError,
} from "./TechnicalErrorDetails";

interface ExecutionEvidence {
  runId: string;
  sessionId: string;
  toolCallId: string;
  tool: string;
  args: Record<string, unknown>;
  command: string;
  startedAt: string;
  endedAt: string;
  outputRef: string;
  exitCode: number;
  isError: boolean;
  worktreeDigest: string;
  versionStatus: string;
}
export function GoalVerificationDialog({
  goal,
  request,
  zh,
  onClose,
}: {
  goal: Goal;
  request: QualityRequest;
  zh: boolean;
  onClose: () => void;
}) {
  const [runId, setRunId] = useState("");
  const [outputRef, setOutputRef] = useState("");
  const [criterion, setCriterion] = useState(
    readVerificationOperation(goal.id)?.criterionId ??
      goal.quality?.criteria[0]?.id ??
      "",
  );
  const [result, setResult] = useState("not_run");
  const [summary, setSummary] = useState("");
  const [trusted, setTrusted] = useState<{
    evidence: ExecutionEvidence;
    revision: string;
    criterion: string;
    status: string;
  }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [previousCriterion, setPreviousCriterion] = useState(false);
  const [queryOutcome, setQueryOutcome] = useState<string>();
  const [pendingContext, setPendingContext] = useState(() =>
    readVerificationOperation(goal.id),
  );
  const [operationId, setOperationId] = useState<string | undefined>(
    () => pendingContext?.operationId,
  );
  const generation = useRef(0);
  const lock = useRef(false);
  const queryButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const focusAfterWait = useRef(false);
  const revision = goal.quality?.criteriaRevision;
  const current = useRef({
    revision,
    criterion,
    firstCriterion: goal.quality?.criteria[0]?.id ?? "",
  });
  current.current = {
    revision,
    criterion,
    firstCriterion: goal.quality?.criteria[0]?.id ?? "",
  };
  const dialog = useModalDialog<HTMLDivElement>(() => {
    if (!lock.current) onClose();
  });
  useLayoutEffect(() => {
    if (busy) {
      focusAfterWait.current = true;
      return;
    }
    if (!focusAfterWait.current) return;
    focusAfterWait.current = false;
    if (dialog.current && !dialog.current.contains(document.activeElement))
      (queryButton.current ?? closeButton.current ?? dialog.current).focus();
  }, [busy, dialog]);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  useEffect(() => {
    generation.current++;
    setTrusted(undefined);
  }, [goal.id, revision]);
  const invalidate = () => {
    generation.current++;
    setTrusted(undefined);
    setSaved(false);
    setError(undefined);
  };
  async function loadEvidence() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    setTrusted(undefined);
    const token = ++generation.current;
    const boundRevision = revision;
    const boundCriterion = criterion;
    try {
      const run = (await request("getRun", {
        runId,
        toolOutputRef: outputRef,
      })) as {
        id?: string;
        sessionId?: string;
        status?: string;
        executionEvidence?: ExecutionEvidence;
      };
      const evidence = run?.executionEvidence;
      if (
        !evidence ||
        run.id !== runId ||
        evidence.runId !== runId ||
        evidence.outputRef !== outputRef ||
        evidence.sessionId !== run.sessionId
      )
        throw new Error(
          zh
            ? "未验证：运行与命令结束事件不匹配。"
            : "Not verified: run and command-end event do not match.",
        );
      const sourceSession = (await request("getSession", {
        projectId: goal.projectId,
        sessionId: run.sessionId,
      })) as { id?: string; projectId?: string } | null;
      if (
        sourceSession?.id !== run.sessionId ||
        sourceSession.projectId !== goal.projectId
      )
        throw new Error(
          zh
            ? "未验证：执行会话不属于此目标项目。"
            : "Not verified: execution session does not belong to this goal project.",
        );
      if (
        evidence.versionStatus !== "known" ||
        !evidence.worktreeDigest ||
        !evidence.toolCallId ||
        !evidence.args ||
        typeof evidence.args !== "object" ||
        Array.isArray(evidence.args) ||
        !evidence.command ||
        !evidence.startedAt ||
        !evidence.endedAt ||
        !Number.isSafeInteger(evidence.exitCode) ||
        evidence.isError ||
        !["shell", "bash", "run_command"].includes(evidence.tool)
      )
        throw new Error(
          zh
            ? "未验证：缺少可信命令元数据或执行版本。"
            : "Not verified: trusted command metadata or execution version is unavailable.",
        );
      if (
        token !== generation.current ||
        current.current.revision !== boundRevision ||
        current.current.criterion !== boundCriterion
      )
        return;
      setTrusted({
        evidence,
        revision: boundRevision!,
        criterion: boundCriterion,
        status: run.status ?? "unknown",
      });
    } catch (reason) {
      if (token === generation.current) setError(String(reason));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function save() {
    if (lock.current || operationId || !trusted || !summary.trim() || saved)
      return;
    if (trusted.revision !== revision || trusted.criterion !== criterion) {
      setTrusted(undefined);
      return;
    }
    if (
      result === "pass" &&
      (trusted.evidence.exitCode !== 0 || trusted.status !== "succeeded")
    ) {
      setError(
        zh
          ? "未验证：失败或未结束的执行不能标记通过。"
          : "Not verified: failed or unfinished execution cannot pass.",
      );
      return;
    }
    lock.current = true;
    setBusy(true);
    setError(undefined);
    const id = crypto.randomUUID();
    try {
      const pending = {
        goalId: goal.id,
        operationId: id,
        criterionId: criterion,
        criteriaRevision: trusted.revision,
        criterionText: goal.quality?.criteria.find(
          (item) => item.id === criterion,
        )?.text,
      };
      persistVerificationOperation(pending);
      setPendingContext(pending);
      setOperationId(id);
      const e = trusted.evidence;
      await request("recordGoalVerification", {
        goalId: goal.id,
        operationId: id,
        record: {
          id: crypto.randomUUID(),
          criterionId: criterion,
          criteriaRevision: trusted.revision,
          result,
          runId: e.runId,
          toolCallId: e.toolCallId,
          args: e.args,
          command: e.command,
          startedAt: e.startedAt,
          endedAt: e.endedAt,
          outputRef: e.outputRef,
          exitCode: e.exitCode,
          worktreeDigest: e.worktreeDigest,
          source: "runtime-tool-event",
          summary: summary.trim(),
        },
      });
      if (!clearVerificationOperation(goal.id, id)) return;
      setPreviousCriterion(current.current.revision !== trusted.revision);
      setOperationId(undefined);
      setSaved(true);
    } catch (reason) {
      const failure = parseHostRequestFailure(reason);
      if (!failure || failure.outcome === "unknown")
        setOperationId(failure?.operationId ?? id);
      else {
        clearVerificationOperation(goal.id, id);
        setOperationId(undefined);
      }
      setError(String(reason));
      if (failure?.outcome !== "unknown") setTrusted(undefined);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function reconcile() {
    if (!operationId || lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      const op = (await request("getOperation", { operationId })) as {
        outcome: string;
      };
      if (readVerificationOperation(goal.id)?.operationId !== operationId)
        return;
      setQueryOutcome(op.outcome);
      if (op.outcome === "succeeded") {
        if (!clearVerificationOperation(goal.id, operationId)) return;
        const changed = Boolean(
          pendingContext?.criteriaRevision &&
            pendingContext.criteriaRevision !== current.current.revision,
        );
        setPreviousCriterion(changed);
        if (changed) {
          setTrusted(undefined);
          setCriterion(current.current.firstCriterion);
        }
        setSaved(true);
        setOperationId(undefined);
        setError(undefined);
      } else if (["failed", "not_started"].includes(op.outcome)) {
        if (!clearVerificationOperation(goal.id, operationId)) return;
        setOperationId(undefined);
        setTrusted(undefined);
        setError(
          zh
            ? "操作未成功，请重新读取权威证据。"
            : "The operation did not succeed. Reload authoritative evidence.",
        );
      } else
        setError(
          zh
            ? "结果仍未知，不会重放登记。"
            : "Outcome remains unknown; registration will not be replayed.",
        );
    } catch (reason) {
      setQueryOutcome("unavailable");
      setError(String(reason));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="modal-backdrop" role="presentation">
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={zh ? "登记运行时验证证据" : "Record runtime verification"}
        ref={dialog}
        tabIndex={-1}
        style={{ maxHeight: "85vh", overflowY: "auto" }}
      >
        <h2>{zh ? "登记运行时验证证据" : "Record runtime verification"}</h2>
        {operationId && (
          <p role="status">
            {zh
              ? "原验证登记待对账；关闭不代表取消。"
              : "Original registration awaits reconciliation; closing does not cancel it."}{" "}
            {goal.id} ·{" "}
            {pendingContext?.criterionId ??
              (zh ? "原验收项未知" : "Original criterion unknown")}{" "}
            · {operationId}
          </p>
        )}
        <label>
          {zh ? "验收项" : "Criterion"}
          <Select
            aria-label={zh ? "验收项" : "Criterion"}
            value={criterion}
            disabled={busy || Boolean(operationId) || saved}
            onChange={(next) => {
              invalidate();
              setCriterion(next);
            }}
          >
            {pendingContext?.criterionId &&
              !goal.quality?.criteria.some(
                (item) => item.id === pendingContext.criterionId,
              ) && (
                <option value={pendingContext.criterionId}>
                  {pendingContext.criterionText ?? pendingContext.criterionId}
                </option>
              )}
            {goal.quality?.criteria.map((item) => (
              <option key={item.id} value={item.id}>
                {item.text}
              </option>
            ))}
          </Select>
        </label>
        <label>
          Run ID
          <input
            value={runId}
            disabled={busy || Boolean(operationId) || saved}
            onChange={(event) => {
              invalidate();
              setRunId(event.target.value);
            }}
          />
        </label>
        <label>
          {zh ? "命令结束事件 ID" : "Command end event ID"}
          <input
            value={outputRef}
            disabled={busy || Boolean(operationId) || saved}
            onChange={(event) => {
              invalidate();
              setOutputRef(event.target.value);
            }}
          />
        </label>
        <button
          type="button"
          disabled={
            busy ||
            !runId.trim() ||
            !outputRef.trim() ||
            !criterion ||
            Boolean(operationId) ||
            saved
          }
          onClick={() => void loadEvidence()}
        >
          {zh ? "读取权威执行证据" : "Load authoritative execution"}
        </button>
        {!saved && <p role="status">{zh ? "未验证" : "Not verified"}</p>}
        {trusted && (
          <dl aria-label={zh ? "只读执行证据" : "Read-only execution evidence"}>
            {Object.entries(trusted.evidence).map(([key, value]) => (
              <div key={key}>
                <dt>{key}</dt>
                <dd
                  style={{ overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}
                >
                  {typeof value === "object"
                    ? JSON.stringify(value, null, 2)
                    : String(value)}
                </dd>
              </div>
            ))}
          </dl>
        )}
        <label>
          {zh ? "结果" : "Result"}
          <Select
            aria-label={zh ? "结果" : "Result"}
            value={result}
            disabled={busy || Boolean(operationId) || saved}
            onChange={(next) => setResult(next)}
          >
            <option value="not_run">{zh ? "未验证" : "Not run"}</option>
            <option value="pass">{zh ? "通过" : "Pass"}</option>
            <option value="fail">{zh ? "失败" : "Fail"}</option>
          </Select>
        </label>
        <label>
          {zh ? "证据摘要" : "Evidence summary"}
          <input
            value={summary}
            disabled={busy || Boolean(operationId) || saved}
            onChange={(event) => setSummary(event.target.value)}
          />
        </label>
        {(queryOutcome === "failed" || queryOutcome === "not_started") && (
          <p role="status">
            {zh
              ? "原操作未成功，请重新读取权威证据。"
              : "The original operation did not succeed. Reload authoritative evidence."}{" "}
            {pendingContext?.criterionId ?? ""}
          </p>
        )}
        {operationId &&
          queryOutcome &&
          !["succeeded", "failed", "not_started"].includes(queryOutcome) && (
            <p role="status">
              {queryOutcome === "pending"
                ? zh
                  ? "后台操作仍待处理，原操作已保留。"
                  : "Backend operation remains pending; the original identity is retained."
                : queryOutcome === "unavailable"
                  ? zh
                    ? "状态查询暂不可用，原操作已保留。"
                    : "Status query is unavailable; the original identity is retained."
                  : zh
                    ? "后台结果仍未知，原操作已保留。"
                    : "Backend outcome remains unknown; the original identity is retained."}
            </p>
          )}
        {error && (
          <div role="alert">
            {userFacingError(
              error,
              zh ? "zh-CN" : "en-US",
              zh
                ? "未验证：请重新读取证据或查询操作状态。"
                : "Not verified: reload evidence or query operation status.",
            )}
            <TechnicalErrorDetails
              value={error}
              language={zh ? "zh-CN" : "en-US"}
            />
          </div>
        )}
        {operationId && (
          <button
            type="button"
            ref={queryButton}
            disabled={busy}
            onClick={() => void reconcile()}
          >
            {zh ? "查询登记状态" : "Query registration status"}
          </button>
        )}
        {saved && (
          <p role="status">
            {previousCriterion
              ? zh
                ? "原验收项登记已成功；当前验收版本仍未验证。"
                : "Previous criterion registration succeeded; current criteria remain unverified."
              : zh
                ? "验证记录已保存；完成仍需独立审查。"
                : "Verification record saved; completion still requires independent review."}
          </p>
        )}
        <div className="modal-actions">
          <button
            type="button"
            ref={closeButton}
            disabled={busy}
            onClick={onClose}
          >
            {zh ? "关闭" : "Close"}
          </button>
          <button
            type="button"
            disabled={
              busy ||
              !trusted ||
              !summary.trim() ||
              Boolean(operationId) ||
              saved
            }
            onClick={() => void save()}
          >
            {zh ? "保存验证记录" : "Save verification record"}
          </button>
        </div>
      </div>
    </div>
  );
}
