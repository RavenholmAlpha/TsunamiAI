interface ApprovalArgumentsProps {
  args: unknown;
  language: "zh-CN" | "en-US";
}

export function approvalOperation(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const record = args as Record<string, unknown>;
  const taskObj =
    record.task &&
    typeof record.task === "object" &&
    !Array.isArray(record.task)
      ? (record.task as Record<string, unknown>)
      : undefined;
  if (taskObj && typeof taskObj.operation === "string") {
    const expr =
      taskObj.expression ??
      taskObj.equation ??
      taskObj.left ??
      taskObj.target ??
      taskObj.title;
    return typeof expr === "string"
      ? `${taskObj.operation}: ${expr}`
      : taskObj.operation;
  }
  const primary =
    record.command ??
    record.cmd ??
    record.url ??
    record.path ??
    record.filePath ??
    record.target ??
    record.expression ??
    record.query ??
    record.source ??
    record.title ??
    record.block_id ??
    record.run_id ??
    record.code;
  return typeof primary === "string"
    ? primary
    : JSON.stringify(record, null, 2);
}

export function ApprovalArguments({ args, language }: ApprovalArgumentsProps) {
  const operation = approvalOperation(args);
  if (!operation || operation === "{}") return null;
  const full = JSON.stringify(args, null, 2);
  const preview =
    operation.length > 360 ? `${operation.slice(0, 357)}...` : operation;
  return (
    <div className="approval-args-block">
      <code className="approval-banner-args">{preview}</code>
      <details className="approval-args-details">
        <summary>
          {language === "zh-CN"
            ? "完整操作与参数"
            : "Full operation and arguments"}
        </summary>
        <pre
          className="approval-args-pre"
          style={{
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            maxWidth: "100%",
            overflowX: "auto",
          }}
        >
          {operation}
        </pre>
        {full !== operation && (
          <pre
            className="approval-args-pre"
            style={{
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
              maxWidth: "100%",
              overflowX: "auto",
            }}
          >
            {full}
          </pre>
        )}
      </details>
    </div>
  );
}
