import { useState } from "react";
import type { BrowserActionInput, BrowserResult } from "../runtime/browser.js";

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

function resultText(value: unknown): string {
  return typeof value === "string"
    ? value
    : (JSON.stringify(value, null, 2) ?? "");
}

export function BrowserPanel({ onRequest, labels, copy }: BrowserPanelProps) {
  const textCopy = { ...defaultBrowserPanelCopy, ...labels, ...copy };
  const [url, setUrl] = useState("");
  const [selector, setSelector] = useState("");
  const [text, setText] = useState("");
  const [result, setResult] = useState<unknown>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const run = async (operation: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      const value = await operation();
      setResult(value);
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
      {result !== undefined && (
        <pre className="browser-result">
          {resultText((result as BrowserResult)?.value ?? result)}
        </pre>
      )}
      <p className="panel-empty-text">{textCopy.unsupported}</p>
    </section>
  );
}
