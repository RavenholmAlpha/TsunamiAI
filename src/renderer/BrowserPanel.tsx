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

function resultText(value: unknown): string {
  return typeof value === "string"
    ? value
    : (JSON.stringify(value, null, 2) ?? "");
}

export function BrowserPanel({ onRequest }: BrowserPanelProps) {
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
    <section className="product-panel browser-panel" aria-label="Browser">
      <div className="product-panel-head">
        <div>
          <span className="eyebrow">BROWSER</span>
          <h2>Browser session</h2>
        </div>
        <button
          disabled={busy}
          onClick={() => void run(() => onRequest("browserClose"))}
        >
          Close
        </button>
      </div>
      <div className="mcp-compose browser-compose">
        <input
          aria-label="Browser URL"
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
          Open
        </button>
        <input
          aria-label="Browser selector"
          placeholder="CSS selector"
          value={selector}
          onChange={(event) => setSelector(event.target.value)}
        />
        <input
          aria-label="Browser text"
          placeholder="Fill text"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      <div className="product-row-actions">
        <button
          disabled={busy}
          onClick={() => void action(buildBrowserAction("snapshot"))}
        >
          Snapshot
        </button>
        <button
          disabled={busy || !url.trim()}
          onClick={() =>
            void action(buildBrowserAction("navigate", { url: url.trim() }))
          }
        >
          Navigate
        </button>
        <button
          disabled={busy || !selector.trim()}
          onClick={() =>
            void action(
              buildBrowserAction("click", { selector: selector.trim() }),
            )
          }
        >
          Click
        </button>
        <button
          disabled={busy || !selector.trim()}
          onClick={() =>
            void action(
              buildBrowserAction("fill", { selector: selector.trim(), text }),
            )
          }
        >
          Fill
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
          Content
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
      <p className="panel-empty-text">{browserUnsupportedMessage()}</p>
    </section>
  );
}
