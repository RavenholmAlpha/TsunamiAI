import {
  type CSSProperties,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type {
  AppSnapshot,
  Language,
  Project,
  RunEvent,
} from "../shared/contracts.js";
import { AppIcon, type AppIconName } from "./AppIcons";
import { ArtifactPanel } from "./ArtifactPanel";
import { BrowserPanel } from "./BrowserPanel";
import { FileExplorer } from "./FileExplorer";
import {
  DOCK_PANEL_ORDER,
  type DockPanelId,
  dockPanelLabel,
} from "./rightDockState";
import { TerminalPanel } from "./TerminalPanel";

export type DockRequest = (
  method: string,
  params?: Record<string, unknown>,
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
  chatContent?: ReactNode;
  onChatSend?: (prompt: string) => Promise<boolean>;
  chatDisabled?: boolean;
  changesContent?: ReactNode;
  runsContent?: ReactNode;
  /** Open a sub-agent's child session in the main view. */
  onOpenSession?: (sessionId: string) => void;
}

const ICONS: Record<DockPanelId, AppIconName> = {
  chat: "chat",
  terminal: "terminal",
  files: "files",
  browser: "browser",
  changes: "changes",
  runs: "runs",
  agents: "agents",
  artifacts: "artifacts",
};

function DefaultChat({
  language,
  sessionId,
  snapshot,
  onSend,
  disabled,
}: {
  language: Language;
  sessionId?: string;
  snapshot?: AppSnapshot;
  onSend?: (prompt: string) => Promise<boolean>;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const messages = (snapshot?.messages ?? [])
    .filter(
      (message) =>
        message.sessionId === sessionId &&
        (message.role === "user" ||
          (message.role === "assistant" && !message.toolState)),
    )
    .slice(-30);
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages.length, sessionId]);
  const send = async () => {
    const prompt = draft.trim();
    if (!prompt || !onSend || disabled || sending) return;
    setSending(true);
    try {
      if (await onSend(prompt)) setDraft("");
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="dock-chat">
      <div
        className="dock-chat-messages"
        ref={scrollRef}
        role="log"
        aria-label={
          language === "zh-CN" ? "侧边聊天记录" : "Side chat transcript"
        }
      >
        {messages.map((message) => (
          <div className={`dock-chat-message ${message.role}`} key={message.id}>
            <strong>
              {message.role === "user"
                ? language === "zh-CN"
                  ? "你"
                  : "You"
                : "TSUNAMI"}
            </strong>
            <p>{message.text}</p>
          </div>
        ))}
        {messages.length === 0 && (
          <div className="dock-empty-state">
            {language === "zh-CN" ? "暂无消息" : "No messages"}
          </div>
        )}
      </div>
      <div className="dock-chat-composer">
        <textarea
          aria-label={
            language === "zh-CN" ? "侧边聊天消息" : "Side chat message"
          }
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              void send();
            }
          }}
          disabled={!sessionId || disabled}
          rows={2}
        />
        <button
          type="button"
          aria-label={
            language === "zh-CN" ? "发送侧边聊天消息" : "Send side chat message"
          }
          title={language === "zh-CN" ? "发送" : "Send"}
          onClick={() => void send()}
          disabled={!draft.trim() || !sessionId || disabled || sending}
        >
          <AppIcon name="send" />
        </button>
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
        if (active)
          setDetail(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [projectId, request, latestRun?.endedAt]);

  return (
    <div className="dock-panel-body panel-body">
      {!projectId ? (
        <div className="dock-empty-state">
          {language === "zh-CN"
            ? "选择项目后查看变更"
            : "Select a project to view changes"}
        </div>
      ) : loading ? (
        <div className="panel-loading">
          <span className="spinner" />
        </div>
      ) : (
        <>
          {latestRun?.changes && (
            <div className="dock-run-changes">
              <strong>
                {language === "zh-CN"
                  ? `最近一轮 · ${latestRun.changes.length} 个文件`
                  : `Latest turn · ${latestRun.changes.length} files`}
              </strong>
              {latestRun.changes.map((change) => (
                <div key={change.path} className="dock-run-change">
                  <span title={change.path}>{change.path}</span>
                  <em>+{change.added}</em>
                  <em>−{change.removed}</em>
                </div>
              ))}
            </div>
          )}
          <pre className="panel-output">
            {detail ||
              (language === "zh-CN"
                ? "当前没有未提交修改"
                : "No uncommitted changes")}
          </pre>
        </>
      )}
    </div>
  );
}

function RunsPanel({
  snapshot,
  language,
}: {
  snapshot?: AppSnapshot;
  language: Language;
}) {
  const runs = snapshot?.runs ?? [];
  return (
    <div className="panel-list dock-panel-body">
      {runs.slice(0, 20).map((run) => (
        <div className="run-card" key={run.id}>
          <span className={`status-pill ${run.status}`} />
          <div>
            <strong>{run.status}</strong>
            <small>
              {run.provider ?? "-"} · {run.model ?? "-"}
            </small>
          </div>
          <time>{new Date(run.startedAt).toLocaleTimeString()}</time>
        </div>
      ))}
      {runs.length === 0 && (
        <div className="dock-empty-state">
          {language === "zh-CN" ? "暂无运行记录" : "No runs recorded"}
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
}: {
  sessionId?: string;
  snapshot?: AppSnapshot;
  language: Language;
  request: DockRequest;
  onOpenSession?: (sessionId: string) => void;
}) {
  const zh = language === "zh-CN";
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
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
  ) => {
    if (!sessionId) return;
    // Host addresses sub-agents by agentId; the child session maps to it there.
    setBusy(childId);
    setError(undefined);
    try {
      const result = (await request(method, {
        parentSessionId: sessionId,
        childSessionId: childId,
      })) as { merged?: boolean; reason?: string; conflicts?: string[] };
      if (result?.merged === false)
        setError(
          [result.reason, ...(result.conflicts ?? [])]
            .filter(Boolean)
            .join(" · "),
        );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <div className="panel-list dock-panel-body">
      {error && (
        <p className="multi-agent-error" role="alert">
          {error}
        </p>
      )}
      {children.map((child) => {
        const run = latestRun(child.id);
        const status = run?.status ?? "queued";
        const finished = !["queued", "running", "waiting"].includes(status);
        return (
          <div className="run-card" key={child.id}>
            <span className={`status-pill ${status}`} />
            <div>
              <button
                type="button"
                className="link-button"
                onClick={() => onOpenSession?.(child.id)}
              >
                <strong>{child.title}</strong>
              </button>
              <small>{status}</small>
            </div>
            {finished && (
              <div className="run-card-actions">
                {status === "succeeded" && (
                  <button
                    type="button"
                    disabled={busy === child.id}
                    onClick={() => void act("mergeAgent", child.id)}
                  >
                    {zh ? "合并" : "Merge"}
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy === child.id}
                  onClick={() => void act("discardAgent", child.id)}
                >
                  {zh ? "丢弃" : "Discard"}
                </button>
              </div>
            )}
          </div>
        );
      })}
      {children.length === 0 && (
        <div className="dock-empty-state">
          {zh ? "这个对话还没有子代理" : "No sub-agents in this conversation"}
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
  chatContent,
  onChatSend,
  chatDisabled,
  changesContent,
  runsContent,
  onOpenSession,
}: RightDockProps) {
  const handleResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = width;
      const onMove = (move: PointerEvent) => {
        const next = Math.max(
          280,
          Math.min(720, startWidth - (move.clientX - startX)),
        );
        onWidthChange(next);
      };
      const onEnd = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onEnd);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onEnd, { once: true });
    },
    [onWidthChange, width],
  );

  const title = activePanel ? dockPanelLabel(activePanel, language) : "";
  const renderPanel = () => {
    if (!activePanel) return null;
    if (activePanel === "chat")
      return (
        chatContent ?? (
          <DefaultChat
            language={language}
            sessionId={sessionId}
            snapshot={snapshot}
            onSend={onChatSend}
            disabled={chatDisabled}
          />
        )
      );
    if (activePanel === "terminal") {
      return (
        <TerminalPanel
          key={projectId}
          projectId={projectId}
          language={language}
          request={request as never}
          subscribe={subscribe}
        />
      );
    }
    if (activePanel === "files") {
      return (
        <FileExplorer
          projectId={projectId}
          language={language}
          request={request as never}
        />
      );
    }
    if (activePanel === "browser") {
      return (
        <BrowserPanel
          onRequest={request as never}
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
    if (activePanel === "changes")
      return (
        changesContent ?? (
          <ChangesPanel
            projectId={projectId}
            sessionId={sessionId}
            snapshot={snapshot}
            language={language}
            request={request}
          />
        )
      );
    if (activePanel === "agents")
      return (
        <AgentsPanel
          sessionId={sessionId}
          snapshot={snapshot}
          language={language}
          request={request}
          onOpenSession={onOpenSession}
        />
      );
    if (activePanel === "runs")
      return (
        runsContent ?? <RunsPanel snapshot={snapshot} language={language} />
      );
    return (
      <ArtifactPanel
        projectId={projectId}
        sessionId={sessionId}
        onRequest={request as never}
      />
    );
  };

  return (
    <>
      {isNarrow && activePanel && (
        <button
          type="button"
          className="right-dock-backdrop"
          aria-label={language === "zh-CN" ? "关闭面板" : "Close panel"}
          onClick={onClose}
        />
      )}
      <aside
        className={`right-dock${activePanel ? " open" : ""}${isNarrow ? " narrow" : ""}`}
        style={{ "--right-dock-width": `${width}px` } as CSSProperties}
        aria-label={language === "zh-CN" ? "工作区侧边栏" : "Workspace sidebar"}
      >
        <nav
          className="right-dock-rail"
          aria-label={language === "zh-CN" ? "工作区面板" : "Workspace panels"}
        >
          {DOCK_PANEL_ORDER.map((panel) => {
            const label = dockPanelLabel(panel, language);
            return (
              <button
                key={panel}
                type="button"
                className={`right-dock-button${activePanel === panel ? " active" : ""}`}
                aria-label={label}
                aria-pressed={activePanel === panel}
                title={label}
                onClick={() =>
                  onPanelChange(activePanel === panel ? undefined : panel)
                }
              >
                <AppIcon name={ICONS[panel]} />
              </button>
            );
          })}
        </nav>
        {activePanel && (
          <section className="right-dock-panel" aria-label={title}>
            <button
              type="button"
              className="right-dock-resize"
              aria-label={
                language === "zh-CN" ? "调整侧边栏宽度" : "Resize sidebar"
              }
              onPointerDown={handleResizeStart}
            />
            <header className="right-dock-header">
              <strong>{title}</strong>
              <button
                type="button"
                className="ui-icon-button-sm"
                onClick={onClose}
                aria-label={language === "zh-CN" ? "关闭面板" : "Close panel"}
              >
                <AppIcon name="close" />
              </button>
            </header>
            <div className="right-dock-content">{renderPanel()}</div>
          </section>
        )}
      </aside>
    </>
  );
}
