import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { Language, RunEvent } from "../../shared/contracts.js";
import type { SciBlockRecord } from "../../shared/sci-contracts.js";
import type {
  SciReportFigure,
  SciSolveReport,
  SciSolveReportListItem,
} from "../../shared/sci-report-contracts.js";
import { AppIcon } from "../AppIcons";
import { MarkdownMessage } from "../MarkdownMessage";
import type { DockRequest } from "../RightDock";
import { renderLatexHtml } from "./mathRender";
import { PdfPageViewer } from "./PdfPageViewer";
import { SciChart } from "./SciChart";
import "./sci-report.css";

export interface ReportPanelProps {
  projectId?: string;
  sessionId?: string;
  language: Language;
  request: DockRequest;
  subscribe: (listener: (event: RunEvent) => void) => () => void;
  focusReportId?: string;
  focusSeq?: number;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  onOpenSourceBlock?: (blockId: string) => void;
}

interface SourceFilePayload {
  base64?: string;
  mimeType?: string;
  relativePath?: string;
}

function FigureBlock({
  figure,
  index,
  projectId,
  language,
  request,
}: {
  figure: SciReportFigure;
  index: number;
  projectId?: string;
  language: Language;
  request: DockRequest;
}) {
  const zh = language === "zh-CN";
  const hasInteractive = Boolean(figure.plotSpec);
  const hasStatic = Boolean(figure.staticImagePath);
  const [viewMode, setViewMode] = useState<"interactive" | "static">(
    hasInteractive ? "interactive" : "static",
  );
  const [staticSrc, setStaticSrc] = useState<string>();
  const [staticLoading, setStaticLoading] = useState(false);

  useEffect(() => {
    if (viewMode !== "static" || !figure.staticImagePath || !projectId) return;
    if (staticSrc) return;
    let alive = true;
    setStaticLoading(true);
    void request("sciReadSourceFile", {
      projectId,
      relativePath: figure.staticImagePath,
    })
      .then((res) => {
        if (!alive) return;
        const payload = res as SourceFilePayload | undefined;
        if (payload?.base64) {
          const mime =
            payload.mimeType ||
            (figure.staticImagePath?.endsWith(".svg")
              ? "image/svg+xml"
              : "image/png");
          setStaticSrc(`data:${mime};base64,${payload.base64}`);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setStaticLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [viewMode, figure.staticImagePath, projectId, request, staticSrc]);

  const exportCsv = () => {
    if (!figure.plotSpec) return;
    const rows = ["series,x,y"];
    for (const s of figure.plotSpec.series) {
      for (const pt of s.data) {
        rows.push(`${JSON.stringify(s.name)},${pt[0] ?? ""},${pt[1] ?? ""}`);
      }
    }
    const blob = new Blob([rows.join("\n")], {
      type: "text/csv;charset=utf-8",
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${figure.figureId || `fig-${index}`}.csv`;
    a.click();
  };

  return (
    <figure className="sci-fig-frame">
      <div className="sci-fig-head">
        <div className="sci-fig-title">
          <span className="sci-sec-num">Fig. {index}</span>
          {figure.title}
        </div>
        <div style={{ display: "flex", gap: 5 }}>
          {hasInteractive && hasStatic && (
            <button
              type="button"
              className="sci-rep-btn compact"
              onClick={() =>
                setViewMode((v) =>
                  v === "interactive" ? "static" : "interactive",
                )
              }
            >
              {viewMode === "interactive"
                ? zh
                  ? "静态高清图"
                  : "HD Static"
                : zh
                  ? "交互曲线"
                  : "Interactive"}
            </button>
          )}
          {hasInteractive && (
            <button
              type="button"
              className="sci-rep-btn compact"
              onClick={exportCsv}
            >
              CSV
            </button>
          )}
        </div>
      </div>

      {viewMode === "interactive" && figure.plotSpec ? (
        <SciChart
          spec={figure.plotSpec}
          language={language}
          height={260}
          compact
          publicationFrame
        />
      ) : (
        <div className="sci-fig-static">
          {staticLoading ? (
            <span style={{ fontSize: 11.5, color: "var(--muted)" }}>
              {zh ? "正在加载出版级图像…" : "Loading publication figure..."}
            </span>
          ) : staticSrc ? (
            <img src={staticSrc} alt={figure.title} />
          ) : (
            <span style={{ fontSize: 11.5, color: "var(--muted)" }}>
              {figure.staticImagePath ?? (zh ? "暂无图像" : "No image")}
            </span>
          )}
        </div>
      )}

      {(figure.caption || figure.runId) && (
        <figcaption className="sci-fig-cap">
          <span>{figure.caption ?? ""}</span>
          {figure.runId && <code className="mono">{figure.runId}</code>}
        </figcaption>
      )}
    </figure>
  );
}

function formatConditionText(raw: string): string {
  if (raw.includes("$")) return raw;
  return raw
    .replace(/\bomega_L\b/g, "ω_L")
    .replace(/\bomega_\\gamma\b/g, "ω_γ")
    .replace(/\bkappa_\\gamma\b/g, "κ_γ")
    .replace(/\bsigma_\\perp\b/g, "σ_⊥")
    .replace(/\bxi\b/g, "ξ")
    .replace(/p_\{([^}]+)\}/g, "p_$1")
    .replace(/m_\{([^}]+)\}/g, "m_$1");
}

export function ReportPanel({
  projectId,
  sessionId,
  language,
  request,
  subscribe,
  focusReportId,
  focusSeq,
  expanded: controlledExpanded,
  onExpandedChange,
  onOpenSourceBlock,
}: ReportPanelProps) {
  const zh = language === "zh-CN";
  const [internalExpanded, setInternalExpanded] = useState(false);
  const expanded = controlledExpanded ?? internalExpanded;
  const setExpanded = useCallback(
    (next: boolean) => {
      setInternalExpanded(next);
      onExpandedChange?.(next);
    },
    [onExpandedChange],
  );

  const [reports, setReports] = useState<SciSolveReportListItem[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [report, setReport] = useState<SciSolveReport>();
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<{ text: string; isError?: boolean }>();
  const [exporting, setExporting] = useState<"html" | "pdf" | "card" | null>(
    null,
  );
  const [activeSectionId, setActiveSectionId] = useState("sec-goal");

  // Allow pressing Escape to cleanly exit Wide Reading Monograph Mode
  useEffect(() => {
    if (!expanded) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && !ev.defaultPrevented) {
        ev.preventDefault();
        setExpanded(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded, setExpanded]);

  // Expanded view right-side inspector state (verbatim block + PDF page viewer)
  const [inspectedBlockId, setInspectedBlockId] = useState<string>();
  const [inspectedBlock, setInspectedBlock] = useState<SciBlockRecord>();
  const [inspectedPdf, setInspectedPdf] = useState<{
    base64: string;
    page: number;
    title: string;
  }>();

  const loadList = useCallback(
    async (preferReportId?: string) => {
      if (!projectId) {
        setReports([]);
        setSelectedId(undefined);
        setReport(undefined);
        return;
      }
      try {
        const res = (await request("sciReportsList", { projectId })) as {
          reports?: SciSolveReportListItem[];
        };
        const items = Array.isArray(res?.reports) ? res.reports : [];
        setReports(items);
        setSelectedId((prev) => {
          if (
            preferReportId &&
            items.some((i) => i.reportId === preferReportId)
          )
            return preferReportId;
          if (prev && items.some((i) => i.reportId === prev)) return prev;
          const sessionMatch = sessionId
            ? items.find((i) => i.sessionId === sessionId)
            : undefined;
          return sessionMatch?.reportId ?? items[0]?.reportId;
        });
      } catch {
        setReports([]);
      }
    },
    [projectId, sessionId, request],
  );

  const loadReport = useCallback(
    async (reportId: string) => {
      if (!projectId) return;
      setLoading(true);
      try {
        const res = (await request("sciReportRead", {
          projectId,
          reportId,
        })) as { report?: SciSolveReport };
        if (res?.report) {
          setReport(res.report);
          const firstAnchor = res.report.knowledgeRoute.channelA[0]?.blockId;
          if (firstAnchor) setInspectedBlockId((cur) => cur ?? firstAnchor);
        }
      } catch (err) {
        setNotice({
          text: err instanceof Error ? err.message : String(err),
          isError: true,
        });
      } finally {
        setLoading(false);
      }
    },
    [projectId, request],
  );

  useEffect(() => {
    void loadList(focusReportId);
  }, [loadList, focusReportId, focusSeq]);

  useEffect(() => {
    if (selectedId) {
      void loadReport(selectedId);
    } else {
      setReport(undefined);
    }
  }, [selectedId, loadReport]);

  useEffect(() => {
    return subscribe((event) => {
      if (event.projectId && projectId && event.projectId !== projectId) return;
      if (event.type === "sci.report.updated") {
        const updatedId =
          typeof event.payload?.reportId === "string"
            ? event.payload.reportId
            : undefined;
        void loadList(updatedId);
        if (updatedId) {
          setSelectedId(updatedId);
          void loadReport(updatedId);
        }
      }
    });
  }, [subscribe, projectId, loadList, loadReport]);

  // Hydrate inspected source block & PDF preview in expanded view
  useEffect(() => {
    if (!expanded || !inspectedBlockId || !projectId) return;
    let alive = true;
    void request("sciShow", { projectId, blockId: inspectedBlockId })
      .then(async (res) => {
        if (!alive) return;
        const block =
          (res as { block?: SciBlockRecord })?.block ?? (res as SciBlockRecord);
        if (!block || !block.block_id) return;
        setInspectedBlock(block);
        if (
          block.relative_path &&
          block.relative_path.toLowerCase().endsWith(".pdf")
        ) {
          try {
            const pdfRes = (await request("sciReadSourceFile", {
              projectId,
              relativePath: block.relative_path,
            })) as SourceFilePayload;
            if (alive && pdfRes?.base64) {
              setInspectedPdf({
                base64: pdfRes.base64,
                page: block.page_index_1based ?? 1,
                title: block.title ?? block.document_id,
              });
            }
          } catch {
            if (alive) setInspectedPdf(undefined);
          }
        } else {
          setInspectedPdf(undefined);
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [expanded, inspectedBlockId, projectId, request]);

  const handleAnchorClick = (blockId: string) => {
    setInspectedBlockId(blockId);
    if (!expanded && onOpenSourceBlock) {
      onOpenSourceBlock(blockId);
    }
  };

  const handleExportHtml = async () => {
    if (!projectId || !report) return;
    setExporting("html");
    setNotice(undefined);
    try {
      const theme =
        typeof document !== "undefined" &&
        document.documentElement.getAttribute("data-theme") === "dark"
          ? "dark"
          : "light";
      if (window.tsunami?.exportReportHtmlDialog) {
        const res = await window.tsunami.exportReportHtmlDialog(
          projectId,
          report.reportId,
          theme,
        );
        if (res.ok && res.path) {
          setNotice({
            text: zh
              ? `已导出单文件 HTML：${res.path}`
              : `Exported HTML: ${res.path}`,
          });
        }
      } else {
        const res = (await request("sciReportExportHtml", {
          projectId,
          reportId: report.reportId,
          defaultTheme: theme,
        })) as { relativePath?: string; absolutePath?: string };
        setNotice({
          text: zh
            ? `已导出单文件 HTML：${res.relativePath ?? res.absolutePath}`
            : `Exported HTML: ${res.relativePath ?? res.absolutePath}`,
        });
      }
    } catch (err) {
      setNotice({
        text: err instanceof Error ? err.message : String(err),
        isError: true,
      });
    } finally {
      setExporting(null);
    }
  };

  const handleExportPdf = async () => {
    if (!projectId || !report) return;
    setExporting("pdf");
    setNotice(undefined);
    try {
      if (window.tsunami?.exportReportPdf) {
        const res = await window.tsunami.exportReportPdf(
          projectId,
          report.reportId,
        );
        if (res.ok && res.path) {
          setNotice({
            text: zh
              ? `已导出论文级 PDF：${res.path}`
              : `Exported PDF: ${res.path}`,
          });
        }
      } else {
        window.print();
      }
    } catch (err) {
      setNotice({
        text: err instanceof Error ? err.message : String(err),
        isError: true,
      });
    } finally {
      setExporting(null);
    }
  };

  const handlePromoteCard = async () => {
    if (!projectId || !report?.summary.candidateMethodCard) return;
    setExporting("card");
    setNotice(undefined);
    try {
      const res = (await request("sciReportPromoteCard", {
        projectId,
        reportId: report.reportId,
      })) as { cardId?: string };
      setNotice({
        text: zh
          ? `已沉淀为四元方法卡并写入知识库（${res.cardId ?? "OK"}）`
          : `Promoted 4-tuple MethodCard to knowledge base (${res.cardId ?? "OK"})`,
      });
      await loadReport(report.reportId);
    } catch (err) {
      setNotice({
        text: err instanceof Error ? err.message : String(err),
        isError: true,
      });
    } finally {
      setExporting(null);
    }
  };

  const scrollToSection = (id: string) => {
    setActiveSectionId(id);
    const el = document.getElementById(id);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const kbHits = useMemo(() => {
    if (!report) return 0;
    return (
      (report.knowledgeRoute?.channelA?.length ?? 0) +
      (report.knowledgeRoute?.channelM?.length ?? 0) +
      (report.knowledgeRoute?.channelB?.length ?? 0)
    );
  }, [report]);

  // Global sequential counters for equations and figures across steps
  const numberedSteps = useMemo(() => {
    if (!report) return [];
    let eqSeq = 0;
    let figSeq = 0;
    return (report.steps ?? []).map((step) => ({
      step,
      equations: (step.equations ?? []).map((eq) => {
        eqSeq += 1;
        return { ...eq, resolvedLabel: eq.label?.trim() || `(${eqSeq})` };
      }),
      figures: (step.figures ?? []).map((fig) => {
        figSeq += 1;
        return { figure: fig, index: figSeq };
      }),
    }));
  }, [report]);

  const reportContent = !report ? (
    <div className="sci-report-empty">
      <div className="sci-report-empty-head">
        <div className="sci-doc-kicker">
          <span>TSUNAMI SCI · SOLVE REPORT MODE</span>
          <span>MATHSKILL STRUCTURED WORKFLOW</span>
        </div>
        <h2 className="sci-doc-title" style={{ fontSize: 16 }}>
          {zh
            ? "输入数学或物理问题，自动检索知识库并生成结构化解题报告"
            : "Enter a math or physics problem to auto-ground and generate a structured report"}
        </h2>
      </div>
      <div className="sci-report-pipeline-list">
        <div className="sci-report-pipe-row">
          <span className="sci-report-pipe-step">Phase 0</span>
          <div>
            <strong>
              {zh ? "自动知识库三通道路由" : "Auto 3-Channel KB Routing"}
            </strong>
            <div style={{ color: "var(--muted)", marginTop: 2 }}>
              {zh
                ? "自动构造具体查询与去术语结构查询，召回通道 A 原文块、通道 M 约定与边界、通道 B 跨界方法卡。"
                : "Automatically queries Channel A source blocks, Channel M conventions, and Channel B MethodCards."}
            </div>
          </div>
        </div>
        <div className="sci-report-pipe-row">
          <span className="sci-report-pipe-step">Step 1–N</span>
          <div>
            <strong>
              {zh
                ? "分步解析推导与方法选型记录"
                : "Step-by-Step Derivation Record"}
            </strong>
            <div style={{ color: "var(--muted)", marginTop: 2 }}>
              {zh
                ? "记录每步公式、方法选择理由、依据锚点、新增假设与 SymPy / SciPy 独立交叉校验。"
                : "Records numbered equations, method rationale, source anchors, assumptions, and SymPy/SciPy checks."}
            </div>
          </div>
        </div>
        <div className="sci-report-pipe-row">
          <span className="sci-report-pipe-step">Figures</span>
          <div>
            <strong>
              {zh
                ? "规范科研图表与可复现脚本"
                : "Publication Plots & Reproducible Code"}
            </strong>
            <div style={{ color: "var(--muted)", marginTop: 2 }}>
              {zh
                ? "自动水合计算运行记录中的交互式 ECharts 曲线、静态高清图与完整 Python 代码。"
                : "Auto-hydrates interactive ECharts curves, static PNG/SVG figures, and Python scripts from run IDs."}
            </div>
          </div>
        </div>
        <div className="sci-report-pipe-row">
          <span className="sci-report-pipe-step">Export</span>
          <div>
            <strong>
              {zh
                ? "零依赖单文件 HTML / 论文级 PDF"
                : "Offline HTML & A4 PDF Export"}
            </strong>
            <div style={{ color: "var(--muted)", marginTop: 2 }}>
              {zh
                ? "确定性编译为亮/暗双主题离线单文件 HTML，并支持一键沉淀四元方法卡回写知识库。"
                : "Compiles into zero-dependency light/dark standalone HTML, PDF, and promotes reusable MethodCards."}
            </div>
          </div>
        </div>
      </div>
      {loading && (
        <div style={{ fontSize: 11.5, color: "var(--muted)" }}>
          {zh ? "正在加载报告…" : "Loading report..."}
        </div>
      )}
    </div>
  ) : (
    <>
      <header className="sci-doc-header" id="sec-goal">
        <div className="sci-doc-kicker">
          <span>
            TECHNICAL DERIVATION &amp; SOLUTION REPORT · {report.reportId}
          </span>
          {report.goal.conventions.length > 0 && (
            <span>
              CONVENTIONS:{" "}
              {report.goal.conventions
                .map((c) => `${c.name}=${c.value}`)
                .join(" · ")}
            </span>
          )}
        </div>
        <h1 className="sci-doc-title">{report.title}</h1>
        <div className="sci-meta-bar">
          <span className="sci-meta-tag accent">
            KB ROUTE: A({report.knowledgeRoute.channelA.length}) · M(
            {report.knowledgeRoute.channelM.length}) · B(
            {report.knowledgeRoute.channelB.length})
          </span>
          <span
            className={`sci-meta-tag ${report.status === "completed" ? "ok" : "accent"}`}
          >
            STATUS: {report.status.toUpperCase()}
          </span>
          <span className="sci-meta-tag">STEPS: {report.steps.length}</span>
          {report.mode === "review" && (
            <span className="sci-meta-tag warn">MODE: REVIEW</span>
          )}
        </div>
      </header>

      {/* § 0 Problem Goal */}
      <section className="sci-doc-sec">
        <div className="sci-sec-head">
          <h2 className="sci-sec-title">
            <span className="sci-sec-num">§ 0</span>
            {zh ? "问题目标、已知条件与符号约定" : "Problem Goal & Conventions"}
          </h2>
        </div>
        <MarkdownMessage content={report.goal.question} language={language} />
        {report.goal.targetExpression && (
          <div className="sci-eq-block">
            <div
              dangerouslySetInnerHTML={{
                __html: renderLatexHtml(report.goal.targetExpression, true),
              }}
            />
            <span className="sci-eq-num">Target</span>
          </div>
        )}
        {(report.goal.knownConditions.length > 0 ||
          report.goal.conventions.length > 0 ||
          report.goal.assumptionsAndScope.length > 0) && (
          <table className="sci-field-table">
            <tbody>
              {report.goal.knownConditions.length > 0 && (
                <tr>
                  <td>{zh ? "已知条件" : "Knowns"}</td>
                  <td>
                    <MarkdownMessage
                      content={report.goal.knownConditions
                        .map(formatConditionText)
                        .join("；")}
                      language={language}
                    />
                  </td>
                </tr>
              )}
              {report.goal.conventions.length > 0 && (
                <tr>
                  <td>{zh ? "单位与符号约定" : "Conventions"}</td>
                  <td>
                    {report.goal.conventions.map((c, idx) => (
                      <span
                        key={`${c.name}-${idx}`}
                        style={{ marginRight: 10 }}
                      >
                        <strong>{c.name}</strong>: {c.value}
                      </span>
                    ))}
                  </td>
                </tr>
              )}
              {report.goal.assumptionsAndScope.length > 0 && (
                <tr>
                  <td>{zh ? "适用范围与假设" : "Assumptions"}</td>
                  <td>
                    <MarkdownMessage
                      content={report.goal.assumptionsAndScope
                        .map(formatConditionText)
                        .join("；")}
                      language={language}
                    />
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </section>

      {/* § 1 Auto Three-Channel Knowledge Base Route */}
      <section className="sci-doc-sec" id="sec-kb">
        <div className="sci-sec-head">
          <h2 className="sci-sec-title">
            <span className="sci-sec-num">§ 1</span>
            {zh
              ? "自动知识库检索依据与方法路由"
              : "Automatic Knowledge Base Grounding"}
          </h2>
          <span
            className="mono"
            style={{ fontSize: 10, color: "var(--muted)" }}
          >
            {report.knowledgeRoute.status.toUpperCase()}
            {typeof report.knowledgeRoute.durationMs === "number"
              ? ` · ${report.knowledgeRoute.durationMs}ms`
              : ""}
          </span>
        </div>
        {kbHits > 0 ? (
          <div className="sci-table-scroll">
            <table className="sci-kb-table">
              <thead>
                <tr>
                  <th>{zh ? "通道" : "Ch."}</th>
                  <th>{zh ? "来源 / 标识" : "Source"}</th>
                  <th>
                    {zh
                      ? "关键依据、约定边界或变换策略"
                      : "Evidence / Strategy"}
                  </th>
                  <th style={{ width: 64 }}>{zh ? "定位" : "Anchor"}</th>
                </tr>
              </thead>
              <tbody>
                {(report.knowledgeRoute?.channelA ?? []).map((a) => (
                  <tr key={`a-${a.blockId}`}>
                    <td className="sci-kb-ch">Channel A</td>
                    <td className="mono sci-kb-src" title={a.documentId}>
                      {a.documentId}
                    </td>
                    <td>
                      <strong>{a.title}</strong> — {a.excerpt}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="sci-anchor-link"
                        onClick={() => handleAnchorClick(a.blockId)}
                      >
                        {a.page
                          ? `p.${a.page} ↗`
                          : `${a.blockId.slice(0, 6)} ↗`}
                      </button>
                    </td>
                  </tr>
                ))}
                {(report.knowledgeRoute?.channelM ?? []).map((m, idx) => (
                  <tr key={`m-${m.cardId ?? m.blockId ?? idx}`}>
                    <td className="sci-kb-ch">Channel M</td>
                    <td
                      className="mono sci-kb-src"
                      title={m.documentId ?? m.cardId ?? "framework"}
                    >
                      {m.documentId ?? m.cardId ?? "framework"}
                    </td>
                    <td>
                      <strong>{m.title}</strong>: {m.validityRegime}
                      {m.conventions ? ` [${m.conventions}]` : ""}
                    </td>
                    <td>
                      {m.blockId ? (
                        <button
                          type="button"
                          className="sci-anchor-link"
                          onClick={() => handleAnchorClick(m.blockId!)}
                        >
                          {m.page ? `p.${m.page} ↗` : "Block ↗"}
                        </button>
                      ) : (
                        <span className="mono">M</span>
                      )}
                    </td>
                  </tr>
                ))}
                {(report.knowledgeRoute?.channelB ?? []).map((b) => (
                  <tr key={`b-${b.cardId}`}>
                    <td className="sci-kb-ch">Channel B</td>
                    <td className="mono sci-kb-src" title={b.cardId}>
                      {b.cardId}
                    </td>
                    <td>
                      <strong>{b.title}</strong> —{" "}
                      {b.transformationEffect || b.mathematicalForm}
                    </td>
                    <td>
                      {b.anchorBlockIds?.[0] ? (
                        <button
                          type="button"
                          className="sci-anchor-link"
                          onClick={() =>
                            handleAnchorClick(b.anchorBlockIds![0]!)
                          }
                        >
                          Card ↗
                        </button>
                      ) : (
                        <span className="mono">Card</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div style={{ fontSize: 11.8, color: "var(--muted)" }}>
            {report.knowledgeRoute.note ??
              (zh
                ? "本地知识库未命中直接条目，基于第一性原理与符号/数值内核求解。"
                : "No direct local KB hits; solved from first principles with symbolic/numeric verification.")}
          </div>
        )}
      </section>

      {/* § 2 Structured Derivation Steps */}
      <section className="sci-doc-sec" id="sec-steps">
        <div className="sci-sec-head">
          <h2 className="sci-sec-title">
            <span className="sci-sec-num">§ 2</span>
            {zh
              ? "结构化分步推导与数值求解"
              : "Structured Derivation & Computation"}
          </h2>
        </div>
        {numberedSteps.length === 0 ? (
          <div style={{ fontSize: 11.8, color: "var(--muted)" }}>
            {report.status === "grounding"
              ? zh
                ? "正在执行符号推导与计算，步骤将实时写入此处…"
                : "Executing symbolic derivation and computation..."
              : zh
                ? "暂无推导步骤。"
                : "No derivation steps recorded."}
          </div>
        ) : (
          numberedSteps.map(({ step, equations, figures }, sIdx) => (
            <article
              key={step.stepId}
              className="sci-step-card"
              id={`sec-step-${sIdx + 1}`}
            >
              <div className="sci-step-head">
                <div className="sci-step-title">
                  <span className="sci-step-code">{step.stepId}</span>
                  {step.title}
                </div>
                <div className="sci-step-badges">
                  <span
                    className={`sci-meta-tag ${
                      step.derivationStatus === "supported_under_assumptions"
                        ? "ok"
                        : step.derivationStatus === "disputed"
                          ? "warn"
                          : ""
                    }`}
                  >
                    {step.derivationStatus.toUpperCase()}
                  </span>
                  {(step.runIds ?? []).map((rid) => (
                    <span key={rid} className="sci-meta-tag accent">
                      RUN {rid.slice(-8)}
                    </span>
                  ))}
                </div>
              </div>

              {step.derivationMarkdown && (
                <MarkdownMessage
                  content={step.derivationMarkdown}
                  language={language}
                />
              )}

              {equations.map((eq, eIdx) => (
                <div key={`${step.stepId}-eq-${eIdx}`} className="sci-eq-block">
                  <div
                    dangerouslySetInnerHTML={{
                      __html: renderLatexHtml(eq.latex, true),
                    }}
                  />
                  <span className="sci-eq-num">{eq.resolvedLabel}</span>
                </div>
              ))}

              {step.reviewDiff && (
                <>
                  <div className="sci-diff-grid">
                    <div className="sci-diff-col orig">
                      <div className="sci-diff-label">
                        ORIGINAL {step.reviewDiff.label ?? ""}
                      </div>
                      <div
                        dangerouslySetInnerHTML={{
                          __html: renderLatexHtml(
                            step.reviewDiff.originalLatex,
                            true,
                          ),
                        }}
                      />
                    </div>
                    <div className="sci-diff-col fixed">
                      <div className="sci-diff-label">CORRECTED</div>
                      <div
                        dangerouslySetInnerHTML={{
                          __html: renderLatexHtml(
                            step.reviewDiff.correctedLatex,
                            true,
                          ),
                        }}
                      />
                    </div>
                  </div>
                  <div
                    style={{
                      fontSize: 11.2,
                      color: "var(--muted)",
                      marginBottom: 6,
                    }}
                  >
                    {step.reviewDiff.note}
                  </div>
                </>
              )}

              <table className="sci-field-table">
                <tbody>
                  {step.inputPremise && (
                    <tr>
                      <td>{zh ? "输入前提" : "Premise"}</td>
                      <td>
                        <MarkdownMessage
                          content={step.inputPremise}
                          language={language}
                        />
                      </td>
                    </tr>
                  )}
                  {step.methodChoiceReason && (
                    <tr>
                      <td>{zh ? "方法选择理由" : "Method Rationale"}</td>
                      <td>
                        <MarkdownMessage
                          content={step.methodChoiceReason}
                          language={language}
                        />
                      </td>
                    </tr>
                  )}
                  {step.newAssumptions && (
                    <tr>
                      <td>{zh ? "新增假设与有效域" : "Assumptions"}</td>
                      <td>
                        <MarkdownMessage
                          content={step.newAssumptions}
                          language={language}
                        />
                      </td>
                    </tr>
                  )}
                  {step.checksPerformed && (
                    <tr>
                      <td>{zh ? "独立交叉检验" : "Checks"}</td>
                      <td>
                        <MarkdownMessage
                          content={step.checksPerformed}
                          language={language}
                        />
                      </td>
                    </tr>
                  )}
                  {step.sourceBlockIds && step.sourceBlockIds.length > 0 && (
                    <tr>
                      <td>{zh ? "原文锚点" : "Source Anchors"}</td>
                      <td>
                        {step.sourceBlockIds.map((bid) => (
                          <button
                            key={bid}
                            type="button"
                            className="sci-anchor-link"
                            style={{ marginRight: 8 }}
                            onClick={() => handleAnchorClick(bid)}
                          >
                            {bid.slice(0, 12)} ↗
                          </button>
                        ))}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>

              {(step.tables ?? []).map((tbl, tIdx) => (
                <div
                  key={`${step.stepId}-tbl-${tIdx}`}
                  style={{ marginTop: 9 }}
                >
                  <div
                    style={{
                      fontSize: 11.5,
                      fontWeight: 700,
                      marginBottom: 4,
                    }}
                  >
                    {tbl.title}
                  </div>
                  <table className="sci-data-table">
                    <thead>
                      <tr>
                        {tbl.headers.map((h, hi) => (
                          <th key={hi}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {tbl.rows.map((row, ri) => (
                        <tr key={ri}>
                          {row.map((cell, ci) => (
                            <td key={ci} className="mono">
                              {cell}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}

              {figures.map(({ figure, index }) => (
                <FigureBlock
                  key={figure.figureId}
                  figure={figure}
                  index={index}
                  projectId={projectId}
                  language={language}
                  request={request}
                />
              ))}

              {(step.hydratedRuns ?? [])
                .filter((r) => r.code || r.stdout)
                .map((run) => (
                  <details key={run.runId} className="sci-run-details">
                    <summary>
                      <span>
                        {zh ? "可复现计算脚本" : "Reproducible Script"} ·{" "}
                        <code className="mono">{run.runId}</code> ({run.status})
                      </span>
                      {run.code && (
                        <button
                          type="button"
                          className="sci-rep-btn compact"
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            void navigator.clipboard?.writeText(run.code ?? "");
                          }}
                        >
                          <AppIcon name="copy" size={11} />
                          {zh ? "复制" : "Copy"}
                        </button>
                      )}
                    </summary>
                    {run.code && (
                      <pre className="sci-run-pre">
                        <code>{run.code}</code>
                      </pre>
                    )}
                    {run.stdout && (
                      <pre className="sci-run-pre">
                        <code>{run.stdout}</code>
                      </pre>
                    )}
                  </details>
                ))}
            </article>
          ))
        )}
      </section>

      {/* § 3 Audit, Failed Routes, Final Answer & MethodCard Distillation */}
      <section className="sci-doc-sec" id="sec-audit">
        <div className="sci-sec-head">
          <h2 className="sci-sec-title">
            <span className="sci-sec-num">§ 3</span>
            {zh
              ? "独立检验、失败路线与最终解答"
              : "Independent Checks, Validity & Solution"}
          </h2>
        </div>

        {report.summary.independentChecks.length > 0 && (
          <table className="sci-data-table" style={{ marginBottom: 10 }}>
            <thead>
              <tr>
                <th>{zh ? "检验类别" : "Check"}</th>
                <th>{zh ? "状态" : "Status"}</th>
                <th>{zh ? "证据与结果" : "Detail"}</th>
              </tr>
            </thead>
            <tbody>
              {report.summary.independentChecks.map((chk, idx) => (
                <tr key={idx}>
                  <td>
                    <strong>{chk.kind}</strong>
                  </td>
                  <td>
                    <span
                      className={`sci-meta-tag ${chk.status === "pass" ? "ok" : chk.status === "warning" || chk.status === "fail" ? "warn" : ""}`}
                    >
                      {chk.status.toUpperCase()}
                    </span>
                  </td>
                  <td>
                    {chk.detail}
                    {chk.runId && (
                      <code
                        className="mono"
                        style={{ marginLeft: 6, color: "var(--muted)" }}
                      >
                        [{chk.runId}]
                      </code>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div className="sci-outcome-grid">
          <div className="sci-box-warn">
            <div className="sci-box-kicker" style={{ color: "var(--warning)" }}>
              FAILED ROUTES &amp; VALIDITY BOUNDARIES
            </div>
            {report.summary.failedRoutes.length > 0 ||
            report.summary.openQuestions.length > 0 ? (
              <ul style={{ paddingLeft: 16, margin: 0 }}>
                {report.summary.failedRoutes.map((f, i) => (
                  <li key={`f-${i}`}>
                    <strong>{zh ? "已排除路线：" : "Excluded: "}</strong>
                    {f}
                  </li>
                ))}
                {report.summary.openQuestions.map((q, i) => (
                  <li key={`q-${i}`}>
                    <strong>{zh ? "适用限制/疑点：" : "Limitation: "}</strong>
                    {q}
                  </li>
                ))}
              </ul>
            ) : (
              <span style={{ color: "var(--muted)" }}>
                {zh
                  ? "本次求解未记录失败路线或额外未决限制。"
                  : "No failed routes or open caveats recorded."}
              </span>
            )}
          </div>

          <div className="sci-box-ans" id="sec-summary">
            <div
              className="sci-box-kicker"
              style={{ color: "var(--accent-strong)" }}
            >
              EXECUTIVE SOLUTION SUMMARY
            </div>
            {report.summary.finalFormulaLatex && (
              <div className="sci-eq-block" style={{ margin: "6px 0 8px" }}>
                <div
                  dangerouslySetInnerHTML={{
                    __html: renderLatexHtml(
                      report.summary.finalFormulaLatex,
                      true,
                    ),
                  }}
                />
                <span className="sci-eq-num">Result</span>
              </div>
            )}
            {report.summary.finalAnswerBullets.length > 0 ? (
              <ul style={{ paddingLeft: 16, margin: 0 }}>
                {report.summary.finalAnswerBullets.map((b, i) => (
                  <li key={i}>
                    <MarkdownMessage content={b} language={language} />
                  </li>
                ))}
              </ul>
            ) : (
              <span style={{ color: "var(--muted)" }}>
                {zh ? "详见上方分步推导。" : "See derivation steps above."}
              </span>
            )}
          </div>
        </div>

        {report.summary.candidateMethodCard && (
          <div className="sci-mc-panel" id="sec-methodcard">
            <div className="sci-mc-head">
              <div
                className="sci-box-kicker"
                style={{ color: "var(--accent-strong)", margin: 0 }}
              >
                CANDIDATE 4-TUPLE METHODCARD
              </div>
              {report.summary.promotedCardId ? (
                <span className="sci-meta-tag ok">
                  PROMOTED · {report.summary.promotedCardId}
                </span>
              ) : (
                <button
                  type="button"
                  className="sci-rep-btn compact primary"
                  disabled={exporting === "card"}
                  onClick={() => void handlePromoteCard()}
                >
                  <AppIcon name="plus" size={11} />
                  {exporting === "card"
                    ? zh
                      ? "写入中…"
                      : "Promoting..."
                    : zh
                      ? "沉淀四元方法卡"
                      : "Promote MethodCard"}
                </button>
              )}
            </div>
            <div>
              <strong>Mathematical Form:</strong>{" "}
              {report.summary.candidateMethodCard.mathematicalForm}
            </div>
            <div>
              <strong>Core Obstacle:</strong>{" "}
              {report.summary.candidateMethodCard.coreObstacle}
            </div>
            <div>
              <strong>Transformation Effect:</strong>{" "}
              {report.summary.candidateMethodCard.transformationEffect}
            </div>
            <div>
              <strong>Validity Regime:</strong>{" "}
              {report.summary.candidateMethodCard.validityRegime}
            </div>
          </div>
        )}
      </section>
    </>
  );

  const panelElement = (
    <div
      className={`sci-report-panel${expanded ? " is-expanded" : ""}`}
      data-testid="sci-report-panel"
    >
      <div className="sci-report-toolbar">
        <div className="sci-report-toolbar-left">
          {expanded && (
            <button
              type="button"
              className="sci-rep-btn"
              onClick={() => setExpanded(false)}
            >
              <AppIcon name="arrowLeft" size={12} />
              {zh ? "返回分栏" : "Back"}
            </button>
          )}
          {reports.length > 0 && (
            <select
              className="sci-report-select"
              aria-label={zh ? "选择解题报告" : "Select Solve Report"}
              value={selectedId ?? ""}
              onChange={(e) => setSelectedId(e.target.value || undefined)}
            >
              {reports.map((item) => (
                <option key={item.reportId} value={item.reportId}>
                  {item.title} ({item.stepCount} steps)
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="sci-rep-btn compact"
            title={zh ? "刷新报告列表" : "Refresh reports"}
            onClick={() => void loadList(selectedId)}
          >
            <AppIcon name="refresh" size={12} />
          </button>
        </div>

        <div className="sci-report-toolbar-right">
          {!expanded && (
            <button
              type="button"
              className="sci-rep-btn"
              onClick={() => setExpanded(true)}
              disabled={!report}
            >
              <AppIcon name="maximize" size={12} />
              {zh ? "宽屏阅读" : "Expand"}
            </button>
          )}
          <button
            type="button"
            className="sci-rep-btn"
            onClick={() => void handleExportPdf()}
            disabled={!report || exporting !== null}
          >
            <AppIcon name="printer" size={12} />
            {exporting === "pdf"
              ? zh
                ? "生成中…"
                : "PDF..."
              : zh
                ? "导出 PDF"
                : "Export PDF"}
          </button>
          <button
            type="button"
            className="sci-rep-btn primary"
            onClick={() => void handleExportHtml()}
            disabled={!report || exporting !== null}
          >
            <AppIcon name="download" size={12} />
            {exporting === "html"
              ? zh
                ? "编译中…"
                : "HTML..."
              : zh
                ? "导出 HTML"
                : "Export HTML"}
          </button>
        </div>
      </div>

      {notice && (
        <div className={`sci-rep-notice${notice.isError ? " is-error" : ""}`}>
          <span>{notice.text}</span>
          <button
            type="button"
            className="sci-rep-btn compact"
            onClick={() => setNotice(undefined)}
          >
            <AppIcon name="close" size={11} />
          </button>
        </div>
      )}

      {expanded && report ? (
        <div className="sci-report-expanded-grid">
          <aside className="sci-report-toc">
            <div className="sci-report-toc-head">Outline · 推导目录</div>
            <button
              type="button"
              className={`sci-report-toc-btn${activeSectionId === "sec-goal" ? " active" : ""}`}
              onClick={() => scrollToSection("sec-goal")}
            >
              <span>§ 0 {zh ? "问题目标与约定" : "Goal & Conventions"}</span>
              <span className="sci-report-toc-st">GOAL</span>
            </button>
            <button
              type="button"
              className={`sci-report-toc-btn${activeSectionId === "sec-kb" ? " active" : ""}`}
              onClick={() => scrollToSection("sec-kb")}
            >
              <span>§ 1 {zh ? "三通道检索路由" : "3-Channel Route"}</span>
              <span className="sci-report-toc-st">{kbHits}</span>
            </button>
            {report.steps.map((s, idx) => (
              <button
                key={s.stepId}
                type="button"
                className={`sci-report-toc-btn${activeSectionId === `sec-step-${idx + 1}` ? " active" : ""}`}
                onClick={() => scrollToSection(`sec-step-${idx + 1}`)}
              >
                <span
                  style={{
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  § 2.{idx + 1} {s.stepId}
                </span>
                <span className="sci-report-toc-st">
                  {s.derivationStatus === "supported_under_assumptions"
                    ? "PASS"
                    : "STEP"}
                </span>
              </button>
            ))}
            <button
              type="button"
              className={`sci-report-toc-btn${activeSectionId === "sec-audit" ? " active" : ""}`}
              onClick={() => scrollToSection("sec-audit")}
            >
              <span>§ 3 {zh ? "检验与最终解答" : "Checks & Summary"}</span>
              <span className="sci-report-toc-st">END</span>
            </button>

            {report.summary.candidateMethodCard && (
              <button
                type="button"
                className="sci-report-toc-foot sci-report-toc-foot-btn"
                onClick={() => scrollToSection("sec-methodcard")}
              >
                <div
                  className="mono"
                  style={{
                    fontSize: 10,
                    fontWeight: 700,
                    color: "var(--accent-strong)",
                    marginBottom: 4,
                  }}
                >
                  METHODCARD CANDIDATE
                </div>
                <div>
                  {zh
                    ? "已提炼通用四元变换卡，点击直达底部一键入库 →"
                    : "4-tuple MethodCard ready — jump to promote →"}
                </div>
              </button>
            )}
          </aside>

          <main className="sci-report-body">{reportContent}</main>

          <aside className="sci-report-inspector">
            <div className="sci-insp-card">
              <div className="sci-insp-head">
                <span>{zh ? "原文证据锚点" : "Verbatim Source Anchor"}</span>
                {inspectedBlock?.page_index_1based && (
                  <span className="sci-meta-tag accent">
                    p.{inspectedBlock.page_index_1based}
                  </span>
                )}
              </div>
              {inspectedPdf ? (
                <PdfPageViewer
                  base64={inspectedPdf.base64}
                  initialPage={inspectedPdf.page}
                  title={inspectedPdf.title}
                  highlightSnippet={inspectedBlock?.text.slice(0, 90)}
                  language={language}
                />
              ) : inspectedBlock ? (
                <>
                  <div className="sci-insp-excerpt">{inspectedBlock.text}</div>
                  <div
                    className="mono"
                    style={{
                      fontSize: 10,
                      color: "var(--muted)",
                      marginTop: 6,
                      display: "flex",
                      justifyContent: "space-between",
                    }}
                  >
                    <span>{inspectedBlock.document_id}</span>
                    <span>{inspectedBlock.block_id.slice(0, 12)}</span>
                  </div>
                </>
              ) : (
                <div style={{ fontSize: 11.5, color: "var(--muted)" }}>
                  {zh
                    ? "点击报告 § 1 或推导步骤中的任意文献锚点，在此同步查看原文与 PDF 页面。"
                    : "Select any source anchor in the report to inspect its verbatim text and PDF page."}
                </div>
              )}
            </div>

            {report.knowledgeRoute.channelB.length > 0 && (
              <div className="sci-insp-card">
                <div className="sci-insp-head">
                  <span>
                    {zh ? "四元方法卡 · Channel B" : "MethodCards · Ch. B"}
                  </span>
                  <span className="sci-meta-tag">
                    {report.knowledgeRoute.channelB.length}
                  </span>
                </div>
                {report.knowledgeRoute.channelB.map((card) => (
                  <div
                    key={card.cardId}
                    style={{
                      marginBottom: 8,
                      paddingBottom: 8,
                      borderBottom: "1px solid var(--line)",
                      fontSize: 11.2,
                    }}
                  >
                    <div style={{ fontWeight: 700, marginBottom: 3 }}>
                      {card.title}
                    </div>
                    <div>
                      <strong>Form:</strong> {card.mathematicalForm}
                    </div>
                    <div>
                      <strong>Obstacle:</strong> {card.coreObstacle}
                    </div>
                    <div>
                      <strong>Effect:</strong> {card.transformationEffect}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </aside>
        </div>
      ) : (
        <div className="sci-report-body">{reportContent}</div>
      )}
    </div>
  );

  if (expanded && typeof document !== "undefined") {
    return createPortal(panelElement, document.body);
  }
  return panelElement;
}
