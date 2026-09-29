import { useEffect, useState } from "react";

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

export interface ArtifactPanelProps {
  projectId?: string;
  sessionId?: string;
  onRequest: (
    method: "listAttachments" | "attachFile",
    params?: Record<string, unknown>,
  ) => Promise<unknown>;
  copy?: Partial<ArtifactPanelCopy>;
}

/** Attachment listing and metadata preview. Removal is disabled because no Host removal method exists. */
export function ArtifactPanel({
  projectId,
  sessionId,
  onRequest,
  copy: customCopy,
}: ArtifactPanelProps) {
  const text = { ...defaultArtifactPanelCopy, ...customCopy };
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
  return (
    <section
      className="product-panel artifact-panel"
      aria-label={text.ariaLabel}
    >
      <div className="product-panel-head">
        <div>
          <span className="eyebrow">ARTIFACTS</span>
          <h2>{text.title}</h2>
        </div>
        <button onClick={() => void load()}>{text.refresh}</button>
      </div>
      {error && (
        <p className="inline-error" role="alert">
          {text.title}: {error}
        </p>
      )}
      <div className="product-list">
        {items.length === 0 ? (
          <p className="panel-empty-text">{text.empty}</p>
        ) : (
          items.map((item) => (
            <button
              className={`artifact-row ${selected?.id === item.id ? "selected" : ""}`}
              key={item.id}
              onClick={() => setSelected(item)}
            >
              <strong>{item.name}</strong>
              <small>{formatAttachmentPreview(item)}</small>
            </button>
          ))
        )}
      </div>
      {selected && (
        <div className="artifact-preview">
          <strong>{text.preview}</strong>
          <p>{formatAttachmentPreview(selected)}</p>
          <small>
            {selected.path ?? selected.contentHash ?? text.previewHint}
          </small>
          <button type="button" disabled title={text.removeUnavailable}>
            {text.removeUnavailable}
          </button>
        </div>
      )}
    </section>
  );
}
