import type { FitAddon } from "@xterm/addon-fit";
import type { ITheme, Terminal as XTerm } from "@xterm/xterm";
import {
  type ComponentProps,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { Language, RunEvent } from "../shared/contracts";
import { AppIcon } from "./AppIcons";
import { isImeComposingKeyEvent } from "./composition";
import { useHostInterruption } from "./HostStatusBanner";
import { useConfirm } from "./ui/index";
import { describeFailure } from "./ui/TechnicalErrorDetails";

const DARK_XTERM_THEME: ITheme = {
  background: "#10151b",
  foreground: "#d6e1eb",
  cursor: "#4fd1c5",
  selectionBackground: "rgba(79, 209, 197, 0.25)",
};

const LIGHT_XTERM_THEME: ITheme = {
  background: "#f8fafb",
  foreground: "#172126",
  cursor: "#0b7a75",
  cursorAccent: "#ffffff",
  selectionBackground: "rgba(11, 122, 117, 0.18)",
  black: "#172126",
  red: "#c53030",
  green: "#2f855a",
  yellow: "#b7791f",
  blue: "#2b6cb0",
  magenta: "#805ad5",
  cyan: "#0b7a75",
  white: "#4a5568",
  brightBlack: "#718096",
  brightRed: "#e53e3e",
  brightGreen: "#38a169",
  brightYellow: "#d69e2e",
  brightBlue: "#3182ce",
  brightMagenta: "#9f7aea",
  brightCyan: "#0d9488",
  brightWhite: "#1a202c",
};

function readXtermTheme(): ITheme {
  if (typeof document === "undefined") return DARK_XTERM_THEME;
  return document.documentElement.dataset.theme === "dark"
    ? DARK_XTERM_THEME
    : LIGHT_XTERM_THEME;
}

/** Output kept in the fallback view; xterm keeps its own bounded scrollback. */
export const MAX_VIEW_CHARS = 200_000;

export function appendOutput(current: string, text: string): string {
  const next = current + text;
  return next.length > MAX_VIEW_CHARS ? next.slice(-MAX_VIEW_CHARS) : next;
}

interface Session {
  id: string;
  title: string;
  output: string;
  live: boolean;
  exitCode?: number | null;
  /** Why it could not be started. */
  error?: string;
}

type TerminalMethod =
  | "terminalStart"
  | "terminalList"
  | "terminalWrite"
  | "terminalResize"
  | "terminalKill";
type Request = (
  method: TerminalMethod,
  params: Record<string, unknown>,
) => Promise<unknown>;

interface XTermEntry {
  terminal: XTerm;
  fit: FitAddon;
  data: { dispose(): void };
  resize?: ResizeObserver;
}

let sessionSeq = 1;

/** Tab label without the panel title it already sits under ("终端 1" → "1"). */
function terminalTabName(title: string): string {
  return title.replace(/^(终端|Terminal)\s*/u, "") || title;
}

export function TerminalPanel(
  props: ComponentProps<typeof ProjectTerminalPanel>,
) {
  return (
    <ProjectTerminalPanel key={props.projectId ?? "no-project"} {...props} />
  );
}

function ProjectTerminalPanel({
  projectId,
  language,
  request,
  subscribe,
  active: isPanelActive = true,
}: {
  projectId?: string;
  language: Language;
  request: Request;
  subscribe: (listener: (event: RunEvent) => void) => () => void;
  active?: boolean;
}) {
  const zh = language === "zh-CN";
  const languageRef = useRef(language);
  languageRef.current = language;
  const zhRef = useRef(zh);
  zhRef.current = zh;
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeId, setActiveId] = useState<string>();
  const [draft, setDraft] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [historyAt, setHistoryAt] = useState<number>();
  const [xtermError, setXtermError] = useState<string>();
  const [runtime, setRuntime] = useState<{
    XTerm: typeof XTerm;
    FitAddon: typeof FitAddon;
  }>();
  useEffect(() => {
    let mounted = true;
    void import("./terminal-runtime.js")
      .then((module) => {
        if (mounted) setRuntime(module);
      })
      .catch((reason: unknown) => {
        if (mounted)
          setXtermError(
            reason instanceof Error ? reason.message : String(reason),
          );
      });
    return () => {
      mounted = false;
    };
  }, []);
  const terminalHostsRef = useRef(new Map<string, HTMLDivElement>());
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const sessionsRef = useRef(sessions);
  const entriesRef = useRef(new Map<string, XTermEntry>());
  sessionsRef.current = sessions;

  const patch = (id: string, update: (session: Session) => Session) =>
    setSessions((current) =>
      current.map((session) => (session.id === id ? update(session) : session)),
    );

  const end = useCallback((id: string, exitCode?: number | null) => {
    // Without a cursor it does not look as if it waits for input.
    entriesRef.current.get(id)?.terminal.write("\x1b[?25l");
    patch(id, (session) =>
      session.live ? { ...session, live: false, exitCode } : session,
    );
  }, []);

  /** Terminals end together with their Host, and a Host that was killed does not say so. */
  const endLost = useCallback(() => {
    const open = sessionsRef.current.filter((session) => session.live);
    if (open.length === 0) return;
    void request("terminalList", { projectId })
      .then((value) => {
        const running = value as Array<{ terminalId: string }>;
        for (const { id } of open)
          if (!running.some((item) => item.terminalId === id)) end(id);
      })
      .catch(() => undefined);
  }, [projectId, request, end]);
  useHostInterruption(endLost);

  const write = useCallback(
    async (id: string, data: string) => {
      const answer = await request("terminalWrite", { terminalId: id, data });
      if ((answer as { ok?: boolean })?.ok === false) end(id);
    },
    [request, end],
  );

  useEffect(
    () =>
      subscribe((event) => {
        const id = event.payload.terminalId;
        if (typeof id !== "string") return;
        if (event.type === "terminal.output") {
          const text = String(event.payload.text ?? "");
          entriesRef.current.get(id)?.terminal.write(text);
          patch(id, (session) => ({
            ...session,
            output: appendOutput(session.output, text),
          }));
        }
        if (event.type === "terminal.exit") {
          const code =
            typeof event.payload.exitCode === "number" ||
            event.payload.exitCode === null
              ? (event.payload.exitCode as number | null)
              : null;
          end(id, code);
          patch(id, (session) => ({
            ...session,
            output: appendOutput(
              session.output,
              `\n[${zh ? "退出码" : "exit"} ${code === null ? "?" : String(code)}]\n`,
            ),
          }));
        }
      }),
    [subscribe, end, zh],
  );

  const active = sessions.find((session) => session.id === activeId);

  // Sync xterm color theme dynamically whenever data-theme changes.
  useEffect(() => {
    if (
      typeof document === "undefined" ||
      typeof MutationObserver === "undefined"
    )
      return;
    const syncThemes = () => {
      const nextTheme = readXtermTheme();
      for (const entry of entriesRef.current.values()) {
        entry.terminal.options.theme = nextTheme;
      }
    };
    const observer = new MutationObserver(syncThemes);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!isPanelActive) return;
    const host = activeId ? terminalHostsRef.current.get(activeId) : undefined;
    if (!host || !activeId || !runtime) return;
    for (const [id, entry] of entriesRef.current) {
      entry.resize?.disconnect();
      entry.resize = undefined;
      if (id !== activeId) continue;
    }
    const safeFitAndResize = (entry: XTermEntry, termId: string) => {
      try {
        if (host.clientWidth < 10 || host.clientHeight < 10) return;
        entry.fit.fit();
        const dimensions = entry.fit.proposeDimensions();
        const cols = dimensions?.cols ?? entry.terminal.cols;
        const rows = dimensions?.rows ?? entry.terminal.rows;
        if (cols > 0 && rows > 0) {
          void request("terminalResize", {
            terminalId: termId,
            cols,
            rows,
          }).catch(() => undefined);
        }
      } catch {
        // The host can be hidden or detached while switching panels.
      }
    };
    const existing = entriesRef.current.get(activeId);
    if (existing) {
      existing.terminal.options.theme = readXtermTheme();
      safeFitAndResize(existing, activeId);
      if (typeof ResizeObserver !== "undefined") {
        existing.resize = new ResizeObserver(() => {
          safeFitAndResize(existing, activeId);
        });
        existing.resize.observe(host);
      }
      existing.terminal.focus();
      return;
    }
    const session = sessionsRef.current.find((item) => item.id === activeId);
    if (!session) return;
    try {
      const terminal = new runtime.XTerm({
        convertEol: false,
        cursorBlink: true,
        scrollback: 5_000,
        theme: readXtermTheme(),
      });
      const fit = new runtime.FitAddon();
      terminal.loadAddon(fit);
      terminal.open(host);
      try {
        if (host.clientWidth >= 10 && host.clientHeight >= 10) fit.fit();
      } catch {
        // Defer fit until ResizeObserver sees non-zero layout.
      }
      if (session.output) terminal.write(session.output);
      const entry: XTermEntry = {
        terminal,
        fit,
        data: terminal.onData((data) => {
          if (!sessionsRef.current.find((item) => item.id === activeId)?.live)
            return;
          // Whether a terminal survived a lost Host is asked once it is back.
          void write(activeId, data).catch(() => undefined);
        }),
      };
      const resize = () => safeFitAndResize(entry, activeId);
      if (typeof ResizeObserver !== "undefined") {
        entry.resize = new ResizeObserver(resize);
        entry.resize.observe(host);
      }
      entriesRef.current.set(activeId, entry);
      setXtermError(undefined);
      resize();
      terminal.focus();
    } catch (reason) {
      setXtermError(reason instanceof Error ? reason.message : String(reason));
    }
  }, [activeId, request, runtime, write, isPanelActive]);

  useEffect(
    () => () => {
      for (const entry of entriesRef.current.values()) {
        entry.resize?.disconnect();
        entry.data.dispose();
        entry.terminal.dispose();
      }
      entriesRef.current.clear();
    },
    [],
  );

  const openShell = useCallback(async () => {
    if (!projectId) return;
    const title = (zhRef.current ? "终端 " : "Terminal ") + sessionSeq++;
    try {
      const result = (await request("terminalStart", {
        projectId,
        cols: 80,
        rows: 24,
      })) as { terminalId: string };
      const known = (await request("terminalList", { projectId })) as Array<{
        terminalId: string;
        output: string;
      }>;
      const session: Session = {
        id: result.terminalId,
        title,
        output:
          known.find((item) => item.terminalId === result.terminalId)?.output ??
          "",
        live: true,
      };
      setSessions((current) => [...current, session]);
      setActiveId(session.id);
      inputRef.current?.focus();
    } catch (reason) {
      const id = `local-${sessionSeq++}`;
      const error = describeFailure(reason, languageRef.current);
      setSessions((current) => [
        ...current,
        { id, title, output: "", live: false, error },
      ]);
      setActiveId(id);
    }
  }, [projectId, request]);

  useEffect(() => {
    if (!projectId) return;
    let active = true;
    void request("terminalList", { projectId })
      .then((value) => {
        if (!active) return;
        const existing = Array.isArray(value)
          ? (value as Array<{ terminalId: string; output: string }>)
          : [];
        if (existing.length === 0) {
          void openShell();
          return;
        }
        setSessions(
          existing.map((item, index) => ({
            id: item.terminalId,
            title: `${zhRef.current ? "终端" : "Terminal"} ${index + 1}`,
            output: item.output,
            live: true,
          })),
        );
        setActiveId(existing[0]?.terminalId);
      })
      .catch(() => {
        if (active) void openShell();
      });
    return () => {
      active = false;
    };
  }, [projectId, request, openShell]);

  const submitFallback = async () => {
    const value = draft.replace(/\n$/, "");
    if (!value.trim() || !active?.live) return;
    setHistory((current) => [...current.slice(-49), value]);
    setHistoryAt(undefined);
    setDraft("");
    try {
      await write(active.id, `${value}\r\n`);
    } catch (reason) {
      patch(active.id, (session) => ({
        ...session,
        output: appendOutput(
          session.output,
          `${reason instanceof Error ? reason.message : String(reason)}\n`,
        ),
      }));
    }
  };

  const closeSession = async (id: string) => {
    const session = sessionsRef.current.find((item) => item.id === id);
    if (session?.live) {
      const ok = await confirm({
        title: zh
          ? `关闭并终止「${session.title}」？`
          : `Close and stop ${session.title}?`,
        description: zh
          ? "正在运行的进程将被终止，未保存的终端状态会丢失。"
          : "Any running process in this shell will be terminated.",
        danger: true,
        confirmLabel: zh ? "终止并关闭" : "Stop & Close",
        cancelLabel: zh ? "取消" : "Cancel",
      });
      if (!ok) return;
      void request("terminalKill", { terminalId: id });
    }
    const entry = entriesRef.current.get(id);
    entry?.resize?.disconnect();
    entry?.data.dispose();
    entry?.terminal.dispose();
    entriesRef.current.delete(id);
    setSessions((current) => current.filter((item) => item.id !== id));
    setActiveId((current) =>
      current === id
        ? sessionsRef.current.find((item) => item.id !== id)?.id
        : current,
    );
  };

  const confirmKillActive = async () => {
    if (!active?.live) return;
    const ok = await confirm({
      title: zh
        ? `终止运行中的「${active.title}」？`
        : `Stop running ${active.title}?`,
      description: zh
        ? "当前终端内的进程将被强制停止。"
        : "The active shell process will be terminated.",
      danger: true,
      confirmLabel: zh ? "停止终端" : "Stop terminal",
      cancelLabel: zh ? "取消" : "Cancel",
    });
    if (!ok) return;
    void request("terminalKill", { terminalId: active.id });
  };

  return (
    <section className="terminal-panel" aria-label={zh ? "终端" : "Terminal"}>
      {confirmDialog}
      <div className="terminal-header">
        <div
          className="terminal-tabs"
          role="tablist"
          aria-label={zh ? "终端会话" : "Terminal sessions"}
        >
          {sessions.map((session) => (
            <div
              key={session.id}
              className="terminal-tab-item"
              role="presentation"
            >
              <button
                type="button"
                role="tab"
                aria-selected={session.id === activeId}
                className={`terminal-tab${session.id === activeId ? " active" : ""}`}
                title={session.title}
                onClick={() => setActiveId(session.id)}
              >
                <span
                  className={`terminal-tab-dot${session.live ? " live" : ""}`}
                />
                <span className="terminal-tab-name">
                  {terminalTabName(session.title)}
                </span>
              </button>
              <button
                type="button"
                className="terminal-tab-close"
                aria-label={
                  zh ? `关闭 ${session.title}` : `Close ${session.title}`
                }
                title={zh ? "关闭终端" : "Close terminal"}
                onClick={(event) => {
                  event.stopPropagation();
                  void closeSession(session.id);
                }}
              >
                <AppIcon name="close" size={11} />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="terminal-new"
            onClick={() => void openShell()}
            disabled={!projectId}
            title={zh ? "新建终端" : "New terminal"}
          >
            <AppIcon name="plus" size={14} />
            <span>{zh ? "新建" : "New"}</span>
          </button>
        </div>
        <div className="terminal-header-actions">
          <button
            type="button"
            className="ui-icon-button ui-icon-button-sm"
            aria-label={zh ? "清空终端输出" : "Clear terminal output"}
            title={zh ? "清空输出" : "Clear output"}
            onClick={() => {
              if (!active) return;
              entriesRef.current.get(active.id)?.terminal.clear();
              patch(active.id, (session) => ({ ...session, output: "" }));
            }}
            disabled={!active}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" />
              <path d="M22 21H7" />
              <path d="m5 11 9 9" />
            </svg>
          </button>
          {active?.live && (
            <button
              type="button"
              className="ui-icon-button ui-icon-button-sm danger"
              aria-label={zh ? "停止终端" : "Kill terminal"}
              title={zh ? "停止终端" : "Stop terminal"}
              onClick={() => void confirmKillActive()}
            >
              <AppIcon name="stop" size={14} />
            </button>
          )}
        </div>
      </div>
      <div className="terminal-xterm-stack">
        {sessions.map((session) => (
          <div
            key={session.id}
            ref={(node) => {
              if (node) terminalHostsRef.current.set(session.id, node);
              else terminalHostsRef.current.delete(session.id);
            }}
            className={`terminal-xterm${session.id === activeId ? " active" : ""}`}
            role="textbox"
            aria-label={zh ? "终端输出" : "Terminal output"}
            aria-hidden={session.id !== activeId}
            tabIndex={session.id === activeId ? 0 : -1}
          />
        ))}
        {!active && (
          <div className="terminal-xterm terminal-xterm-empty">
            {zh
              ? "新建一个终端，在项目根目录里交互运行命令。"
              : "Open a terminal to run commands interactively in the project root."}
          </div>
        )}
        {xtermError && (
          <span className="terminal-xterm-error">{xtermError}</span>
        )}
      </div>
      {active && !active.live && (
        <div className="terminal-ended">
          <span>
            {active.error !== undefined
              ? (zh ? "无法打开终端：" : "The terminal could not be opened: ") +
                active.error
              : typeof active.exitCode === "number"
                ? zh
                  ? `终端已退出（退出码 ${active.exitCode}）。`
                  : `The terminal has exited (code ${active.exitCode}).`
                : zh
                  ? "这个终端已经结束，其中的命令也不再运行。"
                  : "This terminal has ended, and its commands are no longer running."}
          </span>
          <button type="button" onClick={() => void openShell()}>
            {zh ? "新建终端" : "New terminal"}
          </button>
        </div>
      )}
      <span className="terminal-aria-status" aria-live="polite">
        {active
          ? active.live
            ? zh
              ? "终端已连接"
              : "Terminal connected"
            : zh
              ? "终端已退出"
              : "Terminal exited"
          : zh
            ? "未打开终端"
            : "No terminal open"}
      </span>
      <form
        className={`terminal-input${xtermError ? " fallback-visible" : ""}`}
        onSubmit={(event) => {
          event.preventDefault();
          void submitFallback();
        }}
      >
        <span className="terminal-prompt" aria-hidden="true">
          {active?.live ? "›" : "·"}
        </span>
        <textarea
          ref={inputRef}
          value={draft}
          rows={1}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !isImeComposingKeyEvent(event.nativeEvent)
            ) {
              event.preventDefault();
              void submitFallback();
              return;
            }
            if (
              (event.key === "ArrowUp" || event.key === "ArrowDown") &&
              !draft.includes("\n")
            ) {
              const next =
                event.key === "ArrowUp"
                  ? (historyAt ?? history.length) - 1
                  : historyAt === undefined
                    ? undefined
                    : historyAt + 1;
              if (next === undefined || next >= history.length) {
                setHistoryAt(undefined);
                setDraft("");
              } else if (next >= 0 && history[next]) {
                event.preventDefault();
                setHistoryAt(next);
                setDraft(history[next] ?? "");
              }
            }
          }}
          placeholder={
            active?.live
              ? zh
                ? "xterm 初始化失败时可输入命令"
                : "Fallback command input"
              : zh
                ? "先新建一个终端"
                : "Open a terminal first"
          }
          aria-label={zh ? "命令" : "Command"}
          disabled={!active?.live}
        />
      </form>
    </section>
  );
}
