import { useState } from "react";
import type { Language } from "../../shared/contracts";
import { AppIcon } from "../AppIcons";
import type { MessageSubmission } from "../messageSubmissions";
import {
  describeFailure,
  failureOutcome,
  operationMetadata,
  TechnicalErrorDetails,
} from "./TechnicalErrorDetails";

/** Something the user wanted and did not get. */
export interface RequestFailure {
  /** The text of the error, or what the app itself has to say. */
  reason: string;
  /** What became of the request, if more is known than the error tells. */
  outcome?: string;
  /** The message that was not sent. */
  submission?: MessageSubmission;
  /** The session whose composer still holds the text of that message. */
  draftSessionId?: string;
}

/** An entry in the Host's ledger of operations. */
export interface OperationState {
  outcome: string;
  error?: string;
}

function explainOutcome(
  outcome: string | undefined,
  detail: string | undefined,
  draftKept: boolean,
  zh: boolean,
): string | undefined {
  const why = detail ? (zh ? `（${detail}）` : ` (${detail})`) : "";
  switch (outcome) {
    case "not_started":
      if (zh)
        return `没有执行任何操作${why}。${draftKept ? "文字仍在输入框中，可以再次发送。" : "可以再次尝试。"}`;
      return `Nothing was executed${why}. ${draftKept ? "The text is still in the composer and can be sent again." : "You can try again."}`;
    case "unanswered":
      return zh
        ? "还不知道操作是否已经执行。请先查询操作状态，再决定是否重试。"
        : "It is not known whether the operation was carried out. Query its status before trying again.";
    case "unknown":
      return zh
        ? `操作中途出错${why}，可能已经完成了一部分。请先检查结果，再决定是否重试。`
        : `The operation broke off${why} and may be partly done. Check the result before trying again.`;
    case "pending":
      return zh
        ? "操作仍在进行，请稍后再查询。"
        : "The operation is still running. Query again later.";
    case "succeeded":
      return zh
        ? "操作已经完成，不需要重试。"
        : "The operation was completed. There is no need to repeat it.";
  }
}

/** Says why a request failed and what that means for the work of the user. */
export function RequestFailureBanner({
  failure,
  draftKept,
  language,
  onQuery,
  onDismiss,
}: {
  failure: RequestFailure;
  /** The text of the message is in the composer that is on screen. */
  draftKept: boolean;
  language: Language;
  onQuery: (operationId: string) => Promise<OperationState>;
  onDismiss: () => void;
}) {
  const zh = language === "zh-CN";
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{
    failure: RequestFailure;
    operation?: OperationState;
    error?: unknown;
  }>();
  const found = answer?.failure === failure ? answer : undefined;
  const { reason } = failure;
  const outcome =
    found?.operation?.outcome ?? failure.outcome ?? failureOutcome(reason);
  const operationId = operationMetadata(reason)?.operationId;
  const fromRequest = reason.includes("Error invoking remote method");
  const explanation = found?.error
    ? `${zh ? "无法查询操作状态：" : "The status could not be queried: "}${describeFailure(found.error, language)}`
    : explainOutcome(outcome, found?.operation?.error, draftKept, zh);

  const query = async (id: string) => {
    setBusy(true);
    try {
      setAnswer({ failure, operation: await onQuery(id) });
    } catch (error) {
      setAnswer({ failure, error });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="error-banner request-failure" role="alert">
      <span aria-hidden="true">!</span>
      <div className="request-failure-text">
        <strong>
          {fromRequest && (zh ? "请求失败：" : "Request failed: ")}
          {describeFailure(reason, language)}
        </strong>
        {explanation && <p>{explanation}</p>}
        {operationId && (outcome === "unanswered" || outcome === "pending") && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void query(operationId)}
          >
            {zh ? "查询操作状态" : "Query operation status"}
          </button>
        )}
        {fromRequest && (
          <TechnicalErrorDetails value={reason} language={language} />
        )}
      </div>
      <button
        type="button"
        className="request-failure-close"
        aria-label={zh ? "关闭提示" : "Dismiss"}
        onClick={onDismiss}
      >
        <AppIcon name="close" size={14} />
      </button>
    </div>
  );
}
