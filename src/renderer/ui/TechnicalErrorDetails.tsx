import { useState } from "react";
import type { Language } from "../../shared/contracts";
import { parseHostRequestFailure } from "../../shared/request-policy";
import { hostReason } from "./hostReasons";
import {
  boundDiagnostic,
  diagnosticInputFits,
  redactDiagnosticText,
} from "./redactDiagnostic";

function textOf(value: unknown): string {
  if (value instanceof Error) return value.message;
  return String(value ?? "");
}
export function operationMetadata(value: unknown) {
  return parseHostRequestFailure(value);
}
/** What to do about a request when nobody knows whether the Host carried it out. */
export function unknownOutcome(language: Language): string {
  return language === "zh-CN"
    ? "结果未知，必须先查询，操作不会自动重放。"
    : "Outcome unknown. Query status; no automatic replay.";
}
function userFacingError(value: unknown, language: Language): string {
  const metadata = parseHostRequestFailure(value);
  if (metadata?.outcome === "unknown") return unknownOutcome(language);
  if (metadata?.outcome === "not_started")
    return language === "zh-CN"
      ? "操作未开始。检查原因后可再次提交。"
      : "The operation did not start. Review the reason before submitting again.";
  if (metadata?.outcome === "failed")
    return language === "zh-CN"
      ? "操作失败。查看技术详情了解原因。"
      : "The operation failed. See technical details for the reason.";
  return language === "zh-CN"
    ? "请求失败。查看技术详情。"
    : "The request failed. See technical details.";
}
const UNREACHABLE =
  /connect E[A-Z]+ .*host\.sock|Runtime Host is not (?:connected|ready)/;

/**
 * What became of a failed request as far as its error tells: the outcome in the Host's ledger,
 * or "unanswered" if the Host may have received it but has not said what it did.
 */
export function failureOutcome(value: unknown): string | undefined {
  const metadata = parseHostRequestFailure(value);
  if (!metadata)
    return UNREACHABLE.test(textOf(value)) ? "not_started" : undefined;
  return metadata.outcome === "unknown" &&
    ["REQUEST_TIMEOUT", "REQUEST_DISCONNECTED", "REQUEST_CANCELLED"].includes(
      metadata.code,
    )
    ? "unanswered"
    : metadata.outcome;
}
/** Says what happened when the request never got an answer from the Host. */
function connectionFailure(
  value: unknown,
  language: Language,
): string | undefined {
  const zh = language === "zh-CN";
  switch (parseHostRequestFailure(value)?.code) {
    case "REQUEST_TIMEOUT":
      return zh
        ? "后台服务没有及时回应"
        : "The background service did not answer in time";
    case "REQUEST_DISCONNECTED":
      return zh
        ? "与后台服务的连接中断"
        : "The connection to the background service was lost";
    case "HOST_UNAVAILABLE":
      return zh ? "后台服务没有运行" : "The background service is not running";
  }
  return UNREACHABLE.test(textOf(value))
    ? zh
      ? "连接不上后台服务"
      : "The background service cannot be reached"
    : undefined;
}
/** The reason the Host gave for a failed request; undefined if it gave none. */
export function failureReason(value: unknown): string | undefined {
  if (connectionFailure(value, "en-US")) return undefined;
  const reason = textOf(value)
    .replace(
      /(?:Error: )?Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/,
      "",
    )
    .replace(/^Error: /, "")
    .replace(/\s*\[TSUNAMI_REQUEST:[^\n]*\]\s*$/, "")
    .trim();
  return reason && !reason.startsWith('{"code":')
    ? boundDiagnostic(redactDiagnosticText(reason), 600)
    : undefined;
}
/** One sentence on why a request failed: in the Host's words if it gave any. */
export function describeFailure(value: unknown, language: Language): string {
  const reason = failureReason(value);
  return (
    (reason && hostReason(reason, language)) ??
    reason ??
    connectionFailure(value, language) ??
    userFacingError(value, language)
  );
}
export function safeDiagnostic(value: unknown): string {
  const input = textOf(value);
  const raw = redactDiagnosticText(input);
  // Oversize bodies are never parsed as metadata. Only short edge envelopes qualify.
  const metadataInputs = diagnosticInputFits(input)
    ? [input]
    : [input.slice(0, 2048), input.slice(-2048)];
  const metadata = metadataInputs
    .map((candidate) => parseHostRequestFailure(candidate))
    .find(Boolean);
  if (metadata) {
    const identity = JSON.stringify(
      {
        code: boundDiagnostic(redactDiagnosticText(metadata.code), 200),
        outcome: boundDiagnostic(redactDiagnosticText(metadata.outcome), 100),
        operationId: metadata.operationId
          ? boundDiagnostic(redactDiagnosticText(metadata.operationId), 256)
          : undefined,
      },
      null,
      2,
    );
    return boundDiagnostic(identity + "\n" + raw);
  }
  return boundDiagnostic(raw.split(/\r?\n/).slice(0, 4).join("\n"));
}
export function TechnicalErrorDetails({
  value,
  language,
  label,
}: {
  value: unknown;
  language: Language;
  label?: string;
}) {
  const [copied, setCopied] = useState(false);
  const text = safeDiagnostic(value);
  if (!text) return null;
  const zh = language === "zh-CN";
  return (
    <details className="technical-error-details">
      <summary>{label ?? (zh ? "技术详情" : "Technical details")}</summary>
      <pre tabIndex={0}>{text}</pre>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard
            ?.writeText(text)
            .then(() => setCopied(true))
            .catch(() => setCopied(false));
        }}
      >
        {copied ? (zh ? "已复制" : "Copied") : zh ? "复制详情" : "Copy details"}
      </button>
    </details>
  );
}
