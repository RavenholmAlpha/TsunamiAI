import {
  type ComponentProps,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { PullRequestCheck } from "../runtime/github.js";
import type { Language } from "../shared/contracts";
import { AppIcon } from "./AppIcons";
import { PullRequestChecks } from "./PullRequestChecks.js";
import {
  clearMatchingPrDraft,
  EMPTY_PR_DRAFT,
  type PullRequestDraft,
  readPrDraft,
  writePrDraft,
} from "./pullRequestDrafts.js";
import { Button } from "./ui/primitives";
import { describeFailure } from "./ui/TechnicalErrorDetails";

interface PullRequest {
  number: number;
  title: string;
  url: string;
  headRefName: string;
  isDraft?: boolean;
  /** Older Host payloads used `draft`. */
  draft?: boolean;
  /** `open` / `merged` / `closed`, when the Host reports it. */
  state?: string;
  reviewDecision?: string;
  /** Aggregate counts, or a raw rollup array from older Host payloads. */
  checks?: { passed?: number; failed?: number; pending?: number } | unknown[];
  checkDetails?: PullRequestCheck[];
}

interface CheckCounts {
  passed: number;
  failed: number;
  pending: number;
  total: number;
}

const REVIEW_COPY: Record<string, readonly [string, string]> = {
  APPROVED: ["已批准", "Approved"],
  CHANGES_REQUESTED: ["需要修改", "Changes requested"],
  REVIEW_REQUIRED: ["待评审", "Review required"],
  DISMISSED: ["评审已略过", "Review dismissed"],
};

/** Maps a raw rollup entry to the shared check state vocabulary. */
function rawCheckState(
  item: Record<string, unknown>,
): PullRequestCheck["state"] {
  const conclusion = String(item.conclusion ?? item.state ?? "").toUpperCase();
  const status = String(item.status ?? "").toUpperCase();
  if (status && status !== "COMPLETED" && !item.state) return "pending";
  if (["SUCCESS", "NEUTRAL", "SKIPPED", "PASSED"].includes(conclusion))
    return "passed";
  if (
    ["PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS", "WAITING", ""].includes(
      conclusion,
    )
  )
    return "pending";
  return "failed";
}

/**
 * Normalizes both Host shapes: aggregate counts + `checkDetails`, and the older
 * raw rollup array stored in `checks`. Counts always agree with the chips.
 */
function normalizeChecks(pr: PullRequest): {
  details: PullRequestCheck[];
  counts: CheckCounts;
} {
  const rawDetails = Array.isArray(pr.checkDetails) ? pr.checkDetails : [];
  let details = rawDetails;
  if (details.length === 0 && Array.isArray(pr.checks)) {
    details = pr.checks
      .filter(
        (item): item is Record<string, unknown> =>
          Boolean(item) && typeof item === "object" && !Array.isArray(item),
      )
      .map((item) => {
        const url = typeof item.url === "string" ? item.url : undefined;
        return {
          name: String(item.name ?? item.context ?? "check"),
          state: rawCheckState(item),
          conclusion: String(
            item.conclusion ?? item.status ?? item.state ?? "",
          ),
          ...(url ? { url } : {}),
        };
      });
  }
  const counts: CheckCounts = { passed: 0, failed: 0, pending: 0, total: 0 };
  if (details.length > 0) {
    for (const check of details) counts[check.state] += 1;
  } else if (pr.checks && !Array.isArray(pr.checks)) {
    counts.passed = Number(pr.checks.passed ?? 0) || 0;
    counts.failed = Number(pr.checks.failed ?? 0) || 0;
    counts.pending = Number(pr.checks.pending ?? 0) || 0;
  }
  counts.total = counts.passed + counts.failed + counts.pending;
  return { details, counts };
}

/** Read-only list of open PRs and their CI state, via the Host's gh call. */
export function PullRequestPanel(
  props: ComponentProps<typeof ProjectPullRequestPanel>,
) {
  return (
    <ProjectPullRequestPanel key={props.projectId ?? "no-project"} {...props} />
  );
}

function ProjectPullRequestPanel({
  projectId,
  language,
  request,
  openExternal,
  heading = true,
}: {
  projectId?: string;
  language: Language;
  request: (
    method: "listPullRequests" | "createPullRequest",
    params: Record<string, unknown>,
  ) => Promise<unknown>;
  openExternal: (url: string) => void;
  /** The dock already renders the panel title in its header. */
  heading?: boolean;
}) {
  const zh = language === "zh-CN";

  const [prs, setPrs] = useState<PullRequest[]>([]);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [initial] = useState(() => {
    try {
      return {
        value:
          projectId && typeof window !== "undefined"
            ? readPrDraft(window.localStorage, projectId)
            : { ...EMPTY_PR_DRAFT },
        failed: false,
      };
    } catch {
      return { value: { ...EMPTY_PR_DRAFT }, failed: true };
    }
  });
  const [form, setForm] = useState<PullRequestDraft>(initial.value);
  const formRef = useRef(form);
  formRef.current = form;
  const [draftError, setDraftError] = useState(initial.failed);
  const { title, body, base, draft } = form;
  const updateDraft = (patch: Partial<PullRequestDraft>) => {
    const next = { ...formRef.current, ...patch };
    formRef.current = next;
    setForm(next);
    try {
      if (projectId) writePrDraft(window.localStorage, projectId, next);
      setDraftError(false);
    } catch {
      setDraftError(true);
    }
  };
  const [createdUrl, setCreatedUrl] = useState<string>();
  const loadVersion = useRef(0);
  const active = useRef(true);
  const createPending = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      loadVersion.current++;
    };
  }, []);

  const load = useCallback(async () => {
    if (!projectId || !active.current) return;
    const version = ++loadVersion.current;
    setLoading(true);
    setError(undefined);
    try {
      const value = await request("listPullRequests", { projectId });
      if (active.current && version === loadVersion.current)
        setPrs(Array.isArray(value) ? (value as PullRequest[]) : []);
    } catch (reason) {
      if (active.current && version === loadVersion.current)
        setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (active.current && version === loadVersion.current) setLoading(false);
    }
  }, [projectId, request]);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    if (!projectId || !title.trim() || createPending.current || !active.current)
      return;
    const submitted = { ...formRef.current };
    createPending.current = true;
    setCreating(true);
    setError(undefined);
    setCreatedUrl(undefined);
    try {
      const value = (await request("createPullRequest", {
        projectId,
        title,
        body,
        ...(base.trim() ? { base: base.trim() } : {}),
        draft,
      })) as { url?: string } | undefined;
      try {
        clearMatchingPrDraft(window.localStorage, projectId, submitted);
      } catch {
        if (active.current) setDraftError(true);
      }
      if (!active.current) return;
      setCreatedUrl(value?.url);
      if (JSON.stringify(formRef.current) === JSON.stringify(submitted)) {
        formRef.current = { ...EMPTY_PR_DRAFT };
        setForm({ ...EMPTY_PR_DRAFT });
      }
      await load();
    } catch (reason) {
      if (active.current)
        setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      createPending.current = false;
      if (active.current) setCreating(false);
    }
  };

  return (
    <section
      className="pr-panel"
      aria-label={zh ? "拉取请求" : "Pull requests"}
      aria-busy={loading}
    >
      <div className="pr-toolbar">
        {heading ? (
          <h2>{zh ? "拉取请求与 CI" : "Pull requests & CI"}</h2>
        ) : (
          <span className="pr-toolbar-meta">
            {zh ? `${prs.length} 个拉取请求` : `${prs.length} pull requests`}
          </span>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="pr-refresh"
          onClick={() => void load()}
          disabled={loading}
          aria-label={zh ? "刷新拉取请求" : "Refresh pull requests"}
          title={zh ? "刷新" : "Refresh"}
        >
          <AppIcon name="refresh" size={13} />
          <span>{zh ? "刷新" : "Refresh"}</span>
        </Button>
      </div>
      <div className="pr-section">
        <div className="pr-section-head">
          <h3>{zh ? "新建拉取请求" : "New pull request"}</h3>
          <span className="pr-section-hint">
            {title.trim()
              ? zh
                ? "标题已填写"
                : "Title ready"
              : zh
                ? "标题必填"
                : "Title required"}
          </span>
        </div>
        <form
          className="pr-create"
          aria-label={zh ? "创建拉取请求" : "Create pull request"}
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <label className="pr-field">
            <span>{zh ? "标题" : "Title"}</span>
            <input
              value={title}
              onChange={(event) => updateDraft({ title: event.target.value })}
              required
            />
          </label>
          <label className="pr-field">
            <span>{zh ? "描述" : "Description"}</span>
            <textarea
              aria-label={zh ? "描述" : "Description"}
              value={body}
              onChange={(event) => updateDraft({ body: event.target.value })}
              rows={2}
            />
          </label>
          <div className="pr-field-split">
            <label className="pr-field">
              <span>{zh ? "目标分支（可选）" : "Base branch (optional)"}</span>
              <input
                value={base}
                onChange={(event) => updateDraft({ base: event.target.value })}
              />
            </label>
            <label className="pr-draft">
              <input
                type="checkbox"
                checked={draft}
                onChange={(event) =>
                  updateDraft({ draft: event.target.checked })
                }
              />
              <span>{zh ? "草稿" : "Draft"}</span>
            </label>
          </div>
          <div className="pr-create-actions">
            <Button
              type="submit"
              size="sm"
              variant="primary"
              disabled={creating || !projectId || !title.trim()}
            >
              {creating
                ? zh
                  ? "创建中…"
                  : "Creating…"
                : zh
                  ? "创建 PR"
                  : "Create PR"}
            </Button>
          </div>
        </form>
      </div>
      {createdUrl && (
        <p className="pr-status" role="status">
          {zh ? "已创建：" : "Created: "}
          <button
            type="button"
            className="pr-link"
            onClick={() => openExternal(createdUrl)}
          >
            {createdUrl}
          </button>
        </p>
      )}
      {draftError && (
        <p className="pr-alert" role="alert">
          {zh
            ? "PR 草稿无法保存或恢复，当前输入仍保留，请检查本地存储。"
            : "PR draft could not be saved or restored. Current input is retained; check local storage."}
        </p>
      )}
      {error && (
        <p className="pr-alert" role="alert">
          {describeFailure(error, language)}
        </p>
      )}
      <div className="pr-section">
        <div className="pr-section-head">
          <h3>
            {zh ? "打开的拉取请求" : "Open pull requests"}
            <span className="pr-count">{prs.length}</span>
          </h3>
        </div>
        {!error && prs.length === 0 && !loading && (
          <div className="pr-empty">
            <AppIcon name="gitBranch" size={18} />
            <strong>{zh ? "没有打开的 PR" : "No open pull requests"}</strong>
            <p>
              {zh
                ? "创建后这里会显示 CI 状态与检查明细。"
                : "Created PRs show CI state and check details here."}
            </p>
          </div>
        )}
        <ul className="pr-list">
          {prs.map((pr) => {
            const { details, counts } = normalizeChecks(pr);
            const isDraft = pr.isDraft ?? pr.draft === true;
            const merged = pr.state === "merged";
            const closed = pr.state === "closed";
            const review = pr.reviewDecision
              ? REVIEW_COPY[pr.reviewDecision.toUpperCase()]
              : undefined;
            const approved = pr.reviewDecision?.toUpperCase() === "APPROVED";
            return (
              <li key={pr.number} className="pr-card">
                <div className="pr-card-head">
                  <button
                    type="button"
                    className="pr-link pr-title"
                    onClick={() => openExternal(pr.url)}
                    title={pr.url}
                  >
                    <span className="pr-number">#{pr.number}</span> {pr.title}
                  </button>
                  <AppIcon name="external" size={12} className="pr-open-icon" />
                </div>
                <div className="pr-ref">
                  <code>{pr.headRefName}</code>
                  {isDraft && (
                    <span className="dock-chip neutral">
                      {zh ? "草稿" : "Draft"}
                    </span>
                  )}
                  {merged && (
                    <span className="dock-chip neutral">
                      {zh ? "已合并" : "Merged"}
                    </span>
                  )}
                  {closed && (
                    <span className="dock-chip neutral">
                      {zh ? "已关闭" : "Closed"}
                    </span>
                  )}
                  {review && (
                    <span
                      className={`dock-chip ${approved ? "ok" : "waiting"}`}
                    >
                      {zh ? review[0] : review[1]}
                    </span>
                  )}
                </div>
                <div
                  className="pr-ci"
                  aria-label={zh ? "CI 状态" : "CI status"}
                >
                  {counts.total === 0 ? (
                    <span className="dock-chip neutral">
                      {zh ? "无 CI 记录" : "No CI checks"}
                    </span>
                  ) : (
                    <>
                      {counts.passed > 0 && (
                        <span className="dock-chip ok">
                          {zh ? "通过" : "Passed"} {counts.passed}
                        </span>
                      )}
                      {counts.failed > 0 && (
                        <span className="dock-chip error">
                          {zh ? "失败" : "Failed"} {counts.failed}
                        </span>
                      )}
                      {counts.pending > 0 && (
                        <span className="dock-chip waiting">
                          {zh ? "等待" : "Pending"} {counts.pending}
                        </span>
                      )}
                    </>
                  )}
                </div>
                {details.length > 0 && (
                  <PullRequestChecks
                    checks={details}
                    language={language}
                    openExternal={openExternal}
                  />
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
