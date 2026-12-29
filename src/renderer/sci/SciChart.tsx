import {
  BarChart,
  CustomChart,
  HeatmapChart,
  LineChart,
  ScatterChart,
} from "echarts/charts";
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  TitleComponent,
  ToolboxComponent,
  TooltipComponent,
  VisualMapComponent,
} from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer, SVGRenderer } from "echarts/renderers";
import {
  Component,
  type ErrorInfo,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Language } from "../../shared/contracts.js";
import { escapeHtml } from "../../shared/safe-url.js";
import type { SciPlotSpec } from "../../shared/sci-contracts.js";
import { renderLatexHtml } from "../../shared/sci-inline-math.js";
import { normalizeSciPlotSpec } from "../../shared/sci-plot-normalize.js";

echarts.use([
  LineChart,
  ScatterChart,
  HeatmapChart,
  BarChart,
  CustomChart,
  GridComponent,
  TitleComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
  ToolboxComponent,
  VisualMapComponent,
  CanvasRenderer,
  SVGRenderer,
]);

const PALETTE = [
  "#0f766e",
  "#2563eb",
  "#d97706",
  "#dc2626",
  "#7c3aed",
  "#059669",
  "#db2777",
  "#0284c7",
];

function cssVar(name: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  const val = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  return val || fallback;
}

function formatLogSuperscript(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return String(value);
  const exp = Math.round(Math.log10(value));
  const map: Record<string, string> = {
    "-": "⁻",
    "0": "⁰",
    "1": "¹",
    "2": "²",
    "3": "³",
    "4": "⁴",
    "5": "⁵",
    "6": "⁶",
    "7": "⁷",
    "8": "⁸",
    "9": "⁹",
  };
  return `10${String(exp)
    .split("")
    .map((c) => map[c] ?? c)
    .join("")}`;
}

export interface SciChartProps {
  spec: SciPlotSpec;
  language?: Language;
  height?: number;
  compact?: boolean;
  /** Enables 4-sided boxed scientific publication frame, inward ticks, and superscript log ticks. */
  publicationFrame?: boolean;
}

class ChartLocalBoundary extends Component<
  { children: ReactNode; language: Language; title?: string },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.warn(
      "[SciChart] Render fallback:",
      error.message,
      info.componentStack,
    );
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    const zh = this.props.language === "zh-CN";
    return (
      <div className="sci-chart-card">
        <div className="sci-chart-header">
          <div className="sci-chart-titles">
            <strong>
              {this.props.title || (zh ? "科学图表" : "Scientific Plot")}
            </strong>
          </div>
        </div>
        <div
          style={{
            padding: "16px 14px",
            fontSize: 12,
            color: "var(--muted)",
          }}
        >
          {zh
            ? "该图表数据格式异常，已安全跳过渲染以免影响对话。"
            : "Skipped rendering malformed plot data."}
        </div>
      </div>
    );
  }
}

export function SciChart(props: SciChartProps) {
  const language = props.language ?? "zh-CN";
  const normalized = useMemo(
    () => normalizeSciPlotSpec(props.spec),
    [props.spec],
  );
  if (!normalized) {
    const zh = language === "zh-CN";
    const title =
      props.spec && typeof props.spec.title === "string" && props.spec.title
        ? props.spec.title
        : zh
          ? "科学图表"
          : "Scientific Plot";
    return (
      <div className="sci-chart-card">
        <div className="sci-chart-header">
          <div className="sci-chart-titles">
            <strong>{title}</strong>
          </div>
        </div>
        <div
          style={{
            padding: "16px 14px",
            fontSize: 12,
            color: "var(--muted)",
          }}
        >
          {zh
            ? "当前图表缺少可绘制的数值序列。"
            : "No plottable numeric series in this chart spec."}
        </div>
      </div>
    );
  }
  return (
    <ChartLocalBoundary language={language} title={normalized.title}>
      <SciChartInner {...props} spec={normalized} language={language} />
    </ChartLocalBoundary>
  );
}

function buildChartOption({
  spec,
  isHeatmap,
  effectiveYScale,
  compact,
  publicationFrame,
  forceLight = false,
}: {
  spec: SciPlotSpec;
  isHeatmap: boolean;
  effectiveYScale: "value" | "log";
  compact: boolean;
  publicationFrame: boolean;
  forceLight?: boolean;
}) {
  const isDark =
    !forceLight &&
    typeof document !== "undefined" &&
    document.documentElement.getAttribute("data-theme") === "dark";
  const textColor = forceLight ? "#102023" : cssVar("--text", "#1e293b");
  const mutedColor = forceLight ? "#566a6e" : cssVar("--muted", "#64748b");
  const lineColor = forceLight
    ? "#dbe5e5"
    : cssVar("--line", "rgba(148,163,184,0.28)");
  const surfaceColor = forceLight ? "#ffffff" : cssVar("--surface", "#ffffff");
  const xLabel = [
    spec.xAxis?.label,
    spec.xAxis?.unit ? `[${spec.xAxis.unit}]` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const yLabel = [
    spec.yAxis?.label,
    spec.yAxis?.unit ? `[${spec.yAxis.unit}]` : "",
  ]
    .filter(Boolean)
    .join(" ");

  if (isHeatmap) {
    const pts = (
      Array.isArray(spec.series[0]?.data) ? spec.series[0].data : []
    ).filter((p) => Array.isArray(p) && p.length >= 2);
    const xs = [
      ...new Set(pts.map((p) => p[0]).filter((v) => v !== null)),
    ].sort((a, b) => Number(a) - Number(b));
    const ys = [
      ...new Set(pts.map((p) => p[1]).filter((v) => v !== null)),
    ].sort((a, b) => Number(a) - Number(b));
    const xIndex = new Map(xs.map((v, i) => [v, i]));
    const yIndex = new Map(ys.map((v, i) => [v, i]));
    let zMin = Number.POSITIVE_INFINITY;
    let zMax = Number.NEGATIVE_INFINITY;
    const heatData: Array<[number, number, number]> = [];
    for (const p of pts) {
      const px = p[0];
      const py = p[1];
      if (px === null || px === undefined || py === null || py === undefined)
        continue;
      const xi = xIndex.get(px);
      const yi = yIndex.get(py);
      const zv = typeof p[2] === "number" ? p[2] : Number.NaN;
      if (xi !== undefined && yi !== undefined && Number.isFinite(zv)) {
        zMin = Math.min(zMin, zv);
        zMax = Math.max(zMax, zv);
        heatData.push([xi, yi, zv]);
      }
    }
    if (!Number.isFinite(zMin)) {
      zMin = 0;
      zMax = 1;
    }
    return {
      backgroundColor: forceLight ? "#ffffff" : "transparent",
      tooltip: {
        position: "top",
        backgroundColor: surfaceColor,
        textStyle: { color: textColor, fontSize: 12 },
        formatter: (params: { value?: [number, number, number] }) => {
          const v = params.value;
          if (!v) return "";
          const xText = escapeHtml(String(xs[v[0]] ?? ""));
          const yText = escapeHtml(String(ys[v[1]] ?? ""));
          const zText =
            typeof v[2] === "number" && Number.isFinite(v[2])
              ? v[2].toPrecision(6)
              : escapeHtml(String(v[2] ?? ""));
          // The tooltip is HTML, the labels and tick values are text of the model.
          return `${escapeHtml(xLabel || "x")}: ${xText}<br/>${escapeHtml(yLabel || "y")}: ${yText}<br/>z: ${zText}`;
        },
      },
      grid: { left: 56, right: 64, top: 24, bottom: 44 },
      xAxis: {
        type: "category",
        data: xs.map((v) =>
          typeof v === "number" ? Number(v.toPrecision(4)) : String(v),
        ),
        name: xLabel,
        nameLocation: "middle",
        nameGap: 26,
        axisLabel: { color: mutedColor, fontSize: 11 },
        nameTextStyle: { color: textColor, fontSize: 11 },
      },
      yAxis: {
        type: "category",
        data: ys.map((v) =>
          typeof v === "number" ? Number(v.toPrecision(4)) : String(v),
        ),
        name: yLabel,
        nameLocation: "middle",
        nameGap: 40,
        axisLabel: { color: mutedColor, fontSize: 11 },
        nameTextStyle: { color: textColor, fontSize: 11 },
      },
      visualMap: {
        min: zMin,
        max: zMax === zMin ? zMin + 1 : zMax,
        calculable: true,
        orient: "vertical",
        right: 6,
        top: "center",
        textStyle: { color: mutedColor, fontSize: 10 },
        inRange: {
          color: ["#440154", "#3b528b", "#21918c", "#5ec962", "#fde725"],
        },
      },
      series: [
        {
          name: spec.series[0]?.name ?? "map",
          type: "heatmap",
          data: heatData,
          emphasis: {
            itemStyle: { shadowBlur: 6, shadowColor: "rgba(0,0,0,0.35)" },
          },
        },
      ],
    };
  }

  const pubPalette = isDark
    ? ["#34d1bf", "#6ea8ff", "#e5b05a", "#f0717a", "#c49bff"]
    : ["#0b8278", "#1d4ed8", "#9a3412", "#7c3aed", "#06635c"];
  const boxAxisColor = isDark ? "#4d6a6e" : "#64748b";
  const insideZoom = {
    type: "inside",
    xAxisIndex: 0,
    zoomOnMouseWheel: "ctrl" as const,
    moveOnMouseWheel: false,
    moveOnMouseMove: true,
  };

  return {
    backgroundColor: forceLight ? "#ffffff" : "transparent",
    color: publicationFrame ? pubPalette : PALETTE,
    animation: false,
    tooltip: {
      trigger: "axis",
      backgroundColor: surfaceColor,
      borderColor: publicationFrame ? boxAxisColor : lineColor,
      textStyle: { color: textColor, fontSize: 11.5 },
      axisPointer: { type: "cross" },
    },
    legend:
      spec.series.length > 1
        ? {
            top: 2,
            right: 14,
            itemWidth: publicationFrame ? 16 : 18,
            itemHeight: publicationFrame ? 2 : 8,
            icon: publicationFrame ? "rect" : undefined,
            textStyle: { color: textColor, fontSize: 10.5 },
            type: "scroll",
          }
        : undefined,
    grid: {
      left: 14,
      right: 16,
      top: spec.series.length > 1 ? 40 : 28,
      bottom: compact || publicationFrame ? 34 : 52,
      containLabel: true,
      ...(publicationFrame
        ? { show: true, borderColor: boxAxisColor, borderWidth: 1 }
        : {}),
    },
    dataZoom:
      compact || publicationFrame
        ? [insideZoom]
        : [
            insideZoom,
            { type: "slider", xAxisIndex: 0, height: 16, bottom: 6 },
          ],
    xAxis: {
      type: spec.xAxis?.scale ?? "value",
      name: xLabel,
      nameLocation: "middle",
      nameGap: 22,
      min: spec.xAxis?.min,
      max: spec.xAxis?.max,
      axisLine: publicationFrame
        ? { lineStyle: { color: boxAxisColor } }
        : undefined,
      axisTick: publicationFrame
        ? { inside: true, lineStyle: { color: boxAxisColor } }
        : undefined,
      axisLabel: {
        color: mutedColor,
        fontSize: 10.5,
        ...(spec.xAxis?.scale === "log"
          ? { formatter: formatLogSuperscript }
          : {}),
      },
      nameTextStyle: { color: textColor, fontSize: 10.5 },
      splitLine: { lineStyle: { color: lineColor, type: "dashed" } },
    },
    yAxis: {
      type: effectiveYScale,
      name: yLabel,
      nameLocation: "end",
      nameGap: 10,
      min: spec.yAxis?.min,
      max: spec.yAxis?.max,
      axisLine: publicationFrame
        ? { lineStyle: { color: boxAxisColor } }
        : undefined,
      axisTick: publicationFrame
        ? { inside: true, lineStyle: { color: boxAxisColor } }
        : undefined,
      axisLabel: {
        color: mutedColor,
        fontSize: 10.5,
        ...(effectiveYScale === "log"
          ? { formatter: formatLogSuperscript }
          : {}),
      },
      nameTextStyle: { color: textColor, fontSize: 10.5, align: "left" },
      splitLine: { lineStyle: { color: lineColor, type: "dashed" } },
    },
    series: (Array.isArray(spec.series) ? spec.series : []).flatMap(
      (s, idx) => {
        if (!s || !Array.isArray(s.data)) return [];
        const seriesType =
          s.type === "scatter" ? "scatter" : s.type === "bar" ? "bar" : "line";
        const activePalette = publicationFrame ? pubPalette : PALETTE;
        const color = s.color ?? activePalette[idx % activePalette.length]!;
        const items: Array<Record<string, unknown>> = [];
        const xIsLog = spec.xAxis?.scale === "log";
        const yIsLog = effectiveYScale === "log";
        const safeData = s.data
          .map((pt) => {
            if (!Array.isArray(pt) || pt.length < 2) return null;
            const xv = pt[0];
            const yv = pt[1];
            if (xIsLog && typeof xv === "number" && xv <= 0) return null;
            if (yIsLog && typeof yv === "number" && yv <= 0) {
              return [xv, null];
            }
            return pt;
          })
          .filter(Boolean);

        // Optional shaded confidence envelope: [x, lower, upper]
        if (Array.isArray(s.confidenceBand) && s.confidenceBand.length >= 2) {
          const bandData = s.confidenceBand.filter(
            (pt): pt is [number, number, number] =>
              Array.isArray(pt) &&
              pt.length >= 3 &&
              typeof pt[0] === "number" &&
              Number.isFinite(pt[0]) &&
              typeof pt[1] === "number" &&
              Number.isFinite(pt[1]) &&
              typeof pt[2] === "number" &&
              Number.isFinite(pt[2]) &&
              (!xIsLog || pt[0] > 0) &&
              (!yIsLog || (pt[1] > 0 && pt[2] > 0)),
          );
          if (bandData.length >= 2) {
            items.push({
              name: `${s.name} (95% CI)`,
              type: "custom",
              silent: true,
              z: 1,
              itemStyle: { color, opacity: 0.16 },
              renderItem: (
                _params: { dataIndex: number },
                api: {
                  coord: (v: [number, number]) => [number, number];
                },
              ) => {
                if (_params.dataIndex !== 0) return null;
                const upper = bandData
                  .map((pt) => api.coord([pt[0], pt[2]]))
                  .filter(
                    (c) => Number.isFinite(c[0]) && Number.isFinite(c[1]),
                  );
                const lower = [...bandData]
                  .reverse()
                  .map((pt) => api.coord([pt[0], pt[1]]))
                  .filter(
                    (c) => Number.isFinite(c[0]) && Number.isFinite(c[1]),
                  );
                if (upper.length < 2 || lower.length < 2) return null;
                return {
                  type: "polygon",
                  shape: { points: [...upper, ...lower] },
                  style: { fill: color, opacity: 0.16 },
                };
              },
              data: bandData,
            });
          }
        }

        // Primary data series
        items.push({
          name: s.name,
          type: seriesType,
          data: safeData,
          smooth: Boolean(s.smooth),
          showSymbol: s.showSymbol ?? seriesType === "scatter",
          symbolSize: seriesType === "scatter" ? 5 : 4,
          z: 3,
          itemStyle: { color },
          lineStyle: {
            width: 2,
            type: s.lineStyle ?? "solid",
          },
        });

        // Optional error bars: [x, low, high]
        if (Array.isArray(s.errorBars) && s.errorBars.length > 0) {
          const validErrBars = s.errorBars.filter(
            (pt): pt is [number, number, number] =>
              Array.isArray(pt) &&
              pt.length >= 3 &&
              typeof pt[0] === "number" &&
              Number.isFinite(pt[0]) &&
              typeof pt[1] === "number" &&
              Number.isFinite(pt[1]) &&
              typeof pt[2] === "number" &&
              Number.isFinite(pt[2]) &&
              (!xIsLog || pt[0] > 0) &&
              (!yIsLog || (pt[1] > 0 && pt[2] > 0)),
          );
          if (validErrBars.length > 0) {
            items.push({
              name: `${s.name} (±err)`,
              type: "custom",
              silent: true,
              z: 4,
              itemStyle: { color },
              renderItem: (
                _params: unknown,
                api: {
                  value: (dim: number) => number;
                  coord: (v: [number, number]) => [number, number];
                },
              ) => {
                const xVal = api.value(0);
                const lowY = api.value(1);
                const highY = api.value(2);
                if (
                  !Number.isFinite(xVal) ||
                  !Number.isFinite(lowY) ||
                  !Number.isFinite(highY) ||
                  (xIsLog && xVal <= 0) ||
                  (yIsLog && (lowY <= 0 || highY <= 0))
                ) {
                  return null;
                }
                const lowPt = api.coord([xVal, lowY]);
                const highPt = api.coord([xVal, highY]);
                if (
                  !Number.isFinite(lowPt[0]) ||
                  !Number.isFinite(lowPt[1]) ||
                  !Number.isFinite(highPt[0]) ||
                  !Number.isFinite(highPt[1])
                ) {
                  return null;
                }
                const cap = 4;
                return {
                  type: "group",
                  children: [
                    {
                      type: "line",
                      shape: {
                        x1: lowPt[0],
                        y1: lowPt[1],
                        x2: highPt[0],
                        y2: highPt[1],
                      },
                      style: { stroke: color, lineWidth: 1.4, opacity: 0.85 },
                    },
                    {
                      type: "line",
                      shape: {
                        x1: lowPt[0] - cap,
                        y1: lowPt[1],
                        x2: lowPt[0] + cap,
                        y2: lowPt[1],
                      },
                      style: { stroke: color, lineWidth: 1.4, opacity: 0.85 },
                    },
                    {
                      type: "line",
                      shape: {
                        x1: highPt[0] - cap,
                        y1: highPt[1],
                        x2: highPt[0] + cap,
                        y2: highPt[1],
                      },
                      style: { stroke: color, lineWidth: 1.4, opacity: 0.85 },
                    },
                  ],
                };
              },
              data: validErrBars,
            });
          }
        }
        return items;
      },
    ),
  };
}

function SciChartInner({
  spec,
  language = "zh-CN",
  height = 320,
  compact = false,
  publicationFrame = false,
}: SciChartProps) {
  const zh = language === "zh-CN";
  const hostRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.EChartsType | null>(null);
  const [yScaleOverride, setYScaleOverride] = useState<"value" | "log" | null>(
    null,
  );
  const [themeTick, setThemeTick] = useState(0);

  const isHeatmap =
    spec.chartType === "heatmap" ||
    spec.series.some((s) => s.type === "heatmap");
  const effectiveYScale =
    yScaleOverride ?? (spec.yAxis?.scale === "log" ? "log" : "value");

  // Watch document dark/light theme changes
  useEffect(() => {
    if (
      typeof MutationObserver === "undefined" ||
      typeof document === "undefined"
    )
      return;
    const observer = new MutationObserver(() =>
      setThemeTick((tick) => tick + 1),
    );
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);

  // themeTick intentionally invalidates the memo when data-theme flips
  const option = useMemo(() => {
    void themeTick;
    return buildChartOption({
      spec,
      isHeatmap,
      effectiveYScale,
      compact,
      publicationFrame,
    });
  }, [spec, isHeatmap, effectiveYScale, compact, publicationFrame, themeTick]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const instance = echarts.init(el, undefined, { renderer: "svg" });
    chartRef.current = instance;
    try {
      instance.setOption(option, true);
    } catch (err) {
      console.warn("[SciChart] ECharts setOption failed:", err);
    }
    const resize =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => instance.resize())
        : undefined;
    resize?.observe(el);
    return () => {
      resize?.disconnect();
      instance.dispose();
      chartRef.current = null;
    };
  }, [option]);

  const resetZoom = () => {
    chartRef.current?.dispatchAction({
      type: "dataZoom",
      start: 0,
      end: 100,
    });
  };

  const exportSvg = () => {
    const instance = chartRef.current;
    if (!instance) return;
    const isDark =
      typeof document !== "undefined" &&
      document.documentElement.getAttribute("data-theme") === "dark";
    let dataUrl = "";
    if (isDark && typeof document !== "undefined") {
      // Render a light-theme SVG offscreen so exported paper figures have dark ink on #ffffff
      const width = hostRef.current?.clientWidth || 640;
      const offscreen = document.createElement("div");
      offscreen.style.cssText = `position:fixed;left:-99999px;top:0;width:${width}px;height:${height}px;pointer-events:none;`;
      document.body.appendChild(offscreen);
      let temp: echarts.EChartsType | null = null;
      try {
        temp = echarts.init(offscreen, undefined, {
          renderer: "svg",
          width,
          height,
        });
        temp.setOption(
          buildChartOption({
            spec,
            isHeatmap,
            effectiveYScale,
            compact,
            publicationFrame,
            forceLight: true,
          }),
          true,
        );
        dataUrl = temp.getDataURL({
          type: "svg",
          backgroundColor: "#ffffff",
        });
      } finally {
        temp?.dispose();
        offscreen.remove();
      }
    } else {
      dataUrl = instance.getDataURL({
        type: "svg",
        backgroundColor: "#ffffff",
      });
    }
    if (!dataUrl) return;
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = `${(spec.title || "sci-plot").replace(/[^a-zA-Z0-9_-]+/g, "_")}.svg`;
    a.click();
  };

  const formulaHtml = useMemo(
    () =>
      spec.metadata?.formulaLatex
        ? renderLatexHtml(spec.metadata.formulaLatex, false)
        : "",
    [spec.metadata?.formulaLatex],
  );

  return (
    <div className="sci-chart-card">
      <div className="sci-chart-header">
        <div className="sci-chart-titles">
          <strong>{spec.title}</strong>
          {spec.subtitle && (
            <span className="sci-chart-subtitle">{spec.subtitle}</span>
          )}
        </div>
        <div className="sci-chart-actions">
          {!isHeatmap && (
            <>
              <button
                type="button"
                className="sci-mini-btn"
                onClick={resetZoom}
                title={
                  zh
                    ? "重置缩放（按住 Ctrl + 滚轮缩放）"
                    : "Reset zoom (hold Ctrl + wheel to zoom)"
                }
              >
                {zh ? "重置" : "Reset"}
              </button>
              <button
                type="button"
                className="sci-mini-btn"
                onClick={() =>
                  setYScaleOverride(effectiveYScale === "log" ? "value" : "log")
                }
                title={zh ? "切换线性/对数纵轴" : "Toggle linear/log Y axis"}
              >
                {effectiveYScale === "log" ? "Y: Log" : "Y: Lin"}
              </button>
            </>
          )}
          <button
            type="button"
            className="sci-mini-btn"
            onClick={exportSvg}
            title={zh ? "导出论文级 SVG 矢量图" : "Export SVG vector figure"}
          >
            SVG
          </button>
        </div>
      </div>
      <div
        ref={hostRef}
        className="sci-chart-canvas"
        style={{ width: "100%", height }}
      />
      {(spec.caption || formulaHtml || spec.metadata?.runId) && (
        <div className="sci-chart-footer">
          {formulaHtml && (
            <span
              className="sci-chart-formula"
              dangerouslySetInnerHTML={{ __html: formulaHtml }}
            />
          )}
          {spec.caption && (
            <span className="sci-chart-caption">{spec.caption}</span>
          )}
          {spec.metadata?.runId && (
            <code className="sci-badge-mono">run:{spec.metadata.runId}</code>
          )}
        </div>
      )}
    </div>
  );
}
