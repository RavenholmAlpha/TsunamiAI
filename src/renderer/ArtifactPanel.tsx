import { useEffect, useState } from "react";
import type { Language } from "../shared/contracts";
import type {
  AttachmentContentPayload,
  SciPlotSpec,
} from "../shared/sci-contracts.js";
import { normalizeSciPlotSpec } from "../shared/sci-plot-normalize.js";
import { AppIcon } from "./AppIcons";
import { formatRelativeTime } from "./format";
import { MarkdownMessage } from "./MarkdownMessage";
import { PdfPageViewer } from "./sci/PdfPageViewer";
import { SciChart } from "./sci/SciChart";
import { Button, EmptyState } from "./ui/primitives";
import { describeFailure } from "./ui/TechnicalErrorDetails";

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
    method: "listAttachments" | "attachFile" | "readAttachment",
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
  const [previewMap, setPreviewMap] = useState<
    Record<string, AttachmentContentPayload | { error: string }>
  >({});
  const [loadingId, setLoadingId] = useState<string>();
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

  useEffect(() => {
    if (!selectedId || previewMap[selectedId]) return;
    let cancelled = false;
    setLoadingId(selectedId);
    void onRequest("readAttachment", { attachmentId: selectedId })
      .then((res) => {
        if (cancelled) return;
        if (res && typeof res === "object" && "kind" in res) {
          setPreviewMap((prev) => ({
            ...prev,
            [selectedId]: res as AttachmentContentPayload,
          }));
        }
      })
      .catch((reason) => {
        if (cancelled) return;
        setPreviewMap((prev) => ({
          ...prev,
          [selectedId]: {
            error: reason instanceof Error ? reason.message : String(reason),
          },
        }));
      })
      .finally(() => {
        if (!cancelled) setLoadingId(undefined);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, onRequest, previewMap]);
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
          {text.title}: {describeFailure(error, language)}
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
                    <ArtifactContentPreview
                      item={item}
                      payload={previewMap[item.id]}
                      loading={loadingId === item.id}
                      language={language}
                      fallbackHint={text.previewHint}
                    />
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

function tryExtractPlotSpec(text: string): SciPlotSpec | undefined {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return undefined;
    const direct = normalizeSciPlotSpec(parsed);
    if (direct) return direct;
    const inner = parsed.result as Record<string, unknown> | undefined;
    if (inner && typeof inner === "object") {
      const fromInner = normalizeSciPlotSpec(inner.plot_spec);
      if (fromInner) return fromInner;
      const fromNested = normalizeSciPlotSpec(
        (inner.result as Record<string, unknown> | undefined)?.plot_spec,
      );
      if (fromNested) return fromNested;
    }
  } catch {
    /* not valid JSON */
  }
  return undefined;
}

function ArtifactContentPreview({
  item,
  payload,
  loading,
  language,
  fallbackHint,
}: {
  item: AttachmentRecord;
  payload?: AttachmentContentPayload | { error: string };
  loading: boolean;
  language: Language;
  fallbackHint: string;
}) {
  const zh = language === "zh-CN";
  if (loading) {
    return (
      <div className="sci-artifact-preview-content">
        <span className="dock-artifact-hint">
          {zh ? "正在加载内容预览…" : "Loading preview…"}
        </span>
      </div>
    );
  }
  if (!payload) {
    return <p className="dock-artifact-hint">{fallbackHint}</p>;
  }
  if ("error" in payload) {
    return (
      <p className="inline-error" role="alert">
        {zh ? "无法读取文件内容：" : "Could not read the file: "}
        {describeFailure(payload.error, language)}
      </p>
    );
  }

  const ext = item.name.split(".").pop()?.toLowerCase() ?? "";
  if (payload.kind === "image" && payload.base64) {
    const mime = payload.mimeType || "image/png";
    return (
      <div className="sci-artifact-preview-content">
        <img
          className="sci-artifact-img"
          src={`data:${mime};base64,${payload.base64}`}
          alt={item.name}
        />
      </div>
    );
  }

  if (payload.mimeType === "application/pdf" && payload.base64) {
    return (
      <div className="sci-artifact-preview-content">
        <PdfPageViewer
          base64={payload.base64}
          title={item.name}
          language={language}
        />
      </div>
    );
  }

  if (payload.kind === "text" && typeof payload.text === "string") {
    if (ext === "json") {
      const plotSpec = tryExtractPlotSpec(payload.text);
      if (plotSpec) {
        return (
          <div className="sci-artifact-preview-content">
            <SciChart
              spec={plotSpec}
              language={language}
              height={260}
              compact
            />
          </div>
        );
      }
    }
    if (ext === "md" || ext === "markdown" || ext === "tex") {
      return (
        <div className="sci-artifact-preview-content">
          <MarkdownMessage content={payload.text} language={language} />
        </div>
      );
    }
    if (ext === "csv" || ext === "tsv") {
      const sep = ext === "tsv" ? "\t" : ",";
      const allRows = payload.text
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0)
        .map((l) => l.split(sep).map((c) => c.trim()));
      const rows = allRows.slice(0, 40);
      const csvPlot = buildCsvPlotSpec(item.name, allRows);
      if (rows.length > 0) {
        return (
          <div className="sci-artifact-preview-content">
            {csvPlot && (
              <SciChart
                spec={csvPlot}
                language={language}
                height={220}
                compact
              />
            )}
            <table className="sci-csv-table">
              <thead>
                <tr>
                  {rows[0]!.map((cell, i) => (
                    <th key={i}>{cell}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.slice(1).map((row, rIdx) => (
                  <tr key={rIdx}>
                    {row.map((cell, cIdx) => (
                      <td key={cIdx}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
    }
    return (
      <div className="sci-artifact-preview-content">
        <pre className="sci-verbatim-pre">{payload.text.slice(0, 40_000)}</pre>
      </div>
    );
  }

  return <p className="dock-artifact-hint">{fallbackHint}</p>;
}

function buildCsvPlotSpec(
  title: string,
  rows: string[][],
): SciPlotSpec | undefined {
  if (rows.length < 3 || (rows[0]?.length ?? 0) < 2) return undefined;
  const header = rows[0]!;
  const hasHeader = header.some((cell) => Number.isNaN(Number(cell)));
  const dataRows = (hasHeader ? rows.slice(1) : rows).slice(0, 500);
  const colNames = hasHeader
    ? header
    : header.map((_, i) => (i === 0 ? "x" : `y${i}`));
  const seriesCount = Math.min(colNames.length - 1, 6);
  const series: SciPlotSpec["series"] = [];
  for (let c = 1; c <= seriesCount; c += 1) {
    const pts: Array<[number, number]> = [];
    for (const row of dataRows) {
      const x = Number(row[0]);
      const y = Number(row[c]);
      if (Number.isFinite(x) && Number.isFinite(y)) pts.push([x, y]);
    }
    if (pts.length >= 2) {
      series.push({ name: colNames[c] || `col_${c}`, type: "line", data: pts });
    }
  }
  if (!series.length) return undefined;
  return {
    title,
    chartType: "line",
    xAxis: { label: colNames[0] || "x", scale: "value" },
    yAxis: {
      label: series.length === 1 ? series[0]!.name : "value",
      scale: "value",
    },
    series,
  };
}
