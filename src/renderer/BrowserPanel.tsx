import { type FormEvent, useEffect, useRef, useState } from "react";
import type { BrowserActionInput, BrowserResult } from "../runtime/browser.js";
import type {
  BrowserSurfaceApi,
  BrowserSurfaceState,
  Language,
  RunEvent,
} from "../shared/contracts.js";
import { AppIcon } from "./AppIcons";
import {
  Button,
  EmptyState,
  IconButton,
  PanelHeader,
  StatusBadge,
} from "./ui/primitives";
import { describeFailure } from "./ui/TechnicalErrorDetails";

export type BrowserRequest =
  | ((
      method: "browserOpen",
      params: { url: string; headless?: boolean },
    ) => Promise<unknown>)
  | ((method: "browserAction", params: BrowserActionInput) => Promise<unknown>)
  | ((
      method: "browserClose",
      params?: Record<string, never>,
    ) => Promise<unknown>);

export interface BrowserPanelProps {
  surface?: BrowserSurfaceApi;
  projectId?: string;
  language?: Language;
  subscribe?: (listener: (event: RunEvent) => void) => () => void;
  focusUrl?: string;
  focusSeq?: number;
  /** False while hidden inside a kept-alive RightDock slot so native views hide cleanly. */
  active?: boolean;
  onRequest: (
    method: "browserOpen" | "browserAction" | "browserClose",
    params?: Record<string, unknown>,
  ) => Promise<unknown>;
  labels?: Partial<BrowserPanelCopy>;
  copy?: Partial<BrowserPanelCopy>;
}

export interface BrowserPanelCopy {
  ariaLabel: string;
  title: string;
  close: string;
  url: string;
  open: string;
  selector: string;
  text: string;
  fillText: string;
  snapshot: string;
  navigate: string;
  click: string;
  fill: string;
  content: string;
  unsupported: string;
}

const englishBrowserPanelCopy: BrowserPanelCopy = {
  ariaLabel: "Browser",
  title: "Browser",
  close: "Close",
  url: "Browser URL",
  open: "Open",
  selector: "Browser selector",
  text: "Browser text",
  fillText: "Fill text",
  snapshot: "Snapshot",
  navigate: "Navigate",
  click: "Click",
  fill: "Fill",
  content: "Content",
  unsupported:
    "Arbitrary browser script execution is not exposed by the Host; this panel supports typed actions only.",
};

const chineseBrowserPanelCopy: BrowserPanelCopy = {
  ariaLabel: "浏览器",
  title: "浏览器",
  close: "关闭",
  url: "浏览器网址",
  open: "打开",
  selector: "浏览器选择器",
  text: "浏览器文本",
  fillText: "要填入的文本",
  snapshot: "快照",
  navigate: "导航",
  click: "点击",
  fill: "填入",
  content: "内容",
  unsupported: "后台不开放任意浏览器脚本，仅支持类型化操作。",
};

export const defaultBrowserPanelCopy: BrowserPanelCopy =
  englishBrowserPanelCopy;

/** Copy for the panel when the host only passes `language`. */
export function browserPanelCopyFor(language: Language): BrowserPanelCopy {
  return language === "zh-CN"
    ? chineseBrowserPanelCopy
    : englishBrowserPanelCopy;
}

/**
 * Hosts that localize through `copy`/`labels` do not always pass `language`;
 * read the language back out of the copy so the panel's own strings agree with
 * the ones it was handed instead of falling back to English mid-sentence.
 */
function copyLanguage(copy?: Partial<BrowserPanelCopy>): Language | undefined {
  if (!copy) return undefined;
  const sample = [
    copy.ariaLabel,
    copy.title,
    copy.close,
    copy.open,
    copy.snapshot,
    copy.content,
    copy.unsupported,
  ]
    .filter(Boolean)
    .join(" ");
  return /[\u3400-\u9fff]/.test(sample) ? "zh-CN" : undefined;
}

export function buildBrowserAction(
  action: BrowserActionInput["action"],
  params: Partial<Extract<BrowserActionInput, { action: typeof action }>> = {},
): BrowserActionInput {
  return { action, ...params } as BrowserActionInput;
}

export function browserUnsupportedMessage(): string {
  return "Arbitrary browser script execution is not exposed by the Host; this panel supports typed actions only.";
}

/** Poll interval for the live preview while it is switched on. */
export const FRAME_INTERVAL_MS = 1000;

/**
 * Pull the JPEG data URL out of a `frame` result. Anything that is not an
 * inline JPEG is ignored, so a bad response can never become an arbitrary
 * image source.
 */
export function frameImage(value: unknown): string | undefined {
  const inner =
    value && typeof value === "object" && "value" in value
      ? (value as { value?: unknown }).value
      : value;
  if (!inner || typeof inner !== "object") return undefined;
  const image = (inner as { image?: unknown }).image;
  return typeof image === "string" &&
    image.startsWith("data:image/jpeg;base64,")
    ? image
    : undefined;
}

function resultText(value: unknown): string {
  return typeof value === "string"
    ? value
    : (JSON.stringify(value, null, 2) ?? "");
}

/** Protocols the Host will actually load; everything else is refused. */
const BROWSER_PROTOCOLS = new Set(["http:", "https:", "file:"]);

/**
 * Add the scheme a user tends to leave out, so `example.com` becomes a URL the
 * Host accepts. Everything with a scheme is passed through untouched.
 */
export function normalizeBrowserUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (/^[a-z][a-z\d+.-]*:/i.test(trimmed) || /^[a-zA-Z]:[\\/]/.test(trimmed))
    return trimmed;
  return `https://${trimmed}`;
}

/**
 * `null` when the address may be handed to the Host, otherwise a sentence for
 * the user. Mirrors the runtime policy in `runtime/browser.ts` so a refused
 * scheme never leaves the panel as a raw Host error.
 */
export function browserUrlIssue(
  value: string,
  language: Language = "en-US",
): string | null {
  const address = normalizeBrowserUrl(value);
  if (!address) return null;
  const zh = language === "zh-CN";
  let protocol: string;
  try {
    protocol = new URL(address).protocol;
  } catch {
    return zh
      ? "这个网址无法解析，请检查拼写。"
      : "That address cannot be parsed.";
  }
  if (BROWSER_PROTOCOLS.has(protocol)) return null;
  return zh
    ? `只支持 http、https 或项目内的 file 地址（当前是 ${protocol}）。`
    : `Only http, https, or project file addresses open here (got ${protocol}).`;
}

function AgentBrowserPanel({
  onRequest,
  subscribe,
  focusUrl,
  focusSeq,
  active: isPanelActive = true,
  labels,
  copy,
  language = "en-US",
}: BrowserPanelProps) {
  const zh = language === "zh-CN";
  const textCopy = { ...browserPanelCopyFor(language), ...labels, ...copy };
  const [url, setUrl] = useState(focusUrl ?? "");
  const [selector, setSelector] = useState("");
  const [text, setText] = useState("");
  const [result, setResult] = useState<unknown>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState(Boolean(focusUrl));
  const [agentNotice, setAgentNotice] = useState<string>();
  const [frame, setFrame] = useState<string>();
  const [frameError, setFrameError] = useState<string>();
  const addressRef = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    if (!focusUrl) return;
    setUrl(focusUrl);
    setLive(true);
    setAgentNotice(
      zh ? `代理正在访问 ${focusUrl}` : `Agent opened ${focusUrl}`,
    );
  }, [focusUrl, focusSeq, zh]);

  useEffect(() => {
    if (!subscribe) return;
    return subscribe((event) => {
      if (event.type === "browser.activity") {
        const nextUrl =
          typeof event.payload.url === "string" ? event.payload.url : undefined;
        const act = String(event.payload.action ?? "action");
        if (nextUrl) setUrl(nextUrl);
        setLive(true);
        setAgentNotice(
          zh
            ? `代理浏览器动作：${act}${nextUrl ? ` · ${nextUrl}` : ""}`
            : `Agent browser ${act}${nextUrl ? ` · ${nextUrl}` : ""}`,
        );
      }
    });
  }, [subscribe, zh]);

  const refreshFrame = async () => {
    // Skip a tick instead of queueing when a frame is still being captured.
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const value = await onRequest("browserAction", {
        action: "frame",
        quality: 60,
      });
      const ok = (value as BrowserResult | undefined)?.ok !== false;
      const image = frameImage(value);
      if (ok && image) {
        setFrame(image);
        setFrameError(undefined);
      } else
        setFrameError(
          (value as BrowserResult | undefined)?.error ?? "No frame",
        );
    } catch (reason) {
      setFrameError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      inFlight.current = false;
    }
  };

  useEffect(() => {
    if (!live || !isPanelActive) return;
    void refreshFrame();
    const timer = window.setInterval(
      () => void refreshFrame(),
      FRAME_INTERVAL_MS,
    );
    return () => window.clearInterval(timer);
    // refreshFrame only closes over stable refs and onRequest.
  }, [live, isPanelActive, onRequest]);

  const run = async (operation: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      const value = await operation();
      setResult(value);
      if (live) void refreshFrame();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const action = (input: BrowserActionInput) =>
    run(() => onRequest("browserAction", input));

  const urlIssue = browserUrlIssue(url, language);

  const openAddress = (event: FormEvent) => {
    event.preventDefault();
    const address = normalizeBrowserUrl(url);
    if (!address || browserUrlIssue(url, language)) return;
    void run(() => onRequest("browserOpen", { url: address, headless: true }));
  };

  const resultOk = (result as BrowserResult | undefined)?.ok !== false;

  return (
    <section
      className="product-panel browser-panel"
      aria-label={textCopy.ariaLabel}
    >
      <PanelHeader
        className="browser-panel-head"
        title={textCopy.title}
        description={
          zh
            ? "当前环境不可用 · 仅支持类型化动作"
            : "Unavailable here · typed actions only"
        }
        action={
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            title={zh ? "关闭浏览器会话" : "Close the browser session"}
            onClick={() => void run(() => onRequest("browserClose"))}
          >
            {textCopy.close}
          </Button>
        }
      />
      <div className="browser-panel-body">
        {agentNotice && (
          <div className="sci-live-banner" role="status">
            <AppIcon name="browser" size={14} />
            <span className="truncate">{agentNotice}</span>
          </div>
        )}
        <div className="browser-panel-status">
          <span className="browser-panel-status-icon" aria-hidden="true">
            <AppIcon name="browser" size={18} />
          </span>
          <EmptyState
            className="browser-panel-status-body"
            variant="disconnected"
            title={zh ? "内置浏览器不可用" : "Built-in browser unavailable"}
            description={
              zh
                ? "当前环境没有可用的浏览器画面。下方地址栏与动作仍可让代理在后台打开页面、取回快照与页面内容。"
                : "There is no browser surface in this environment. The address bar and actions below still let the agent open pages and read snapshots or content."
            }
            action={
              <Button
                type="button"
                size="sm"
                onClick={() => addressRef.current?.focus()}
              >
                {zh ? "输入网址" : "Enter an address"}
              </Button>
            }
          />
        </div>

        <form className="browser-panel-address" onSubmit={openAddress}>
          <AppIcon name="browser" size={14} />
          <input
            ref={addressRef}
            aria-label={textCopy.url}
            placeholder="https://example.com"
            value={url}
            spellCheck={false}
            inputMode="url"
            onChange={(event) => setUrl(event.target.value)}
          />
          <Button
            type="submit"
            size="sm"
            variant="primary"
            disabled={busy || !url.trim() || Boolean(urlIssue)}
          >
            {textCopy.open}
          </Button>
        </form>
        {urlIssue && (
          <p className="browser-panel-hint" role="alert">
            {urlIssue}
          </p>
        )}

        <div className="browser-panel-groups">
          <section className="browser-panel-group">
            <h3>{zh ? "页面" : "Page"}</h3>
            <div className="browser-panel-actions">
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => void action(buildBrowserAction("snapshot"))}
              >
                {textCopy.snapshot}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={busy || !url.trim() || Boolean(urlIssue)}
                onClick={() =>
                  void action(
                    buildBrowserAction("navigate", {
                      url: normalizeBrowserUrl(url),
                    }),
                  )
                }
              >
                {textCopy.navigate}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void action(
                    buildBrowserAction(
                      "content",
                      selector.trim() ? { selector: selector.trim() } : {},
                    ),
                  )
                }
              >
                {textCopy.content}
              </Button>
              <Button
                type="button"
                size="sm"
                aria-pressed={live}
                onClick={() => setLive((current) => !current)}
              >
                {live
                  ? zh
                    ? "停止实时视图"
                    : "Stop live view"
                  : zh
                    ? "实时视图"
                    : "Live view"}
              </Button>
            </div>
          </section>

          <section className="browser-panel-group">
            <h3>{zh ? "目标元素" : "Element"}</h3>
            <div className="browser-panel-fields">
              <input
                aria-label={textCopy.selector}
                placeholder={
                  zh ? "CSS 选择器，如 #save" : "CSS selector, e.g. #save"
                }
                value={selector}
                spellCheck={false}
                onChange={(event) => setSelector(event.target.value)}
              />
              <input
                aria-label={textCopy.text}
                placeholder={textCopy.fillText}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            </div>
            <div className="browser-panel-actions">
              <Button
                type="button"
                size="sm"
                disabled={busy || !selector.trim()}
                onClick={() =>
                  void action(
                    buildBrowserAction("click", { selector: selector.trim() }),
                  )
                }
              >
                {textCopy.click}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={busy || !selector.trim()}
                onClick={() =>
                  void action(
                    buildBrowserAction("fill", {
                      selector: selector.trim(),
                      text,
                    }),
                  )
                }
              >
                {textCopy.fill}
              </Button>
            </div>
          </section>
        </div>

        {error && (
          <p className="inline-error" role="alert">
            {zh ? "浏览器：" : "Browser: "}
            {describeFailure(error, language)}
          </p>
        )}

        {live && (
          <figure className="browser-live" aria-live="off">
            {frame ? (
              <img
                src={frame}
                alt={zh ? "实时视口截图" : "Live viewport frame"}
              />
            ) : (
              <p className="browser-panel-note">
                {zh ? "等待第一帧…" : "Waiting for the first frame…"}
              </p>
            )}
            {frameError && (
              <figcaption className="inline-error">
                {describeFailure(frameError, language)}
              </figcaption>
            )}
          </figure>
        )}

        {result !== undefined && (
          <div className="browser-panel-result">
            <div className="browser-panel-result-head">
              <span>{zh ? "动作结果" : "Action result"}</span>
              <StatusBadge
                status={resultOk ? "success" : "error"}
                label={resultOk ? (zh ? "成功" : "OK") : zh ? "失败" : "Failed"}
              />
            </div>
            <pre className="browser-result">
              {resultText((result as BrowserResult)?.value ?? result)}
            </pre>
          </div>
        )}

        <details className="browser-panel-about">
          <summary>{zh ? "技术详情" : "Technical details"}</summary>
          <p>{textCopy.unsupported}</p>
        </details>
      </div>
    </section>
  );
}

function browserAddress(value: string): string {
  return normalizeBrowserUrl(value);
}

function NativeBrowserView({
  surface,
  projectId,
  language,
  active: isPanelActive = true,
}: {
  surface: BrowserSurfaceApi;
  projectId?: string;
  language: Language;
  active?: boolean;
}) {
  const zh = language === "zh-CN";
  const [state, setState] = useState<BrowserSurfaceState>({ tabs: [] });
  const [address, setAddress] = useState("");
  const [creatingNewTab, setCreatingNewTab] = useState(false);
  const [error, setError] = useState<string>();
  const viewportRef = useRef<HTMLDivElement>(null);
  const addressInputRef = useRef<HTMLInputElement>(null);
  const active = state.tabs.find((tab) => tab.id === state.activeTabId);

  useEffect(() => {
    let mounted = true;
    const unsubscribe = surface.onState((next) => {
      if (mounted) setState(next);
    });
    void surface
      .state()
      .then((next) => {
        if (mounted) setState(next);
      })
      .catch((reason) => {
        if (mounted)
          setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [surface]);

  useEffect(() => {
    if (!creatingNewTab) setAddress(active?.url ?? "");
  }, [active?.url, creatingNewTab]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !isPanelActive) {
      void surface.setVisible(false);
      return;
    }
    let rafId: number | undefined;
    const syncBounds = () => {
      const rect = viewport.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      void surface.setBounds({
        x: Math.max(0, rect.left),
        y: Math.max(0, rect.top),
        width: rect.width,
        height: rect.height,
      });
    };
    const updateBounds = () => {
      syncBounds();
      if (rafId !== undefined) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = undefined;
        syncBounds();
      });
    };
    updateBounds();
    void surface.setVisible(true);
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(updateBounds)
        : undefined;
    observer?.observe(viewport);
    if (document.documentElement) observer?.observe(document.documentElement);
    window.addEventListener("resize", updateBounds);
    window.visualViewport?.addEventListener("resize", updateBounds);
    return () => {
      if (rafId !== undefined) cancelAnimationFrame(rafId);
      observer?.disconnect();
      window.removeEventListener("resize", updateBounds);
      window.visualViewport?.removeEventListener("resize", updateBounds);
      void surface.setVisible(false);
    };
  }, [surface, isPanelActive]);

  const invoke = async (work: () => Promise<BrowserSurfaceState>) => {
    setError(undefined);
    try {
      setState(await work());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const newTab = () => {
    setCreatingNewTab(true);
    setAddress("");
    requestAnimationFrame(() => {
      addressInputRef.current?.focus();
    });
  };

  const navigate = () => {
    const url = browserAddress(address);
    if (!url) return;
    const shouldCreate = creatingNewTab || !active;
    setCreatingNewTab(false);
    void invoke(() =>
      shouldCreate
        ? surface.createTab(url, projectId)
        : surface.navigate(active.id, url),
    );
  };

  return (
    <section
      className="browser-native"
      aria-label={zh ? "网页浏览器" : "Web browser"}
    >
      <div
        className="browser-native-tabs"
        role="tablist"
        aria-label={zh ? "打开的标签" : "Open tabs"}
      >
        {state.tabs.map((tab) => (
          <div
            key={tab.id}
            className={`browser-native-tab${tab.id === active?.id ? " active" : ""}`}
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab.id === active?.id}
              title={tab.url}
              onClick={() => {
                setCreatingNewTab(false);
                void invoke(() => surface.selectTab(tab.id));
              }}
            >
              {tab.loading && <span className="spinner" />}
              <AppIcon name="browser" size={12} />
              <span>{tab.title || tab.url}</span>
            </button>
            <IconButton
              label={zh ? "关闭标签" : "Close tab"}
              title={zh ? "关闭标签" : "Close tab"}
              onClick={() => void invoke(() => surface.closeTab(tab.id))}
            >
              <AppIcon name="close" size={12} />
            </IconButton>
          </div>
        ))}
        {state.tabs.length === 0 && (
          <span className="browser-native-tabs-empty">
            {zh ? "无打开的标签" : "No open tabs"}
          </span>
        )}
        <IconButton
          className="browser-native-new"
          label={zh ? "新建标签" : "New tab"}
          title={zh ? "新建标签" : "New tab"}
          onClick={newTab}
        >
          <AppIcon name="plus" size={14} />
        </IconButton>
      </div>
      <form
        className="browser-native-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          navigate();
        }}
      >
        <IconButton
          label={zh ? "后退" : "Back"}
          title={zh ? "后退" : "Back"}
          disabled={!active?.canGoBack}
          onClick={() => active && void invoke(() => surface.back(active.id))}
        >
          <AppIcon name="arrowLeft" size={15} />
        </IconButton>
        <IconButton
          label={zh ? "前进" : "Forward"}
          title={zh ? "前进" : "Forward"}
          disabled={!active?.canGoForward}
          onClick={() =>
            active && void invoke(() => surface.forward(active.id))
          }
        >
          <AppIcon name="arrowRight" size={15} />
        </IconButton>
        <IconButton
          label={zh ? "刷新" : "Reload"}
          title={zh ? "刷新" : "Reload"}
          disabled={!active}
          onClick={() => active && void invoke(() => surface.reload(active.id))}
        >
          <AppIcon name="refresh" size={14} />
        </IconButton>
        <div className="browser-native-address">
          <AppIcon name="browser" size={13} />
          <input
            ref={addressInputRef}
            type="text"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            aria-label={zh ? "网页地址" : "Web address"}
            placeholder={
              creatingNewTab
                ? zh
                  ? "输入新标签页网址后按回车…"
                  : "Enter URL for new tab and press Enter…"
                : "https://"
            }
            spellCheck={false}
          />
        </div>
        <Button
          type="submit"
          size="sm"
          variant="primary"
          disabled={
            !address.trim() || Boolean(browserUrlIssue(address, language))
          }
        >
          {zh ? "前往" : "Go"}
        </Button>
      </form>
      {(error || active?.error) && (
        <div className="browser-native-error" role="alert">
          {error ? describeFailure(error, language) : active?.error}
        </div>
      )}
      <div ref={viewportRef} className="browser-native-viewport">
        {!active && (
          <div className="browser-panel-status browser-native-empty">
            <span className="browser-panel-status-icon" aria-hidden="true">
              <AppIcon name="browser" size={18} />
            </span>
            <EmptyState
              className="browser-panel-status-body"
              variant="disconnected"
              title={zh ? "还没有打开的网页" : "No page open yet"}
              description={
                zh
                  ? "在上方地址栏输入网址后按回车，或新建一个标签开始浏览。"
                  : "Type an address above and press Enter, or open a new tab to start browsing."
              }
              action={
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  onClick={newTab}
                >
                  {zh ? "新建标签" : "New tab"}
                </Button>
              }
            />
          </div>
        )}
      </div>
    </section>
  );
}

export function BrowserPanel(props: BrowserPanelProps) {
  const surface =
    props.surface ??
    (typeof window !== "undefined"
      ? window.tsunami?.browserSurface
      : undefined);
  const language =
    props.language ??
    copyLanguage(props.copy) ??
    copyLanguage(props.labels) ??
    "en-US";
  const zh = language === "zh-CN";
  const [mode, setMode] = useState<"web" | "agent">(
    surface && !props.focusUrl ? "web" : "agent",
  );
  useEffect(() => {
    if (props.focusUrl) setMode("agent");
  }, [props.focusUrl, props.focusSeq]);
  useEffect(() => {
    if (!props.subscribe) return;
    return props.subscribe((event) => {
      if (event.type === "browser.activity") {
        setMode("agent");
      }
    });
  }, [props.subscribe]);
  if (!surface) return <AgentBrowserPanel {...props} language={language} />;
  return (
    <section className="browser-workspace browser-panel">
      <div
        className="browser-mode-switch"
        role="group"
        aria-label={zh ? "浏览器模式" : "Browser mode"}
      >
        <Button
          type="button"
          size="sm"
          aria-pressed={mode === "web"}
          onClick={() => setMode("web")}
        >
          {zh ? "网页视图" : "Web view"}
        </Button>
        <Button
          type="button"
          size="sm"
          aria-pressed={mode === "agent"}
          onClick={() => setMode("agent")}
        >
          {zh ? "AI 预览" : "AI preview"}
        </Button>
      </div>
      {mode === "web" ? (
        <NativeBrowserView
          surface={surface}
          projectId={props.projectId}
          language={language}
          active={props.active}
        />
      ) : (
        <AgentBrowserPanel {...props} language={language} />
      )}
    </section>
  );
}
