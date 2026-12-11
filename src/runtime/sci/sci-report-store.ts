import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { SciPlotSeries, SciPlotSpec } from "../../shared/sci-contracts.js";
import type {
  SciReportChannelAItem,
  SciReportChannelBItem,
  SciReportChannelMItem,
  SciReportConvention,
  SciReportFigure,
  SciReportHydratedRun,
  SciReportStep,
  SciSolveReport,
  SciSolveReportListItem,
  SciSolveReportMode,
} from "../../shared/sci-report-contracts.js";

const SAFE_REPORT_ID_RE = /^[a-zA-Z0-9_-]{3,96}$/;
const SAFE_RUN_ID_RE = /^[a-zA-Z0-9._-]{3,120}$/;

function assertInsideRoot(projectRoot: string, targetPath: string): string {
  const root = path.resolve(projectRoot);
  const resolved = path.resolve(targetPath);
  const rel = path.relative(root, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path escapes project root: ${targetPath}`);
  }
  return resolved;
}

export function sanitizeReportId(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_-]+/g, "-");
  if (!SAFE_REPORT_ID_RE.test(cleaned)) {
    throw new Error(`Invalid report ID: ${raw}`);
  }
  return cleaned;
}

export function generateReportId(): string {
  const now = new Date();
  const stamp = now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "")
    .replace("T", "T");
  const suffix = crypto.randomBytes(4).toString("hex");
  return `rep_${stamp}_${suffix}`;
}

export function reportsRoot(projectRoot: string): string {
  return assertInsideRoot(
    projectRoot,
    path.join(projectRoot, "runs", "reports"),
  );
}

export function reportDir(projectRoot: string, reportId: string): string {
  const safeId = sanitizeReportId(reportId);
  return assertInsideRoot(
    projectRoot,
    path.join(reportsRoot(projectRoot), safeId),
  );
}

export function reportJsonPath(projectRoot: string, reportId: string): string {
  return path.join(reportDir(projectRoot, reportId), "report.sci-report.json");
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  return value as Record<string, unknown>;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function strArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter(Boolean);
}

const INTERNAL_CONVENTION_KEYS = new Set([
  "schema_version",
  "document_id",
  "status",
  "anchor_block_ids",
  "work_id",
  "file_id",
  "block_id",
  "created_at",
  "updated_at",
]);

function normalizeConventionValue(
  name: string,
  raw: unknown,
): string | undefined {
  if (INTERNAL_CONVENTION_KEYS.has(name.trim().toLowerCase())) return undefined;
  if (raw === null || raw === undefined) return undefined;
  if (typeof raw === "boolean") {
    if (name === "natural_units" && raw === false) return undefined;
    return raw ? "true" : "false";
  }
  if (Array.isArray(raw)) {
    const items = raw
      .map((item) => (typeof item === "string" ? item.trim() : String(item)))
      .filter(Boolean);
    return items.length > 0 ? items.join(", ") : undefined;
  }
  const text = typeof raw === "string" ? raw.trim() : JSON.stringify(raw);
  if (
    !text ||
    text === "null" ||
    text === "[]" ||
    text === "{}" ||
    (name === "natural_units" && text === "false")
  ) {
    return undefined;
  }
  if (text.startsWith("[") && text.endsWith("]")) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) {
        const items = parsed
          .map((item) =>
            typeof item === "string" ? item.trim() : String(item),
          )
          .filter(Boolean);
        return items.length > 0 ? items.join(", ") : undefined;
      }
    } catch {
      // Keep raw text when not valid JSON
    }
  }
  return text;
}

export function filterDisplayConventions(
  conventions: SciReportConvention[],
): SciReportConvention[] {
  const result: SciReportConvention[] = [];
  const seen = new Set<string>();
  for (const conv of conventions) {
    const cleanVal = normalizeConventionValue(conv.name, conv.value);
    if (!cleanVal) continue;
    const key = `${conv.name.trim().toLowerCase()}:${cleanVal}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ ...conv, value: cleanVal });
  }
  return result;
}

const LATEX_SYMBOL_MAP: Array<[RegExp, string]> = [
  [/\\mathcal\{([A-Za-z])\}/g, "$1"],
  [/\\text\{([^}]*)\}/g, "$1"],
  [/\\mathrm\{([^}]*)\}/g, "$1"],
  [/\\rm\s+/g, ""],
  [/\\left|\\right|\\Bigg|\\Big|\\big/g, ""],
  [/\\,|\\;|\\:|\\!/g, " "],
  [/\\perp/g, "⊥"],
  [/\\Delta/g, "Δ"],
  [/\\delta/g, "δ"],
  [/\\kappa/g, "κ"],
  [/\\gamma/g, "γ"],
  [/\\chi/g, "χ"],
  [/\\sigma/g, "σ"],
  [/\\omega/g, "ω"],
  [/\\theta/g, "θ"],
  [/\\pi/g, "π"],
  [/\\alpha/g, "α"],
  [/\\beta/g, "β"],
  [/\\xi/g, "ξ"],
  [/\\eta/g, "η"],
  [/\\zeta/g, "ζ"],
  [/\\lambda/g, "λ"],
  [/\\ell/g, "ℓ"],
  [/\\varsigma/g, "ς"],
  [/\\infty/g, "∞"],
  [/\\pm/g, "±"],
  [/\\cdot/g, "·"],
  [/\\times/g, "×"],
  [/\\propto/g, "∝"],
  [/\\int/g, "∫"],
  [/\\sum/g, "∑"],
  [/\\sqrt/g, "√"],
  [/\\(sin|cos|tan|exp|log|ln|arccos|arcsin|arctan)/g, "$1"],
];

/**
 * Converts matplotlib-style LaTeX wrappers (`$p_\perp dp_\perp/\Delta = 2\,d\chi$`)
 * into crisp publication Unicode for ECharts canvas/SVG titles and axis labels.
 */
export function cleanPlotLabel(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let text = raw.trim();
  if (!text) return undefined;
  if (text.includes("$") || text.includes("\\")) {
    text = text.replace(/\$/g, "");
    for (const [re, rep] of LATEX_SYMBOL_MAP) {
      text = text.replace(re, rep);
    }
    text = text
      .replace(/\\ /g, " ")
      .replace(/_\{([^}]{1,12})\}/g, "_$1")
      .replace(/\^\{([^}]{1,12})\}/g, "^$1")
      .replace(/([a-zA-Zκσδγθω])_⊥/g, "$1⊥")
      .replace(/([a-zA-Zκσδγθω])_γ/g, "$1γ")
      .replace(/\s+/g, " ")
      .trim();
  }
  return text || undefined;
}

/**
 * Cleans raw source block text (which may start with `$$ \begin{aligned} ...`)
 * into a concise single-line readable preview without cutting mid-LaTeX command.
 */
export function formatKbExcerpt(raw: string | undefined, maxLen = 190): string {
  if (!raw) return "";
  let text = raw
    .replace(/\$\$/g, " ")
    .replace(/\\\[|\\\]/g, " ")
    .replace(/\\begin\{[^}]+\}|\\end\{[^}]+\}/g, " ")
    .replace(/\\tag\{([^}]+)\}/g, " ($1) ")
    .replace(/\\\\/g, " ; ")
    .replace(/&=/g, " = ")
    .replace(/&/g, " ");
  for (const [re, rep] of LATEX_SYMBOL_MAP) {
    text = text.replace(re, rep);
  }
  text = text
    .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "($1)/($2)")
    .replace(/\\quad|\\qquad/g, " ")
    .replace(/\$/g, "")
    .replace(/\{([^{}]{1,24})\}/g, "$1")
    .replace(/\\[A-Za-z]+/g, "")
    .replace(/([a-zA-Zκσδγθω])_⊥/g, "$1⊥")
    .replace(/([a-zA-Zκσδγθω])_γ/g, "$1γ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= maxLen) return text;
  const cut = text.slice(0, maxLen).replace(/[\s\\,;_^({]+$/, "");
  return `${cut}…`;
}

function parseAxisScale(
  raw: unknown,
): "value" | "log" | "category" | undefined {
  if (raw === "log") return "log";
  if (raw === "category") return "category";
  if (raw === "value" || raw === "linear") return "value";
  return undefined;
}

/**
 * Normalizes canonical SciPlotSpec AND lightweight Python `emit_plot_spec`
 * payloads:
 * - `{ series: [{ name, data: [[x, y], ...] }] }`
 * - `{ x_label, y_label, series: [{ name, x: [...], y: [...] }] }`
 * - `{ xLabel, yLabel, xScale, yScale, x: [...], series: [{ name, y: [...] }] }`
 * into a strict SciPlotSpec usable by both SciChart and the HTML compiler.
 */
export function normalizeSciPlotSpec(
  raw: unknown,
  fallbackTitle = "Numerical Result",
): SciPlotSpec | undefined {
  const rec = asRecord(raw);
  if (!rec || !Array.isArray(rec.series) || rec.series.length === 0)
    return undefined;

  const sharedX = Array.isArray(rec.x) ? rec.x : undefined;
  const normalizedSeries: SciPlotSeries[] = [];
  for (let i = 0; i < rec.series.length; i += 1) {
    const item = asRecord(rec.series[i]);
    if (!item) continue;
    const name = cleanPlotLabel(str(item.name)) ?? `Series ${i + 1}`;
    let data: Array<Array<number | string | null>> = [];

    if (Array.isArray(item.data) && item.data.length > 0) {
      data = item.data
        .filter((pt): pt is Array<number | string | null> => Array.isArray(pt))
        .map((pt) =>
          pt.map((v) =>
            typeof v === "number" && !Number.isFinite(v) ? null : v,
          ),
        );
    } else if ((Array.isArray(item.x) || sharedX) && Array.isArray(item.y)) {
      const xs = Array.isArray(item.x) ? item.x : sharedX!;
      const len = Math.min(xs.length, item.y.length);
      for (let k = 0; k < len; k += 1) {
        const xv = xs[k];
        const yv = item.y[k];
        const xOk =
          typeof xv === "number"
            ? Number.isFinite(xv)
              ? xv
              : null
            : typeof xv === "string"
              ? xv
              : null;
        const yOk =
          typeof yv === "number" ? (Number.isFinite(yv) ? yv : null) : null;
        if (xOk !== null) data.push([xOk, yOk]);
      }
    }

    if (data.length === 0) continue;
    const rawChartType = item.type ?? rec.chartType ?? rec.type;
    normalizedSeries.push({
      name,
      type:
        rawChartType === "scatter" ||
        rawChartType === "heatmap" ||
        rawChartType === "bar" ||
        rawChartType === "error_band"
          ? rawChartType
          : "line",
      data,
      color: str(item.color),
      unit: str(item.unit),
      smooth: typeof item.smooth === "boolean" ? item.smooth : false,
      showSymbol:
        typeof item.showSymbol === "boolean" ? item.showSymbol : false,
      lineStyle:
        item.lineStyle === "dashed" || item.lineStyle === "dotted"
          ? item.lineStyle
          : "solid",
      ...(Array.isArray(item.errorBars)
        ? { errorBars: item.errorBars as Array<[number, number, number]> }
        : {}),
      ...(Array.isArray(item.confidenceBand)
        ? {
            confidenceBand: item.confidenceBand as Array<
              [number, number, number]
            >,
          }
        : {}),
    });
  }

  if (normalizedSeries.length === 0) return undefined;

  const rawXAxis = asRecord(rec.xAxis);
  const rawYAxis = asRecord(rec.yAxis);

  const explicitXScale =
    parseAxisScale(rawXAxis?.scale) ??
    parseAxisScale(rec.xScale) ??
    parseAxisScale(rec.x_scale);
  const explicitYScale =
    parseAxisScale(rawYAxis?.scale) ??
    parseAxisScale(rec.yScale) ??
    parseAxisScale(rec.y_scale);

  // Infer log Y scale only when not explicitly specified and positive data spans > 4 decades.
  let inferredYScale: "value" | "log" | undefined =
    explicitYScale === "log"
      ? "log"
      : explicitYScale === "value"
        ? "value"
        : undefined;
  if (!inferredYScale) {
    let minPos = Number.POSITIVE_INFINITY;
    let maxPos = 0;
    let hasNonPos = false;
    for (const s of normalizedSeries) {
      for (const pt of s.data) {
        const y = pt[1];
        if (typeof y === "number" && Number.isFinite(y)) {
          if (y > 0) {
            if (y < minPos) minPos = y;
            if (y > maxPos) maxPos = y;
          } else if (y < 0) {
            hasNonPos = true;
          }
        }
      }
    }
    if (
      !hasNonPos &&
      minPos < Number.POSITIVE_INFINITY &&
      maxPos / minPos > 1e4
    ) {
      inferredYScale = "log";
    }
  }

  const topChartType = rec.chartType ?? rec.type;
  const rawMeta = asRecord(rec.metadata);
  return {
    title: cleanPlotLabel(str(rec.title)) ?? fallbackTitle,
    subtitle: cleanPlotLabel(str(rec.subtitle)),
    chartType:
      topChartType === "scatter" ||
      topChartType === "heatmap" ||
      topChartType === "bar" ||
      topChartType === "error_band"
        ? topChartType
        : "line",
    xAxis: {
      label: cleanPlotLabel(
        str(rawXAxis?.label) ??
          str(rec.xLabel) ??
          str(rec.x_label) ??
          str(rec.xlabel),
      ),
      unit: str(rawXAxis?.unit),
      scale: explicitXScale ?? "value",
      ...(typeof rawXAxis?.min === "number" ? { min: rawXAxis.min } : {}),
      ...(typeof rawXAxis?.max === "number" ? { max: rawXAxis.max } : {}),
    },
    yAxis: {
      label: cleanPlotLabel(
        str(rawYAxis?.label) ??
          str(rec.yLabel) ??
          str(rec.y_label) ??
          str(rec.ylabel),
      ),
      unit: str(rawYAxis?.unit),
      scale: inferredYScale ?? "value",
      ...(typeof rawYAxis?.min === "number" ? { min: rawYAxis.min } : {}),
      ...(typeof rawYAxis?.max === "number" ? { max: rawYAxis.max } : {}),
    },
    series: normalizedSeries,
    caption: str(rec.caption),
    metadata: rawMeta
      ? {
          runId: str(rawMeta.runId),
          operation: str(rawMeta.operation),
          formulaLatex: str(rawMeta.formulaLatex),
          sourceBlocks: strArray(rawMeta.sourceBlocks),
        }
      : undefined,
  };
}

function resolveExecOpenScript(projectRoot: string, code: string): string {
  const m = code
    .trim()
    .match(
      /^exec\s*\(\s*open\(\s*['"]([^'"]+)['"][^)]*\)\.read\(\s*\)\s*\)\s*$/,
    );
  const rel = m?.[1];
  if (!rel) return code;
  try {
    const abs = assertInsideRoot(projectRoot, path.resolve(projectRoot, rel));
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      const content = fs.readFileSync(abs, "utf8");
      return `# Source: ${rel}\n${content}`;
    }
  } catch {
    return code;
  }
  return code;
}

export function loadHydratedRun(
  projectRoot: string,
  runId: string,
): SciReportHydratedRun | undefined {
  if (!SAFE_RUN_ID_RE.test(runId.trim())) return undefined;
  let runFile: string;
  try {
    runFile = assertInsideRoot(
      projectRoot,
      path.join(projectRoot, "runs", `${runId.trim()}.json`),
    );
  } catch {
    return undefined;
  }
  if (!fs.existsSync(runFile)) return undefined;
  try {
    const raw = JSON.parse(fs.readFileSync(runFile, "utf8")) as Record<
      string,
      unknown
    >;
    const task = asRecord(raw.task) ?? {};
    const result = asRecord(raw.result) ?? {};
    const rawCode = str(task.code);
    const code = rawCode
      ? resolveExecOpenScript(projectRoot, rawCode)
      : undefined;
    const rawPlots = Array.isArray(result.plot_specs) ? result.plot_specs : [];
    const plotSpecs: SciPlotSpec[] = [];
    for (let i = 0; i < rawPlots.length; i += 1) {
      const norm = normalizeSciPlotSpec(
        rawPlots[i],
        str(task.title) ?? `Figure ${i + 1}`,
      );
      if (norm) {
        plotSpecs.push({
          ...norm,
          metadata: { ...(norm.metadata ?? {}), runId: runId.trim() },
        });
      }
    }
    const imageArtifacts = strArray(result.image_artifacts);
    // Also scan result.artifacts for PNG/SVG paths if image_artifacts was empty
    if (imageArtifacts.length === 0 && Array.isArray(result.artifacts)) {
      for (const art of result.artifacts) {
        const rec = asRecord(art);
        const rel = str(rec?.relative_path);
        if (rel && /\.(png|svg|jpg|jpeg|webp)$/i.test(rel)) {
          imageArtifacts.push(rel);
        }
      }
    }
    return {
      runId: runId.trim(),
      title: str(result.title) ?? str(task.title) ?? runId.trim(),
      operation: str(result.operation) ?? str(task.operation) ?? "compute",
      status: str(result.status) ?? "unknown",
      code,
      stdout:
        typeof result.stdout === "string" && result.stdout.trim()
          ? result.stdout.slice(0, 8000)
          : undefined,
      stderr:
        typeof result.stderr === "string" && result.stderr.trim()
          ? result.stderr.slice(0, 4000)
          : undefined,
      scientificStatus: str(raw.scientific_status),
      imageArtifacts,
      plotSpecs,
    };
  } catch {
    return undefined;
  }
}

function selectDistinctStaticImages(artifacts: string[] | undefined): string[] {
  if (!artifacts || artifacts.length === 0) return [];
  const byStem = new Map<string, string>();
  for (const rel of artifacts) {
    if (!/\.(png|svg|jpg|jpeg|webp)$/i.test(rel)) continue;
    const stem = rel.replace(/\.[^.]+$/, "").toLowerCase();
    const existing = byStem.get(stem);
    // Prefer raster PNG over SVG sibling when both were generated by save_figure
    if (!existing || (/\.png$/i.test(rel) && !/\.png$/i.test(existing))) {
      byStem.set(stem, rel);
    }
  }
  return Array.from(byStem.values());
}

function titleFromImagePath(relPath: string, fallback: string): string {
  const base = path.basename(relPath).replace(/\.[^.]+$/, "");
  const readable = base.replace(/[_-]+/g, " ").trim();
  return readable
    ? readable.charAt(0).toUpperCase() + readable.slice(1)
    : fallback;
}

export function hydrateReportRuns(
  projectRoot: string,
  report: SciSolveReport,
): SciSolveReport {
  const seenGlobalStatic = new Set<string>();
  const seenGlobalPlot = new Set<string>();

  const steps = report.steps.map((step) => {
    const runIds = Array.from(new Set(step.runIds ?? []));
    const hydratedRuns: SciReportHydratedRun[] = [];
    const existingFigures: SciReportFigure[] = [];

    // Preserve unique existing figures (dropping duplicate auto-copies of the exact same
    // static-only image already rendered in an earlier step).
    for (const fig of step.figures ?? []) {
      if (
        !fig.plotSpec &&
        fig.staticImagePath &&
        seenGlobalStatic.has(fig.staticImagePath)
      ) {
        continue;
      }
      if (fig.staticImagePath) seenGlobalStatic.add(fig.staticImagePath);
      if (fig.plotSpec?.title) seenGlobalPlot.add(fig.plotSpec.title);
      existingFigures.push({ ...fig });
    }

    const seenStepKeys = new Set(
      existingFigures.map(
        (f) => f.plotSpec?.title ?? f.staticImagePath ?? f.figureId,
      ),
    );

    for (const rid of runIds) {
      const loaded = loadHydratedRun(projectRoot, rid);
      if (!loaded) continue;
      hydratedRuns.push(loaded);

      const distinctStatics = selectDistinctStaticImages(loaded.imageArtifacts);
      const specs = loaded.plotSpecs ?? [];

      if (specs.length > 0) {
        specs.forEach((spec, idx) => {
          const key = spec.title || `${rid}-plot-${idx}`;
          if (seenStepKeys.has(key) || seenGlobalPlot.has(key)) return;
          seenStepKeys.add(key);
          seenGlobalPlot.add(key);

          // Upgrade an existing static-only figure from the same run in place when available
          const upgradeIdx = existingFigures.findIndex(
            (f) => f.runId === rid && !f.plotSpec,
          );
          if (upgradeIdx >= 0) {
            const prev = existingFigures[upgradeIdx]!;
            existingFigures[upgradeIdx] = {
              ...prev,
              title: spec.title || prev.title,
              caption: spec.caption ?? prev.caption,
              plotSpec: spec,
            };
            return;
          }

          const pairedStatic = distinctStatics[idx];
          if (pairedStatic) seenGlobalStatic.add(pairedStatic);
          existingFigures.push({
            figureId: `${step.stepId}-fig-${existingFigures.length + 1}`,
            title: spec.title,
            caption: spec.caption,
            runId: rid,
            plotSpec: spec,
            staticImagePath: pairedStatic,
          });
        });
      }

      // Include any remaining distinct publication figures (e.g., second Matplotlib PNG)
      for (const staticPath of distinctStatics) {
        const alreadyInStep = existingFigures.some(
          (f) => f.staticImagePath === staticPath,
        );
        if (alreadyInStep || seenGlobalStatic.has(staticPath)) continue;
        seenGlobalStatic.add(staticPath);
        seenStepKeys.add(staticPath);
        existingFigures.push({
          figureId: `${step.stepId}-fig-${existingFigures.length + 1}`,
          title:
            distinctStatics.length > 1
              ? titleFromImagePath(staticPath, loaded.title)
              : loaded.title,
          runId: rid,
          staticImagePath: staticPath,
        });
      }
    }

    return {
      ...step,
      runIds,
      hydratedRuns,
      figures: existingFigures,
    };
  });

  const cleanConventions = filterDisplayConventions(report.goal.conventions);
  const cleanChannelA = report.knowledgeRoute.channelA.map((item) => ({
    ...item,
    excerpt: formatKbExcerpt(item.excerpt),
  }));

  return {
    ...report,
    goal: {
      ...report.goal,
      conventions: cleanConventions,
    },
    knowledgeRoute: {
      ...report.knowledgeRoute,
      channelA: cleanChannelA,
    },
    steps,
  };
}

export function saveSciReport(
  projectRoot: string,
  report: SciSolveReport,
): SciSolveReport {
  const dir = reportDir(projectRoot, report.reportId);
  fs.mkdirSync(dir, { recursive: true });
  const stamped: SciSolveReport = {
    ...report,
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
  };
  const filePath = reportJsonPath(projectRoot, stamped.reportId);
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(stamped, null, 2), "utf8");
  fs.renameSync(tmpPath, filePath);
  return stamped;
}

export function readSciReport(
  projectRoot: string,
  reportId: string,
  options: { hydrate?: boolean } = {},
): SciSolveReport | undefined {
  let filePath: string;
  try {
    filePath = reportJsonPath(projectRoot, reportId);
  } catch {
    return undefined;
  }
  if (!fs.existsSync(filePath)) return undefined;
  try {
    const parsed = JSON.parse(
      fs.readFileSync(filePath, "utf8"),
    ) as SciSolveReport;
    if (options.hydrate !== false) {
      return hydrateReportRuns(projectRoot, parsed);
    }
    return parsed;
  } catch {
    return undefined;
  }
}

export function listSciReports(
  projectRoot: string,
  sessionId?: string,
): SciSolveReportListItem[] {
  let root: string;
  try {
    root = reportsRoot(projectRoot);
  } catch {
    return [];
  }
  if (!fs.existsSync(root)) return [];
  const items: SciSolveReportListItem[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const report = readSciReport(projectRoot, entry.name, { hydrate: false });
    if (!report) continue;
    if (sessionId && report.sessionId !== sessionId) continue;
    const figureCount = report.steps.reduce(
      (acc, step) => acc + (step.figures?.length ?? 0),
      0,
    );
    const kbHits =
      report.knowledgeRoute.channelA.length +
      report.knowledgeRoute.channelM.length +
      report.knowledgeRoute.channelB.length;
    items.push({
      reportId: report.reportId,
      sessionId: report.sessionId,
      projectId: report.projectId,
      title: report.title,
      mode: report.mode,
      status: report.status,
      stepCount: report.steps.length,
      figureCount,
      kbHits,
      createdAt: report.createdAt,
      updatedAt: report.updatedAt,
      exportedHtmlPath: report.exportedHtmlPath,
      exportedPdfPath: report.exportedPdfPath,
    });
  }
  return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

const ABSTRACT_PATTERNS: Array<[RegExp, string]> = [
  [/积分|integral|quadrature|integrate/i, "oscillatory or singular integral"],
  [
    /奇点|singular|发散|diverge|正则化|regulariz/i,
    "integrable singularity removal coordinate transform",
  ],
  [
    /贝塞尔|bessel|hankel|laguerre|hermite|legendre|特殊函数/i,
    "special function orthogonality and asymptotic expansion",
  ],
  [
    /微分方程|ode|pde|floquet|mathieu|duffing|特征值|eigenvalue/i,
    "differential equation eigenvalue stability analysis",
  ],
  [
    /微分散射|截面|cross.?section|矩阵元|amplitude|dirac|spinor|旋量/i,
    "phase space Jacobian and spinor contraction",
  ],
  [
    /傅里叶|fourier|拉普拉斯|laplace|变换|transform/i,
    "integral transform and convolution",
  ],
  [
    /级数|微扰|perturbation|渐近|asymptotic|展开/i,
    "perturbation series and asymptotic expansion",
  ],
  [
    /涡旋|vortex|oam|角动量|方位角|azimuth/i,
    "azimuthal phase integration angular momentum conservation",
  ],
  [
    /混沌|chaos|lyapunov|分岔|bifurcation|滞后|hysteresis/i,
    "nonlinear dynamical system stability and Lyapunov spectrum",
  ],
];

/**
 * Formulates MATHSKILL's dual query views (concrete domain query + de-jargonized
 * structural/obstacle query) directly from a user problem prompt.
 */
export function extractSolveQueries(prompt: string): {
  rawQuery: string;
  abstractQuery: string;
  titleHint: string;
  inferredMode: SciSolveReportMode;
} {
  const compact = prompt.replace(/\s+/g, " ").trim();
  const rawQuery = compact.slice(0, 260);
  const matchedAbstract: string[] = [];
  for (const [re, desc] of ABSTRACT_PATTERNS) {
    if (re.test(compact)) matchedAbstract.push(desc);
  }
  const abstractQuery =
    matchedAbstract.length > 0
      ? matchedAbstract.slice(0, 4).join("; ")
      : "mathematical derivation analytic reduction numerical quadrature verification";
  const firstSentence =
    compact
      .split(/[。！？!?\n]/)[0]
      ?.trim()
      .slice(0, 72) || "Scientific Problem Solution";
  const isReviewIntent =
    /(勘误|审稿|核查错误|检查推导.*错|audit.*errata|review.*derivation)/i.test(
      compact,
    ) && !/(求解|推导.*并计算|derive.*solve)/i.test(compact);
  return {
    rawQuery,
    abstractQuery,
    titleHint: firstSentence,
    inferredMode: isReviewIntent ? "review" : "solve",
  };
}

function summarizeConventions(value: unknown): string | undefined {
  const rec = asRecord(value);
  if (!rec) return str(value);
  const parts = Object.entries(rec)
    .map(([k, v]) => {
      const clean = normalizeConventionValue(k, v);
      return clean ? `${k}: ${clean}` : undefined;
    })
    .filter((x): x is string => Boolean(x));
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

export function createGroundedSolveReport(input: {
  projectRoot: string;
  projectId: string;
  sessionId: string;
  runId?: string;
  prompt: string;
  routeResult?: unknown;
  durationMs?: number;
  routeError?: string;
}): SciSolveReport {
  const { rawQuery, abstractQuery, titleHint, inferredMode } =
    extractSolveQueries(input.prompt);
  const now = new Date().toISOString();
  const reportId = generateReportId();

  const channelA: SciReportChannelAItem[] = [];
  const channelM: SciReportChannelMItem[] = [];
  const channelB: SciReportChannelBItem[] = [];
  const conventions: SciReportConvention[] = [];
  const seenConventions = new Set<string>();

  const routeRec = asRecord(input.routeResult);
  const channels = asRecord(routeRec?.channels);

  if (channels && Array.isArray(channels.channel_a_relevance)) {
    for (const rawItem of channels.channel_a_relevance) {
      const item = asRecord(rawItem);
      if (!item) continue;
      const blockId = str(item.block_id);
      if (!blockId) continue;
      channelA.push({
        blockId,
        documentId: str(item.document_id) ?? "unknown",
        title: str(item.title) ?? str(item.document_id) ?? blockId,
        page:
          typeof item.page_index_1based === "number"
            ? item.page_index_1based
            : null,
        lineStart: typeof item.line_start === "number" ? item.line_start : null,
        excerpt: formatKbExcerpt(str(item.text)),
        originKind: str(item.origin_kind),
        score:
          typeof item.rrf_score === "number"
            ? item.rrf_score
            : typeof item.bm25_score === "number"
              ? item.bm25_score
              : undefined,
        ...(item.kb_scope === "global" || item.kb_scope === "project"
          ? { kbScope: item.kb_scope }
          : {}),
      });
      const convRec = asRecord(item.conventions);
      if (convRec) {
        for (const [k, v] of Object.entries(convRec)) {
          const val = normalizeConventionValue(k, v);
          if (!val || seenConventions.has(`${k}:${val}`)) continue;
          seenConventions.add(`${k}:${val}`);
          conventions.push({ name: k, value: val, sourceBlockId: blockId });
        }
      }
    }
  }

  if (channels && Array.isArray(channels.channel_m_framework)) {
    for (const rawItem of channels.channel_m_framework) {
      const item = asRecord(rawItem);
      if (!item) continue;
      const convSummary = summarizeConventions(item.conventions);
      channelM.push({
        cardId: str(item.card_id),
        blockId: str(item.block_id) ?? strArray(item.anchor_block_ids)[0],
        documentId: str(item.document_id),
        title:
          str(item.section_title) ??
          str(item.title) ??
          str(item.document_id) ??
          "Framework & Conventions",
        validityRegime:
          str(item.validity_regime) ??
          str(item.transformation_effect) ??
          convSummary ??
          "Check domain validity and normalization conventions.",
        conventions: convSummary,
        page:
          typeof item.page_index_1based === "number"
            ? item.page_index_1based
            : null,
        ...(item.kb_scope === "global" || item.kb_scope === "project"
          ? { kbScope: item.kb_scope }
          : {}),
      });
      const convRec = asRecord(item.conventions);
      if (convRec) {
        for (const [k, v] of Object.entries(convRec)) {
          const val = normalizeConventionValue(k, v);
          if (!val || seenConventions.has(`${k}:${val}`)) continue;
          seenConventions.add(`${k}:${val}`);
          conventions.push({
            name: k,
            value: val,
            sourceBlockId: strArray(item.anchor_block_ids)[0],
          });
        }
      }
    }
  }

  if (channels && Array.isArray(channels.channel_b_inspiration)) {
    for (const rawItem of channels.channel_b_inspiration) {
      const item = asRecord(rawItem);
      if (!item) continue;
      const cardId = str(item.card_id) ?? str(item.radar_id);
      if (!cardId) continue;
      channelB.push({
        cardId,
        documentId: str(item.document_id) ?? null,
        title: str(item.title) ?? str(item.section_title) ?? cardId,
        mathematicalForm: str(item.mathematical_form) ?? "",
        coreObstacle: str(item.core_obstacle) ?? "",
        transformationEffect: str(item.transformation_effect) ?? "",
        validityRegime: str(item.validity_regime) ?? null,
        techniques: strArray(item.techniques),
        anchorBlockIds: strArray(item.anchor_block_ids),
        ...(item.kb_scope === "global" || item.kb_scope === "project"
          ? { kbScope: item.kb_scope }
          : {}),
      });
    }
  }

  const totalHits = channelA.length + channelM.length + channelB.length;
  const routeStatus = input.routeError
    ? "unavailable"
    : totalHits > 0
      ? "grounded"
      : "empty";

  const report: SciSolveReport = {
    schemaVersion: 1,
    reportId,
    sessionId: input.sessionId,
    projectId: input.projectId,
    runId: input.runId,
    mode: inferredMode,
    title: titleHint,
    status: "grounding",
    createdAt: now,
    updatedAt: now,
    goal: {
      question: input.prompt.trim(),
      knownConditions: [],
      conventions,
      assumptionsAndScope: [],
    },
    knowledgeRoute: {
      status: routeStatus,
      rawQuery,
      abstractQuery,
      durationMs: input.durationMs,
      note:
        input.routeError ??
        (routeStatus === "empty"
          ? "当前本地知识库未命中直接条目，已自动切入第一性原理推导与符号/数值求解。"
          : undefined),
      channelA,
      channelM,
      channelB,
    },
    steps: [],
    summary: {
      finalAnswerBullets: [],
      independentChecks: [],
      failedRoutes: [],
      openQuestions: [],
    },
  };

  return saveSciReport(input.projectRoot, report);
}

export function upsertSciReportStep(
  projectRoot: string,
  reportId: string,
  step: SciReportStep,
): SciSolveReport {
  const existing = readSciReport(projectRoot, reportId, { hydrate: false });
  if (!existing) {
    throw new Error(`Solve report not found: ${reportId}`);
  }
  const normalizedStep: SciReportStep = {
    ...step,
    stepId:
      step.stepId.trim() ||
      `step-${String(existing.steps.length + 1).padStart(3, "0")}`,
    title: step.title.trim() || "Derivation Step",
    originKind: step.originKind ?? "ai_draft",
    derivationStatus: step.derivationStatus ?? "partially_checked",
    methodChoiceReason: step.methodChoiceReason ?? "",
    derivationMarkdown: step.derivationMarkdown ?? "",
    equations: Array.isArray(step.equations) ? step.equations : [],
    sourceBlockIds: strArray(step.sourceBlockIds),
    runIds: strArray(step.runIds),
    figures: Array.isArray(step.figures) ? step.figures : [],
    tables: Array.isArray(step.tables) ? step.tables : [],
  };

  const nextSteps = [...existing.steps];
  const idx = nextSteps.findIndex((s) => s.stepId === normalizedStep.stepId);
  if (idx >= 0) nextSteps[idx] = normalizedStep;
  else nextSteps.push(normalizedStep);

  const hydrated = hydrateReportRuns(projectRoot, {
    ...existing,
    status: existing.status === "completed" ? "completed" : "deriving",
    steps: nextSteps,
  });
  return saveSciReport(projectRoot, hydrated);
}

/**
 * Safety net invoked when a Solve Mode run completes: if the LLM produced a
 * final textual answer and executed sci_* scripts without calling
 * `sci_report_finalize` (or without populating steps), automatically synthesizes
 * clean steps & summary so the closed loop never stalls in "grounding".
 */
export function reconcileSolveReportAfterRun(
  projectRoot: string,
  reportId: string,
  input: {
    finalText: string;
    executedRunIds: string[];
  },
): SciSolveReport | undefined {
  const existing = readSciReport(projectRoot, reportId, { hydrate: true });
  if (!existing) return undefined;

  const uniqueRunIds = Array.from(
    new Set(input.executedRunIds.filter(Boolean)),
  );
  const nextSteps = [...existing.steps];

  if (nextSteps.length === 0) {
    // Extract display equations from finalText as a clean fallback step
    const equations: Array<{ label?: string; latex: string }> = [];
    const blockRe = /\$\$([\s\S]+?)\$\$/g;
    for (const match of input.finalText.matchAll(blockRe)) {
      const latex = (match[1] ?? "").trim();
      if (latex) {
        equations.push({
          label: `(${equations.length + 1})`,
          latex,
        });
      }
      if (equations.length >= 4) break;
    }

    nextSteps.push({
      stepId: "step-001",
      title:
        uniqueRunIds.length > 0 ? "解析推导与可复现计算结果" : "解析推导过程",
      originKind: "ai_draft",
      derivationStatus:
        uniqueRunIds.length > 0 ? "partially_checked" : "not_assessed",
      methodChoiceReason: "结合知识库检索结果与内置符号/数值计算引擎完成求解。",
      derivationMarkdown: input.finalText.slice(0, 6000),
      equations,
      runIds: uniqueRunIds,
      figures: [],
      tables: [],
    });
  } else if (uniqueRunIds.length > 0) {
    // Attach any unlinked runIds produced during this turn to the last step
    const linked = new Set(nextSteps.flatMap((s) => s.runIds ?? []));
    const orphaned = uniqueRunIds.filter((rid) => !linked.has(rid));
    if (orphaned.length > 0) {
      const last = nextSteps[nextSteps.length - 1];
      if (last) {
        nextSteps[nextSteps.length - 1] = {
          ...last,
          runIds: [...(last.runIds ?? []), ...orphaned],
        };
      }
    }
  }

  const nextSummary = { ...existing.summary };
  if (nextSummary.finalAnswerBullets.length === 0) {
    const bullets = input.finalText
      .split(/\r?\n/)
      .map((line) => line.replace(/^[\s\-*#0-9.]+/, "").trim())
      .filter(
        (line) =>
          line.length >= 12 &&
          !line.startsWith("```") &&
          !line.startsWith("$$"),
      )
      .slice(0, 4);
    nextSummary.finalAnswerBullets =
      bullets.length > 0 ? bullets : [input.finalText.slice(0, 320)];
  }

  const hydrated = hydrateReportRuns(projectRoot, {
    ...existing,
    status: "completed",
    steps: nextSteps,
    summary: nextSummary,
  });
  return saveSciReport(projectRoot, hydrated);
}

export function formatPhase0RoutePromptContext(report: SciSolveReport): string {
  const lines: string[] = [
    `[TSUNAMI Sci · Solve Mode Active — report_id: ${report.reportId}]`,
    `Phase 0 automatic three-channel knowledge base routing has already been executed (${report.knowledgeRoute.status}, ${report.knowledgeRoute.durationMs ?? 0}ms).`,
  ];

  if (report.goal.conventions.length > 0) {
    lines.push(
      `Locked/Extracted Conventions: ${report.goal.conventions.map((c) => `${c.name}=${c.value}`).join("; ")}`,
    );
  }
  if (report.knowledgeRoute.channelA.length > 0) {
    lines.push(
      "Channel A (Direct Source Blocks — call sci_show before citing):",
    );
    for (const a of report.knowledgeRoute.channelA) {
      const scopeTag = a.kbScope ? `[${a.kbScope}] ` : "";
      lines.push(
        `  - ${scopeTag}block_id=${a.blockId} | doc=${a.documentId}${a.page ? ` p.${a.page}` : ""} | ${a.excerpt.replace(/\s+/g, " ").slice(0, 140)}`,
      );
    }
  }
  if (report.knowledgeRoute.channelM.length > 0) {
    lines.push("Channel M (Framework, Validity Regime & Conventions):");
    for (const m of report.knowledgeRoute.channelM) {
      const scopeTag = m.kbScope ? `[${m.kbScope}] ` : "";
      lines.push(
        `  - ${scopeTag}${m.title}: ${m.validityRegime}${m.conventions ? ` [${m.conventions}]` : ""}`,
      );
    }
  }
  if (report.knowledgeRoute.channelB.length > 0) {
    lines.push(
      "Channel B (Cross-Domain MethodCards — inspiration, verify before applying):",
    );
    for (const b of report.knowledgeRoute.channelB) {
      const scopeTag = b.kbScope ? `[${b.kbScope}] ` : "";
      lines.push(
        `  - ${scopeTag}card_id=${b.cardId} | form=${b.mathematicalForm} | obstacle=${b.coreObstacle} | effect=${b.transformationEffect}`,
      );
    }
  }
  if (report.knowledgeRoute.status === "empty") {
    lines.push(
      "Knowledge base returned no direct hits for this problem; proceed cleanly from first principles with SymPy/SciPy verification.",
    );
  }

  lines.push(
    "Structured Report Discipline (MUST follow to populate the user's live Solve Report panel):",
    `1. Call sci_report_init(report_id="${report.reportId}", title=..., goal={...}) once you frame the problem, target expression, known conditions, and explicit unit/metric conventions.`,
    `2. Execute symbolic/numerical verification & plotting via sci_run_script / sci_compute / sci_plot (using save_figure and emit_plot_spec for visual curves).`,
    `3. For each major derivation/computation step (step-001, step-002, ...), call sci_report_upsert_step(report_id="${report.reportId}", ...) recording methodChoiceReason, LaTeX equations, newAssumptions, checksPerformed, sourceBlockIds, and runIds (plots and code are auto-hydrated from runIds).`,
    `4. Before ending your turn, call sci_report_finalize(report_id="${report.reportId}", summary={finalAnswerBullets, finalFormulaLatex, independentChecks, failedRoutes, openQuestions, candidateMethodCard}) and provide a concise executive summary in chat.`,
  );

  return lines.join("\n");
}

export interface AutoGroundContextResult {
  text: string;
  channelA: number;
  channelM: number;
  channelB: number;
  totalHits: number;
  topDocs: string[];
  topCards: string[];
  scopes: string[];
}

/**
 * Formats a compact, high-signal automatic Global + Project KB grounding block
 * for general agent modes (execute / plan / goal). Returns undefined when the
 * KB yields zero hits so non-matching turns suffer zero prompt bloat.
 */
export function formatAutoGroundPromptContext(
  routeResult: unknown,
  durationMs: number,
): AutoGroundContextResult | undefined {
  const routeRec = asRecord(routeResult);
  const channels = asRecord(routeRec?.channels);
  const queryPlan = asRecord(routeRec?.query_plan);
  if (!channels) return undefined;

  const rawA = Array.isArray(channels.channel_a_relevance)
    ? channels.channel_a_relevance
    : [];
  const rawM = Array.isArray(channels.channel_m_framework)
    ? channels.channel_m_framework
    : [];
  const rawB = Array.isArray(channels.channel_b_inspiration)
    ? channels.channel_b_inspiration
    : [];

  const totalHits = rawA.length + rawM.length + rawB.length;
  if (totalHits === 0) return undefined;

  const scopes = strArray(queryPlan?.kb_scopes_searched);
  const topDocs: string[] = [];
  const topCards: string[] = [];
  const lines: string[] = [
    `[TSUNAMI Sci · Global Knowledge Base Auto-Context (${totalHits} hits across ${scopes.join("+") || "global"}, ${durationMs}ms)]`,
    "Relevant literature and cross-domain MethodCards were automatically retrieved from the user's persistent Knowledge Base. Use them when helpful, verify any cited equation verbatim via sci_show(block_id), and ignore irrelevant items.",
  ];

  if (rawA.length > 0) {
    lines.push(
      "Channel A (Direct Source Blocks — call sci_show before citing):",
    );
    for (const rawItem of rawA.slice(0, 3)) {
      const item = asRecord(rawItem);
      if (!item) continue;
      const bid = str(item.block_id);
      const title = str(item.title) ?? str(item.document_id) ?? "source";
      if (title && !topDocs.includes(title)) topDocs.push(title);
      const scopeTag =
        item.kb_scope === "global" || item.kb_scope === "project"
          ? `[${item.kb_scope}] `
          : "";
      const page =
        typeof item.page_index_1based === "number"
          ? ` p.${item.page_index_1based}`
          : "";
      const snippet = (str(item.text) ?? "").replace(/\s+/g, " ").slice(0, 160);
      lines.push(
        `  - ${scopeTag}block_id=${bid} | ${title}${page} | ${snippet}`,
      );
    }
  }

  if (rawM.length > 0) {
    lines.push("Channel M (Framework, Conventions & Validity Regimes):");
    for (const rawItem of rawM.slice(0, 2)) {
      const item = asRecord(rawItem);
      if (!item) continue;
      const scopeTag =
        item.kb_scope === "global" || item.kb_scope === "project"
          ? `[${item.kb_scope}] `
          : "";
      const title =
        str(item.section_title) ??
        str(item.title) ??
        str(item.document_id) ??
        "Framework";
      const regime =
        str(item.validity_regime) ?? str(item.transformation_effect) ?? "";
      const conv = summarizeConventions(item.conventions);
      lines.push(
        `  - ${scopeTag}${title}: ${regime}${conv ? ` [${conv}]` : ""}`,
      );
    }
  }

  if (rawB.length > 0) {
    lines.push("Channel B (Cross-Domain 4-Tuple MethodCards — inspiration):");
    for (const rawItem of rawB.slice(0, 3)) {
      const item = asRecord(rawItem);
      if (!item) continue;
      const cid = str(item.card_id) ?? str(item.radar_id) ?? "card";
      const title = str(item.section_title) ?? str(item.title) ?? cid;
      if (title && !topCards.includes(title)) topCards.push(title);
      const scopeTag =
        item.kb_scope === "global" || item.kb_scope === "project"
          ? `[${item.kb_scope}] `
          : "";
      const form = str(item.mathematical_form) ?? "";
      const obstacle = str(item.core_obstacle) ?? "";
      const effect = str(item.transformation_effect) ?? "";
      const anchors = strArray(item.anchor_block_ids);
      lines.push(
        `  - ${scopeTag}card_id=${cid}${anchors[0] ? ` (anchor=${anchors[0]})` : ""} | form=${form} | obstacle=${obstacle} | effect=${effect}`,
      );
    }
  }

  return {
    text: lines.join("\n"),
    channelA: rawA.length,
    channelM: rawM.length,
    channelB: rawB.length,
    totalHits,
    topDocs,
    topCards,
    scopes: scopes.length > 0 ? scopes : ["global"],
  };
}
