import { useState } from "react";
import type { Language } from "../shared/contracts.js";
import type { MessageSubmission } from "./messageSubmissions.js";
import { describeFailure } from "./ui/TechnicalErrorDetails";

export function UnconfirmedSubmissionPanel({
  submission,
  language,
  disabled,
  onRetry,
  onCancel,
}: {
  submission?: MessageSubmission;
  language: Language;
  disabled: boolean;
  onRetry: (submission: MessageSubmission) => Promise<void>;
  onCancel: (submission: MessageSubmission) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (!submission || disabled) return null;
  const zh = language === "zh-CN";
  const act = async (action: typeof onRetry) => {
    setBusy(true);
    setError(undefined);
    try {
      await action(submission);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      className="unconfirmed-submission-panel"
      aria-label={zh ? "发送结果待确认" : "Unconfirmed submission"}
    >
      <strong>
        {zh ? "发送结果待确认" : "Submission acknowledgement missing"}
      </strong>
      <p>{submission.prompt}</p>
      <small>
        {zh
          ? "重试沿用原请求 ID 与模型、模式、权限，避免重复创建任务。"
          : "Retry uses the same request ID and saved model, mode, and permissions to avoid duplicates."}{" "}
        {submission.mode} · {submission.permissionMode} ·{" "}
        {submission.providerId}
      </small>
      {error && <p role="alert">{describeFailure(error, language)}</p>}
      <div className="message-queue-item">
        <button type="button" disabled={busy} onClick={() => void act(onRetry)}>
          {zh ? "重试原请求" : "Retry original request"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void act(onCancel)}
        >
          {zh ? "取消发送" : "Cancel submission"}
        </button>
      </div>
    </section>
  );
}
