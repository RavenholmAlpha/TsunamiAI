import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { Language, RunEvent } from "../../shared/contracts.js";
import type { SciBlockRecord } from "../../shared/sci-contracts.js";
import {
  renderInlineMath,
  renderLatexHtml,
} from "../../shared/sci-inline-math.js";
import { normalizeSciPlotSpec } from "../../shared/sci-plot-normalize.js";
import type {
  SciReportFigure,
  SciSolveReport,
  SciSolveReportListItem,
} from "../../shared/sci-report-contracts.js";
import {
  checkStatusLabel,
  citedRunLabel,
  citedRunStatus,
  derivationStatusLabel,
  emptyRouteText,
  methodFieldLabel,
  reportHeading,
  reportStatusLabel,
  routeStatusLabel,
  runStatusLabel,
} from "../../shared/sci-report-labels.js";
import { AppIcon } from "../AppIcons";
import { MarkdownMessage } from "../MarkdownMessage";
import type { DockRequest } from "../RightDock";
import { describeFailure } from "../ui/TechnicalErrorDetails";
import { LoadFailure } from "./LoadFailure";
import { type Loaded, useLoaded } from "./libraryData";
import { explainKernelError } from "./libraryTaskText";
import { PdfPageViewer } from "./PdfPageViewer";
import { SciChart } from "./SciChart";
import { readSourceFile } from "./sourceFile";
import "./sci-report.css";

export interface ReportPanelProps {
  projectId?: string;
  language: Language;
  request: DockRequest;
  subscribe: (listener: (event: RunEvent) => void) => () => void;
  /** The reports of the project, and which of them is open. */
  reports: Loaded<SciSolveReportListItem[]>;
  reportId?: string;
  onReportChange?: (reportId: string) => void;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  onOpenSourceBlock?: (blockId: string) => void;
  onOpenRun?: (runId: string) => void;
}

const EXPANDED_FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function EquationBlock({
  latex,
  label,
  language,
  style,
}: {
  latex: string;
  label: React.ReactNode;
  language: Language;
  style?: React.CSSProperties;
}) {
  const zh = language === "zh-CN";
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(latex);
    setCopied(true);
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="sci-eq-block" style={style}>
      <div
        className="sci-eq-math"
        dangerouslySetInnerHTML={{
          __html: renderLatexHtml(latex, true),
        }}
      />
      <span className="sci-eq-num">{label}</span>
      <button
        type="button"
        className={`sci-eq-copy-btn${copied ? " is-copied" : ""}`}
        onClick={handleCopy}
        title={
          copied
            ? zh
              ? "已复制 LaTeX"
              : "Copied LaTeX"
            : zh
              ? "复制 LaTeX 公式"
              : "Copy LaTeX"
        }
        aria-label={zh ? "复制 LaTeX" : "Copy LaTeX"}
      >
        {copied ? "✓" : "TeX"}
      </button>
    </div>
  );
}

/** A short text of the model: its formulas rendered, the rest as text. */
export const Tex = memo(function Tex({ text }: { text: string }) {
  return (
    <span
      dangerouslySetInnerHTML={{
        __html: renderInlineMath(text, (tex) => renderLatexHtml(tex)),
      }}
    />
  );
});

function sourceConventions(conventions: string | undefined, zh: boolean) {
  return conventions ? (
    <div style={{ color: "var(--muted)" }}>
      {zh ? "该文献的约定：" : "Conventions of this source: "}
      <Tex text={conventions} />
    </div>
  ) : null;
}

function notLoaded(name: string, reason: unknown, language: Language): string {
  const why = explainKernelError(describeFailure(reason, language), language);
  return language === "zh-CN"
    ? `无法载入 ${name}：${why}`
    : `Could not load ${name}: ${why}`;
}

function FigureBlock({
  figure,
  index,
  projectId,
  reportId,
  language,
  request,
  onOpenRun,
}: {
  figure: SciReportFigure;
  index: number;
  projectId?: string;
  reportId: string;
  language: Language;
  request: DockRequest;
  onOpenRun?: (runId: string) => void;
}) {
  const zh = language === "zh-CN";
  const { figureId, runId } = figure;
  const omitted = useLoaded(
    useCallback(async () => {
      const params = { projectId, reportId, figureId, runId };
      const res = await request("sciReportFigure", params);
      return (res as { figure?: SciReportFigure } | undefined)?.figure
        ?.plotSpec;
    }, [projectId, reportId, figureId, runId, request]),
    Boolean(figure.plotOmitted && projectId),
  );
  const plotSpec = figure.plotSpec ?? omitted.data;
  const hasInteractive = Boolean(plotSpec || figure.plotOmitted);
  const hasStatic = Boolean(figure.staticImagePath);
  const [viewMode, setViewMode] = useState<"interactive" | "static">(
    hasInteractive ? "interactive" : "static",
  );
  const [staticSrc, setStaticSrc] = useState<string>();
  const [staticLoading, setStaticLoading] = useState(false);
  const [staticError, setStaticError] = useState("");

  // Reset cached static image and mode whenever the figure or its image changes
  useEffect(() => {
    setStaticSrc(undefined);
    setStaticLoading(false);
    setStaticError("");
    setViewMode(hasInteractive ? "interactive" : "static");
  }, [figureId, figure.staticImagePath, hasInteractive]);

  useEffect(() => {
    const path = figure.staticImagePath;
    if (viewMode !== "static" || !path || !projectId) return;
    if (staticSrc) return;
    let alive = true;
    setStaticLoading(true);
    setStaticError("");
    void readSourceFile(request, { projectId, relativePath: path })
      .then((file) => {
        if (!file.base64) throw new Error(file.mime_type);
        if (alive) setStaticSrc(`data:${file.mime_type};base64,${file.base64}`);
      })
      .catch((reason: unknown) => {
        if (alive) setStaticError(notLoaded(path, reason, language));
      })
      .finally(() => {
        if (alive) setStaticLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [
    viewMode,
    figure.staticImagePath,
    projectId,
    request,
    staticSrc,
    language,
  ]);

  const exportCsv = () => {
    const normalized = normalizeSciPlotSpec(plotSpec);
    if (!normalized) return;
    const heatmap = normalized.chartType === "heatmap";
    const rows = [heatmap ? "series,x,y,z" : "series,x,y"];
    for (const s of normalized.series) {
      if (!Array.isArray(s.data)) continue;
      for (const pt of s.data) {
        if (!Array.isArray(pt) || pt.length < 2) continue;
        const values = [pt[0], pt[1], ...(heatmap ? [pt[2]] : [])];
        rows.push([JSON.stringify(s.name), ...values].join(","));
      }
    }
    const blob = new Blob([rows.join("\n")], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${figure.figureId || `fig-${index}`}.csv`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <figure className="sci-fig-frame">
      <div className="sci-fig-head">
        <div className="sci-fig-title">
          <span className="sci-sec-num">Fig. {index}</span>
          <Tex text={figure.title} />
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
          {plotSpec && (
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

      {viewMode === "interactive" && plotSpec ? (
        <SciChart
          spec={plotSpec}
          language={language}
          height={260}
          compact
          publicationFrame
        />
      ) : viewMode === "interactive" && omitted.error !== undefined ? (
        <LoadFailure
          loaded={omitted}
          what={zh ? "这张图" : "This figure"}
          language={language}
        />
      ) : viewMode === "interactive" && figure.plotOmitted ? (
        <div className="sci-fig-static">
          <span style={{ fontSize: 11.5, color: "var(--muted)" }}>
            {zh ? "正在加载数据图…" : "Loading the plot…"}
          </span>
        </div>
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
              {figure.staticImagePath
                ? staticError
                : zh
                  ? "这张图没有可绘制的数据。"
                  : "This figure has no data that can be drawn."}
            </span>
          )}
        </div>
      )}

      {(figure.caption || figure.runId) && (
        <figcaption className="sci-fig-cap">
          <Tex text={figure.caption ?? ""} />
          {figure.runId &&
            (onOpenRun ? (
              <button
                type="button"
                className="sci-anchor-link mono"
                onClick={() => onOpenRun(figure.runId!)}
                title={
                  zh
                    ? "在计算与绘图面板中查看此留档"
                    : "Inspect run in Compute & Plot"
                }
              >
                {figure.runId} ↗
              </button>
            ) : (
              <code className="mono">{figure.runId}</code>
            ))}
        </figcaption>
      )}
    </figure>
  );
}

function formatConditionText(raw: string): string {
  if (typeof raw !== "string") return "";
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
  language,
  request,
  subscribe,
  reports,
  reportId,
  onReportChange,
  expanded: controlledExpanded,
  onExpandedChange,
  onOpenSourceBlock,
  onOpenRun,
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
  const expandedPanelRef = useRef<HTMLDivElement>(null);
  const expandedBodyRef = useRef<HTMLElement>(null);
  const [copiedRunId, setCopiedRunId] = useState<string | null>(null);
  const copyRunTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copyRunTimerRef.current), []);

  const content = useLoaded(
    useCallback(async () => {
      const res = await request("sciReportRead", { projectId, reportId });
      return (res as { report?: SciSolveReport } | undefined)?.report;
    }, [projectId, reportId, request]),
    Boolean(projectId && reportId),
  );
  const { data: report, reload: reloadReport } = content;
  const [notice, setNotice] = useState<{ text: string; isError?: boolean }>();
  const [exporting, setExporting] = useState<"html" | "pdf" | "card" | null>(
    null,
  );
  const [activeSectionId, setActiveSectionId] = useState("sec-goal");

  // Capture-phase Escape + focus trap/restore for Wide Reading Monograph Mode.
  // Keeps #root non-inert so floating ApprovalCenter overlays (z-index: 1300) stay clickable.
  useEffect(() => {
    if (!expanded) return;
    const panel = expandedPanelRef.current;
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const getFocusables = () =>
      panel
        ? [...panel.querySelectorAll<HTMLElement>(EXPANDED_FOCUSABLE)].filter(
            (el) =>
              el.tabIndex >= 0 &&
              !el.closest("[inert]") &&
              (el.offsetParent !== null || el === document.activeElement),
          )
        : [];

    if (panel && !panel.contains(document.activeElement)) {
      const first = getFocusables()[0] ?? panel;
      first.focus();
    }

    const onKey = (ev: KeyboardEvent) => {
      if (ev.defaultPrevented) return;
      if (ev.key === "Escape") {
        // Yield to any dialog/popover opened on top of Wide Reading Mode
        const topDialog = document.querySelector(
          '[role="dialog"], [role="alertdialog"]',
        );
        if (topDialog && (!panel || !panel.contains(topDialog))) return;
        ev.preventDefault();
        ev.stopPropagation();
        setExpanded(false);
        return;
      }
      if (ev.key === "Tab" && panel) {
        const active = document.activeElement as HTMLElement | null;
        if (
          active?.closest(
            '.approval-dock, .approval-center, [role="dialog"], [role="alertdialog"]',
          )
        ) {
          return;
        }
        const items = getFocusables();
        if (items.length === 0) return;
        const head = items[0]!;
        const tail = items[items.length - 1]!;
        if (!active || !items.includes(active)) {
          ev.preventDefault();
          (ev.shiftKey ? tail : head).focus();
        } else if (ev.shiftKey && active === head) {
          ev.preventDefault();
          tail.focus();
        } else if (!ev.shiftKey && active === tail) {
          ev.preventDefault();
          head.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (opener?.isConnected) opener.focus();
    };
  }, [expanded, setExpanded]);

  const knowledgeRoute = report?.knowledgeRoute;
  const channelA = useMemo(
    () =>
      Array.isArray(knowledgeRoute?.channelA) ? knowledgeRoute.channelA : [],
    [knowledgeRoute],
  );
  const channelM = useMemo(
    () =>
      Array.isArray(knowledgeRoute?.channelM) ? knowledgeRoute.channelM : [],
    [knowledgeRoute],
  );
  const channelB = useMemo(
    () =>
      Array.isArray(knowledgeRoute?.channelB) ? knowledgeRoute.channelB : [],
    [knowledgeRoute],
  );
  const goal = report?.goal;
  const goalConventions = Array.isArray(goal?.conventions)
    ? goal.conventions
    : [];
  const goalKnowns = Array.isArray(goal?.knownConditions)
    ? goal.knownConditions
    : [];
  const goalAssumptions = Array.isArray(goal?.assumptionsAndScope)
    ? goal.assumptionsAndScope
    : [];
  const reportSteps = useMemo(
    () => (Array.isArray(report?.steps) ? report.steps : []),
    [report],
  );
  const summary = report?.summary;
  const independentChecks = Array.isArray(summary?.independentChecks)
    ? summary.independentChecks
    : [];
  const failedRoutes = Array.isArray(summary?.failedRoutes)
    ? summary.failedRoutes
    : [];
  const openQuestions = Array.isArray(summary?.openQuestions)
    ? summary.openQuestions
    : [];
  const finalAnswerBullets = Array.isArray(summary?.finalAnswerBullets)
    ? summary.finalAnswerBullets
    : [];
  const followUps = Array.isArray(report?.followUps) ? report.followUps : [];
  const uncheckedBlockIds = Array.isArray(report?.uncheckedBlockIds)
    ? report.uncheckedBlockIds
    : [];

  // Expanded view right-side inspector state (verbatim block + PDF page viewer)
  const [pickedBlockId, setPickedBlockId] = useState<string>();
  const inspectedBlockId = pickedBlockId ?? channelA[0]?.blockId;
  const [inspectedBlock, setInspectedBlock] = useState<SciBlockRecord>();
  const [inspectedPdf, setInspectedPdf] = useState<{
    base64: string;
    page: number;
    title: string;
  }>();
  const [inspectError, setInspectError] = useState("");

  // IntersectionObserver scroll-spy for Wide Mode Outline
  useEffect(() => {
    if (!expanded || !report || typeof IntersectionObserver === "undefined") {
      return;
    }
    const root = expandedBodyRef.current;
    if (!root) return;
    const ids = [
      "sec-goal",
      "sec-kb",
      ...reportSteps.map((_, idx) => `sec-step-${idx + 1}`),
      "sec-audit",
    ];
    const elements = ids
      .map((id) => root.querySelector<HTMLElement>(`#${CSS.escape(id)}`))
      .filter((el): el is HTMLElement => Boolean(el));
    if (elements.length === 0) return;

    const visible = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).id;
          if (!id) continue;
          if (entry.isIntersecting) visible.add(id);
          else visible.delete(id);
        }
        const firstVisible = ids.find((id) => visible.has(id));
        if (firstVisible) {
          setActiveSectionId(firstVisible);
        }
      },
      {
        root,
        rootMargin: "-8% 0px -65% 0px",
        threshold: 0,
      },
    );
    for (const el of elements) observer.observe(el);
    return () => observer.disconnect();
  }, [expanded, report, reportSteps]);

  useEffect(
    () =>
      subscribe((event) => {
        if (
          reportId &&
          event.type === "sci.report.updated" &&
          event.payload.reportId === reportId
        )
          void reloadReport();
      }),
    [subscribe, reportId, reloadReport],
  );

  // What was picked in the report that was open before says nothing about this one.
  useEffect(() => {
    setActiveSectionId("sec-goal");
    setPickedBlockId(undefined);
    setInspectedBlock(undefined);
    setInspectedPdf(undefined);
    setInspectError("");
  }, [reportId]);

  // Hydrate inspected source block & PDF preview in expanded view
  useEffect(() => {
    if (!expanded || !inspectedBlockId || !projectId) return;
    let alive = true;
    setInspectError("");
    void request("sciShow", { projectId, blockId: inspectedBlockId })
      .then(async (res) => {
        if (!alive) return;
        const block =
          (res as { block?: SciBlockRecord })?.block ?? (res as SciBlockRecord);
        if (!block || !block.block_id) return;
        setInspectedBlock(block);
        if (
          typeof block.relative_path === "string" &&
          block.relative_path.toLowerCase().endsWith(".pdf")
        ) {
          try {
            const pdfRes = await readSourceFile(request, {
              projectId,
              relativePath: block.relative_path,
            });
            if (alive && pdfRes.base64) {
              setInspectedPdf({
                base64: pdfRes.base64,
                page: block.page_index_1based ?? 1,
                title: block.title ?? block.document_id,
              });
            }
          } catch (reason) {
            if (!alive) return;
            setInspectedPdf(undefined);
            setInspectError(notLoaded(block.relative_path, reason, language));
          }
        } else {
          setInspectedPdf(undefined);
        }
      })
      .catch((reason: unknown) => {
        if (!alive) return;
        setInspectedBlock(undefined);
        setInspectedPdf(undefined);
        setInspectError(notLoaded(inspectedBlockId, reason, language));
      });
    return () => {
      alive = false;
    };
  }, [expanded, inspectedBlockId, projectId, request, language]);

  const handleAnchorClick = (blockId: string) => {
    setPickedBlockId(blockId);
    if (!expanded && onOpenSourceBlock) {
      onOpenSourceBlock(blockId);
    }
  };

  const handleOpenRun = useCallback(
    (runId: string) => {
      if (!onOpenRun) return;
      if (expanded) setExpanded(false);
      onOpenRun(runId);
    },
    [expanded, onOpenRun, setExpanded],
  );

  const showFailure = (what: string, reason: unknown) =>
    setNotice({
      text: `${what}${zh ? "：" : ": "}${describeFailure(reason, language)}`,
      isError: true,
    });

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
          language,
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
          language,
        })) as { relativePath?: string; absolutePath?: string };
        setNotice({
          text: zh
            ? `已导出单文件 HTML：${res.relativePath ?? res.absolutePath}`
            : `Exported HTML: ${res.relativePath ?? res.absolutePath}`,
        });
      }
    } catch (err) {
      showFailure(zh ? "导出失败" : "The export failed", err);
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
          language,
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
      showFailure(zh ? "导出失败" : "The export failed", err);
    } finally {
      setExporting(null);
    }
  };

  const handlePromoteCard = async () => {
    if (!projectId || !report?.summary?.candidateMethodCard) return;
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
      await reloadReport();
    } catch (err) {
      showFailure(
        zh ? "沉淀方法卡失败" : "The method card could not be stored",
        err,
      );
    } finally {
      setExporting(null);
    }
  };

  const scrollToSection = (id: string) => {
    setActiveSectionId(id);
    const el = document.getElementById(id);
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const kbHits = channelA.length + channelM.length + channelB.length;

  /** A method card of the report that is not in the knowledge base yet. */
  const cardToStore = summary?.candidateMethodCard && !summary?.promotedCardId;

  // Global sequential counters for equations and figures across steps
  const numberedSteps = useMemo(() => {
    if (!report) return [];
    let eqSeq = 0;
    let figSeq = 0;
    return reportSteps.map((step) => ({
      step,
      equations: (Array.isArray(step?.equations) ? step.equations : []).map(
        (eq) => {
          eqSeq += 1;
          return { ...eq, resolvedLabel: eq?.label?.trim() || `(${eqSeq})` };
        },
      ),
      figures: (Array.isArray(step?.figures) ? step.figures : []).map((fig) => {
        figSeq += 1;
        return { figure: fig, index: figSeq };
      }),
    }));
  }, [report, reportSteps]);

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
    </div>
  ) : (
    <>
      <header className="sci-doc-header" id="sec-goal">
        <div className="sci-doc-kicker">
          <span>
            TECHNICAL DERIVATION &amp; SOLUTION REPORT · {report.reportId}
          </span>
          {goalConventions.length > 0 && (
            <span>
              {zh ? "约定：" : "Conventions: "}
              <Tex
                text={goalConventions
                  .map((c) => `${c.name}=${c.value}`)
                  .join(" · ")}
              />
            </span>
          )}
        </div>
        <h1 className="sci-doc-title">
          <Tex text={report.title ?? ""} />
        </h1>
        <div className="sci-meta-bar">
          <span className="sci-meta-tag accent">
            {zh ? "知识库" : "Library"} A({channelA.length}) · M(
            {channelM.length}) · B({channelB.length})
          </span>
          <span
            className={`sci-meta-tag ${report.status === "completed" ? "ok" : report.status === "unfinished" || report.status === "failed" ? "warn" : "accent"}`}
          >
            {reportStatusLabel(report.status, zh)}
          </span>
          <span className="sci-meta-tag">
            {zh
              ? `${reportSteps.length} 个步骤`
              : `Steps: ${reportSteps.length}`}
          </span>
          {report.mode === "review" && (
            <span className="sci-meta-tag warn">{zh ? "审稿" : "Review"}</span>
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
        <MarkdownMessage content={goal?.question ?? ""} language={language} />
        {goal?.targetExpression && (
          <EquationBlock
            latex={goal.targetExpression}
            label="Target"
            language={language}
          />
        )}
        {(goalKnowns.length > 0 ||
          goalConventions.length > 0 ||
          goalAssumptions.length > 0) && (
          <table className="sci-field-table">
            <tbody>
              {goalKnowns.length > 0 && (
                <tr>
                  <td>{zh ? "已知条件" : "Knowns"}</td>
                  <td>
                    <MarkdownMessage
                      content={goalKnowns.map(formatConditionText).join("；")}
                      language={language}
                    />
                  </td>
                </tr>
              )}
              {goalConventions.length > 0 && (
                <tr>
                  <td>{zh ? "单位与符号约定" : "Conventions"}</td>
                  <td>
                    {goalConventions.map((c, idx) => (
                      <span
                        key={`${c.name}-${idx}`}
                        style={{ marginRight: 10 }}
                      >
                        <strong>
                          <Tex text={c.name} />
                        </strong>
                        : <Tex text={c.value} />
                      </span>
                    ))}
                  </td>
                </tr>
              )}
              {goalAssumptions.length > 0 && (
                <tr>
                  <td>{zh ? "适用范围与假设" : "Assumptions"}</td>
                  <td>
                    <MarkdownMessage
                      content={goalAssumptions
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
            style={{ fontSize: 10.5, color: "var(--muted)" }}
          >
            {routeStatusLabel(knowledgeRoute?.status ?? "empty", zh)}
            {typeof knowledgeRoute?.durationMs === "number"
              ? ` · ${knowledgeRoute.durationMs}ms`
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
                {channelA.map((a, idx) => {
                  const blockId = String(a?.blockId ?? "");
                  return (
                    <tr key={`a-${blockId || idx}`}>
                      <td className="sci-kb-ch">Channel A</td>
                      <td className="mono sci-kb-src" title={a.documentId}>
                        {a.documentId}
                      </td>
                      <td className="sci-cell-prose">
                        <strong>
                          <Tex text={a.title} />
                        </strong>{" "}
                        — {a.excerpt}
                        {sourceConventions(a.conventions, zh)}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="sci-anchor-link"
                          disabled={!blockId}
                          onClick={() => handleAnchorClick(blockId)}
                        >
                          {a.page
                            ? `p.${a.page} ↗`
                            : `${blockId.slice(0, 6)} ↗`}
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {channelM.map((m, idx) => (
                  <tr key={`m-${m.cardId ?? m.blockId ?? idx}`}>
                    <td className="sci-kb-ch">Channel M</td>
                    <td
                      className="mono sci-kb-src"
                      title={m.documentId ?? m.cardId ?? "framework"}
                    >
                      {m.documentId ?? m.cardId ?? "framework"}
                    </td>
                    <td className="sci-cell-prose">
                      <strong>
                        <Tex text={m.title} />
                      </strong>
                      : <Tex text={m.validityRegime} />
                      {sourceConventions(m.conventions, zh)}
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
                {channelB.map((b, idx) => (
                  <tr key={`b-${b.cardId || idx}`}>
                    <td className="sci-kb-ch">Channel B</td>
                    <td className="mono sci-kb-src" title={b.cardId}>
                      {b.cardId}
                    </td>
                    <td className="sci-cell-prose">
                      <strong>
                        <Tex text={b.title} />
                      </strong>{" "}
                      —{" "}
                      <Tex
                        text={b.transformationEffect || b.mathematicalForm}
                      />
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
          <div style={{ fontSize: 12, color: "var(--muted)" }}>
            {emptyRouteText(knowledgeRoute ?? { status: "empty" }, zh)}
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
                  <Tex text={step.title} />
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
                    {derivationStatusLabel(step.derivationStatus, zh)}
                  </span>
                  {(Array.isArray(step.runIds) ? step.runIds : []).map(
                    (rid) => {
                      const safeRid = String(rid ?? "");
                      const status = citedRunStatus(step, safeRid);
                      const label = `${zh ? "计算" : "Run"} ${citedRunLabel(safeRid.slice(-12), status, zh)}`;
                      return onOpenRun && safeRid ? (
                        <button
                          key={safeRid}
                          type="button"
                          className={`sci-meta-tag sci-run-link ${status === "success" ? "accent" : "warn"}`}
                          onClick={() => handleOpenRun(safeRid)}
                          title={
                            zh
                              ? "在计算与绘图面板中查看此留档"
                              : "Open run in Compute & Plot"
                          }
                        >
                          {label}
                        </button>
                      ) : (
                        <span
                          key={safeRid}
                          className={`sci-meta-tag ${status === "success" ? "accent" : "warn"}`}
                        >
                          {label}
                        </span>
                      );
                    },
                  )}
                </div>
              </div>

              {step.derivationMarkdown && (
                <MarkdownMessage
                  content={step.derivationMarkdown}
                  language={language}
                />
              )}

              {equations.map((eq, eIdx) => (
                <Fragment key={`${step.stepId}-eq-${eIdx}`}>
                  <EquationBlock
                    latex={eq.latex}
                    label={<Tex text={eq.resolvedLabel} />}
                    language={language}
                  />
                  {eq.note?.trim() && (
                    <div className="sci-eq-note">
                      <Tex text={eq.note} />
                    </div>
                  )}
                </Fragment>
              ))}

              {step.reviewDiff && (
                <>
                  <div className="sci-diff-grid">
                    <div className="sci-diff-col orig">
                      <div className="sci-diff-label">
                        ORIGINAL <Tex text={step.reviewDiff.label ?? ""} />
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
                    <Tex text={step.reviewDiff.note} />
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
                  {Array.isArray(step.sourceBlockIds) &&
                    step.sourceBlockIds.length > 0 && (
                      <tr>
                        <td>{zh ? "原文锚点" : "Source Anchors"}</td>
                        <td>
                          {step.sourceBlockIds.map((bid) => {
                            const safeBid = String(bid ?? "");
                            return (
                              <button
                                key={safeBid}
                                type="button"
                                className="sci-anchor-link"
                                style={{ marginRight: 8 }}
                                onClick={() => handleAnchorClick(safeBid)}
                              >
                                {safeBid.slice(0, 12)}
                                {uncheckedBlockIds.includes(safeBid) &&
                                  (zh ? "（未核对）" : " (unchecked)")}{" "}
                                ↗
                              </button>
                            );
                          })}
                        </td>
                      </tr>
                    )}
                </tbody>
              </table>

              {(Array.isArray(step.tables) ? step.tables : []).map(
                (tbl, tIdx) => {
                  const headers = Array.isArray(tbl?.headers)
                    ? tbl.headers
                    : [];
                  const rows = Array.isArray(tbl?.rows) ? tbl.rows : [];
                  return (
                    <div
                      key={`${step.stepId}-tbl-${tIdx}`}
                      style={{ marginTop: 9 }}
                    >
                      <div
                        style={{
                          fontSize: 12,
                          fontWeight: 700,
                          marginBottom: 4,
                        }}
                      >
                        <Tex text={tbl?.title ?? ""} />
                      </div>
                      <div className="sci-table-scroll">
                        <table className="sci-data-table">
                          <thead>
                            <tr>
                              {headers.map((h, hi) => (
                                <th key={hi}>
                                  <Tex text={h} />
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {rows.map((row, ri) => (
                              <tr key={ri}>
                                {(Array.isArray(row) ? row : []).map(
                                  (cell, ci) => (
                                    <td key={ci} className="mono">
                                      <Tex text={cell} />
                                    </td>
                                  ),
                                )}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                },
              )}

              {figures.map(({ figure, index }) => (
                <FigureBlock
                  key={figure.figureId}
                  figure={figure}
                  index={index}
                  projectId={projectId}
                  reportId={report.reportId}
                  language={language}
                  request={request}
                  onOpenRun={onOpenRun ? handleOpenRun : undefined}
                />
              ))}

              {(Array.isArray(step.hydratedRuns) ? step.hydratedRuns : [])
                .filter((r) => r && (r.code || r.stdout || r.error))
                .map((run) => (
                  <details key={run.runId} className="sci-run-details">
                    <summary>
                      <span>
                        {zh ? "计算记录" : "Run"} ·{" "}
                        {onOpenRun ? (
                          <button
                            type="button"
                            className="sci-anchor-link mono"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              handleOpenRun(run.runId);
                            }}
                          >
                            {run.runId}
                          </button>
                        ) : (
                          <code className="mono">{run.runId}</code>
                        )}{" "}
                        ({runStatusLabel(run.status, zh)})
                      </span>
                      {run.code && (
                        <button
                          type="button"
                          className="sci-rep-btn compact"
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            void navigator.clipboard?.writeText(run.code ?? "");
                            setCopiedRunId(run.runId);
                            window.clearTimeout(copyRunTimerRef.current);
                            copyRunTimerRef.current = window.setTimeout(
                              () => setCopiedRunId(null),
                              1500,
                            );
                          }}
                        >
                          <AppIcon name="copy" size={11} />
                          {copiedRunId === run.runId
                            ? zh
                              ? "已复制 ✓"
                              : "Copied ✓"
                            : zh
                              ? "复制"
                              : "Copy"}
                        </button>
                      )}
                    </summary>
                    {run.code && (
                      <pre className="sci-run-pre">
                        <code>{run.code}</code>
                      </pre>
                    )}
                    {run.error && (
                      <pre className="sci-run-pre">
                        <code>{run.error}</code>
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

        {independentChecks.length > 0 && (
          <div className="sci-table-scroll" style={{ marginBottom: 10 }}>
            <table className="sci-data-table">
              <thead>
                <tr>
                  <th>{zh ? "检验类别" : "Check"}</th>
                  <th>{zh ? "状态" : "Status"}</th>
                  <th>{zh ? "证据与结果" : "Detail"}</th>
                </tr>
              </thead>
              <tbody>
                {independentChecks.map((chk, idx) => (
                  <tr key={idx}>
                    <td className="sci-cell-name">
                      <strong>
                        <Tex text={chk.kind} />
                      </strong>
                    </td>
                    <td>
                      <span
                        className={`sci-meta-tag ${chk.status === "pass" ? "ok" : chk.status === "warning" || chk.status === "fail" ? "warn" : ""}`}
                      >
                        {checkStatusLabel(chk.status, zh)}
                      </span>
                    </td>
                    <td className="sci-cell-prose">
                      <Tex text={chk.detail} />
                      {chk.runId &&
                        (onOpenRun ? (
                          <button
                            type="button"
                            className="sci-anchor-link mono"
                            style={{ marginLeft: 6 }}
                            onClick={() => handleOpenRun(chk.runId!)}
                            title={
                              zh
                                ? "在计算与绘图面板中查看此留档"
                                : "Open run in Compute & Plot"
                            }
                          >
                            [{citedRunLabel(chk.runId, chk.runStatus, zh)}]
                          </button>
                        ) : (
                          <code
                            className="mono"
                            style={{ marginLeft: 6, color: "var(--muted)" }}
                          >
                            [{citedRunLabel(chk.runId, chk.runStatus, zh)}]
                          </code>
                        ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="sci-outcome-grid">
          <div className="sci-box-warn">
            <div className="sci-box-kicker" style={{ color: "var(--warning)" }}>
              {reportHeading("failedRoutes", zh)}
            </div>
            {failedRoutes.length > 0 || openQuestions.length > 0 ? (
              <ul style={{ paddingLeft: 16, margin: 0 }}>
                {failedRoutes.map((f, i) => (
                  <li key={`f-${i}`}>
                    <strong>{zh ? "已排除路线：" : "Excluded: "}</strong>
                    <Tex text={f} />
                  </li>
                ))}
                {openQuestions.map((q, i) => (
                  <li key={`q-${i}`}>
                    <strong>{zh ? "适用限制/疑点：" : "Limitation: "}</strong>
                    <Tex text={q} />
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
              {reportHeading("answer", zh)}
            </div>
            {summary?.finalFormulaLatex && (
              <EquationBlock
                latex={summary.finalFormulaLatex}
                label="Result"
                language={language}
                style={{ margin: "6px 0 8px" }}
              />
            )}
            {finalAnswerBullets.length > 0 ? (
              <ul style={{ paddingLeft: 16, margin: 0 }}>
                {finalAnswerBullets.map((b, i) => (
                  <li key={i}>
                    <MarkdownMessage content={b} language={language} />
                  </li>
                ))}
              </ul>
            ) : (
              <span style={{ color: "var(--muted)" }}>
                {reportSteps.length === 0
                  ? zh
                    ? "还没有解答。"
                    : "No answer yet."
                  : zh
                    ? "详见上方分步推导。"
                    : "See derivation steps above."}
              </span>
            )}
          </div>
        </div>

        {followUps.map((followUp, index) => (
          <div key={`follow-up-${index}`} style={{ marginTop: 10 }}>
            <strong>{zh ? "追问" : "Follow-up"}</strong>
            <MarkdownMessage content={followUp.question} language={language} />
            {followUp.answer && (
              <>
                <strong>{zh ? "回答" : "Answer"}</strong>
                <MarkdownMessage
                  content={followUp.answer}
                  language={language}
                />
              </>
            )}
          </div>
        ))}

        {summary?.candidateMethodCard && (
          <div className="sci-mc-panel" id="sec-methodcard">
            <div className="sci-mc-head">
              <div
                className="sci-box-kicker"
                style={{ color: "var(--accent-strong)", margin: 0 }}
              >
                {reportHeading(
                  cardToStore ? "candidateCard" : "storedCard",
                  zh,
                )}
              </div>
              {summary.promotedCardId ? (
                <span className="sci-meta-tag ok">
                  {zh ? "已写入知识库" : "PROMOTED"} · {summary.promotedCardId}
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
              <strong>{methodFieldLabel("mathematicalForm", zh)}</strong>{" "}
              <Tex text={summary.candidateMethodCard.mathematicalForm} />
            </div>
            <div>
              <strong>{methodFieldLabel("coreObstacle", zh)}</strong>{" "}
              <Tex text={summary.candidateMethodCard.coreObstacle} />
            </div>
            <div>
              <strong>{methodFieldLabel("transformationEffect", zh)}</strong>{" "}
              <Tex text={summary.candidateMethodCard.transformationEffect} />
            </div>
            <div>
              <strong>{methodFieldLabel("validityRegime", zh)}</strong>{" "}
              <Tex text={summary.candidateMethodCard.validityRegime} />
            </div>
          </div>
        )}
      </section>
    </>
  );

  const listed = Array.isArray(reports.data) ? reports.data : [];
  const panelElement = (
    <div
      ref={expanded ? expandedPanelRef : undefined}
      tabIndex={expanded ? -1 : undefined}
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
          {listed.length > 0 && (
            <select
              className="sci-report-select"
              aria-label={zh ? "选择解题报告" : "Select Solve Report"}
              value={reportId ?? ""}
              onChange={(e) => onReportChange?.(e.target.value)}
            >
              {!reportId && (
                <option value="" disabled>
                  {zh ? "选择报告…" : "Choose a report…"}
                </option>
              )}
              {listed.map((item) => (
                <option key={item.reportId} value={item.reportId}>
                  {item.title}
                  {zh
                    ? `（${item.stepCount} 步 · ${reportStatusLabel(item.status, zh)}）`
                    : ` (steps: ${item.stepCount} · ${reportStatusLabel(item.status, zh)})`}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="sci-rep-btn compact"
            title={zh ? "刷新报告列表" : "Refresh reports"}
            onClick={() => void reports.reload()}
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
      <LoadFailure
        loaded={reports}
        what={zh ? "解题报告列表" : "The list of solve reports"}
        language={language}
      />
      <LoadFailure
        loaded={content}
        what={zh ? "解题报告" : "The solve report"}
        language={language}
      />

      {expanded && report ? (
        <div className="sci-report-expanded-grid">
          <aside className="sci-report-toc">
            <div className="sci-report-toc-head">
              {zh ? "推导目录" : "Outline"}
            </div>
            <button
              type="button"
              className={`sci-report-toc-btn${activeSectionId === "sec-goal" ? " active" : ""}`}
              onClick={() => scrollToSection("sec-goal")}
            >
              <span>§ 0 {zh ? "问题目标与约定" : "Goal & Conventions"}</span>
            </button>
            <button
              type="button"
              className={`sci-report-toc-btn${activeSectionId === "sec-kb" ? " active" : ""}`}
              onClick={() => scrollToSection("sec-kb")}
            >
              <span>§ 1 {zh ? "三通道检索路由" : "3-Channel Route"}</span>
              <span className="sci-report-toc-st">{kbHits}</span>
            </button>
            {reportSteps.map((s, idx) => {
              const stepLabel = s.title?.trim() || s.stepId;
              return (
                <button
                  key={s.stepId}
                  type="button"
                  className={`sci-report-toc-btn${activeSectionId === `sec-step-${idx + 1}` ? " active" : ""}`}
                  onClick={() => scrollToSection(`sec-step-${idx + 1}`)}
                  title={stepLabel}
                >
                  <span
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    § 2.{idx + 1} <Tex text={stepLabel} />
                  </span>
                  <span className="sci-report-toc-st">
                    {derivationStatusLabel(s.derivationStatus, zh)}
                  </span>
                </button>
              );
            })}
            <button
              type="button"
              className={`sci-report-toc-btn${activeSectionId === "sec-audit" ? " active" : ""}`}
              onClick={() => scrollToSection("sec-audit")}
            >
              <span>§ 3 {zh ? "检验与最终解答" : "Checks & Summary"}</span>
            </button>

            {cardToStore && (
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
                  {reportHeading("candidateCard", zh)}
                </div>
                <div>
                  {zh
                    ? "已提炼通用四元变换卡，点击直达底部一键入库 →"
                    : "4-tuple MethodCard ready — jump to promote →"}
                </div>
              </button>
            )}
          </aside>

          <main ref={expandedBodyRef} className="sci-report-body">
            {reportContent}
          </main>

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
              {inspectError && (
                <div style={{ fontSize: 11.5, color: "var(--muted)" }}>
                  {inspectError}
                </div>
              )}
              {inspectedPdf ? (
                <PdfPageViewer
                  base64={inspectedPdf.base64}
                  initialPage={inspectedPdf.page}
                  title={inspectedPdf.title}
                  highlightSnippet={(inspectedBlock?.text ?? "").slice(0, 90)}
                  language={language}
                />
              ) : inspectedBlock ? (
                <>
                  <div className="sci-insp-excerpt">
                    {inspectedBlock.text ?? ""}
                  </div>
                  <div
                    className="mono"
                    style={{
                      fontSize: 10.5,
                      color: "var(--muted)",
                      marginTop: 6,
                      display: "flex",
                      justifyContent: "space-between",
                    }}
                  >
                    <span>{inspectedBlock.document_id}</span>
                    <span>{(inspectedBlock.block_id ?? "").slice(0, 12)}</span>
                  </div>
                </>
              ) : inspectError ? null : (
                <div style={{ fontSize: 12, color: "var(--muted)" }}>
                  {zh
                    ? "点击报告 § 1 或推导步骤中的任意文献锚点，在此同步查看原文与 PDF 页面。"
                    : "Select any source anchor in the report to inspect its verbatim text and PDF page."}
                </div>
              )}
            </div>

            {channelB.length > 0 && (
              <div className="sci-insp-card">
                <div className="sci-insp-head">
                  <span>
                    {zh ? "四元方法卡 · Channel B" : "MethodCards · Ch. B"}
                  </span>
                  <span className="sci-meta-tag">{channelB.length}</span>
                </div>
                {channelB.map((card) => (
                  <div
                    key={card.cardId}
                    style={{
                      marginBottom: 8,
                      paddingBottom: 8,
                      borderBottom: "1px solid var(--line)",
                      fontSize: 12,
                    }}
                  >
                    <div style={{ fontWeight: 700, marginBottom: 3 }}>
                      <Tex text={card.title} />
                    </div>
                    <div>
                      <strong>
                        {methodFieldLabel("mathematicalForm", zh)}
                      </strong>{" "}
                      <Tex text={card.mathematicalForm} />
                    </div>
                    <div>
                      <strong>{methodFieldLabel("coreObstacle", zh)}</strong>{" "}
                      <Tex text={card.coreObstacle} />
                    </div>
                    <div>
                      <strong>
                        {methodFieldLabel("transformationEffect", zh)}
                      </strong>{" "}
                      <Tex text={card.transformationEffect} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </aside>
        </div>
      ) : (
        <div className="sci-report-body">
          {report || (!reportId && reports.data)
            ? reportContent
            : (reportId ? content : reports).loading && (
                <div style={{ fontSize: 11.5, color: "var(--muted)" }}>
                  {zh ? "正在加载报告…" : "Loading report..."}
                </div>
              )}
        </div>
      )}
    </div>
  );

  if (expanded && typeof document !== "undefined") {
    return createPortal(panelElement, document.body);
  }
  return panelElement;
}
