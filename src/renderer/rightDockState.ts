export const DOCK_PANEL_ORDER = [
  "chat",
  "terminal",
  "files",
  "browser",
  "changes",
  "runs",
  "agents",
  "artifacts",
] as const;

export type DockPanelId = (typeof DOCK_PANEL_ORDER)[number];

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
      runs: "运行详情",
      agents: "子代理",
      artifacts: "附件",
    }[panel];
  }
  return {
    chat: "Chat",
    terminal: "Terminal",
    files: "Files",
    browser: "Browser",
    changes: "Changes",
    runs: "Run details",
    agents: "Sub-agents",
    artifacts: "Attachments",
  }[panel];
}
