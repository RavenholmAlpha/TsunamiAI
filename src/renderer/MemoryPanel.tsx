import { useState } from "react";
import type { MemoryUpdate } from "../runtime/memory.js";
import { describeFailure } from "./ui/TechnicalErrorDetails";

export type MemoryRequest = (
  method: "rememberMemory" | "searchMemory" | "updateMemory" | "forgetMemory",
  params: Record<string, unknown>,
) => Promise<unknown>;

export interface MemoryPanelProps {
  projectId?: string;
  sessionId?: string;
  entries?: MemoryPanelEntry[];
  onRequest: MemoryRequest;
  labels?: Partial<MemoryPanelCopy>;
  copy?: Partial<MemoryPanelCopy>;
}

export interface MemoryPanelCopy {
  ariaLabel: string;
  title: string;
  search: string;
  searchPlaceholder: string;
  keyPlaceholder: string;
  contentPlaceholder: string;
  remember: string;
  empty: string;
  save: string;
  forget: string;
  unsupported: string;
}

export const defaultMemoryPanelCopy: MemoryPanelCopy = {
  ariaLabel: "Memory",
  title: "Persistent memory",
  search: "Search",
  searchPlaceholder: "Search memory",
  keyPlaceholder: "Key",
  contentPlaceholder: "Remember something",
  remember: "Remember",
  empty: "No memory entries loaded.",
  save: "Save current",
  forget: "Forget",
  unsupported:
    "Memory artifacts are metadata only; the Host does not expose artifact content operations.",
};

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
  labels,
  copy,
}: MemoryPanelProps) {
  const text = { ...defaultMemoryPanelCopy, ...labels, ...copy };
  // The copy table lives in App.tsx (outside this file's scope), so the labels
  // the editing row needs are derived from the title like SchedulePanel does.
  const zh = /[\u3400-\u9fff]/.test(text.title);
  const [entries, setEntries] = useState<MemoryPanelEntry[]>(initialEntries);
  const [query, setQuery] = useState("");
  const [key, setKey] = useState("");
  const [content, setContent] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string>();
  const [draft, setDraft] = useState("");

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

  const startEdit = (entry: MemoryPanelEntry) => {
    setEditingId(entry.id);
    setDraft(entry.content);
  };

  const cancelEdit = () => {
    setEditingId(undefined);
    setDraft("");
  };

  /**
   * Persists the edited content. The local row is updated even when the Host
   * answers with something unexpected, so a saved edit is always visible.
   */
  const saveEdit = (entry: MemoryPanelEntry) => {
    const next = draft.trim();
    if (!next || next === entry.content) return;
    return run(async () => {
      const patch: MemoryUpdate = { content: next };
      const value = await onRequest("updateMemory", { id: entry.id, ...patch });
      setEntries((current) =>
        current.map((item) =>
          item.id === entry.id
            ? value && typeof value === "object"
              ? (value as MemoryPanelEntry)
              : { ...item, content: next }
            : item,
        ),
      );
      cancelEdit();
    });
  };

  const forget = (id: string) =>
    run(async () => {
      await onRequest("forgetMemory", { id });
      setEntries((current) => current.filter((entry) => entry.id !== id));
      if (editingId === id) cancelEdit();
    });

  /** Saving only makes sense once the draft differs from the stored content. */
  const canSaveDraft = (entry: MemoryPanelEntry) =>
    !busy && draft.trim() !== "" && draft.trim() !== entry.content;

  return (
    <section className="product-panel memory-panel" aria-label={text.ariaLabel}>
      <div className="product-panel-head">
        <div>
          <h2>{text.title}</h2>
        </div>
        <button disabled={busy} onClick={() => void search()}>
          {text.search}
        </button>
      </div>
      <div className="mcp-compose memory-compose">
        <input
          aria-label={text.searchPlaceholder}
          placeholder={text.searchPlaceholder}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <input
          aria-label={text.keyPlaceholder}
          placeholder={text.keyPlaceholder}
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
        <input
          aria-label={text.contentPlaceholder}
          placeholder={text.contentPlaceholder}
          value={content}
          onChange={(event) => setContent(event.target.value)}
        />
        <button
          disabled={busy || !key.trim() || !content.trim()}
          onClick={() => void remember()}
        >
          {text.remember}
        </button>
      </div>
      {error && (
        <p className="inline-error" role="alert">
          Memory: {describeFailure(error, zh ? "zh-CN" : "en-US")}
        </p>
      )}
      <div className="product-list">
        {entries.length === 0 ? (
          <p className="panel-empty-text">{text.empty}</p>
        ) : (
          entries.map((entry) => (
            <article className="product-row memory-row" key={entry.id}>
              <div className="product-row-main">
                <strong>{entry.key}</strong>
                {editingId === entry.id ? (
                  <input
                    aria-label={zh ? "编辑记忆内容" : "Edit memory content"}
                    value={draft}
                    disabled={busy}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void saveEdit(entry);
                      } else if (event.key === "Escape") {
                        event.preventDefault();
                        cancelEdit();
                      }
                    }}
                  />
                ) : (
                  <small>{entry.content}</small>
                )}
                <small>
                  {entry.status ? `${entry.status} · ` : ""}
                  {zh ? "置信度" : "confidence"} {entry.confidence ?? "—"}
                </small>
              </div>
              <div className="product-row-actions">
                {editingId === entry.id ? (
                  <>
                    <button
                      disabled={!canSaveDraft(entry)}
                      onClick={() => void saveEdit(entry)}
                    >
                      {text.save}
                    </button>
                    <button disabled={busy} onClick={cancelEdit}>
                      {zh ? "取消" : "Cancel"}
                    </button>
                  </>
                ) : (
                  <>
                    <button disabled={busy} onClick={() => startEdit(entry)}>
                      {zh ? "编辑" : "Edit"}
                    </button>
                    <button
                      className="danger"
                      disabled={busy}
                      onClick={() => void forget(entry.id)}
                    >
                      {text.forget}
                    </button>
                  </>
                )}
              </div>
            </article>
          ))
        )}
      </div>
      <p className="panel-empty-text">{text.unsupported}</p>
    </section>
  );
}
