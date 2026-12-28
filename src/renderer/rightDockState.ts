export const DOCK_PANEL_ORDER = [
  "chat",
  "report",
  "literature",
  "compute",
  "reviews",
  "browser",
  "files",
  "terminal",
  "changes",
  "artifacts",
  "swarm",
  "agents",
  "runs",
  "pull-requests",
] as const;

export const DOCK_RAIL_DIVIDER_BEFORE: ReadonlySet<DockPanelId> = new Set([
  "browser",
  "swarm",
]);

export type DockPanelId = (typeof DOCK_PANEL_ORDER)[number];

export const DOCK_MIN_WIDTH = 280;

/** The file editor and scientific workstations need extra horizontal space. */
export function dockMaxWidth(panel: DockPanelId | undefined): number {
  if (panel === "files") return 1400;
  if (panel === "report") return 1280;
  if (panel === "literature" || panel === "compute" || panel === "swarm")
    return 1100;
  return 720;
}

/**
 * Window width change needed when the dock's on-screen width goes from
 * `accounted` to `next`. Growing asks for the full difference; shrinking only
 * gives back what the window was actually grown (`grown`), so a window the
 * user sized themselves never shrinks below that.
 */
export function dockWindowDelta(
  accounted: number,
  next: number,
  grown: number,
): number {
  if (next >= accounted) return next - accounted;
  return -Math.min(Math.max(grown, 0), accounted - next);
}

export function normalizeDockPanel(value: unknown): DockPanelId | undefined {
  return typeof value === "string" &&
    (DOCK_PANEL_ORDER as readonly string[]).includes(value)
    ? (value as DockPanelId)
    : undefined;
}

export function nextDockPanel(
  current: DockPanelId | undefined,
  requested: unknown,
): DockPanelId | undefined {
  const next = normalizeDockPanel(requested);
  if (!next) return current;
  return current === next ? undefined : next;
}

export function dockPanelLabel(
  panel: DockPanelId,
  language: "zh-CN" | "en-US",
): string {
  if (language === "zh-CN") {
    return {
      chat: "聊天",
      report: "解题报告",
      literature: "文献与路由",
      compute: "计算与绘图",
      reviews: "核查签核",
      terminal: "终端",
      files: "文件",
      browser: "浏览器",
      changes: "变更",
      "pull-requests": "拉取请求",
      runs: "运行详情",
      swarm: "AITL 蜂群",
      agents: "子代理",
      artifacts: "工件",
    }[panel];
  }
  return {
    chat: "Chat",
    report: "Solve Report",
    literature: "Literature & Route",
    compute: "Compute & Plot",
    reviews: "Review Sign-off",
    terminal: "Terminal",
    files: "Files",
    browser: "Browser",
    changes: "Changes",
    "pull-requests": "Pull requests",
    runs: "Run details",
    swarm: "AITL Swarm",
    agents: "Sub-agents",
    artifacts: "Artifacts",
  }[panel];
}
