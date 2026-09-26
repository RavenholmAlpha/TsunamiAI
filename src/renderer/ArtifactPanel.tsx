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
export interface ArtifactPanelProps {
  projectId?: string;
  sessionId?: string;
  onRequest: (
    method: "listAttachments" | "attachFile",
    params?: Record<string, unknown>,
  ) => Promise<unknown>;
}

/** Attachment listing and metadata preview. Removal is disabled because no Host removal method exists. */
export function ArtifactPanel({
  projectId,
  sessionId,
  onRequest,
}: ArtifactPanelProps) {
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
    <section className="product-panel artifact-panel" aria-label="Attachments">
      <div className="product-panel-head">
        <div>
          <span className="eyebrow">ARTIFACTS</span>
          <h2>Attachments</h2>
        </div>
        <button onClick={() => void load()}>Refresh</button>
      </div>
      {error && (
        <p className="inline-error" role="alert">
          Attachments: {error}
        </p>
      )}
      <div className="product-list">
        {items.length === 0 ? (
          <p className="panel-empty-text">No attachments.</p>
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
          <strong>Preview</strong>
          <p>{formatAttachmentPreview(selected)}</p>
          <small>
            {selected.path ??
              selected.contentHash ??
              "Metadata only; Host does not expose file contents here."}
          </small>
          <button disabled title="Host removeAttachment is not available yet">
            Remove (unavailable)
          </button>
        </div>
      )}
    </section>
  );
}
