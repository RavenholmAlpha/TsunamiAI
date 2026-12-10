export const DOCK_PANEL_ORDER = [
  "chat",
  "terminal",
  "files",
  "browser",
  "changes",
  "pull-requests",
  "runs",
  "agents",
  "artifacts",
] as const;

export type DockPanelId = (typeof DOCK_PANEL_ORDER)[number];

export const DOCK_MIN_WIDTH = 280;

/** The file editor needs room for a tree and code side by side. */
export function dockMaxWidth(panel: DockPanelId | undefined): number {
  return panel === "files" ? 1400 : 720;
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
      terminal: "终端",
      files: "文件",
      browser: "浏览器",
      changes: "变更",
      "pull-requests": "拉取请求",
      runs: "运行详情",
      agents: "子代理",
      artifacts: "工件",
    }[panel];
  }
  return {
    chat: "Chat",
    terminal: "Terminal",
    files: "Files",
    browser: "Browser",
    changes: "Changes",
    "pull-requests": "Pull requests",
    runs: "Run details",
    agents: "Sub-agents",
    artifacts: "Artifacts",
  }[panel];
}
