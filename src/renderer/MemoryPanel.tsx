import { useState } from "react";
import type { MemoryUpdate } from "../runtime/memory.js";

export type MemoryRequest = (
  method: "rememberMemory" | "searchMemory" | "updateMemory" | "forgetMemory",
  params: Record<string, unknown>,
) => Promise<unknown>;

export interface MemoryPanelProps {
  projectId?: string;
  sessionId?: string;
  entries?: MemoryPanelEntry[];
  onRequest: MemoryRequest;
}

export interface MemoryPanelEntry {
  id: string;
  key: string;
  content: string;
  status?: string;
  confidence?: number;
}

export function buildMemorySearchParams(
  query: string,
  scope: Pick<MemoryPanelProps, "projectId" | "sessionId"> = {},
): Record<string, unknown> {
  return {
    query: query.trim(),
    ...(scope.projectId ? { projectId: scope.projectId } : {}),
    ...(scope.sessionId ? { sessionId: scope.sessionId } : {}),
  };
}

export function memoryUnsupportedMessage(): string {
  return "Memory artifacts are metadata only; the Host does not expose artifact content operations.";
}

function asEntries(value: unknown): MemoryPanelEntry[] {
  return Array.isArray(value) ? (value as MemoryPanelEntry[]) : [];
}

export function MemoryPanel({
  projectId,
  sessionId,
  entries: initialEntries = [],
  onRequest,
}: MemoryPanelProps) {
  const [entries, setEntries] = useState<MemoryPanelEntry[]>(initialEntries);
  const [query, setQuery] = useState("");
  const [key, setKey] = useState("");
  const [content, setContent] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const run = async (operation: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await operation();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const search = () =>
    run(async () => {
      const value = await onRequest(
        "searchMemory",
        buildMemorySearchParams(query, { projectId, sessionId }),
      );
      setEntries(asEntries(value));
    });

  const remember = () => {
    if (!key.trim() || !content.trim()) return;
    return run(async () => {
      const value = await onRequest("rememberMemory", {
        key: key.trim(),
        content: content.trim(),
        ...(projectId ? { projectId } : {}),
        ...(sessionId ? { sessionId } : {}),
      });
      if (value && typeof value === "object") {
        setEntries((current) => [value as MemoryPanelEntry, ...current]);
      }
      setKey("");
      setContent("");
    });
  };

  const update = (entry: MemoryPanelEntry) =>
    run(async () => {
      const patch: MemoryUpdate = { content: entry.content };
      const value = await onRequest("updateMemory", { id: entry.id, ...patch });
      if (value && typeof value === "object") {
        setEntries((current) =>
          current.map((item) =>
            item.id === entry.id ? (value as MemoryPanelEntry) : item,
          ),
        );
      }
    });

  const forget = (id: string) =>
    run(async () => {
      await onRequest("forgetMemory", { id });
      setEntries((current) => current.filter((entry) => entry.id !== id));
    });

  return (
    <section className="product-panel memory-panel" aria-label="Memory">
      <div className="product-panel-head">
        <div>
          <span className="eyebrow">MEMORY</span>
          <h2>Persistent memory</h2>
        </div>
        <button disabled={busy} onClick={() => void search()}>
          Search
        </button>
      </div>
      <div className="mcp-compose memory-compose">
        <input
          aria-label="Memory search"
          placeholder="Search memory"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <input
          aria-label="Memory key"
          placeholder="Key"
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
        <input
          aria-label="Memory content"
          placeholder="Remember something"
          value={content}
          onChange={(event) => setContent(event.target.value)}
        />
        <button
          disabled={busy || !key.trim() || !content.trim()}
          onClick={() => void remember()}
        >
          Remember
        </button>
      </div>
      {error && (
        <p className="inline-error" role="alert">
          Memory: {error}
        </p>
      )}
      <div className="product-list">
        {entries.length === 0 ? (
          <p className="panel-empty-text">No memory entries loaded.</p>
        ) : (
          entries.map((entry) => (
            <article className="product-row memory-row" key={entry.id}>
              <div className="product-row-main">
                <strong>{entry.key}</strong>
                <small>{entry.content}</small>
                <small>
                  {entry.status} · confidence {entry.confidence}
                </small>
              </div>
              <div className="product-row-actions">
                <button disabled={busy} onClick={() => void update(entry)}>
                  Save current
                </button>
                <button
                  className="danger"
                  disabled={busy}
                  onClick={() => void forget(entry.id)}
                >
                  Forget
                </button>
              </div>
            </article>
          ))
        )}
      </div>
      <p className="panel-empty-text">{memoryUnsupportedMessage()}</p>
    </section>
  );
}
