import { useEffect, useState } from "react";
import type { Language } from "../shared/contracts";
import { AppIcon } from "./AppIcons";
import { formatRelativeTime } from "./format";
import { Button, EmptyState } from "./ui/primitives";

export interface AttachmentRecord {
  id: string;
  name: string;
  mimeType?: string;
  sizeBytes?: number;
  contentHash?: string;
  path?: string;
  createdAt?: string;
}
export function formatAttachmentPreview(attachment: AttachmentRecord): string {
  return `${attachment.name}${attachment.mimeType ? ` · ${attachment.mimeType}` : ""}${typeof attachment.sizeBytes === "number" ? ` · ${attachment.sizeBytes} bytes` : ""}`;
}
export interface ArtifactPanelCopy {
  ariaLabel: string;
  title: string;
  refresh: string;
  empty: string;
  preview: string;
  previewHint: string;
  removeUnavailable: string;
}

export const defaultArtifactPanelCopy: ArtifactPanelCopy = {
  ariaLabel: "Attachments",
  title: "Attachments",
  refresh: "Refresh",
  empty: "No attachments.",
  preview: "Preview",
  previewHint: "Metadata only; Host does not expose file contents here.",
  removeUnavailable: "Remove (unavailable)",
};

/** Mirrors the zh-CN copy the host already keeps for this panel. */
export const zhArtifactPanelCopy: ArtifactPanelCopy = {
  ariaLabel: "工件与附件",
  title: "附件与工件",
  refresh: "刷新",
  empty: "暂无附件或工件。",
  preview: "预览",
  previewHint: "仅元数据；后台暂未提供文件内容读取。",
  removeUnavailable: "删除（暂不可用）",
};

export interface ArtifactPanelProps {
  projectId?: string;
  sessionId?: string;
  /** Selects the built-in copy when `copy` is not supplied. */
  language?: Language;
  /** Hide the in-panel heading when the host already renders the title. */
  heading?: boolean;
  onRequest: (
    method: "listAttachments" | "attachFile",
    params?: Record<string, unknown>,
  ) => Promise<unknown>;
  copy?: Partial<ArtifactPanelCopy>;
}

function formatBytes(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    return "—";
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
}

/** Short type badge: the file extension, so a card reads without a mime dictionary. */
function fileBadge(name: string): string | undefined {
  const ext = name.split(".").pop();
  if (!ext || ext === name || ext.length > 4) return undefined;
  return ext.toUpperCase();
}

function shortDigest(value: string): string {
  return value.length > 14 ? `${value.slice(0, 14)}…` : value;
}

/**
 * Read-only attachment listing with a metadata preview. The Host exposes no
 * removal method, so no remove control is rendered at all instead of a dead
 * disabled button.
 */
export function ArtifactPanel({
  projectId,
  sessionId,
  language = "en-US",
  heading = true,
  onRequest,
  copy: customCopy,
}: ArtifactPanelProps) {
  const zh = language === "zh-CN";
  const text =
    language === "zh-CN"
      ? { ...zhArtifactPanelCopy, ...customCopy }
      : { ...defaultArtifactPanelCopy, ...customCopy };
  const [items, setItems] = useState<AttachmentRecord[]>([]);
  const [selected, setSelected] = useState<AttachmentRecord>();
  const [error, setError] = useState<string>();
  const load = async () => {
    try {
      const value = await onRequest("listAttachments", {
        projectId,
        sessionId,
      });
      setItems(Array.isArray(value) ? (value as AttachmentRecord[]) : []);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };
  useEffect(() => {
    void load();
  }, [projectId, sessionId]);
  const selectedId =
    selected && items.some((item) => item.id === selected.id)
      ? selected.id
      : undefined;
  const meta = (item: AttachmentRecord) =>
    [
      formatBytes(item.sizeBytes),
      formatRelativeTime(item.createdAt, language),
      item.mimeType,
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <section
      className="product-panel artifact-panel"
      aria-label={text.ariaLabel}
    >
      <div className="product-panel-head">
        {heading ? (
          <div>
            <h2>{text.title}</h2>
          </div>
        ) : null}
        <div className="dock-toolbar">
          <span className="dock-toolbar-meta">
            {items.length > 0
              ? zh
                ? `共 ${items.length} 项`
                : `${items.length} items`
              : null}
          </span>
          <button
            type="button"
            className="ui-button ui-button-ghost ui-button-sm dock-refresh"
            onClick={() => void load()}
            title={text.refresh}
          >
            <AppIcon name="refresh" size={13} />
            <span>{text.refresh}</span>
          </button>
        </div>
      </div>
      {error && (
        <p className="inline-error" role="alert">
          {text.title}: {error}
        </p>
      )}
      {items.length === 0 ? (
        <div className="dock-empty">
          <span className="dock-empty-icon" aria-hidden="true">
            <AppIcon name="artifacts" size={18} />
          </span>
          <EmptyState
            title={text.empty}
            description={
              zh
                ? "代理产出的文件与收到的附件会列在这里。"
                : "Files the agent produces and attachments you send appear here."
            }
            action={
              <Button size="sm" variant="secondary" onClick={() => void load()}>
                {text.refresh}
              </Button>
            }
          />
        </div>
      ) : (
        <div className="dock-artifact-list" role="list">
          {items.map((item) => {
            const open = selectedId === item.id;
            return (
              <div
                className={`dock-artifact-card${open ? " selected" : ""}`}
                role="listitem"
                key={item.id}
              >
                <button
                  type="button"
                  className="dock-artifact-main"
                  aria-expanded={open}
                  onClick={() => setSelected(open ? undefined : item)}
                >
                  <span className="dock-file-badge" aria-hidden="true">
                    {fileBadge(item.name) ?? <AppIcon name="file" size={14} />}
                  </span>
                  <span className="dock-artifact-copy">
                    <strong title={item.name}>{item.name}</strong>
                    <small>{meta(item)}</small>
                  </span>
                  <AppIcon
                    name={open ? "chevronDown" : "chevronRight"}
                    size={14}
                  />
                </button>
                {open && (
                  <div className="dock-artifact-preview">
                    <span className="dock-artifact-preview-label">
                      {text.preview}
                    </span>
                    <dl className="dock-artifact-meta">
                      <div>
                        <dt>{zh ? "类型" : "Type"}</dt>
                        <dd>{item.mimeType ?? "—"}</dd>
                      </div>
                      <div>
                        <dt>{zh ? "大小" : "Size"}</dt>
                        <dd>{formatBytes(item.sizeBytes)}</dd>
                      </div>
                      <div>
                        <dt>{zh ? "创建" : "Created"}</dt>
                        <dd>{formatRelativeTime(item.createdAt, language)}</dd>
                      </div>
                      {item.path && (
                        <div>
                          <dt>{zh ? "路径" : "Path"}</dt>
                          <dd title={item.path}>{item.path}</dd>
                        </div>
                      )}
                      {item.contentHash && (
                        <div>
                          <dt>{zh ? "摘要" : "Digest"}</dt>
                          <dd title={item.contentHash}>
                            {shortDigest(item.contentHash)}
                          </dd>
                        </div>
                      )}
                    </dl>
                    <p className="dock-artifact-hint">{text.previewHint}</p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
