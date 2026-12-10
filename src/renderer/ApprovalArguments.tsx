interface ApprovalArgumentsProps {
  args: unknown;
  language: "zh-CN" | "en-US";
}

export function approvalOperation(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const record = args as Record<string, unknown>;
  const primary =
    record.command ??
    record.cmd ??
    record.path ??
    record.filePath ??
    record.target;
  return typeof primary === "string"
    ? primary
    : JSON.stringify(record, null, 2);
}

export function ApprovalArguments({ args, language }: ApprovalArgumentsProps) {
  const operation = approvalOperation(args);
  if (!operation || operation === "{}") return null;
  const full = JSON.stringify(args, null, 2);
  const preview =
    operation.length > 400 ? `${operation.slice(0, 397)}...` : operation;
  return (
    <div>
      <code className="approval-banner-args">{preview}</code>
      <details>
        <summary>
          {language === "zh-CN"
            ? "完整操作与参数"
            : "Full operation and arguments"}
        </summary>
        <pre
          style={{
            maxHeight: 320,
            overflow: "auto",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
          }}
        >
          {operation}
        </pre>
        {full !== operation && (
          <pre
            style={{
              maxHeight: 320,
              overflow: "auto",
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
            }}
          >
            {full}
          </pre>
        )}
      </details>
    </div>
  );
}
