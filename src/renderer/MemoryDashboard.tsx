import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { flushSync } from "react-dom";
import type { MemoryEntry } from "../runtime/memory.js";
import type {
  WorkstationBoard,
  WorkstationLock,
} from "../runtime/workstations.js";
import type { Language } from "../shared/contracts";
import type {
  SciFederatedKbStats,
  SciReviewProposal,
} from "../shared/sci-contracts.js";
import {
  formatDateTime,
  formatDuration,
  formatRelativeTime,
} from "./format.js";
import { MemoryPanel, type MemoryPanelCopy } from "./MemoryPanel.js";
import {
  buildMiniTree,
  cappedCount,
  type DashCardKey,
  type DeskTone,
  deskTone,
  flattenLocks,
  type MiniTreeNode,
  parseDashCard,
  rankDesks,
  summarizeBoard,
} from "./memoryDashboardModel.js";
import { LoadFailure } from "./sci/LoadFailure.js";
import { useLoaded } from "./sci/libraryData.js";
import { Button, EmptyState } from "./ui/index.js";
import { describeFailure } from "./ui/TechnicalErrorDetails";
import {
  normalizeVaultGraph,
  VaultGraphPanel,
  type VaultGraphPanelCopy,
} from "./VaultGraphPanel.js";
import { buildVaultGraphLayout, type VaultGraphInput } from "./vaultGraph.js";
import {
  WorkstationPanel,
  type WorkstationPanelCopy,
} from "./WorkstationPanel.js";
import { WorktreePanel } from "./WorktreePanel.js";

export type MemoryDashboardRequest = (
  method:
    | "workstationBoard"
    | "searchMemory"
    | "rememberMemory"
    | "updateMemory"
    | "forgetMemory"
    | "vaultProjectGraph"
    | "listWorktrees"
    | "createWorktree"
    | "removeWorktree"
    | "sciKbStats"
    | "sciRuns"
    | "sciReviewList",
  params: Record<string, unknown>,
) => Promise<unknown>;

const POLL_MS = 4000;
const TICK_MS = 1000;
/** Rows a summary card shows before it asks to be expanded. */
const PREVIEW_ROWS = 5;
/** recall() cap; a full page means "at least this many". */
const MEMORY_CAP = 50;
/** Runs asked for; a full page means "at least this many". */
const RUNS_CAP = 100;
const EXPANDED_KEY = "tsunami.memory.expanded";

const COPY = {
  "zh-CN": {
    title: "记忆中枢",
    subtitle: "工位、锁、记忆与协作一屏总览，点开任意卡片查看全部",
    refresh: "刷新",
    back: "返回总览",
    expand: "展开",
    escHint: "Esc 返回",
    kpi: {
      desks: "工位",
      running: "执行中",
      locks: "文件锁",
      worktrees: "工作树",
      memories: "近期记忆",
    },
    cards: {
      agents: "活跃代理",
      relations: "会话关系",
      locks: "锁与冲突",
      memory: "最近记忆",
      graph: "协作图谱",
      worktrees: "工作树",
    } satisfies Record<DashCardKey, string>,
    tone: {
      running: "执行中",
      waiting: "等待",
      failed: "失败",
      idle: "闲置",
    } satisfies Record<DeskTone, string>,
    noDesks: "该项目暂无会话",
    noLocks: "当前没有文件锁",
    noMemory: "还没有记忆",
    noGraph: "暂无协作活动",
    noWorktrees: "暂无工作树",
    emptyAgents: "会话按状态排序显示；开始运行后这里会出现工位。",
    emptyRelations: "派生的子会话会挂在父会话下，形成两层缩略关系树。",
    emptyLocks: "代理占用文件时，这里显示文件路径、归属会话和剩余租约。",
    emptyMemory: "记忆存放在项目内；可在此搜索，或展开查看全部条目。",
    emptyGraph: "协作图谱来自 VAULT 的租约与运行记录。",
    emptyWorktrees: "派生的隔离工作树会显示在这里，合并后消失。",
    lockOwner: "会话",
    lockExpired: "已过期",
    lockNoScope: "未记录文件",
    lockNoLease: "租约未记录",
    idle: "暂无动作",
    contested: "争用中",
    contestedCount: "处争用",
    searchPlaceholder: "搜索记忆，回车确认",
    tasks: "任务",
    agents: "代理",
    conflicts: "冲突",
  },
  "en-US": {
    title: "Memory hub",
    subtitle:
      "Desks, locks, memory and collaboration at a glance. Open any card for everything.",
    refresh: "Refresh",
    back: "Back to overview",
    expand: "Expand",
    escHint: "Esc to go back",
    kpi: {
      desks: "Desks",
      running: "Running",
      locks: "Locks",
      worktrees: "Worktrees",
      memories: "Recent memory",
    },
    cards: {
      agents: "Active agents",
      relations: "Session tree",
      locks: "Locks & conflicts",
      memory: "Recent memory",
      graph: "Collaboration graph",
      worktrees: "Worktrees",
    } satisfies Record<DashCardKey, string>,
    tone: {
      running: "running",
      waiting: "waiting",
      failed: "failed",
      idle: "idle",
    } satisfies Record<DeskTone, string>,
    noDesks: "No sessions for this project yet",
    noLocks: "No files are locked",
    noMemory: "No memory yet",
    noGraph: "No VAULT activity yet",
    noWorktrees: "No worktrees",
    emptyAgents: "Sessions sort by state; desks appear here once a run starts.",
    emptyRelations: "Child sessions hang off their parent in a two-level tree.",
    emptyLocks:
      "A desk holding a file shows its path, owning session and lease left.",
    emptyMemory:
      "Memory entries live in the project; search here or open the full list.",
    emptyGraph: "The collaboration graph comes from VAULT leases and runs.",
    emptyWorktrees: "Dispatched worktrees appear here and disappear on merge.",
    lockOwner: "session",
    lockExpired: "expired",
    lockNoScope: "Unrecorded file",
    lockNoLease: "no lease",
    idle: "No activity yet",
    contested: "contested",
    contestedCount: "contested",
    searchPlaceholder: "Search memory, press Enter",
    tasks: "tasks",
    agents: "agents",
    conflicts: "conflicts",
  },
};

type DashCopy = (typeof COPY)["en-US"];

interface WorktreeRow {
  id: string;
  path: string;
  branch?: string;
  status: string;
}

const EMPTY_BOARD: WorkstationBoard = {
  available: false,
  projectId: "",
  desks: [],
};

/** A card preview can receive the same row twice (two runs, one scope). */
function dedupeRows<T>(rows: readonly T[], identity: (row: T) => string): T[] {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const row of rows) {
    const id = identity(row);
    if (seen.has(id)) continue;
    seen.add(id);
    unique.push(row);
  }
  return unique;
}

function loadExpanded(): DashCardKey | undefined {
  try {
    return parseDashCard(window.localStorage.getItem(EXPANDED_KEY));
  } catch {
    return undefined;
  }
}

/** Morph the card into the full view where the browser supports it. */
function withTransition(update: () => void) {
  const doc = document as Document & {
    startViewTransition?: (callback: () => void) => unknown;
  };
  const reduced = window.matchMedia?.(
    "(prefers-reduced-motion: reduce)",
  ).matches;
  if (doc.startViewTransition && !reduced)
    doc.startViewTransition(() => flushSync(update));
  else update();
}

const transitionName = (key: DashCardKey) =>
  ({ viewTransitionName: "memdash-" + key }) as CSSProperties;
export interface MemoryDashboardProps {
  language: Language;
  projectId?: string;
  rootPath?: string;
  copy: {
    workstations: WorkstationPanelCopy;
    memory: MemoryPanelCopy;
    vaultGraph: VaultGraphPanelCopy;
  };
  request: MemoryDashboardRequest;
  onOpenSession?: (sessionId: string) => void;
}

type Source = "board" | "graph" | "memory" | "worktrees";

/**
 * The memory view as a dashboard: a KPI strip over a bento grid of summary
 * cards. Opening a card grows it in place into the full existing panel, so
 * nothing the old stacked page could do is lost.
 */
export function MemoryDashboard({
  language,
  projectId,
  rootPath,
  copy,
  request,
  onOpenSession,
}: MemoryDashboardProps) {
  const text = COPY[language];
  const [expanded, setExpanded] = useState<DashCardKey | undefined>(
    loadExpanded,
  );
  const [board, setBoard] = useState<WorkstationBoard>(EMPTY_BOARD);
  const [graph, setGraph] = useState<VaultGraphInput>(() =>
    normalizeVaultGraph(undefined),
  );
  const [memories, setMemories] = useState<MemoryEntry[]>([]);
  const [worktrees, setWorktrees] = useState<WorktreeRow[]>([]);
  const [errors, setErrors] = useState<Partial<Record<Source, string>>>({});
  const [query, setQuery] = useState("");
  const [now, setNow] = useState(() => Date.now());

  const settle = useCallback(
    async (source: Source, run: () => Promise<void>) => {
      try {
        await run();
        setErrors((current) => ({ ...current, [source]: undefined }));
      } catch (reason) {
        setErrors((current) => ({
          ...current,
          [source]: describeFailure(reason, language),
        }));
      }
    },
    [language],
  );
  const scope = useMemo(() => (projectId ? { projectId } : {}), [projectId]);

  const loadLive = useCallback(async () => {
    await Promise.all([
      settle("board", async () => {
        const value = (await request(
          "workstationBoard",
          scope,
        )) as WorkstationBoard;
        if (value && Array.isArray(value.desks)) setBoard(value);
      }),
      settle("graph", async () => {
        setGraph(
          normalizeVaultGraph(await request("vaultProjectGraph", scope)),
        );
      }),
    ]);
  }, [request, scope, settle]);

  const loadMemory = useCallback(
    (term: string) =>
      settle("memory", async () => {
        const value = await request("searchMemory", {
          query: term.trim(),
          limit: MEMORY_CAP,
          ...scope,
        });
        setMemories(Array.isArray(value) ? (value as MemoryEntry[]) : []);
      }),
    [request, scope, settle],
  );

  const loadWorktrees = useCallback(
    () =>
      settle("worktrees", async () => {
        if (!projectId) return setWorktrees([]);
        const value = await request("listWorktrees", { projectId });
        setWorktrees(
          Array.isArray(value)
            ? (value as WorktreeRow[]).filter((row) => row.status !== "removed")
            : [],
        );
      }),
    [projectId, request, settle],
  );

  const showScience = Boolean(projectId) && !expanded;
  const library = useLoaded(
    useCallback(async () => {
      const res = (await request("sciKbStats", { projectId })) as
        | Partial<SciFederatedKbStats>
        | undefined;
      return res?.combined;
    }, [projectId, request]),
    showScience,
  );
  const runs = useLoaded(
    useCallback(async () => {
      const res = (await request("sciRuns", {
        projectId,
        limit: RUNS_CAP,
      })) as { runs?: unknown[] } | undefined;
      return Array.isArray(res?.runs) ? res.runs.length : 0;
    }, [projectId, request]),
    showScience,
  );
  const pendingReviews = useLoaded(
    useCallback(async () => {
      const res = (await request("sciReviewList", {
        projectId,
      })) as { proposals?: SciReviewProposal[] } | undefined;
      return Array.isArray(res?.proposals)
        ? res.proposals.filter((item) => item?.status === "pending").length
        : 0;
    }, [projectId, request]),
    showScience,
  );
  const science = [library, runs, pendingReviews];
  const failedScience = science.find(({ error }) => error !== undefined);
  const reloadScience = () => {
    for (const part of science) void part.reload();
  };

  const refreshAll = () => {
    void loadLive();
    void loadMemory(query);
    void loadWorktrees();
    if (projectId) reloadScience();
  };

  // The summary polls only while the grid is on screen; the full panels poll
  // on their own once a card is open.
  useEffect(() => {
    if (expanded) return;
    void loadLive();
    const poll = setInterval(() => void loadLive(), POLL_MS);
    return () => clearInterval(poll);
  }, [expanded, loadLive]);

  // Memory and worktrees change rarely; re-read them whenever the grid returns.
  // The query is deliberately untracked so typing does not refetch per key.
  useEffect(() => {
    if (expanded) return;
    void loadMemory(query);
    void loadWorktrees();
  }, [expanded, loadMemory, loadWorktrees]);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(tick);
  }, []);

  useEffect(() => {
    try {
      if (expanded) window.localStorage.setItem(EXPANDED_KEY, expanded);
      else window.localStorage.removeItem(EXPANDED_KEY);
    } catch {
      /* storage disabled: the open card just is not remembered */
    }
  }, [expanded]);

  const open = useCallback(
    (key: DashCardKey | undefined) => withTransition(() => setExpanded(key)),
    [],
  );

  useEffect(() => {
    if (!expanded) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest("input, textarea, select, [contenteditable]")
      )
        return;
      open(undefined);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded, open]);

  const summary = useMemo(() => summarizeBoard(board.desks), [board.desks]);
  const ranked = useMemo(() => rankDesks(board.desks), [board.desks]);
  const tree = useMemo(() => buildMiniTree(board.desks), [board.desks]);
  const locks = useMemo(() => flattenLocks(board.desks), [board.desks]);
  const layout = useMemo(() => buildVaultGraphLayout(graph), [graph]);
  const age = (value: string | undefined) =>
    formatRelativeTime(value, language, now);
  const lease = (expiresAt: string) => {
    const remaining = Date.parse(expiresAt) - now;
    if (!Number.isFinite(remaining)) return text.lockNoLease;
    return remaining > 0 ? formatDuration(remaining) : text.lockExpired;
  };
  // A lock row is a path plus its owning session. Older payloads carry the
  // locked path as `path` while `scope` stays empty, so name the file anyway and
  // never print an empty row.
  const lockRows = useMemo(() => {
    const counters = new Map<string, number>();
    const rows = locks.map((row) => {
      let path = row.scope;
      if (!path) {
        const desk = board.desks.find(
          (item) => item.sessionId === row.sessionId,
        );
        const index = counters.get(row.sessionId) ?? 0;
        counters.set(row.sessionId, index + 1);
        const legacy = desk?.locks[index] as
          | (WorkstationLock & { path?: string })
          | undefined;
        path = legacy?.path ?? "";
      }
      return { ...row, path };
    });
    return dedupeRows(
      rows,
      (row) => row.sessionId + "\u0000" + row.path + "\u0000" + row.deskTitle,
    );
  }, [locks, board.desks]);
  const memoryRows = useMemo(
    () => dedupeRows(memories, (entry) => entry.key + "\u0000" + entry.content),
    [memories],
  );
  const emptyCard = (key: DashCardKey, title: string, description: string) => (
    <EmptyState
      className="memdash-empty-state"
      title={title}
      description={description}
      action={
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => open(key)}
        >
          {text.expand}
        </Button>
      }
    />
  );

  if (expanded)
    return (
      <div className="memdash memdash-expanded memory-dashboard">
        <nav className="memdash-crumbs" aria-label={text.title}>
          <button
            type="button"
            className="memdash-back"
            onClick={() => open(undefined)}
            title={text.escHint}
          >
            <span aria-hidden="true">←</span> {text.back}
          </button>
          <span className="memdash-crumb-sep" aria-hidden="true">
            /
          </span>
          <strong>{text.cards[expanded]}</strong>
          <kbd className="memdash-kbd">Esc</kbd>
        </nav>
        <section className="memdash-full" style={transitionName(expanded)}>
          {expanded === "agents" || expanded === "relations" ? (
            <WorkstationPanel
              language={language}
              copy={copy.workstations}
              projectId={projectId}
              request={request}
              onOpenSession={onOpenSession}
            />
          ) : expanded === "locks" || expanded === "graph" ? (
            <VaultGraphPanel
              language={language}
              copy={copy.vaultGraph}
              projectId={projectId}
              onRequest={request}
            />
          ) : expanded === "memory" ? (
            <MemoryPanel
              copy={copy.memory}
              projectId={projectId}
              entries={memories.map((entry) => ({
                id: entry.id,
                key: entry.key,
                content: entry.content,
                status: entry.status,
                confidence: entry.confidence,
              }))}
              onRequest={request}
            />
          ) : (
            <WorktreePanel
              projectId={projectId}
              rootPath={rootPath}
              language={language}
              request={request}
            />
          )}
        </section>
      </div>
    );
  const boardError = errors.board;
  const kpis: Array<{
    key: DashCardKey;
    label: string;
    value: string;
    note: string;
    tone?: "live" | "alert";
  }> = [
    {
      key: "agents",
      label: text.kpi.desks,
      value: String(summary.desks),
      note: language === "zh-CN" ? "项目内会话" : "sessions in project",
    },
    {
      key: "agents",
      label: text.kpi.running,
      value: String(summary.running),
      note: language === "zh-CN" ? "实时状态" : "live now",
      ...(summary.running > 0 ? { tone: "live" as const } : {}),
    },
    {
      key: "locks",
      label: text.kpi.locks,
      value: String(summary.locks),
      note:
        summary.contested > 0
          ? `${summary.contested} ${text.contestedCount}`
          : language === "zh-CN"
            ? "无争用"
            : "no contention",
      ...(summary.contested > 0 ? { tone: "alert" as const } : {}),
    },
    {
      key: "worktrees",
      label: text.kpi.worktrees,
      value: String(worktrees.length),
      note: language === "zh-CN" ? "隔离工作树" : "isolated checkouts",
    },
    {
      key: "memory",
      label: text.kpi.memories,
      value: cappedCount(memories.length, MEMORY_CAP),
      note: language === "zh-CN" ? "最近 50 条" : "latest 50",
    },
  ];

  return (
    <div className="memdash memory-dashboard">
      <header className="memdash-head">
        <div>
          <h1>{text.title}</h1>
          <p>{text.subtitle}</p>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={refreshAll}
        >
          {text.refresh}
        </Button>
      </header>

      <div className="memdash-kpis">
        {kpis.map((kpi) => (
          <button
            type="button"
            key={kpi.label}
            className={"memdash-kpi" + (kpi.tone ? " " + kpi.tone : "")}
            onClick={() => open(kpi.key)}
          >
            <span className="memdash-kpi-label">
              {kpi.tone && <i className="memdash-dot" aria-hidden="true" />}
              {kpi.label}
            </span>
            <strong className="memdash-kpi-value">{kpi.value}</strong>
            <small>{kpi.note}</small>
          </button>
        ))}
      </div>

      {projectId && (
        <>
          <div
            className="memdash-kpis sci-dash-kpi-bar"
            aria-label={
              language === "zh-CN"
                ? "科研证据与计算总览"
                : "Scientific Research KPIs"
            }
          >
            {[
              {
                label: language === "zh-CN" ? "L0 文献雷达" : "L0 Radar",
                value:
                  typeof library.data?.radar_entries === "number"
                    ? library.data.radar_entries.toLocaleString(language)
                    : undefined,
                note: language === "zh-CN" ? "只读候选" : "read-only pool",
              },
              {
                label: language === "zh-CN" ? "L1 不可变文献" : "L1 Documents",
                value:
                  typeof library.data?.documents === "number"
                    ? library.data.documents.toLocaleString(language)
                    : undefined,
                note:
                  language === "zh-CN" ? "可溯源快照" : "immutable snapshots",
              },
              {
                label: language === "zh-CN" ? "方法论卡片" : "MethodCards",
                value:
                  typeof library.data?.method_cards === "number"
                    ? library.data.method_cards.toLocaleString(language)
                    : undefined,
                note: language === "zh-CN" ? "四元结构索引" : "4-tuple indices",
              },
              {
                label: language === "zh-CN" ? "计算留档" : "Compute Runs",
                value:
                  runs.data === undefined
                    ? undefined
                    : cappedCount(runs.data, RUNS_CAP),
                note: language === "zh-CN" ? "runs/ 审计链" : "archived runs",
              },
              {
                label:
                  language === "zh-CN" ? "待人工签核" : "Pending Sign-offs",
                value: pendingReviews.data?.toString(),
                note:
                  pendingReviews.data === undefined
                    ? ""
                    : pendingReviews.data > 0
                      ? language === "zh-CN"
                        ? "需人工复核"
                        : "human review needed"
                      : language === "zh-CN"
                        ? "已清空"
                        : "clear",
                alert: Boolean(pendingReviews.data),
              },
            ].map((item) => (
              <div
                key={item.label}
                className={"memdash-kpi" + (item.alert ? " alert" : "")}
              >
                <span className="memdash-kpi-label">{item.label}</span>
                <strong className="memdash-kpi-value">
                  {item.value ?? "—"}
                </strong>
                <small>{item.note}</small>
              </div>
            ))}
          </div>
          <LoadFailure
            loaded={{
              error: failedScience?.error,
              loading: science.some(({ loading }) => loading),
              reload: reloadScience,
            }}
            what={language === "zh-CN" ? "科研数据" : "The scientific data"}
            language={language}
          />
        </>
      )}

      <div className="memdash-grid">
        <DashCard
          id="agents"
          title={text.cards.agents}
          count={summary.running + "/" + summary.desks}
          wide
          text={text}
          error={boardError}
          onOpen={open}
        >
          {ranked.length === 0 ? (
            emptyCard("agents", board.reason ?? text.noDesks, text.emptyAgents)
          ) : (
            <ul className="memdash-rows">
              {ranked.slice(0, PREVIEW_ROWS).map((desk) => {
                const tone = deskTone(desk);
                return (
                  <li key={desk.sessionId} className="memdash-agent">
                    <i
                      className={"memdash-dot tone-" + tone}
                      title={text.tone[tone]}
                    />
                    <span className="memdash-agent-main">
                      <strong>{desk.title}</strong>
                      <small>
                        {desk.activity
                          ? (desk.activity.toolName
                              ? desk.activity.toolName + ": "
                              : "") + desk.activity.text
                          : text.idle}
                      </small>
                    </span>
                    <span className="memdash-agent-meta">
                      {desk.isChild && <em>{copy.workstations.child}</em>}
                      <time
                        dateTime={desk.activity?.createdAt ?? desk.updatedAt}
                        title={formatDateTime(
                          desk.activity?.createdAt ?? desk.updatedAt,
                        )}
                      >
                        {age(desk.activity?.createdAt ?? desk.updatedAt)}
                      </time>
                    </span>
                  </li>
                );
              })}
              {ranked.length > PREVIEW_ROWS && (
                <li className="memdash-more">
                  +{ranked.length - PREVIEW_ROWS}
                </li>
              )}
            </ul>
          )}
        </DashCard>

        <DashCard
          id="relations"
          title={text.cards.relations}
          count={String(summary.desks)}
          text={text}
          error={boardError}
          onOpen={open}
        >
          {tree.roots.length === 0 ? (
            emptyCard("relations", text.noDesks, text.emptyRelations)
          ) : (
            <ul className="memdash-tree">
              {tree.roots.map((node) => (
                <TreeNode key={node.sessionId} node={node} text={text} />
              ))}
              {tree.hiddenRoots > 0 && (
                <li className="memdash-more">+{tree.hiddenRoots}</li>
              )}
            </ul>
          )}
        </DashCard>

        <DashCard
          id="locks"
          title={text.cards.locks}
          count={String(lockRows.length)}
          alert={summary.contested > 0}
          text={text}
          error={boardError}
          onOpen={open}
        >
          {lockRows.length === 0 ? (
            emptyCard("locks", text.noLocks, text.emptyLocks)
          ) : (
            <ul className="memdash-rows">
              {lockRows.slice(0, PREVIEW_ROWS).map((lock, index) => (
                <li
                  key={lock.sessionId + "|" + (lock.path || String(index))}
                  className={"memdash-lock" + (lock.contested ? " alert" : "")}
                >
                  <span className="memdash-lock-main">
                    <code title={lock.path || undefined}>
                      {lock.path || text.lockNoScope}
                    </code>
                    <small title={lock.deskTitle}>
                      {text.lockOwner} · {lock.deskTitle}
                    </small>
                  </span>
                  <span className="memdash-lock-ttl">
                    {lock.contested ? text.contested : lease(lock.expiresAt)}
                  </span>
                </li>
              ))}
              {lockRows.length > PREVIEW_ROWS && (
                <li className="memdash-more">
                  +{lockRows.length - PREVIEW_ROWS}
                </li>
              )}
            </ul>
          )}
        </DashCard>
        <DashCard
          id="memory"
          title={text.cards.memory}
          count={cappedCount(memoryRows.length, MEMORY_CAP)}
          text={text}
          error={errors.memory}
          onOpen={open}
        >
          <form
            className="memdash-search"
            onSubmit={(event) => {
              event.preventDefault();
              void loadMemory(query);
            }}
          >
            <input
              aria-label={text.searchPlaceholder}
              placeholder={text.searchPlaceholder}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </form>
          {memoryRows.length === 0 ? (
            emptyCard("memory", text.noMemory, text.emptyMemory)
          ) : (
            <ul className="memdash-rows">
              {memoryRows.slice(0, PREVIEW_ROWS).map((entry) => (
                <li key={entry.id} className="memdash-memory">
                  <strong title={entry.key}>{entry.key}</strong>
                  <small title={entry.content}>{entry.content}</small>
                  <time
                    dateTime={entry.updatedAt}
                    title={formatDateTime(entry.updatedAt)}
                  >
                    {age(entry.updatedAt)}
                  </time>
                </li>
              ))}
            </ul>
          )}
        </DashCard>

        <DashCard
          id="graph"
          title={text.cards.graph}
          count={String(layout.totals.runs)}
          wide
          alert={layout.totals.conflicts > 0}
          text={text}
          error={errors.graph}
          onOpen={open}
        >
          {layout.clusters.length === 0 ? (
            emptyCard("graph", graph.reason ?? text.noGraph, text.emptyGraph)
          ) : (
            <div className="memdash-graph">
              <svg
                viewBox={"0 0 " + layout.width + " " + layout.height}
                preserveAspectRatio="xMidYMid meet"
                aria-hidden="true"
              >
                {layout.lockEdges.map((edge) => (
                  <path
                    key={edge.leaseId}
                    className={
                      "memdash-edge" + (edge.contested ? " alert" : "")
                    }
                    d={`M ${edge.x1} ${edge.y1} Q ${edge.cx} ${edge.cy} ${edge.x2} ${edge.y2}`}
                  />
                ))}
                {layout.clusters.map((cluster) => (
                  <circle
                    key={cluster.taskId}
                    className="memdash-hub"
                    cx={cluster.x}
                    cy={cluster.y}
                    r={cluster.r}
                  />
                ))}
                {layout.runNodes.map((run) => (
                  <circle
                    key={run.id}
                    className={"memdash-run" + (run.live ? " live" : "")}
                    cx={run.x}
                    cy={run.y}
                    r={run.r}
                  />
                ))}
                {layout.scopeNodes.map((scopeNode) => (
                  <circle
                    key={scopeNode.key}
                    className={
                      "memdash-scope" + (scopeNode.contested ? " alert" : "")
                    }
                    cx={scopeNode.x}
                    cy={scopeNode.y}
                    r={scopeNode.r}
                  />
                ))}
              </svg>
              <p className="memdash-graph-legend">
                {layout.totals.tasks} {text.tasks} · {layout.totals.runs}{" "}
                {text.agents} · {layout.totals.conflicts} {text.conflicts}
              </p>
            </div>
          )}
        </DashCard>

        <DashCard
          id="worktrees"
          title={text.cards.worktrees}
          count={String(worktrees.length)}
          text={text}
          error={errors.worktrees}
          onOpen={open}
        >
          {worktrees.length === 0 ? (
            emptyCard("worktrees", text.noWorktrees, text.emptyWorktrees)
          ) : (
            <ul className="memdash-rows">
              {worktrees.slice(0, PREVIEW_ROWS).map((row) => (
                <li key={row.id} className="memdash-worktree">
                  <code>{row.branch ?? "—"}</code>
                  <small title={row.path}>{row.path}</small>
                </li>
              ))}
              {worktrees.length > PREVIEW_ROWS && (
                <li className="memdash-more">
                  +{worktrees.length - PREVIEW_ROWS}
                </li>
              )}
            </ul>
          )}
        </DashCard>
      </div>
    </div>
  );
}
function DashCard({
  id,
  title,
  count,
  wide,
  alert,
  text,
  error,
  onOpen,
  children,
}: {
  id: DashCardKey;
  title: string;
  count: string;
  wide?: boolean;
  alert?: boolean;
  text: DashCopy;
  error?: string;
  onOpen: (key: DashCardKey) => void;
  children: ReactNode;
}) {
  return (
    <section
      className={
        "memdash-card" + (wide ? " wide" : "") + (alert ? " alert" : "")
      }
      style={transitionName(id)}
      aria-label={title}
    >
      <header className="memdash-card-head">
        <h2>
          {title}
          <span className="memdash-card-count">{count}</span>
        </h2>
        <button
          type="button"
          className="memdash-expand"
          onClick={() => onOpen(id)}
          aria-label={text.expand + " " + title}
          title={text.expand}
        >
          ⤢
        </button>
      </header>
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <div className="memdash-card-body">{children}</div>
    </section>
  );
}

function TreeNode({ node, text }: { node: MiniTreeNode; text: DashCopy }) {
  return (
    <li>
      <span className="memdash-tree-node">
        <i
          className={"memdash-dot tone-" + node.tone}
          title={text.tone[node.tone]}
        />
        <span className="memdash-tree-title">{node.title}</span>
        {node.hidden > 0 && (
          <span className="memdash-tree-hidden">+{node.hidden}</span>
        )}
      </span>
      {node.children.length > 0 && (
        <ul>
          {node.children.map((child) => (
            <TreeNode key={child.sessionId} node={child} text={text} />
          ))}
        </ul>
      )}
    </li>
  );
}
