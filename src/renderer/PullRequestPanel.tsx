import { useCallback, useEffect, useState } from "react";
import type { Language } from "../shared/contracts";

interface PullRequest {
  number: number;
  title: string;
  url: string;
  headRefName: string;
  isDraft: boolean;
  reviewDecision: string;
  checks: { passed: number; failed: number; pending: number };
}

/** Read-only list of open PRs and their CI state, via the Host's gh call. */
export function PullRequestPanel({
  projectId,
  language,
  request,
  openExternal,
}: {
  projectId?: string;
  language: Language;
  request: (
    method: "listPullRequests",
    params: Record<string, unknown>,
  ) => Promise<unknown>;
  openExternal: (url: string) => void;
}) {
  const zh = language === "zh-CN";
  const [prs, setPrs] = useState<PullRequest[]>([]);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setError(undefined);
    try {
      const value = await request("listPullRequests", { projectId });
      setPrs(Array.isArray(value) ? (value as PullRequest[]) : []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }, [projectId, request]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section
      className="pr-panel"
      aria-label={zh ? "拉取请求" : "Pull requests"}
    >
      <div className="terminal-header">
        <h2>{zh ? "拉取请求与 CI" : "Pull requests & CI"}</h2>
        <button type="button" onClick={() => void load()} disabled={loading}>
          {zh ? "刷新" : "Refresh"}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!error && prs.length === 0 && !loading && (
        <p className="file-explorer-empty">
          {zh ? "没有打开的 PR" : "No open pull requests"}
        </p>
      )}
      <ul className="worktree-list">
        {prs.map((pr) => {
          const state =
            pr.checks.failed > 0
              ? "failed"
              : pr.checks.pending > 0
                ? "pending"
                : "passed";
          return (
            <li key={pr.number}>
              <div>
                <button
                  type="button"
                  className="pr-link"
                  onClick={() => openExternal(pr.url)}
                >
                  #{pr.number} {pr.title}
                </button>
                <code>
                  {pr.headRefName}
                  {pr.isDraft ? (zh ? " · 草稿" : " · draft") : ""}
                  {pr.reviewDecision ? ` · ${pr.reviewDecision}` : ""}
                </code>
              </div>
              <span className={`pr-checks ${state}`}>
                ✓{pr.checks.passed} ✗{pr.checks.failed} …{pr.checks.pending}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
