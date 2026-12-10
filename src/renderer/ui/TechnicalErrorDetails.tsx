import { useState } from "react";
import type { Language } from "../../shared/contracts";
import { parseHostRequestFailure } from "../../shared/request-policy";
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
export function userFacingError(
  value: unknown,
  language: Language,
  fallback?: string,
): string {
  const metadata = parseHostRequestFailure(value);
  if (metadata?.outcome === "unknown")
    return language === "zh-CN"
      ? "结果未知，必须先查询，操作不会自动重放。"
      : "Outcome unknown. Query status; no automatic replay.";
  if (metadata?.outcome === "not_started")
    return language === "zh-CN"
      ? "操作未开始。检查原因后可再次提交。"
      : "The operation did not start. Review the reason before submitting again.";
  if (metadata?.outcome === "failed")
    return language === "zh-CN"
      ? "操作失败。查看技术详情了解原因。"
      : "The operation failed. See technical details for the reason.";
  return (
    fallback ??
    (language === "zh-CN"
      ? "请求失败。查看技术详情。"
      : "The request failed. See technical details.")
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
