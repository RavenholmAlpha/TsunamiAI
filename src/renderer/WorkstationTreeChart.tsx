import { TreeChart } from "echarts/charts";
import { TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { useEffect, useMemo, useRef, useState } from "react";
import { Select } from "./ui/index.js";
import type { WorkstationCanvas } from "./workstationCanvas.js";
import {
  buildWorkstationTree,
  type WorkstationTreeNode,
} from "./workstationTree.js";

echarts.use([TreeChart, TooltipComponent, SVGRenderer]);

interface WorkstationTreeChartProps {
  canvas: WorkstationCanvas;
  projectName: string;
  title: string;
  relationLabel: string;
  lockLabel?: string;
  deskLabel?: string;
  jumpLabel?: string;
  selectedId?: string;
  onSelect: (sessionId: string) => void;
}

function dimensions(node: WorkstationTreeNode): {
  depth: number;
  leaves: number;
} {
  if (node.children.length === 0) return { depth: 1, leaves: 1 };
  const children = node.children.map(dimensions);
  return {
    depth: 1 + Math.max(...children.map((item) => item.depth)),
    leaves: children.reduce((total, item) => total + item.leaves, 0),
  };
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

/** G7 Tree LR from Lieflat Charts, fed by the same parentage as the desk canvas. */
export function WorkstationTreeChart({
  canvas,
  projectName,
  title,
  relationLabel,
  lockLabel,
  deskLabel,
  jumpLabel,
  selectedId,
  onSelect,
}: WorkstationTreeChartProps) {
  const tree = useMemo(
    () => buildWorkstationTree(canvas, projectName),
    [canvas, projectName],
  );
  const size = useMemo(() => dimensions(tree), [tree]);
  const graphElement = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.EChartsType | null>(null);
  const onSelectRef = useRef(onSelect);
  const [themeRevision, setThemeRevision] = useState(0);

  useEffect(() => {
    onSelectRef.current = onSelect;
  }, [onSelect]);

  useEffect(() => {
    const element = graphElement.current;
    if (!element) return;
    const instance = echarts.init(element, undefined, { renderer: "svg" });
    chart.current = instance;
    const handleClick = (params: { data?: unknown }) => {
      const data = params.data;
      const id =
        data && typeof data === "object" && "id" in data ? data.id : undefined;
      if (typeof id === "string" && id !== "project") onSelectRef.current(id);
    };
    instance.on("click", handleClick);
    const resize = new ResizeObserver(() => instance.resize());
    resize.observe(element);
    return () => {
      resize.disconnect();
      instance.off("click", handleClick);
      instance.dispose();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    const refresh = () => setThemeRevision((value) => value + 1);
    const theme = new MutationObserver(refresh);
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-motion"],
    });
    const dark = window.matchMedia("(prefers-color-scheme: dark)");
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    dark.addEventListener("change", refresh);
    motion.addEventListener("change", refresh);
    return () => {
      theme.disconnect();
      dark.removeEventListener("change", refresh);
      motion.removeEventListener("change", refresh);
    };
  }, []);

  useEffect(() => {
    const element = graphElement.current;
    const instance = chart.current;
    if (!element || !instance) return;
    const style = getComputedStyle(element);
    const color = (token: string, fallback: string) =>
      style.getPropertyValue(token).trim() || fallback;
    const ink = color("--text", "#1c1c1a");
    const muted = color("--muted", "#8f8e88");
    const faint = color("--soft", "#c6c5bf");
    const line = color("--line-strong", "#c6c5bf");
    const accent = color("--accent-strong", ink);
    const paper = color("--surface", "#f0efeb");
    const byId = new Map(
      canvas.cards.map(({ desk }) => [desk.sessionId, desk]),
    );
    const decorate = (node: WorkstationTreeNode): Record<string, unknown> => {
      const selected = node.id === selectedId;
      const root = node.id === "project";
      return {
        id: node.id,
        name: node.name,
        itemStyle: {
          color: selected ? accent : root ? ink : muted,
          borderColor: paper,
          borderWidth: selected ? 2 : 0,
        },
        lineStyle: { color: line },
        label: { color: selected || root ? ink : muted },
        children: node.children.map(decorate),
      };
    };
    const motionSetting = document.documentElement.getAttribute("data-motion");
    const reducedMotion =
      motionSetting === "off" ||
      motionSetting === "reduced" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    instance.setOption(
      {
        animationDuration: reducedMotion ? 0 : 900,
        animationDurationUpdate: reducedMotion ? 0 : 260,
        animationEasing: "quarticOut",
        tooltip: {
          trigger: "item",
          confine: true,
          backgroundColor: ink,
          borderWidth: 0,
          textStyle: { color: paper, fontSize: 12 },
          formatter: (params: { data?: { id?: string } }) => {
            const id = params.data?.id;
            if (!id || id === "project")
              return `${escapeHtml(projectName)}<br>${canvas.cards.length} ${escapeHtml(deskLabel ?? "")}`;
            const desk = byId.get(id);
            if (!desk) return "";
            const activity = desk.activity?.text.trim().replace(/\s+/g, " ");
            return [
              `<strong>${escapeHtml(desk.title)}</strong>`,
              escapeHtml(desk.status),
              activity ? escapeHtml(activity.slice(0, 140)) : "",
              lockLabel ? `${desk.locks.length} ${escapeHtml(lockLabel)}` : "",
            ]
              .filter(Boolean)
              .join("<br>");
          },
        },
        series: [
          {
            type: "tree",
            layout: "orthogonal",
            orient: "LR",
            left: 112,
            right: 142,
            top: 16,
            bottom: 16,
            symbol: "circle",
            symbolSize: 8,
            initialTreeDepth: -1,
            expandAndCollapse: false,
            roam: false,
            itemStyle: { borderWidth: 0 },
            lineStyle: { color: line, width: 1.4, curveness: 0.5 },
            label: {
              fontFamily:
                "Inter, Segoe UI Variable, Microsoft YaHei UI, sans-serif",
              fontSize: 11,
              fontWeight: 600,
              color: muted,
              position: "left",
              width: 104,
              overflow: "truncate",
            },
            leaves: {
              label: {
                position: "right",
                color: faint,
                fontWeight: 500,
                width: 124,
                overflow: "truncate",
              },
            },
            emphasis: { focus: "descendant" },
            data: [decorate(tree)],
          },
        ],
      },
      { notMerge: false },
    );
  }, [
    canvas,
    projectName,
    deskLabel,
    lockLabel,
    selectedId,
    themeRevision,
    tree,
  ]);

  return (
    <section className="workstations-tree" aria-label={title}>
      <div className="workstations-tree-head">
        <div>
          <strong>{title}</strong>
          <span>{relationLabel}</span>
        </div>
        <Select
          aria-label={jumpLabel ?? title}
          value={selectedId ?? ""}
          onChange={(next) => onSelect(next)}
        >
          <option value="">{jumpLabel ?? title}</option>
          {canvas.cards.map(({ desk }) => (
            <option key={desk.sessionId} value={desk.sessionId}>
              {desk.title}
            </option>
          ))}
        </Select>
      </div>
      <div className="workstations-tree-viewport">
        <div
          ref={graphElement}
          className="workstations-tree-graph"
          aria-hidden="true"
          style={{
            width: `max(100%, ${Math.max(680, 180 * size.depth)}px)`,
            height: Math.max(230, size.leaves * 36),
          }}
        />
      </div>
    </section>
  );
}
