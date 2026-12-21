import { useState } from "react";
import type { Language, QueuedMessage } from "../shared/contracts.js";
import { waitsForPlan } from "./ui/hostReasons";
import { describeFailure } from "./ui/TechnicalErrorDetails";

export function MessageQueuePanel({
  messages,
  language,
  onAction,
  onShowPlan,
}: {
  messages: QueuedMessage[];
  language: Language;
  onAction: (
    method: "cancelQueuedMessage" | "retryQueuedMessage",
    id: string,
  ) => Promise<void>;
  onShowPlan: () => void;
}) {
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  if (!messages.length) return null;
  const zh = language === "zh-CN";
  const act = async (
    method: "cancelQueuedMessage" | "retryQueuedMessage",
    id: string,
  ) => {
    setBusy(id);
    setError(undefined);
    try {
      await onAction(method, id);
    } catch (reason) {
      setError(describeFailure(reason, language));
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <section
      className="message-queue-panel"
      aria-label={zh ? "待发送任务" : "Pending messages"}
    >
      <div className="message-queue-heading">
        <strong>{zh ? "待发送任务" : "Pending messages"}</strong>
        <small>
          {zh
            ? "由后台保存，关闭窗口后仍保留"
            : "Saved by the Host, even when the window closes"}
        </small>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="message-queue-list">
        {messages.map((message) => (
          <div className="message-queue-item" key={message.id}>
            <div className="message-queue-content">
              <span title={message.prompt}>{message.prompt}</span>
              <small role={message.status === "failed" ? "alert" : "status"}>
                {message.status === "failed"
                  ? `${zh ? "需要处理：" : "Needs attention: "}${describeFailure(message.error, language)}`
                  : message.status === "dispatching"
                    ? zh
                      ? "正在发送"
                      : "Sending"
                    : zh
                      ? "已排队"
                      : "Queued"}
              </small>
            </div>
            {message.status === "failed" && waitsForPlan(message.error) && (
              <button type="button" onClick={onShowPlan}>
                {zh ? "查看计划" : "Show the plan"}
              </button>
            )}
            {message.status === "failed" && (
              <button
                type="button"
                disabled={busy !== undefined}
                onClick={() => void act("retryQueuedMessage", message.id)}
              >
                {zh ? "重试" : "Retry"}
              </button>
            )}
            {message.status !== "dispatching" && (
              <button
                type="button"
                disabled={busy !== undefined}
                onClick={() => void act("cancelQueuedMessage", message.id)}
              >
                {zh ? "取消" : "Cancel"}
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
