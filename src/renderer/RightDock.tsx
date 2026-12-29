import {
  type CSSProperties,
  Fragment,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { AitlDomain } from "../shared/aitl-contracts.js";
import type {
  AppSnapshot,
  Language,
  Project,
  ProviderConfig,
  RunEvent,
  RunSummary,
} from "../shared/contracts.js";
import type { SciSolveReportListItem } from "../shared/sci-report-contracts.js";
import { AppIcon, type AppIconName } from "./AppIcons";
import { ArtifactPanel } from "./ArtifactPanel";
import { AitlSwarmPanel } from "./aitl/AitlSwarmPanel";
import { BrowserPanel } from "./BrowserPanel";
import { isImeComposingKeyEvent } from "./composition";
import type { DockFocusHint, PanelActivityState } from "./dockOrchestrator";
import { FileExplorer } from "./FileExplorer";
import {
  formatDuration,
  formatRelativeTime,
  formatTokens,
  runTone,
} from "./format";
import { MessageContentReader } from "./MessageContentReader";
import { PullRequestPanel } from "./PullRequestPanel";
import {
  DOCK_MIN_WIDTH,
  DOCK_PANEL_ORDER,
  DOCK_RAIL_DIVIDER_BEFORE,
  type DockPanelId,
  dockMaxWidth,
  dockPanelLabel,
  dockWindowDelta,
} from "./rightDockState";
import { ComputeAuditPanel } from "./sci/ComputeAuditPanel";
import { LiteraturePanel } from "./sci/LiteraturePanel";
import type { Loaded } from "./sci/libraryData";
import { ReportPanel } from "./sci/ReportPanel";
import { ReviewSignoffPanel } from "./sci/ReviewSignoffPanel";
import { TerminalPanel } from "./TerminalPanel";
import { Button, EmptyState, useConfirm } from "./ui/index";
import { describeFailure } from "./ui/TechnicalErrorDetails";
import { useSessionHistory } from "./useSessionHistory";

const GROWN_KEY = "tsunami_right_dock_window_grown";

function readGrown(): number {
  try {
    return Math.max(0, Number(localStorage.getItem(GROWN_KEY)) || 0);
  } catch {
    return 0;
  }
}

export type DockRequest = (
  method: string,
  params?: Record<string, unknown>,
  options?: import("../shared/request-policy.js").HostRequestOptions,
) => Promise<unknown>;

export interface RightDockProps {
  activePanel?: DockPanelId;
  onPanelChange: (panel: DockPanelId | undefined) => void;
  onClose: () => void;
  width: number;
  onWidthChange: (width: number) => void;
  isNarrow: boolean;
  projectId?: string;
  sessionId?: string;
  project?: Project;
  snapshot?: AppSnapshot;
  language: Language;
  request: DockRequest;
  subscribe: (listener: (event: RunEvent) => void) => () => void;
  onChatSend?: (prompt: string) => Promise<boolean>;
  /** Insert text into the main Composer draft & focus textarea (instead of immediate send). */
  onInsertPrompt?: (text: string) => void;
  chatDisabled?: boolean;
  /** Open a sub-agent's child session in the main view. */
  onOpenSession?: (sessionId: string) => void;
  /** Whether the dock automatically opens matching panels when the agent calls tools. */
  autoFollowTools?: boolean;
  onAutoFollowChange?: (enabled: boolean) => void;
  /** Live per-panel activity states (running / updated / attention). */
  panelActivities?: Partial<Record<DockPanelId, PanelActivityState>>;
  /** Optional numeric badges per panel (e.g. pending review sign-offs). */
  panelCounts?: Partial<Record<DockPanelId, number>>;
  /** Deep-link / auto-reveal focus target inside the active panel. */
  focusHint?: DockFocusHint;
  onPendingReviewsChange?: (count: number) => void;
  /** The solve reports of the project, and which of them the report panel shows. */
  reports?: Loaded<SciSolveReportListItem[]>;
  reportId?: string;
  /** Active non-terminal Goal ID of the project, linked when launching an AITL Swarm. */
  goalId?: string;
  /** Configured providers for AITL layered model routing (defaults to `snapshot?.providers`). */
  providers?: ProviderConfig[];
  /** Monotonic sequence incremented after HITL interaction replies to refresh Swarm state. */
  swarmRefreshSeq?: number;
  onReportChange?: (reportId: string) => void;
  reportExpanded?: boolean;
  onReportExpandedChange?: (expanded: boolean) => void;
  onOpenSourceBlock?: (blockId: string) => void;
  onOpenRun?: (runId: string) => void;
  /** Previous panel to offer a quick Back button after deep-linking. */
  previousPanel?: DockPanelId;
  onBackPanel?: () => void;
  /** Monotonic sequence incremented on explicit user-initiated dock open/resize. */
  userWindowGrowSeq?: number;
  /** Notify parent that the user interacted inside the dock (starts auto-switch cooldown). */
  onUserInteract?: () => void;
  swarmDraft?: { objective?: string; domain?: AitlDomain; launchSeq?: number };
  swarmDefaultDomain?: AitlDomain;
}

const ICONS: Record<DockPanelId, AppIconName> = {
  chat: "chat",
  report: "fileText",
  literature: "bookOpen",
  compute: "functionSquare",
  reviews: "shieldCheck",
  terminal: "terminal",
  files: "files",
  browser: "browser",
  changes: "changes",
  "pull-requests": "gitBranch",
  runs: "runs",
  swarm: "layers",
  agents: "agents",
  artifacts: "artifacts",
};

/** Session status → localized label; run-only values fall back to the run copy. */
const SESSION_STATUS_COPY: Record<string, readonly [string, string]> = {
  idle: ["空闲", "Idle"],
  running: ["运行中", "Running"],
  waiting: ["等待中", "Waiting"],
  completed: ["已完成", "Completed"],
  failed: ["失败", "Failed"],
  cancelled: ["已取消", "Cancelled"],
};

function sessionStatusLabel(status: string, zh: boolean): string {
  return (
    SESSION_STATUS_COPY[status]?.[zh ? 0 : 1] ?? runStatusLabel(status, zh)
  );
}

/** Elapsed milliseconds for a run, deriving it when the Host omits the field. */
function runElapsed(run: RunSummary, now = Date.now()): number {
  if (typeof run.durationMs === "number") return run.durationMs;
  const start = Date.parse(run.startedAt);
  if (!Number.isFinite(start)) return 0;
  const live = ["queued", "running", "waiting"].includes(run.status);
  const end = run.endedAt ? Date.parse(run.endedAt) : live ? now : undefined;
  if (end === undefined || !Number.isFinite(end)) return 0;
  return Math.max(0, end - start);
}

/** Empty state with the shared rule: icon, one sentence, one action. */
function DockEmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: AppIconName;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="dock-empty">
      <span className="dock-empty-icon" aria-hidden="true">
        <AppIcon name={icon} size={18} />
      </span>
      <EmptyState title={title} description={description} action={action} />
    </div>
  );
}

function DefaultChat({
  language,
  sessionId,
  snapshot,
  onSend,
  disabled,
  request,
  projectId,
  onOpenPanel,
}: {
  request: DockRequest;
  projectId?: string;
  language: Language;
  sessionId?: string;
  snapshot?: AppSnapshot;
  onSend?: (prompt: string) => Promise<boolean>;
  disabled?: boolean;
  onOpenPanel?: (panel: DockPanelId) => void;
}) {
  const zh = language === "zh-CN";
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [draftError, setDraftError] = useState<string>();
  const storedDraft = (id: string) => {
    try {
      return (
        localStorage.getItem(
          "tsunami.dockDraft.v1:" + encodeURIComponent(id),
        ) ?? ""
      );
    } catch {
      return "";
    }
  };
  const draft = sessionId ? (drafts[sessionId] ?? storedDraft(sessionId)) : "";
  const setDraft = (value: string, expected?: string) => {
    if (!sessionId) return;
    setDrafts((current) => {
      if (
        expected !== undefined &&
        (current[sessionId] ?? storedDraft(sessionId)).trim() !== expected
      )
        return current;
      const next = { ...current, [sessionId]: value };
      try {
        localStorage.setItem(
          "tsunami.dockDraft.v1:" + encodeURIComponent(sessionId),
          value,
        );
        setDraftError(undefined);
      } catch (error) {
        setDraftError(String(error));
      }
      return next;
    });
  };
  const [sending, setSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const history = useSessionHistory(
    request,
    projectId,
    sessionId,
    snapshot?.messages,
  );
  const messages = history.items.filter(
    (message) =>
      message.sessionId === sessionId &&
      (message.role === "user" ||
        (message.role === "assistant" && !message.toolState)),
  );
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages.length, sessionId]);
  const session = snapshot?.sessions?.find((item) => item.id === sessionId);
  const sessionRuns = (snapshot?.runs ?? []).filter(
    (run) => run.sessionId === sessionId,
  );
  const latestRun = [...sessionRuns].sort((a, b) =>
    b.startedAt.localeCompare(a.startedAt),
  )[0];
  const status = session?.status ?? latestRun?.status ?? "idle";
  const hasRuns = sessionRuns.length > 0;
  const elapsed = sessionRuns.reduce(
    (total, run) => total + runElapsed(run),
    0,
  );
  const tokens = sessionRuns.reduce(
    (total, run) => total + (run.tokens ?? 0),
    0,
  );
  const changes = latestRun?.changes ?? [];
  const added = changes.reduce((total, change) => total + change.added, 0);
  const removed = changes.reduce((total, change) => total + change.removed, 0);
  const recentStart = Math.max(0, messages.length - 3);
  const send = async () => {
    const prompt = draft.trim();
    if (!prompt || !onSend || disabled || sending) return;
    setSending(true);
    try {
      if (await onSend(prompt)) setDraft("", prompt);
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="dock-chat">
      <div className="dock-chat-overview">
        <div className="dock-chat-overview-head">
          <span className="dock-status" data-tone={runTone(status)}>
            <span className={`status-pill ${status}`} aria-hidden="true" />
            {sessionStatusLabel(status, zh)}
          </span>
          <span className="dock-chat-overview-metrics">
            <span title={zh ? "累计耗时" : "Total elapsed"}>
              {hasRuns ? formatDuration(elapsed) : "—"}
            </span>
            <span title="tokens">
              {hasRuns ? `${formatTokens(tokens)} tokens` : "—"}
            </span>
          </span>
        </div>
        <span className="dock-chat-subtitle">
          {zh ? "当前会话 · 最近动态" : "Current session · recent activity"}
        </span>
        {changes.length > 0 ? (
          <button
            type="button"
            className="dock-chat-changes"
            title={zh ? "查看变更" : "View changes"}
            onClick={() => onOpenPanel?.("changes")}
          >
            <AppIcon name="changes" size={13} />
            <span>
              {zh
                ? `本轮 ${changes.length} 个文件`
                : `${changes.length} files changed`}
            </span>
            <em className="dock-diff-add">+{added}</em>
            <em className="dock-diff-del">−{removed}</em>
            <AppIcon name="chevronRight" size={12} />
          </button>
        ) : (
          <span className="dock-chat-nochanges">
            {zh ? "本轮暂无文件改动" : "No file changes this turn"}
          </span>
        )}
      </div>
      <div
        className="dock-chat-messages"
        ref={scrollRef}
        role="log"
        aria-label={zh ? "侧边聊天记录" : "Side chat transcript"}
      >
        {history.phase !== "ready" && (
          <div
            className="dock-chat-status"
            role={history.error ? "alert" : "status"}
          >
            <span>
              {history.error
                ? describeFailure(history.error, language)
                : zh
                  ? "正在加载记录…"
                  : "Loading history…"}
            </span>
            {history.error && (
              <button
                type="button"
                className="dock-text-button"
                onClick={() => history.loadMore()}
              >
                {zh ? "重试" : "Retry"}
              </button>
            )}
          </div>
        )}
        {history.hasMore && (
          <button
            type="button"
            className="dock-chat-more"
            disabled={history.phase === "loading"}
            onClick={() => history.loadMore()}
          >
            {zh ? "加载更早记录" : "Load earlier"}
          </button>
        )}
        {messages.length > 3 && (
          <span className="dock-chat-group">
            {zh
              ? `更早的 ${messages.length - 3} 条`
              : `${messages.length - 3} earlier`}
          </span>
        )}
        {messages.map((message, index) => (
          <Fragment key={message.id}>
            {messages.length > 3 && index === recentStart && (
              <span className="dock-chat-group">
                {zh ? "最近 3 条" : "Latest 3"}
              </span>
            )}
            <div className={`dock-chat-message ${message.role}`}>
              <div className="dock-chat-line">
                <span className="dock-chat-role">
                  {message.role === "user" ? (zh ? "你" : "You") : "TSUNAMI"}
                </span>
                <span className="dock-chat-text" title={message.text}>
                  {message.text}
                </span>
                <time className="dock-chat-time" dateTime={message.createdAt}>
                  {formatRelativeTime(message.createdAt, language)}
                </time>
              </div>
              {projectId && (
                <MessageContentReader
                  message={message}
                  projectId={projectId}
                  language={language}
                  request={request}
                  onRefresh={() => void history.reload()}
                />
              )}
            </div>
          </Fragment>
        ))}
        {messages.length === 0 && history.phase === "ready" && (
          <div className="dock-chat-empty">
            <AppIcon name="chat" size={18} />
            <strong>{zh ? "暂无消息" : "No messages"}</strong>
            <p>
              {zh
                ? "在下方继续发送，会从当前会话接着执行。"
                : "Send below to continue this session."}
            </p>
          </div>
        )}
      </div>
      <div className="dock-chat-composer">
        {draftError && (
          <div className="dock-chat-draft-error" role="alert">
            {draftError}
          </div>
        )}
        <div className="dock-chat-composer-head">
          <span>{zh ? "继续发送到当前会话" : "Continue this session"}</span>
          <kbd>{zh ? "Enter 发送" : "Enter to send"}</kbd>
        </div>
        <div className="dock-chat-composer-row">
          <textarea
            aria-label={zh ? "侧边聊天消息" : "Side chat message"}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !isImeComposingKeyEvent(event.nativeEvent)
              ) {
                event.preventDefault();
                void send();
              }
            }}
            disabled={!sessionId || disabled}
            rows={1}
          />
          <button
            type="button"
            className="dock-chat-send"
            aria-label={zh ? "发送侧边聊天消息" : "Send side chat message"}
            title={zh ? "发送" : "Send"}
            onClick={() => void send()}
            disabled={!draft.trim() || !sessionId || disabled || sending}
          >
            <AppIcon name="send" size={15} />
          </button>
        </div>
      </div>
    </div>
  );
}

function ChangesPanel({
  projectId,
  language,
  request,
  sessionId,
  snapshot,
}: {
  projectId?: string;
  sessionId?: string;
  snapshot?: AppSnapshot;
  language: Language;
  request: DockRequest;
}) {
  const [detail, setDetail] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const zh = language === "zh-CN";
  const latestRun = snapshot?.runs.find(
    (run) => run.sessionId === sessionId && run.changes !== undefined,
  );

  useEffect(() => {
    if (!projectId) {
      setDetail("");
      return;
    }
    let active = true;
    setLoading(true);
    void request("gitDiff", { projectId })
      .then((value) => {
        if (active)
          setDetail(
            typeof value === "string" ? value : JSON.stringify(value, null, 2),
          );
      })
      .catch((reason) => {
        if (active) setDetail(describeFailure(reason, language));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [projectId, request, latestRun?.endedAt, reloadToken, language]);

  const reload = () => setReloadToken((token) => token + 1);
  const changes = latestRun?.changes ?? [];

  return (
    <div className="dock-panel-body dock-scroll">
      {!projectId ? (
        <DockEmptyState
          icon="changes"
          title={zh ? "选择项目后查看变更" : "Select a project to view changes"}
          description={
            zh
              ? "变更面板会对比工作区与最近一次提交。"
              : "Changes compares the working tree with the last commit."
          }
        />
      ) : loading ? (
        <div className="panel-loading">
          <span className="spinner" />
        </div>
      ) : (
        <>
          {changes.length > 0 && (
            <div className="dock-changes-summary">
              <div className="dock-changes-head">
                <strong>
                  {zh
                    ? `最近一轮 · ${changes.length} 个文件`
                    : `Latest turn · ${changes.length} files`}
                </strong>
                <button
                  type="button"
                  className="dock-text-button"
                  onClick={reload}
                >
                  {zh ? "刷新" : "Refresh"}
                </button>
              </div>
              {changes.map((change) => (
                <div key={change.path} className="dock-run-change">
                  <span title={change.path}>{change.path}</span>
                  <em className="dock-diff-add">+{change.added}</em>
                  <em className="dock-diff-del">−{change.removed}</em>
                </div>
              ))}
            </div>
          )}
          <WorkingTreeDiff
            text={detail}
            language={language}
            onReload={reload}
          />
        </>
      )}
    </div>
  );
}

interface DiffLine {
  text: string;
  kind: "ctx" | "add" | "del" | "hunk" | "meta";
  oldNo?: number;
  newNo?: number;
}

interface WorkingTreeFile {
  path: string;
  added: number;
  removed: number;
  lines: DiffLine[];
}

/** Splits `git diff` output into per-file sections. Non-diff text yields []. */
function splitWorkingTreeDiff(text: string): WorkingTreeFile[] {
  const files: WorkingTreeFile[] = [];
  let current: WorkingTreeFile | undefined;
  let oldNo = 0;
  let newNo = 0;
  for (const line of text.split("\n")) {
    const header = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (header) {
      current = {
        path: header[2] ?? header[1] ?? "",
        added: 0,
        removed: 0,
        lines: [],
      };
      oldNo = 0;
      newNo = 0;
      files.push(current);
      continue;
    }
    if (!current) continue;
    if (
      /^(index |--- |\+\+\+ |new file mode|deleted file mode|similarity |rename )/.test(
        line,
      )
    )
      continue;
    if (line.startsWith("@@")) {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (hunk) {
        oldNo = Number(hunk[1]);
        newNo = Number(hunk[2]);
      }
      current.lines.push({ text: line, kind: "hunk" });
      continue;
    }
    if (line.startsWith("+")) {
      current.added += 1;
      current.lines.push({ text: line, kind: "add", newNo: newNo++ });
      continue;
    }
    if (line.startsWith("-")) {
      current.removed += 1;
      current.lines.push({ text: line, kind: "del", oldNo: oldNo++ });
      continue;
    }
    if (line.startsWith("\\")) {
      current.lines.push({ text: line, kind: "meta" });
      continue;
    }
    current.lines.push({
      text: line,
      kind: "ctx",
      oldNo: oldNo++,
      newNo: newNo++,
    });
  }
  return files;
}

function WorkingTreeDiff({
  text,
  language,
  onReload,
}: {
  text: string;
  language: Language;
  onReload?: () => void;
}) {
  const zh = language === "zh-CN";
  const trimmed = text.trim();
  const files = splitWorkingTreeDiff(text);
  if (!trimmed || (files.length === 0 && trimmed.startsWith("{")))
    return (
      <DockEmptyState
        icon="check"
        title={zh ? "工作区是干净的" : "Working tree is clean"}
        description={
          zh
            ? "代理修改文件后，未提交的改动会显示在这里。"
            : "Uncommitted edits appear here after the agent changes files."
        }
        action={
          onReload ? (
            <Button size="sm" variant="secondary" onClick={onReload}>
              {zh ? "刷新" : "Refresh"}
            </Button>
          ) : undefined
        }
      />
    );
  if (/not a git repository/i.test(trimmed))
    return (
      <DockEmptyState
        icon="gitBranch"
        title={
          zh
            ? "这个项目还不是 Git 仓库"
            : "This project is not a Git repository"
        }
        description={
          zh
            ? "在源代码管理中初始化仓库后即可查看改动。"
            : "Initialize a repository from Source Control to track changes."
        }
      />
    );
  if (files.length === 0) return <pre className="panel-output">{text}</pre>;
  return (
    <div className="dock-diff">
      {files.map((file) => (
        <details
          className="dock-diff-file"
          key={file.path}
          open={files.length <= 3}
        >
          <summary>
            <span className="dock-diff-chevron" aria-hidden="true">
              <AppIcon name="chevronRight" size={12} />
            </span>
            <span className="dock-diff-path" title={file.path}>
              {file.path}
            </span>
            <span className="dock-diff-stat">
              <em className="add">+{file.added}</em>
              <em className="del">−{file.removed}</em>
            </span>
          </summary>
          <div className="dock-diff-scroll">
            <pre className="dock-diff-lines">
              {file.lines.map((line, index) => (
                <span key={index} className={`dock-diff-line ${line.kind}`}>
                  <span className="dock-diff-no" aria-hidden="true">
                    {line.oldNo ?? ""}
                  </span>
                  <span className="dock-diff-no" aria-hidden="true">
                    {line.newNo ?? ""}
                  </span>
                  <span className="dock-diff-code">{line.text || " "}</span>
                </span>
              ))}
            </pre>
          </div>
        </details>
      ))}
    </div>
  );
}

const RUN_STATUS_COPY: Record<string, readonly [string, string]> = {
  queued: ["排队中", "Queued"],
  running: ["运行中", "Running"],
  waiting: ["等待中", "Waiting"],
  succeeded: ["已完成", "Succeeded"],
  failed: ["失败", "Failed"],
  cancelled: ["已取消", "Cancelled"],
  interrupted: ["已中断", "Interrupted"],
  unknown: ["未知", "Unknown"],
};

/** Localized label for a run status; unknown values fall back to the raw value. */
function runStatusLabel(status: string, zh: boolean): string {
  const copy = RUN_STATUS_COPY[status];
  if (!copy) return status;
  return zh ? copy[0] : copy[1];
}

function RunsPanel({
  snapshot,
  language,
  onOpenSession,
  onOpenPanel,
}: {
  snapshot?: AppSnapshot;
  language: Language;
  onOpenSession?: (sessionId: string) => void;
  onOpenPanel?: (panel: DockPanelId) => void;
}) {
  const zh = language === "zh-CN";
  const runs = [...(snapshot?.runs ?? [])].sort((a, b) =>
    b.startedAt.localeCompare(a.startedAt),
  );
  const sessions = snapshot?.sessions ?? [];
  const running = runs.filter((run) => run.status === "running").length;
  const failed = runs.filter((run) => run.status === "failed").length;
  const sessionTitle = (sessionId: string) =>
    sessions.find((item) => item.id === sessionId)?.title ??
    (zh ? "未知会话" : "Unknown session");
  return (
    <div className="dock-panel-body dock-scroll">
      <div
        className="dock-summary"
        role="group"
        aria-label={zh ? "运行汇总" : "Run summary"}
      >
        <div className="dock-metric">
          <span>{zh ? "运行数" : "Runs"}</span>
          <strong>{runs.length}</strong>
        </div>
        <div className="dock-metric" data-tone={running > 0 ? "running" : ""}>
          <span>{zh ? "运行中" : "Running"}</span>
          <strong>{running}</strong>
        </div>
        <div className="dock-metric" data-tone={failed > 0 ? "error" : ""}>
          <span>{zh ? "失败" : "Failed"}</span>
          <strong>{failed}</strong>
        </div>
      </div>
      {runs.length === 0 ? (
        <DockEmptyState
          icon="runs"
          title={zh ? "暂无运行记录" : "No runs yet"}
          description={
            zh
              ? "在对话里发送任务后，每次运行都会出现在这里。"
              : "Runs appear here after you send a task in a conversation."
          }
          action={
            onOpenPanel ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => onOpenPanel("chat")}
              >
                {zh ? "回到对话" : "Go to chat"}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="dock-card-list" role="list">
          {runs.slice(0, 20).map((run) => {
            const changes = run.changes ?? [];
            const elapsed = runElapsed(run);
            return (
              <article
                className="dock-card dock-run-card"
                role="listitem"
                key={run.id}
              >
                <div className="dock-card-head">
                  <span className="dock-status" data-tone={runTone(run.status)}>
                    <span
                      className={`status-pill ${run.status}`}
                      aria-hidden="true"
                    />
                    {runStatusLabel(run.status, zh)}
                  </span>
                  <time className="dock-card-time" dateTime={run.startedAt}>
                    {formatRelativeTime(run.startedAt, language)}
                  </time>
                </div>
                <button
                  type="button"
                  className="dock-card-title"
                  title={zh ? "打开所属会话" : "Open session"}
                  onClick={() => onOpenSession?.(run.sessionId)}
                >
                  {sessionTitle(run.sessionId)}
                  <AppIcon name="chevronRight" size={12} />
                </button>
                <div className="dock-card-meta">
                  <span className="dock-card-model">
                    {run.model ?? run.provider ?? "—"}
                  </span>
                  <span>{formatTokens(run.tokens)} tokens</span>
                  <span>{formatDuration(elapsed)}</span>
                  {changes.length > 0 && (
                    <span>
                      {zh
                        ? `${changes.length} 个文件`
                        : `${changes.length} files`}
                    </span>
                  )}
                </div>
                {changes.length > 0 && onOpenPanel && (
                  <button
                    type="button"
                    className="dock-card-link"
                    onClick={() => onOpenPanel("changes")}
                  >
                    {zh ? "查看变更" : "View changes"}
                    <AppIcon name="chevronRight" size={12} />
                  </button>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Sub-agents launched by the current conversation. Child sessions are hidden
 * from the project tree, so this is where the user reaches them.
 */
export function AgentsPanel({
  sessionId,
  snapshot,
  language,
  request,
  onOpenSession,
  onOpenPanel,
}: {
  sessionId?: string;
  snapshot?: AppSnapshot;
  language: Language;
  request: DockRequest;
  onOpenSession?: (sessionId: string) => void;
  onOpenPanel?: (panel: DockPanelId) => void;
}) {
  const zh = language === "zh-CN";
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const children = (snapshot?.sessions ?? []).filter(
    (item) => sessionId && item.parentSessionId === sessionId,
  );
  const latestRun = (childId: string) =>
    (snapshot?.runs ?? [])
      .filter((run) => run.sessionId === childId)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  const act = async (
    method: "mergeAgent" | "discardAgent",
    childId: string,
    childTitle?: string,
  ) => {
    if (!sessionId) return;
    if (method === "discardAgent") {
      const ok = await confirm({
        title: zh
          ? `丢弃子代理「${childTitle || childId}」的改动？`
          : `Discard changes from "${childTitle || childId}"?`,
        description: zh
          ? "子代理工作树中的未合并修改将被永久删除，无法恢复。"
          : "Unmerged edits in the sub-agent worktree will be permanently deleted and cannot be recovered.",
        danger: true,
        confirmLabel: zh ? "丢弃" : "Discard",
        cancelLabel: zh ? "取消" : "Cancel",
      });
      if (!ok) return;
    }
    // Host addresses sub-agents by agentId; the child session maps to it there.
    setBusy(childId);
    setError(undefined);
    try {
      const result = (await request(method, {
        parentSessionId: sessionId,
        childSessionId: childId,
      })) as {
        merged?: boolean;
        reason?: string;
        conflicts?: string[];
        cleanupWarning?: string;
      };
      if (result?.merged === true && result.cleanupWarning)
        setError(
          `${zh ? "已合并，清理待处理" : "Merged; cleanup pending"}: ${result.cleanupWarning}`,
        );
      if (result?.merged === false)
        setError(
          [result.reason, ...(result.conflicts ?? [])]
            .filter(Boolean)
            .join(" · "),
        );
    } catch (caught) {
      setError(describeFailure(caught, language));
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <div className="dock-panel-body dock-scroll">
      {confirmDialog}
      {error && (
        <p className="multi-agent-error" role="alert">
          {error}
        </p>
      )}
      {children.length === 0 ? (
        <DockEmptyState
          icon="agents"
          title={
            zh ? "这个对话还没有子代理" : "No sub-agents in this conversation"
          }
          description={
            zh
              ? "让 TSUNAMI 拆分任务后，子代理会话与合并入口会出现在这里。"
              : "Ask TSUNAMI to split a task and sub-agent sessions appear here."
          }
          action={
            onOpenPanel ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => onOpenPanel("chat")}
              >
                {zh ? "回到对话" : "Go to chat"}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="dock-card-list" role="list">
          {children.map((child) => {
            const run = latestRun(child.id);
            const status =
              run?.status ??
              (child.status === "running" ? "running" : "queued");
            const finished = !["queued", "running", "waiting"].includes(status);
            return (
              <article
                className="dock-card dock-agent-card"
                role="listitem"
                key={child.id}
              >
                <div className="dock-card-head">
                  <span className="dock-status" data-tone={runTone(status)}>
                    <span
                      className={`status-pill ${status}`}
                      aria-hidden="true"
                    />
                    {runStatusLabel(status, zh)}
                  </span>
                  <time
                    className="dock-card-time"
                    dateTime={run?.startedAt ?? child.updatedAt}
                  >
                    {formatRelativeTime(
                      run?.startedAt ?? child.updatedAt,
                      language,
                    )}
                  </time>
                </div>
                <button
                  type="button"
                  className="dock-card-title"
                  title={zh ? "打开子代理会话" : "Open sub-agent session"}
                  onClick={() => onOpenSession?.(child.id)}
                >
                  <strong>{child.title}</strong>
                  <AppIcon name="external" size={12} />
                </button>
                <div className="dock-card-meta">
                  {run ? (
                    <>
                      <span className="dock-card-model">
                        {run.model ?? run.provider ?? "—"}
                      </span>
                      <span>{formatTokens(run.tokens)} tokens</span>
                      <span>{formatDuration(runElapsed(run))}</span>
                    </>
                  ) : (
                    <span>{zh ? "尚未开始运行" : "Not started yet"}</span>
                  )}
                </div>
                {finished && (
                  <div className="dock-card-actions">
                    {status === "succeeded" && (
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={busy === child.id}
                        onClick={() => void act("mergeAgent", child.id)}
                      >
                        {zh ? "合并" : "Merge"}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="dock-danger-action"
                      disabled={busy === child.id}
                      onClick={() =>
                        void act("discardAgent", child.id, child.title)
                      }
                    >
                      {zh ? "丢弃" : "Discard"}
                    </Button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function RightDock({
  activePanel,
  onPanelChange,
  onClose,
  width,
  onWidthChange,
  isNarrow,
  projectId,
  sessionId,
  project,
  snapshot,
  language,
  request,
  subscribe,
  onChatSend,
  onInsertPrompt,
  chatDisabled,
  onOpenSession,
  autoFollowTools = true,
  onAutoFollowChange,
  panelActivities,
  panelCounts,
  focusHint,
  onPendingReviewsChange,
  reports,
  reportId,
  goalId,
  providers,
  swarmRefreshSeq = 0,
  onReportChange,
  reportExpanded,
  onReportExpandedChange,
  onOpenSourceBlock,
  onOpenRun,
  previousPanel,
  onBackPanel,
  userWindowGrowSeq = 0,
  onUserInteract,
  swarmDraft,
  swarmDefaultDomain,
}: RightDockProps) {
  const docked = Boolean(activePanel) && !isNarrow;
  const [dragEndToken, setDragEndToken] = useState(0);
  // Keep visited panels mounted (hidden via CSS) so switching panels never
  // discards open PDF pages, search results, XTerm buffers, or drafts.
  const [visitedPanels, setVisitedPanels] = useState<DockPanelId[]>(() =>
    activePanel ? [activePanel] : [],
  );
  useEffect(() => {
    if (!activePanel) return;
    setVisitedPanels((current) =>
      current.includes(activePanel) ? current : [...current, activePanel],
    );
  }, [activePanel]);

  // Dock width the window size currently accounts for, and how many pixels
  // the window was actually widened for the dock (persisted so a restart
  // with the dock open doesn't widen the window a second time).
  const accountedRef = useRef(docked ? width : 0);
  const grownRef = useRef(docked ? readGrown() : 0);
  const draggingRef = useRef(false);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const swarmListenersRef = useRef(new Set<(event: RunEvent) => void>());
  const subscribeSwarm = useCallback(
    (listener: (event: RunEvent) => void) => {
      swarmListenersRef.current.add(listener);
      const unsub = subscribe((event) => {
        if (event.type === "interaction.answered") {
          listener({ ...event, type: "aitl.interaction.answered" });
          return;
        }
        listener(event);
      });
      return () => {
        swarmListenersRef.current.delete(listener);
        unsub();
      };
    },
    [subscribe],
  );
  useEffect(() => {
    if (swarmRefreshSeq <= 0) return;
    const synthetic: RunEvent = {
      eventId: `aitl-hitl-refresh-${swarmRefreshSeq}`,
      sequence: swarmRefreshSeq,
      timestamp: new Date().toISOString(),
      schemaVersion: 1,
      projectId,
      sessionId,
      type: "aitl.interaction.answered",
      payload: {},
    };
    for (const listener of swarmListenersRef.current) listener(synthetic);
  }, [swarmRefreshSeq, projectId, sessionId]);
  const userGrowIntentRef = useRef(false);
  const lastUserGrowSeqRef = useRef(userWindowGrowSeq);
  const [isResizing, setIsResizing] = useState(false);
  const narrowRef = useRef(isNarrow);
  const windowQueue = useRef<Promise<unknown>>(Promise.resolve());

  // Rail scroll fade indicators & portal tooltip (avoids `.right-dock { overflow: hidden }` clipping)
  const railRef = useRef<HTMLElement | null>(null);
  const [railScrollState, setRailScrollState] = useState({
    top: false,
    bottom: false,
  });
  const [portalTooltip, setPortalTooltip] = useState<{
    text: string;
    top: number;
    left: number;
  } | null>(null);

  const updateRailScrollState = useCallback(() => {
    const el = railRef.current;
    if (!el) return;
    const top = el.scrollTop > 4;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 4;
    setRailScrollState((prev) =>
      prev.top === top && prev.bottom === bottom ? prev : { top, bottom },
    );
  }, []);

  useEffect(() => {
    const el = railRef.current;
    if (!el) return;
    updateRailScrollState();
    const onScroll = () => {
      updateRailScrollState();
      setPortalTooltip(null);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(updateRailScrollState)
        : undefined;
    ro?.observe(el);
    window.addEventListener("resize", updateRailScrollState);
    return () => {
      el.removeEventListener("scroll", onScroll);
      ro?.disconnect();
      window.removeEventListener("resize", updateRailScrollState);
    };
  }, [updateRailScrollState]);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (userWindowGrowSeq !== lastUserGrowSeqRef.current) {
      lastUserGrowSeqRef.current = userWindowGrowSeq;
      userGrowIntentRef.current = true;
    }
    const next = docked ? width : 0;
    if (draggingRef.current) return;
    if (narrowRef.current !== isNarrow) {
      // Layout mode flipped because the window itself was resized; adopt
      // the new state without resizing the window again.
      narrowRef.current = isNarrow;
      accountedRef.current = next;
      if (!docked) grownRef.current = 0;
      userGrowIntentRef.current = false;
      return;
    }
    const accounted = accountedRef.current;
    if (next === accounted) {
      userGrowIntentRef.current = false;
      return;
    }
    const shouldResizeWindow = userGrowIntentRef.current;
    userGrowIntentRef.current = false;
    accountedRef.current = next;
    // Never grow/stretch the OS window on automated tool reveals.
    if (!shouldResizeWindow) return;
    const grow = window.tsunami?.growWindowRight;
    if (!grow) return;
    windowQueue.current = windowQueue.current.then(async () => {
      const delta = dockWindowDelta(accounted, next, grownRef.current);
      if (delta === 0) return;
      const applied = await grow(delta).catch(() => 0);
      grownRef.current = Math.max(0, grownRef.current + applied);
      try {
        localStorage.setItem(GROWN_KEY, String(grownRef.current));
      } catch {}
    });
    // dragEndToken re-runs this once a drag is released.
  }, [docked, isNarrow, width, dragEndToken, userWindowGrowSeq]);

  const handleResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      event.preventDefault();
      resizeCleanupRef.current?.();
      onUserInteract?.();
      const startX = event.clientX;
      const startWidth = width;
      const max = dockMaxWidth(activePanel);
      draggingRef.current = true;
      setIsResizing(true);
      const onMove = (move: PointerEvent) => {
        onWidthChange(
          Math.max(
            DOCK_MIN_WIDTH,
            Math.min(max, startWidth - (move.clientX - startX)),
          ),
        );
      };
      const onEnd = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onEnd);
        window.removeEventListener("pointercancel", onEnd);
        window.removeEventListener("blur", onEnd);
        resizeCleanupRef.current = null;
        if (!draggingRef.current) return;
        draggingRef.current = false;
        setIsResizing(false);
        userGrowIntentRef.current = true;
        // The handle follows the pointer while dragging; on release the
        // window grows outward by the change so the main area keeps its size.
        setDragEndToken((token) => token + 1);
      };
      resizeCleanupRef.current = onEnd;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("pointercancel", onEnd);
      window.addEventListener("blur", onEnd);
    },
    [activePanel, onWidthChange, width, onUserInteract],
  );

  // Leaving the files panel: fall back within the smaller cap of other panels.
  useEffect(() => {
    const max = dockMaxWidth(activePanel);
    if (activePanel && width > max) onWidthChange(max);
  }, [activePanel, width, onWidthChange]);

  const insertOrSendForCompute = useCallback(
    async (text: string): Promise<boolean> => {
      if (onInsertPrompt) {
        onInsertPrompt(text);
        return true;
      }
      if (onChatSend) return onChatSend(text);
      return false;
    },
    [onInsertPrompt, onChatSend],
  );

  const title = activePanel ? dockPanelLabel(activePanel, language) : "";
  const panelsToRender =
    activePanel && !visitedPanels.includes(activePanel)
      ? [...visitedPanels, activePanel]
      : visitedPanels;

  const renderPanelById = (panel: DockPanelId) => {
    const isActive = activePanel === panel;
    if (panel === "chat")
      return (
        <DefaultChat
          language={language}
          request={request}
          projectId={projectId}
          sessionId={sessionId}
          snapshot={snapshot}
          onSend={onChatSend}
          disabled={chatDisabled}
          onOpenPanel={onPanelChange}
        />
      );
    if (panel === "report")
      return (
        reports && (
          <ReportPanel
            projectId={projectId}
            language={language}
            request={request}
            subscribe={subscribe}
            reports={reports}
            reportId={reportId}
            onReportChange={onReportChange}
            expanded={reportExpanded}
            onExpandedChange={onReportExpandedChange}
            onOpenSourceBlock={onOpenSourceBlock}
            {...(onOpenRun ? { onOpenRun } : {})}
          />
        )
      );
    if (panel === "literature")
      return (
        <LiteraturePanel
          projectId={projectId}
          language={language}
          request={request}
          subscribe={subscribe}
          focusBlockId={focusHint?.blockId}
          focusSeq={focusHint?.seq}
          onInsertPrompt={
            onInsertPrompt ??
            (onChatSend ? (text) => void onChatSend(text) : undefined)
          }
        />
      );
    if (panel === "compute")
      return (
        <ComputeAuditPanel
          projectId={projectId}
          language={language}
          request={request}
          subscribe={subscribe}
          focusRunId={focusHint?.runId}
          focusSeq={focusHint?.seq}
          onInsertPrompt={onInsertPrompt}
          onChatSend={
            onInsertPrompt || onChatSend ? insertOrSendForCompute : undefined
          }
        />
      );
    if (panel === "reviews")
      return (
        <ReviewSignoffPanel
          projectId={projectId}
          language={language}
          request={request}
          subscribe={subscribe}
          focusBlockId={focusHint?.blockId}
          focusSeq={focusHint?.seq}
          onPendingCountChange={onPendingReviewsChange}
        />
      );
    if (panel === "terminal") {
      return (
        <div className="dock-terminal-wrap">
          <TerminalPanel
            key={projectId}
            projectId={projectId}
            language={language}
            request={request as never}
            subscribe={subscribe}
            active={isActive}
          />
        </div>
      );
    }
    if (panel === "files") {
      return (
        <FileExplorer
          projectId={projectId}
          language={language}
          request={request as never}
        />
      );
    }
    if (panel === "browser") {
      return (
        <BrowserPanel
          onRequest={request as never}
          subscribe={subscribe}
          focusUrl={focusHint?.browserUrl}
          focusSeq={focusHint?.seq}
          active={isActive}
          surface={
            typeof window !== "undefined"
              ? window.tsunami?.browserSurface
              : undefined
          }
          projectId={projectId}
          language={language}
        />
      );
    }
    if (panel === "pull-requests")
      return (
        <PullRequestPanel
          projectId={projectId}
          language={language}
          request={request}
          heading={false}
          openExternal={(url) => {
            void window.tsunami.openExternal(url);
          }}
        />
      );
    if (panel === "changes")
      return (
        <ChangesPanel
          projectId={projectId}
          sessionId={sessionId}
          snapshot={snapshot}
          language={language}
          request={request}
        />
      );
    if (panel === "swarm")
      return (
        <AitlSwarmPanel
          projectId={projectId}
          sessionId={sessionId}
          language={language}
          request={request}
          subscribe={subscribeSwarm}
          onOpenSession={onOpenSession}
          initialObjective={swarmDraft?.objective}
          initialDomain={swarmDraft?.domain}
          {...(goalId ? { goalId } : {})}
          {...(reportId ? { reportId } : {})}
          {...((providers ?? snapshot?.providers)
            ? { providers: providers ?? snapshot?.providers }
            : {})}
          {...(swarmDraft?.launchSeq !== undefined
            ? { launchSeq: swarmDraft.launchSeq }
            : {})}
          {...(swarmDefaultDomain ? { defaultDomain: swarmDefaultDomain } : {})}
        />
      );
    if (panel === "agents")
      return (
        <AgentsPanel
          sessionId={sessionId}
          snapshot={snapshot}
          language={language}
          request={request}
          onOpenSession={onOpenSession}
          onOpenPanel={onPanelChange}
        />
      );
    if (panel === "runs")
      return (
        <RunsPanel
          snapshot={snapshot}
          language={language}
          onOpenSession={onOpenSession}
          onOpenPanel={onPanelChange}
        />
      );
    return (
      <ArtifactPanel
        projectId={projectId}
        sessionId={sessionId}
        language={language}
        heading={false}
        onRequest={request as never}
      />
    );
  };

  const showRailTooltip = (target: HTMLElement, text: string) => {
    const rect = target.getBoundingClientRect();
    setPortalTooltip({
      text,
      top: rect.top + rect.height / 2,
      left: rect.left - 8,
    });
  };

  return (
    <>
      {isNarrow && activePanel && (
        <button
          type="button"
          className="right-dock-backdrop"
          aria-label={language === "zh-CN" ? "关闭面板" : "Close panel"}
          onClick={() => {
            userGrowIntentRef.current = true;
            onClose();
          }}
        />
      )}
      <aside
        className={`right-dock${activePanel ? " open" : ""}${isNarrow ? " narrow" : ""}${isResizing ? " is-resizing" : ""}`}
        style={{ "--right-dock-width": `${width}px` } as CSSProperties}
        aria-label={language === "zh-CN" ? "工作区侧边栏" : "Workspace sidebar"}
      >
        <div
          className={`right-dock-rail-wrap${railScrollState.top ? " has-scroll-top" : ""}${railScrollState.bottom ? " has-scroll-bottom" : ""}`}
        >
          <nav
            ref={railRef}
            className="right-dock-rail"
            aria-label={
              language === "zh-CN" ? "工作区面板" : "Workspace panels"
            }
          >
            {DOCK_PANEL_ORDER.map((panel) => {
              const label = dockPanelLabel(panel, language);
              const activity = panelActivities?.[panel];
              const count = panelCounts?.[panel] ?? 0;
              const tooltip = activity?.label
                ? `${label} · ${activity.label}`
                : count > 0
                  ? `${label} (${count})`
                  : label;
              return (
                <Fragment key={panel}>
                  {DOCK_RAIL_DIVIDER_BEFORE.has(panel) && (
                    <span className="right-dock-divider" aria-hidden="true" />
                  )}
                  <button
                    type="button"
                    className={`right-dock-button${activePanel === panel ? " active" : ""}${activity ? ` has-activity is-${activity.kind}` : ""}${panel === "report" || panel === "literature" || panel === "compute" || panel === "reviews" ? " is-sci-primary" : ""}`}
                    aria-label={label}
                    aria-pressed={activePanel === panel}
                    title={tooltip}
                    onMouseEnter={(e) =>
                      showRailTooltip(e.currentTarget, tooltip)
                    }
                    onMouseLeave={() => setPortalTooltip(null)}
                    onFocus={(e) => showRailTooltip(e.currentTarget, tooltip)}
                    onBlur={() => setPortalTooltip(null)}
                    onClick={() => {
                      setPortalTooltip(null);
                      userGrowIntentRef.current = true;
                      onUserInteract?.();
                      onPanelChange(activePanel === panel ? undefined : panel);
                    }}
                  >
                    <AppIcon name={ICONS[panel]} />
                    {count > 0 ? (
                      <span
                        className="right-dock-count-badge"
                        aria-hidden="true"
                      >
                        {count > 99 ? "99+" : count}
                      </span>
                    ) : activity ? (
                      <span
                        className={`right-dock-activity-dot ${activity.kind}`}
                        aria-hidden="true"
                      />
                    ) : null}
                  </button>
                </Fragment>
              );
            })}
          </nav>
        </div>
        {portalTooltip &&
          typeof document !== "undefined" &&
          createPortal(
            <div
              className="right-dock-portal-tooltip"
              role="tooltip"
              style={{
                top: `${portalTooltip.top}px`,
                left: `${portalTooltip.left}px`,
              }}
            >
              {portalTooltip.text}
            </div>,
            document.body,
          )}
        <section
          className="right-dock-panel"
          aria-label={title}
          hidden={!activePanel}
          onPointerDown={() => onUserInteract?.()}
          onKeyDown={() => onUserInteract?.()}
        >
          {activePanel && (
            <>
              <button
                type="button"
                className="right-dock-resize"
                aria-label={
                  language === "zh-CN" ? "调整侧边栏宽度" : "Resize sidebar"
                }
                onPointerDown={handleResizeStart}
              />
              <header className="right-dock-header">
                <div className="right-dock-header-title">
                  {previousPanel && onBackPanel && (
                    <button
                      type="button"
                      className="right-dock-back-btn"
                      onClick={() => {
                        onUserInteract?.();
                        onBackPanel();
                      }}
                      title={
                        language === "zh-CN"
                          ? `返回${dockPanelLabel(previousPanel, language)}`
                          : `Back to ${dockPanelLabel(previousPanel, language)}`
                      }
                    >
                      <AppIcon name="arrowLeft" size={12} />
                      <span>{dockPanelLabel(previousPanel, language)}</span>
                    </button>
                  )}
                  <AppIcon name={ICONS[activePanel]} size={15} />
                  <strong>{title}</strong>
                  {panelActivities?.[activePanel]?.kind === "running" && (
                    <span className="right-dock-live-pill">
                      {language === "zh-CN" ? "实时" : "Live"}
                    </span>
                  )}
                </div>
                <div className="right-dock-header-actions">
                  {onAutoFollowChange && (
                    <button
                      type="button"
                      className={`right-dock-follow-toggle${autoFollowTools ? " active" : ""}`}
                      aria-pressed={autoFollowTools}
                      title={
                        language === "zh-CN"
                          ? "当代理调用浏览器、科学绘图、计算、文献或签核工具时自动展开对应工作台"
                          : "Automatically open the matching workbench panel when the agent uses Browser, Plot/Compute, Literature, or Reviews"
                      }
                      onClick={() => onAutoFollowChange(!autoFollowTools)}
                    >
                      <AppIcon name="sparkles" size={12} />
                      <span>
                        {language === "zh-CN"
                          ? autoFollowTools
                            ? "自动跟随"
                            : "已锁定"
                          : autoFollowTools
                            ? "Auto"
                            : "Locked"}
                      </span>
                    </button>
                  )}
                  {!isNarrow &&
                    (activePanel === "compute" ||
                      activePanel === "literature" ||
                      activePanel === "swarm" ||
                      activePanel === "files" ||
                      activePanel === "browser") && (
                      <button
                        type="button"
                        className="ui-icon-button ui-icon-button-sm ui-focus-ring"
                        title={
                          width >= 560
                            ? language === "zh-CN"
                              ? "恢复标准宽度"
                              : "Compact width"
                            : language === "zh-CN"
                              ? "加宽面板"
                              : "Wider panel"
                        }
                        aria-label={
                          width >= 560
                            ? language === "zh-CN"
                              ? "恢复标准宽度"
                              : "Compact width"
                            : language === "zh-CN"
                              ? "加宽面板"
                              : "Wider panel"
                        }
                        onClick={() => {
                          userGrowIntentRef.current = true;
                          onUserInteract?.();
                          onWidthChange(
                            width >= 560
                              ? 420
                              : Math.min(dockMaxWidth(activePanel), 640),
                          );
                        }}
                      >
                        <AppIcon
                          name={width >= 560 ? "chevronRight" : "chevronLeft"}
                          size={14}
                        />
                      </button>
                    )}
                  <button
                    type="button"
                    className="ui-icon-button ui-icon-button-sm ui-focus-ring"
                    onClick={() => {
                      userGrowIntentRef.current = true;
                      onClose();
                    }}
                    aria-label={
                      language === "zh-CN" ? "关闭面板" : "Close panel"
                    }
                  >
                    <AppIcon name="close" size={14} />
                  </button>
                </div>
              </header>
            </>
          )}
          <div className="right-dock-content">
            {panelsToRender.map((panel) => (
              <div
                key={panel}
                className="right-dock-panel-slot"
                hidden={activePanel !== panel}
              >
                {renderPanelById(panel)}
              </div>
            ))}
          </div>
        </section>
      </aside>
    </>
  );
}
