import { execFile } from "node:child_process";

export interface PullRequestSummary {
  number: number;
  title: string;
  url: string;
  headRefName: string;
  isDraft: boolean;
  reviewDecision: string;
  checks: { passed: number; failed: number; pending: number };
}

type Rollup = Array<Record<string, unknown>>;

/** Collapse gh's statusCheckRollup (CheckRun + StatusContext) into counts. */
export function summarizeChecks(rollup: unknown): PullRequestSummary["checks"] {
  const counts = { passed: 0, failed: 0, pending: 0 };
  if (!Array.isArray(rollup)) return counts;
  for (const item of rollup as Rollup) {
    const conclusion = String(
      item.conclusion ?? item.state ?? "",
    ).toUpperCase();
    const status = String(item.status ?? "").toUpperCase();
    if (status && status !== "COMPLETED" && !item.state) counts.pending += 1;
    else if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(conclusion))
      counts.passed += 1;
    else if (
      ["PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS", ""].includes(conclusion)
    )
      counts.pending += 1;
    else counts.failed += 1;
  }
  return counts;
}

export function parsePullRequests(json: string): PullRequestSummary[] {
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (pr): pr is Record<string, unknown> =>
        Boolean(pr) && typeof pr === "object",
    )
    .map((pr) => ({
      number: Number(pr.number),
      title: String(pr.title ?? ""),
      url: String(pr.url ?? ""),
      headRefName: String(pr.headRefName ?? ""),
      isDraft: pr.isDraft === true,
      reviewDecision: String(pr.reviewDecision ?? ""),
      checks: summarizeChecks(pr.statusCheckRollup),
    }));
}

/** Read-only: lists open PRs for the repo at cwd via the gh CLI. */
export function listPullRequests(cwd: string): Promise<PullRequestSummary[]> {
  return new Promise((resolve, reject) => {
    execFile(
      process.platform === "win32" ? "gh.exe" : "gh",
      [
        "pr",
        "list",
        "--state",
        "open",
        "--limit",
        "30",
        "--json",
        "number,title,url,headRefName,isDraft,reviewDecision,statusCheckRollup",
      ],
      { cwd, windowsHide: true, timeout: 30_000, maxBuffer: 4_000_000 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error((stderr || error.message).trim()));
          return;
        }
        try {
          resolve(parsePullRequests(stdout));
        } catch (reason) {
          reject(reason);
        }
      },
    );
  });
}
