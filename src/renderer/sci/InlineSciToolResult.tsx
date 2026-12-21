import type { Language } from "../../shared/contracts.js";
import type { SciPlotSpec } from "../../shared/sci-contracts.js";
import { renderLatexHtml } from "../../shared/sci-inline-math.js";
import { normalizeSciPlotSpec } from "../../shared/sci-plot-normalize.js";
import { runStatusLabel } from "../../shared/sci-report-labels.js";
import { AppIcon } from "../AppIcons";
import type { DockPanelId } from "../rightDockState";
import { SciChart } from "./SciChart";

export interface InlineSciSummary {
  kind: "plot" | "compute" | "script" | "route" | "block" | "review";
  toolName: string;
  targetPanel: DockPanelId;
  title: string;
  status?: string;
  scientificStatus?: string;
  runId?: string;
  blockId?: string;
  resultLatex?: string;
  plotSpec?: SciPlotSpec;
  /** The result came without the data of its plot, which only the archived run has. */
  plotLeftOut?: boolean;
  stdoutSnippet?: string;
  error?: string;
  verbatimSnippet?: string;
  sourcePath?: string;
  page?: number;
  routeSummary?: {
    directCount: number;
    abstractCount: number;
    inspireCount: number;
    topTitles: string[];
  };
  proposalSummary?: {
    kind: string;
    proposedStatus: string;
    scope: string;
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function parsePlotSpec(value: unknown): SciPlotSpec | undefined {
  return normalizeSciPlotSpec(value);
}

/**
 * Parses a finished scientific tool output JSON into a rich inline preview card.
 * Returns `null` if the tool is not scientific or output cannot be safely parsed.
 */
export function parseInlineSciResult(
  toolName: string | undefined,
  rawText: string | undefined,
): InlineSciSummary | null {
  if (!toolName || !toolName.startsWith("sci_") || !rawText) return null;
  const trimmed = rawText.trim();
  if (!trimmed.startsWith("{")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  const root = asRecord(parsed);
  if (!root) return null;
  const inner = asRecord(root.result) ?? root;

  if (
    toolName === "sci_plot" ||
    toolName === "sci_compute" ||
    toolName === "sci_run_script"
  ) {
    const plotSpec =
      parsePlotSpec(inner.plot_spec) ??
      (Array.isArray(inner.plot_specs)
        ? parsePlotSpec(inner.plot_specs[0])
        : undefined) ??
      parsePlotSpec(root.plot_spec);
    // An answer too long for the model has a sentence in place of its plot data.
    const plotLeftOut =
      !plotSpec &&
      [inner.plot_spec, inner.plot_specs, root.plot_spec].some(
        (spec) => typeof spec === "string",
      );
    const resultLatex =
      typeof inner.result_latex === "string"
        ? inner.result_latex
        : typeof root.result_latex === "string"
          ? root.result_latex
          : undefined;
    const runId =
      typeof root.run_id === "string"
        ? root.run_id
        : typeof inner.run_id === "string"
          ? inner.run_id
          : undefined;
    const stdout =
      typeof inner.stdout === "string" && inner.stdout.trim()
        ? inner.stdout.trim().slice(0, 360)
        : undefined;
    const status =
      typeof root.status === "string"
        ? root.status
        : typeof inner.status === "string"
          ? inner.status
          : undefined;
    const scientificStatus =
      typeof root.scientific_status === "string"
        ? root.scientific_status
        : typeof inner.scientific_status === "string"
          ? inner.scientific_status
          : undefined;

    const stderr = typeof root.stderr === "string" ? root.stderr.trim() : "";
    const error =
      status === "error"
        ? String(asRecord(root.error)?.message ?? stderr.slice(-600))
        : undefined;

    if (!plotSpec && !resultLatex && !runId && !stdout && !error) return null;

    const kind =
      plotSpec || toolName === "sci_plot"
        ? "plot"
        : toolName === "sci_run_script"
          ? "script"
          : "compute";
    const title =
      plotSpec?.title ??
      (typeof root.operation === "string"
        ? root.operation
        : typeof inner.operation === "string"
          ? inner.operation
          : toolName);

    return {
      kind,
      toolName,
      targetPanel: "compute",
      title,
      status,
      scientificStatus,
      runId,
      resultLatex,
      plotSpec,
      plotLeftOut,
      stdoutSnippet: stdout,
      error,
    };
  }

  if (toolName === "sci_route") {
    const channels = asRecord(root.channels);
    const direct = Array.isArray(channels?.channel_a_relevance)
      ? channels.channel_a_relevance
      : Array.isArray(root.direct)
        ? root.direct
        : [];
    const abstract = Array.isArray(channels?.channel_m_framework)
      ? channels.channel_m_framework
      : Array.isArray(root.abstract)
        ? root.abstract
        : [];
    const inspire = Array.isArray(channels?.channel_b_inspiration)
      ? channels.channel_b_inspiration
      : Array.isArray(root.inspire)
        ? root.inspire
        : [];
    const total = direct.length + abstract.length + inspire.length;
    if (total === 0) return null;
    const topTitles = [...direct, ...abstract, ...inspire]
      .slice(0, 3)
      .map((item) => {
        const rec = asRecord(item);
        return String(
          rec?.title ??
            rec?.section_title ??
            rec?.heading ??
            rec?.relative_path ??
            rec?.block_id ??
            "",
        ).trim();
      })
      .filter(Boolean);
    const firstBlock = asRecord(direct[0]);
    const firstCard = asRecord(abstract[0] ?? inspire[0]);
    const anchorBlock =
      typeof firstBlock?.block_id === "string"
        ? firstBlock.block_id
        : Array.isArray(firstCard?.anchor_block_ids) &&
            typeof firstCard.anchor_block_ids[0] === "string"
          ? firstCard.anchor_block_ids[0]
          : undefined;
    return {
      kind: "route",
      toolName,
      targetPanel: "literature",
      title: "3-Channel Literature Route",
      blockId: anchorBlock,
      routeSummary: {
        directCount: direct.length,
        abstractCount: abstract.length,
        inspireCount: inspire.length,
        topTitles,
      },
    };
  }

  if (toolName === "sci_show") {
    const text = typeof root.text === "string" ? root.text.trim() : "";
    const blockId =
      typeof root.block_id === "string" ? root.block_id : undefined;
    if (!text && !blockId) return null;
    return {
      kind: "block",
      toolName,
      targetPanel: "literature",
      title:
        typeof root.heading === "string" && root.heading.trim()
          ? root.heading.trim()
          : typeof root.relative_path === "string"
            ? root.relative_path
            : "Verbatim Anchor",
      blockId,
      sourcePath:
        typeof root.relative_path === "string" ? root.relative_path : undefined,
      page:
        typeof root.page_index_1based === "number"
          ? root.page_index_1based
          : undefined,
      verbatimSnippet: text.slice(0, 280),
    };
  }

  if (toolName === "sci_review_propose") {
    const proposal = asRecord(root.proposal);
    if (!proposal) return null;
    return {
      kind: "review",
      toolName,
      targetPanel: "reviews",
      title: "Human Sign-off Proposal",
      status:
        typeof root.status === "string"
          ? root.status
          : "queued_for_human_signoff",
      blockId:
        typeof proposal.blockId === "string" ? proposal.blockId : undefined,
      proposalSummary: {
        kind: String(proposal.kind ?? "derivation"),
        proposedStatus: String(proposal.proposedStatus ?? "partially_checked"),
        scope: String(proposal.scope ?? ""),
      },
    };
  }

  return null;
}

export interface InlineSciToolResultProps {
  summary: InlineSciSummary;
  language: Language;
  onOpenPanel?: (
    panel: DockPanelId,
    focus?: { runId?: string; blockId?: string },
  ) => void;
}

function formatSciStatusBadge(status: string, zh: boolean): string {
  const map: Record<string, [string, string]> = {
    computed_not_independently_validated: ["待独立核查", "Unverified"],
    symbolically_verified: ["符号已验证", "Verified"],
    supported_under_assumptions: ["假设下成立", "Supported"],
    partially_checked: ["部分核验", "Partial"],
    disputed: ["存在争议", "Disputed"],
    queued_for_human_signoff: ["待人工签核", "Awaiting sign-off"],
    cancelled: ["已取消", "Cancelled"],
    failed: ["失败", "Failed"],
    error: ["失败", "Failed"],
  };
  return map[status]?.[zh ? 0 : 1] ?? runStatusLabel(status, zh);
}

export function InlineSciToolResult({
  summary,
  language,
  onOpenPanel,
}: InlineSciToolResultProps) {
  const zh = language === "zh-CN";
  const statusTone =
    summary.status === "error" || summary.status === "failed"
      ? "err"
      : summary.kind === "review" || summary.status === "cancelled"
        ? "warn"
        : "ok";

  const iconName =
    summary.targetPanel === "compute"
      ? "functionSquare"
      : summary.targetPanel === "reviews"
        ? "shieldCheck"
        : "bookOpen";

  const openButtonLabel =
    summary.targetPanel === "compute"
      ? zh
        ? "在绘图台展开"
        : "Open in Compute & Plot"
      : summary.targetPanel === "reviews"
        ? zh
          ? "去签核台审批"
          : "Open Review Sign-off"
        : zh
          ? "在文献库查看"
          : "Inspect in Literature";

  return (
    <div className={`inline-sci-card kind-${summary.kind}`}>
      <div className="inline-sci-head">
        <div className="inline-sci-title-wrap">
          <span className="inline-sci-icon" aria-hidden="true">
            <AppIcon name={iconName} size={14} />
          </span>
          <strong className="inline-sci-title">{summary.title}</strong>
          {summary.runId && (
            <code className="sci-badge-mono">{summary.runId}</code>
          )}
          {summary.scientificStatus && statusTone !== "err" && (
            <span
              className={`sci-pill ${statusTone}`}
              title={summary.scientificStatus}
            >
              {formatSciStatusBadge(summary.scientificStatus, zh)}
            </span>
          )}
          {(!summary.scientificStatus || statusTone === "err") &&
            summary.status && (
              <span className={`sci-pill ${statusTone}`}>
                {formatSciStatusBadge(summary.status, zh)}
              </span>
            )}
        </div>
        {onOpenPanel && (
          <button
            type="button"
            className="inline-sci-open-btn"
            onClick={() =>
              onOpenPanel(summary.targetPanel, {
                runId: summary.runId,
                blockId: summary.blockId,
              })
            }
          >
            <span>{openButtonLabel}</span>
            <AppIcon name="chevronRight" size={12} />
          </button>
        )}
      </div>

      {summary.resultLatex && (
        <div
          className="sci-math-block inline-sci-math"
          dangerouslySetInnerHTML={{
            __html: renderLatexHtml(summary.resultLatex, true),
          }}
        />
      )}

      {summary.plotSpec && (
        <div className="inline-sci-chart">
          <SciChart
            spec={summary.plotSpec}
            language={language}
            height={235}
            compact
            publicationFrame
          />
        </div>
      )}

      {summary.plotLeftOut && (
        <div className="inline-sci-meta">
          {zh
            ? "图表数据太大，没有随对话保存；完整的图在这次计算的留档里，可在绘图台查看。"
            : "The chart data was too large to keep in the conversation; the archived run has the whole chart, see it in Compute & Plot."}
        </div>
      )}

      {summary.error && (
        <pre className="inline-sci-snippet">{summary.error}</pre>
      )}

      {summary.stdoutSnippet && !summary.plotSpec && !summary.resultLatex && (
        <pre className="inline-sci-snippet">{summary.stdoutSnippet}</pre>
      )}

      {summary.routeSummary && (
        <div className="inline-sci-route">
          <div className="inline-sci-route-pills">
            <span className="sci-pill ok">
              {zh ? "直击" : "Direct"}: {summary.routeSummary.directCount}
            </span>
            <span className="sci-pill">
              {zh ? "结构抽象" : "Abstract"}:{" "}
              {summary.routeSummary.abstractCount}
            </span>
            <span className="sci-pill warn">
              {zh ? "跨域启发" : "Cross-domain"}:{" "}
              {summary.routeSummary.inspireCount}
            </span>
          </div>
          {summary.routeSummary.topTitles.length > 0 && (
            <ul className="inline-sci-route-list">
              {summary.routeSummary.topTitles.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {summary.verbatimSnippet && (
        <div className="inline-sci-verbatim">
          {(summary.sourcePath || summary.page !== undefined) && (
            <div className="inline-sci-meta">
              {summary.sourcePath && <span>{summary.sourcePath}</span>}
              {summary.page !== undefined && (
                <span>
                  {zh ? `第 ${summary.page} 页` : `p. ${summary.page}`}
                </span>
              )}
              {summary.blockId && (
                <code className="sci-badge-mono">
                  {summary.blockId.slice(0, 12)}
                </code>
              )}
            </div>
          )}
          <blockquote>{summary.verbatimSnippet}</blockquote>
        </div>
      )}

      {summary.proposalSummary && (
        <div className="inline-sci-proposal">
          <span className="sci-pill warn">
            {summary.proposalSummary.kind} →{" "}
            {summary.proposalSummary.proposedStatus}
          </span>
          {summary.proposalSummary.scope && (
            <span>{summary.proposalSummary.scope}</span>
          )}
        </div>
      )}
    </div>
  );
}
