import type { SciPlotSeries, SciPlotSpec } from "./sci-contracts.js";

const MPL_CYCLE_COLORS: Record<string, string> = {
  c0: "#0f766e",
  c1: "#2563eb",
  c2: "#d97706",
  c3: "#dc2626",
  c4: "#7c3aed",
  c5: "#059669",
  c6: "#db2777",
  c7: "#0284c7",
  c8: "#65a30d",
  c9: "#0891b2",
};

const VALID_CSS_COLOR_RE =
  /^(#[0-9a-fA-F]{3,8}|(?:rgba?|hsla?)\([^)]+\)|var\(--[a-zA-Z0-9_-]+\)|[a-zA-Z]{3,24})$/;

export const LATEX_SYMBOL_MAP: Array<[RegExp, string]> = [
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
  return value.filter(
    (item): item is string =>
      typeof item === "string" && item.trim().length > 0,
  );
}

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

function normalizeColor(raw: unknown): string | undefined {
  const value = str(raw);
  if (!value) return undefined;
  const mpl = MPL_CYCLE_COLORS[value.toLowerCase()];
  if (mpl) return mpl;
  if (VALID_CSS_COLOR_RE.test(value)) return value;
  return undefined;
}

function parseAxisScale(
  raw: unknown,
): "value" | "log" | "category" | undefined {
  if (raw === "log") return "log";
  if (raw === "category") return "category";
  if (raw === "value" || raw === "linear") return "value";
  return undefined;
}

function cleanScalar(value: unknown): number | string | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") return value;
  return null;
}

function cleanNumeric(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function normalizeTripleArray(
  raw: unknown,
): Array<[number, number, number]> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: Array<[number, number, number]> = [];
  for (const pt of raw) {
    if (
      Array.isArray(pt) &&
      pt.length >= 3 &&
      typeof pt[0] === "number" &&
      Number.isFinite(pt[0]) &&
      typeof pt[1] === "number" &&
      Number.isFinite(pt[1]) &&
      typeof pt[2] === "number" &&
      Number.isFinite(pt[2])
    ) {
      out.push([pt[0], pt[1], pt[2]]);
    }
  }
  return out.length > 0 ? out : undefined;
}

function extractSeriesData(
  item: Record<string, unknown>,
  sharedX: unknown[] | undefined,
): Array<Array<number | string | null>> {
  const rawData = Array.isArray(item.data)
    ? item.data
    : Array.isArray(item.points)
      ? item.points
      : Array.isArray(item.values)
        ? item.values
        : undefined;

  if (rawData && rawData.length > 0) {
    const out: Array<Array<number | string | null>> = [];
    for (let k = 0; k < rawData.length; k += 1) {
      const pt = rawData[k];
      if (Array.isArray(pt) && pt.length >= 2) {
        out.push(pt.map((v) => cleanScalar(v)));
      } else if (pt && typeof pt === "object" && !Array.isArray(pt)) {
        const rec = pt as Record<string, unknown>;
        const xVal = cleanScalar(rec.x);
        const yVal = cleanScalar(rec.y);
        if (xVal !== null) {
          if ("z" in rec) {
            out.push([xVal, yVal, cleanNumeric(rec.z)]);
          } else {
            out.push([xVal, yVal]);
          }
        }
      } else if (typeof pt === "number" || pt === null) {
        const xVal = sharedX ? cleanScalar(sharedX[k]) : k;
        if (xVal !== null) {
          out.push([xVal, cleanNumeric(pt)]);
        }
      }
    }
    if (out.length > 0) return out;
  }

  if ((Array.isArray(item.x) || sharedX) && Array.isArray(item.y)) {
    const xs = Array.isArray(item.x) ? item.x : sharedX!;
    const zs = Array.isArray(item.z) ? item.z : undefined;
    const len = Math.min(xs.length, item.y.length);
    const out: Array<Array<number | string | null>> = [];
    for (let k = 0; k < len; k += 1) {
      const xOk = cleanScalar(xs[k]);
      const yOk = cleanNumeric(item.y[k]);
      if (xOk === null) continue;
      if (zs && k < zs.length) {
        out.push([xOk, yOk, cleanNumeric(zs[k])]);
      } else {
        out.push([xOk, yOk]);
      }
    }
    return out;
  }

  return [];
}

/**
 * Normalizes canonical SciPlotSpec AND common LLM / Python plotting layouts:
 * - `{ series: [{ name, data: [[x, y], ...] }] }`
 * - `{ series: [{ name, x: [...], y: [...] }] }`
 * - `{ x: [...], series: [{ name, y: [...] }] }`
 * - `{ series: [{ name, data: [{ x, y }, ...] }] }`
 * - `{ series: [{ name, data: [y0, y1, ...] }] }`
 * into a strict, render-safe SciPlotSpec usable by SciChart, MarkdownMessage,
 * ArtifactPanel, and the standalone HTML report exporter.
 */
export function normalizeSciPlotSpec(
  raw: unknown,
  fallbackTitle = "Numerical Result",
): SciPlotSpec | undefined {
  const rec = asRecord(raw);
  if (!rec || !Array.isArray(rec.series) || rec.series.length === 0)
    return undefined;

  const rawXAxis = asRecord(rec.xAxis);
  const rawYAxis = asRecord(rec.yAxis);
  const sharedX = Array.isArray(rec.x)
    ? rec.x
    : Array.isArray(rawXAxis?.data)
      ? rawXAxis.data
      : undefined;

  const normalizedSeries: SciPlotSeries[] = [];
  for (let i = 0; i < rec.series.length; i += 1) {
    const item = asRecord(rec.series[i]);
    if (!item) continue;
    const name = cleanPlotLabel(str(item.name)) ?? `Series ${i + 1}`;
    const data = extractSeriesData(item, sharedX);
    if (data.length === 0) continue;

    const rawChartType = item.type ?? rec.chartType ?? rec.type;
    const errorBars = normalizeTripleArray(item.errorBars);
    const confidenceBand = normalizeTripleArray(item.confidenceBand);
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
      color: normalizeColor(item.color),
      unit: str(item.unit),
      smooth: typeof item.smooth === "boolean" ? item.smooth : false,
      showSymbol:
        typeof item.showSymbol === "boolean" ? item.showSymbol : false,
      lineStyle:
        item.lineStyle === "dashed" || item.lineStyle === "dotted"
          ? item.lineStyle
          : "solid",
      ...(errorBars ? { errorBars } : {}),
      ...(confidenceBand ? { confidenceBand } : {}),
    });
  }

  if (normalizedSeries.length === 0) return undefined;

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
  const xAxisString = typeof rec.xAxis === "string" ? rec.xAxis : undefined;
  const yAxisString = typeof rec.yAxis === "string" ? rec.yAxis : undefined;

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
          str(xAxisString) ??
          str(rec.xLabel) ??
          str(rec.x_label) ??
          str(rec.xlabel),
      ),
      unit: str(rawXAxis?.unit),
      scale: explicitXScale ?? "value",
      ...(typeof rawXAxis?.min === "number" && Number.isFinite(rawXAxis.min)
        ? { min: rawXAxis.min }
        : {}),
      ...(typeof rawXAxis?.max === "number" && Number.isFinite(rawXAxis.max)
        ? { max: rawXAxis.max }
        : {}),
    },
    yAxis: {
      label: cleanPlotLabel(
        str(rawYAxis?.label) ??
          str(yAxisString) ??
          str(rec.yLabel) ??
          str(rec.y_label) ??
          str(rec.ylabel),
      ),
      unit: str(rawYAxis?.unit),
      scale: inferredYScale ?? "value",
      ...(typeof rawYAxis?.min === "number" && Number.isFinite(rawYAxis.min)
        ? { min: rawYAxis.min }
        : {}),
      ...(typeof rawYAxis?.max === "number" && Number.isFinite(rawYAxis.max)
        ? { max: rawYAxis.max }
        : {}),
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
