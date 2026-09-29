import { useEffect, useRef, useState } from "react";
import type { BrowserActionInput, BrowserResult } from "../runtime/browser.js";
import type {
  BrowserSurfaceApi,
  BrowserSurfaceState,
  Language,
} from "../shared/contracts.js";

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

export const defaultBrowserPanelCopy: BrowserPanelCopy = {
  ariaLabel: "Browser",
  title: "Browser session",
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

function AgentBrowserPanel({ onRequest, labels, copy }: BrowserPanelProps) {
  const textCopy = { ...defaultBrowserPanelCopy, ...labels, ...copy };
  const [url, setUrl] = useState("");
  const [selector, setSelector] = useState("");
  const [text, setText] = useState("");
  const [result, setResult] = useState<unknown>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState(false);
  const [frame, setFrame] = useState<string>();
  const [frameError, setFrameError] = useState<string>();
  const inFlight = useRef(false);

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
    if (!live) return;
    void refreshFrame();
    const timer = window.setInterval(
      () => void refreshFrame(),
      FRAME_INTERVAL_MS,
    );
    return () => window.clearInterval(timer);
    // refreshFrame only closes over stable refs and onRequest.
  }, [live, onRequest]);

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

  return (
    <section
      className="product-panel browser-panel"
      aria-label={textCopy.ariaLabel}
    >
      <div className="product-panel-head">
        <div>
          <span className="eyebrow">BROWSER</span>
          <h2>{textCopy.title}</h2>
        </div>
        <button
          disabled={busy}
          onClick={() => void run(() => onRequest("browserClose"))}
        >
          {textCopy.close}
        </button>
      </div>
      <div className="mcp-compose browser-compose">
        <input
          aria-label={textCopy.url}
          placeholder="https://example.com"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
        <button
          disabled={busy || !url.trim()}
          onClick={() =>
            void run(() =>
              onRequest("browserOpen", { url: url.trim(), headless: true }),
            )
          }
        >
          {textCopy.open}
        </button>
        <input
          aria-label={textCopy.selector}
          placeholder={textCopy.selector}
          value={selector}
          onChange={(event) => setSelector(event.target.value)}
        />
        <input
          aria-label={textCopy.text}
          placeholder={textCopy.fillText}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      <div className="product-row-actions">
        <button
          disabled={busy}
          onClick={() => void action(buildBrowserAction("snapshot"))}
        >
          {textCopy.snapshot}
        </button>
        <button
          disabled={busy || !url.trim()}
          onClick={() =>
            void action(buildBrowserAction("navigate", { url: url.trim() }))
          }
        >
          {textCopy.navigate}
        </button>
        <button
          disabled={busy || !selector.trim()}
          onClick={() =>
            void action(
              buildBrowserAction("click", { selector: selector.trim() }),
            )
          }
        >
          {textCopy.click}
        </button>
        <button
          disabled={busy || !selector.trim()}
          onClick={() =>
            void action(
              buildBrowserAction("fill", { selector: selector.trim(), text }),
            )
          }
        >
          {textCopy.fill}
        </button>
        <button
          type="button"
          aria-pressed={live}
          onClick={() => setLive((current) => !current)}
        >
          {live ? "Stop live view" : "Live view"}
        </button>
        <button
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
        </button>
      </div>
      {error && (
        <p className="inline-error" role="alert">
          Browser: {error}
        </p>
      )}
      {live && (
        <figure className="browser-live" aria-live="off">
          {frame ? (
            <img src={frame} alt="Live browser viewport" />
          ) : (
            <p className="panel-empty-text">Waiting for the first frame…</p>
          )}
          {frameError && (
            <figcaption className="inline-error">{frameError}</figcaption>
          )}
        </figure>
      )}
      {result !== undefined && (
        <pre className="browser-result">
          {resultText((result as BrowserResult)?.value ?? result)}
        </pre>
      )}
      <p className="panel-empty-text">{textCopy.unsupported}</p>
    </section>
  );
}

function browserAddress(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (/^[a-z][a-z\d+.-]*:/i.test(trimmed) || /^[a-zA-Z]:[\\/]/.test(trimmed))
    return trimmed;
  return `https://${trimmed}`;
}

function NativeBrowserView({
  surface,
  projectId,
  language,
}: {
  surface: BrowserSurfaceApi;
  projectId?: string;
  language: Language;
}) {
  const zh = language === "zh-CN";
  const [state, setState] = useState<BrowserSurfaceState>({ tabs: [] });
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string>();
  const viewportRef = useRef<HTMLDivElement>(null);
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
    setAddress(active?.url ?? "");
  }, [active?.url]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const updateBounds = () => {
      const rect = viewport.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return;
      void surface.setBounds({
        x: Math.max(0, Math.round(rect.left)),
        y: Math.max(0, Math.round(rect.top)),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      });
    };
    updateBounds();
    void surface.setVisible(true);
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(updateBounds)
        : undefined;
    observer?.observe(viewport);
    window.addEventListener("resize", updateBounds);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", updateBounds);
      void surface.setVisible(false);
    };
  }, [surface]);

  const invoke = async (work: () => Promise<BrowserSurfaceState>) => {
    setError(undefined);
    try {
      setState(await work());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const navigate = () => {
    const url = browserAddress(address);
    if (!url) return;
    void invoke(() =>
      active
        ? surface.navigate(active.id, url)
        : surface.createTab(url, projectId),
    );
  };

  return (
    <section
      className="browser-native"
      aria-label={zh ? "网页浏览器" : "Web browser"}
    >
      <div className="browser-native-tabs" role="tablist">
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
              onClick={() => void invoke(() => surface.selectTab(tab.id))}
            >
              {tab.loading && <span className="spinner" />}
              <span>{tab.title || tab.url}</span>
            </button>
            <button
              type="button"
              aria-label={zh ? "关闭标签" : "Close tab"}
              title={zh ? "关闭标签" : "Close tab"}
              onClick={() => void invoke(() => surface.closeTab(tab.id))}
            >
              ×
            </button>
          </div>
        ))}
        <button
          type="button"
          className="browser-native-new"
          aria-label={zh ? "新建标签" : "New tab"}
          title={zh ? "新建标签" : "New tab"}
          onClick={() =>
            void invoke(() =>
              surface.createTab("https://example.com", projectId),
            )
          }
        >
          +
        </button>
      </div>
      <form
        className="browser-native-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          navigate();
        }}
      >
        <button
          type="button"
          disabled={!active?.canGoBack}
          aria-label={zh ? "后退" : "Back"}
          title={zh ? "后退" : "Back"}
          onClick={() => active && void invoke(() => surface.back(active.id))}
        >
          ←
        </button>
        <button
          type="button"
          disabled={!active?.canGoForward}
          aria-label={zh ? "前进" : "Forward"}
          title={zh ? "前进" : "Forward"}
          onClick={() =>
            active && void invoke(() => surface.forward(active.id))
          }
        >
          →
        </button>
        <button
          type="button"
          disabled={!active}
          aria-label={zh ? "刷新" : "Reload"}
          title={zh ? "刷新" : "Reload"}
          onClick={() => active && void invoke(() => surface.reload(active.id))}
        >
          ↻
        </button>
        <input
          type="text"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          aria-label={zh ? "网页地址" : "Web address"}
          placeholder="https://"
          spellCheck={false}
        />
        <button type="submit" disabled={!address.trim()}>
          {zh ? "前往" : "Go"}
        </button>
      </form>
      {(error || active?.error) && (
        <div className="browser-native-error" role="alert">
          {error || active?.error}
        </div>
      )}
      <div ref={viewportRef} className="browser-native-viewport">
        {!active && (
          <p>{zh ? "输入地址以打开网页" : "Enter an address to open a page"}</p>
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
  const language = props.language ?? "en-US";
  const [mode, setMode] = useState<"web" | "agent">(surface ? "web" : "agent");
  if (!surface) return <AgentBrowserPanel {...props} />;
  return (
    <section className="browser-workspace">
      <div
        className="browser-mode-switch"
        role="group"
        aria-label={language === "zh-CN" ? "浏览器模式" : "Browser mode"}
      >
        <button
          type="button"
          aria-pressed={mode === "web"}
          onClick={() => setMode("web")}
        >
          {language === "zh-CN" ? "网页" : "Web view"}
        </button>
        <button
          type="button"
          aria-pressed={mode === "agent"}
          onClick={() => setMode("agent")}
        >
          AI preview
        </button>
      </div>
      {mode === "web" ? (
        <NativeBrowserView
          surface={surface}
          projectId={props.projectId}
          language={language}
        />
      ) : (
        <AgentBrowserPanel {...props} />
      )}
    </section>
  );
}
