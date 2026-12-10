import { execFile } from "node:child_process";

export interface PullRequestCheck {
  name: string;
  state: "passed" | "failed" | "pending";
  conclusion: string;
  url?: string;
}

export interface PullRequestSummary {
  number: number;
  title: string;
  url: string;
  headRefName: string;
  isDraft: boolean;
  reviewDecision: string;
  checks: { passed: number; failed: number; pending: number };
  checkDetails: PullRequestCheck[];
}

export function parseCheckDetails(rollup: unknown): PullRequestCheck[] {
  if (!Array.isArray(rollup)) return [];
  return rollup
    .filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object" && !Array.isArray(item),
    )
    .map((item) => {
      const conclusion = String(
        item.conclusion ?? item.state ?? "",
      ).toUpperCase();
      const status = String(item.status ?? "").toUpperCase();
      let state: PullRequestCheck["state"];
      if (status && status !== "COMPLETED" && !item.state) state = "pending";
      else if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(conclusion))
        state = "passed";
      else if (
        ["PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS", ""].includes(
          conclusion,
        )
      )
        state = "pending";
      else state = "failed";
      let url: string | undefined;
      try {
        const parsed = new URL(String(item.detailsUrl ?? item.targetUrl ?? ""));
        if (
          ["https:", "http:"].includes(parsed.protocol) &&
          !parsed.username &&
          !parsed.password
        )
          url = parsed.href;
      } catch {
        /* absent or invalid link */
      }
      return {
        name: String(item.name ?? item.context ?? "Unnamed check"),
        state,
        conclusion: conclusion || status || "UNKNOWN",
        ...(url ? { url } : {}),
      };
    });
}

/** Collapse gh's statusCheckRollup (CheckRun + StatusContext) into counts. */
export function summarizeChecks(rollup: unknown): PullRequestSummary["checks"] {
  const counts = { passed: 0, failed: 0, pending: 0 };
  for (const check of parseCheckDetails(rollup)) counts[check.state] += 1;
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
      checkDetails: parseCheckDetails(pr.statusCheckRollup),
    }));
}

export interface CreatePullRequestInput {
  title: string;
  body?: string;
  base?: string;
  draft?: boolean;
}

/** gh argv for `pr create`; refs starting with "-" would be read as flags. */
export function buildCreatePrArgs(input: CreatePullRequestInput): string[] {
  const title = input.title?.trim();
  if (!title) throw new Error("Pull request title is required");
  const args = ["pr", "create", "--title", title, "--body", input.body ?? ""];
  const base = input.base?.trim();
  if (base) {
    if (base.startsWith("-") || /\s/.test(base))
      throw new Error("Invalid base branch");
    args.push("--base", base);
  }
  if (input.draft) args.push("--draft");
  return args;
}

/** Opens a PR for the current branch; resolves to the new PR's URL. */
export function createPullRequest(
  cwd: string,
  input: CreatePullRequestInput,
): Promise<{ url: string }> {
  const args = buildCreatePrArgs(input);
  return new Promise((resolve, reject) => {
    execFile(
      process.platform === "win32" ? "gh.exe" : "gh",
      args,
      { cwd, windowsHide: true, timeout: 60_000, maxBuffer: 1_000_000 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error((stderr || error.message).trim()));
          return;
        }
        const url = stdout
          .trim()
          .split(/\r?\n/)
          .reverse()
          .find((line) => /^https?:\/\//.test(line.trim()));
        resolve({ url: url?.trim() ?? stdout.trim() });
      },
    );
  });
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
