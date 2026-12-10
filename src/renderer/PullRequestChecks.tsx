import type { PullRequestCheck } from "../runtime/github.js";
import type { Language } from "../shared/contracts.js";

export function PullRequestChecks({
  checks,
  language,
  openExternal,
}: {
  checks: PullRequestCheck[];
  language: Language;
  openExternal: (url: string) => void;
}) {
  const zh = language === "zh-CN";
  if (checks.length === 0)
    return <small>{zh ? "暂无检查记录" : "No checks reported"}</small>;
  const labels = zh
    ? { passed: "通过", failed: "失败", pending: "等待" }
    : { passed: "Passed", failed: "Failed", pending: "Pending" };
  return (
    <details>
      <summary>
        {zh ? "检查详情" : "Check details"} ({checks.length})
      </summary>
      <ul aria-label={zh ? "CI 检查" : "CI checks"}>
        {checks.map((check, index) => (
          <li
            key={`${check.name}-${index}`}
            style={{ display: "block", overflowWrap: "anywhere" }}
          >
            <strong>{check.name}</strong>{" "}
            <span className={`pr-checks ${check.state}`}>
              {labels[check.state]} · {check.conclusion}
            </span>{" "}
            {check.url && (
              <button
                type="button"
                className="pr-link"
                onClick={() => openExternal(check.url!)}
              >
                {zh ? "打开详情" : "Open details"}
              </button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
