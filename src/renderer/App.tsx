import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentMode,
  AppSnapshot,
  AvailableModel,
  Language,
  Message,
  PermissionMode,
  Project,
  ProviderConfig,
  ProviderProtocol,
  RunEvent,
  RunSummary,
  RuntimeStats,
  Session,
  ThemeMode,
} from "../shared/contracts.js";
import {
  type ContextMode,
  isContextMode,
  isRunnableContextMode,
} from "../shared/contracts.js";
import {
  type AppearanceConfig,
  AppearanceSettingsView,
  applyAppearanceToDom,
  DEFAULT_APPEARANCE_CONFIG,
} from "./AppearanceSettings";
import { ArtifactPanel } from "./ArtifactPanel";
import { BrowserPanel, type BrowserPanelCopy } from "./BrowserPanel";
import { GoalPanel, type GoalPanelCopy } from "./GoalPanel";
import { parseGitStatus } from "./gitUtils";
import { MarkdownMessage } from "./MarkdownMessage";
import { McpSettings, type McpSettingsCopy } from "./McpSettings";
import { MemoryPanel, type MemoryPanelCopy } from "./MemoryPanel";
import { ModelManagement } from "./ModelManagement";
import { SchedulePanel, type SchedulePanelCopy } from "./SchedulePanel";
import { DiffViewer, SourceControlView } from "./SourceControlView";
import {
  completeSlashInput,
  filterSlashCommands,
  parseSlashQuery,
  type SlashCommand,
} from "./slashCommands";
import { TickScrollbar } from "./TickScrollbar";

const copy = {
  "zh-CN": {
    brand: "TSUNAMI",
    you: "你",
    projects: "项目",
    allProjects: "所有项目",
    newSession: "新会话",
    search: "搜索",
    skills: "Skills",
    mcp: "MCP",
    automations: "自动化",
    memory: "记忆",
    stats: "统计",
    plugins: "插件",
    installPlugin: "安装插件",
    enable: "启用",
    disable: "停用",
    settings: "设置",
    appearance: "外观",
    general: "常规",
    welcome: "把想法变成可验证的代码",
    welcomeBody:
      "连接一个模型，选择项目，然后让 TSUNAMI 读取、修改和验证真实文件。",
    setupTitle: "三步开始工作",
    setupBody: "连接模型、选择项目，然后描述你的第一个任务。",
    setupProvider: "连接模型",
    setupProviderBody: "让 TSUNAMI 可以读取、修改并验证真实文件。",
    setupProject: "选择项目",
    setupProjectBody: "打开一个 Git 仓库或本地文件夹。",
    setupFirstTask: "描述第一个任务",
    setupFirstTaskBody: "项目就绪后，在下方 Composer 中写下目标。",
    setupComplete: "已完成",
    setupReadyHint: "准备好后，从下方输入框开始。",
    composerAdvanced: "高级选项",
    composerAdvancedHint: "附件、权限和模型",
    addProject: "添加项目",
    openProject: "打开项目",
    noProject: "还没有项目",
    noProjectBody: "从一个本地 Git 或普通文件夹开始。",
    noProvider: "还没有模型连接",
    noProviderBody: "使用 API Key 或本地兼容端点；凭据仅由后台持有。",
    configure: "配置模型",
    inputPlaceholder: "描述要完成的工作…",
    send: "发送",
    plan: "Plan",
    execute: "Execute",
    goal: "Goal",
    ask: "人工审批",
    auto: "自动审批",
    full: "完全权限",
    yolo: "YOLO",
    changes: "Changes",
    files: "Files",
    runDetails: "运行详情",
    emptySession: "这个会话还没有消息",
    hostReady: "后台已连接",
    hostDisconnected: "后台断开",
    light: "浅色",
    dark: "深色",
    system: "跟随系统",
    english: "English",
    chinese: "中文",
    providerName: "连接名称",
    protocol: "协议",
    baseUrl: "Base URL",
    model: "模型 ID",
    apiKey: "API Key（可选）",
    save: "保存",
    test: "测试连接",
    memoryHint: "Vault 会在任务、工作区和验证成果之间保存可追溯上下文。",
    goalTitle: "持久目标",
    createGoal: "创建目标",
    goalPlaceholder: "要持续完成的目标…",
    running: "执行中",
    waiting: "等待审批",
    completed: "已完成",
    failed: "失败",
    stopped: "已停止",
    tool: "工具",
    approval: "需要审批",
    approve: "允许",
    deny: "拒绝",
    connectHint: "后台独立运行，关闭窗口不会停止任务。",
    language: "语言",
    theme: "主题",
    permission: "默认权限",
    openSettings: "打开设置",
    noSkills: "尚未安装 Skills",
    noMcp: "尚未配置 MCP 服务",
    evidence: "证据",
    refresh: "刷新",
    cancel: "取消",
    chatgptLogin: "ChatGPT 登录",
    chatgptDeviceLogin: "设备码登录",
    chatgptOpenVerification: "打开验证页面",
    chatgptLogout: "注销",
    chatgptCancel: "取消登录",
    chatgptConnected: "已连接 ChatGPT",
    chatgptRefreshable: "ChatGPT 授权可在使用时刷新",
    chatgptDisconnected: "尚未登录 ChatGPT",
    chatgptUnavailable: "OAuth 登录不可用",
    oauthStarted: "已打开系统浏览器，等待授权…",
    attach: "附件",
    attached: "已添加附件",
    approveRun: "批准执行",
    rejectRun: "拒绝",
    noChanges: "当前没有未提交修改",
    gitStatus: "Git 状态",
    refreshFiles: "刷新文件",
    openFile: "打开文件",
    runTest: "运行验证",
    schedule: "定时任务",
    /* model management */
    models: "模型管理",
    addModel: "添加模型",
    addProvider: "添加供应商",
    fetchModels: "获取可用模型",
    fetchingModels: "正在获取模型…",
    searchModels: "搜索模型",
    modelsFound: "个可用模型",
    modelsSelected: "个已选模型",
    modelAlreadyAdded: "已添加",
    noMatchingModels: "没有匹配的模型",
    codexCatalogHint: "内置目录，实际可用性以当前账号为准",
    editModel: "编辑",
    deleteModel: "删除",
    activeModel: "当前模型",
    noModels: "还没有模型",
    noModelsBody: "添加一个 API 连接来开始。",
    selectModel: "选择模型",
    enabled: "已启用",
    disabled: "已停用",
    /* skills management */
    installSkill: "安装 Skill",
    uninstallSkill: "卸载",
    diagnose: "诊断",
    skillPath: "本地路径或 Git URL",
    skillScope: "范围",
    global: "全局",
    project: "项目",
    /* mcp management */
    addMcp: "添加 MCP 服务",
    mcpName: "服务名称",
    mcpTransport: "传输协议",
    mcpCommand: "命令 / URL",
    connect: "连接",
    disconnect: "断开",
    connected: "已连接",
    disconnected: "未连接",
    tools: "工具",
    resources: "资源",
    prompts: "提示",
    backToProjects: "返回项目列表",
    /* context meter */
    contextTitle: "上下文",
    contextMeasuring: "统计中",
    contextUnmeasured: "未统计",
    contextUnmeasuredHint: "尚未获取上下文统计",
    contextUsed: "已用",
    contextWindowLabel: "上下文窗口",
    contextUnknownWindow: "窗口未知",
    contextEstimated: "估算",
    contextOverflow: "已超出窗口",
    contextTokens: "tokens",
    contextSystem: "系统",
    contextUser: "用户",
    contextTool: "工具",
    contextAssistant: "助手",
    contextSummary: "摘要",
    contextSlidingWindow: "滑动窗口",
    contextOverlay: "覆盖层",
    contextOverlayNote:
      "滑动窗口是对最近会话内容的分组，仅作为覆盖层显示，不与上方各类别重复计数。",
    contextModeNative: "原生",
    contextModeSmooth: "平滑",
    contextPhaseGlobal: "全局",
    contextPhaseTransition: "过渡",
    contextCollapse: "收起上下文",
    contextExpand: "展开上下文详情",
    /* context mode selection (separate from the agent mode) */
    agentMode: "代理模式",
    contextModeLabel: "上下文模式",
    contextModeForNewSession: "新会话上下文模式",
    contextModeExperimental: "实验性",
    contextModeSmoothDisabled: "平滑模式尚未接入真实压缩，暂时不可选。",
    contextModeFixed: "上下文模式在会话创建时确定，与代理模式互不影响。",
    contextSmoothTriggered: "平滑上下文开始后台压缩",
    contextSmoothSummarized: "平滑上下文压缩完成",
    contextSmoothFailed: "平滑上下文压缩失败",
    contextSmoothSkipped: "平滑上下文未压缩",
    contextSmoothDiscarded: "平滑上下文结果已丢弃",
    contextSmoothStarted: "平滑上下文已恢复",
    contextReset: "重置上下文",
    contextResetHint: "删除损坏的平滑检查点并重新启用",
    /* provider context window */
    contextWindowUnknown: "未知",
    contextWindowHint: "留空表示未知；已保存的值不会被清空。",
    contextWindowInvalid: "请输入不小于 1024 的整数。",
  },
  "en-US": {
    brand: "TSUNAMI",
    you: "You",
    projects: "Projects",
    allProjects: "All projects",
    newSession: "New session",
    search: "Search",
    skills: "Skills",
    mcp: "MCP",
    automations: "Automations",
    memory: "Memory",
    stats: "Statistics",
    plugins: "Plugins",
    installPlugin: "Install plugin",
    enable: "Enable",
    disable: "Disable",
    settings: "Settings",
    appearance: "Appearance",
    general: "General",
    welcome: "Turn intent into verifiable code",
    welcomeBody:
      "Connect a model, choose a project, and let TSUNAMI read, change, and verify real files.",
    setupTitle: "Three steps to start",
    setupBody:
      "Connect a model, choose a project, then describe your first task.",
    setupProvider: "Connect a model",
    setupProviderBody:
      "Give TSUNAMI access to read, change, and verify real files.",
    setupProject: "Choose a project",
    setupProjectBody: "Open a Git repository or a local folder.",
    setupFirstTask: "Describe your first task",
    setupFirstTaskBody:
      "When the project is ready, write the goal in the Composer below.",
    setupComplete: "Complete",
    setupReadyHint: "When you are ready, start from the input below.",
    composerAdvanced: "Advanced options",
    composerAdvancedHint: "Attachments, permissions, and model",
    addProject: "Add project",
    openProject: "Open project",
    noProject: "No projects yet",
    noProjectBody: "Start with a local Git repository or any folder.",
    noProvider: "No model connection",
    noProviderBody:
      "Use an API key or a local compatible endpoint. Credentials stay in the Host.",
    configure: "Configure model",
    inputPlaceholder: "Describe the work to do…",
    send: "Send",
    plan: "Plan",
    execute: "Execute",
    goal: "Goal",
    ask: "Ask approval",
    auto: "Auto approval",
    full: "Full access",
    yolo: "YOLO",
    changes: "Changes",
    files: "Files",
    runDetails: "Run details",
    emptySession: "No messages in this session",
    hostReady: "Host connected",
    hostDisconnected: "Host disconnected",
    light: "Light",
    dark: "Dark",
    system: "System",
    english: "English",
    chinese: "中文",
    providerName: "Connection name",
    protocol: "Protocol",
    baseUrl: "Base URL",
    model: "Model ID",
    apiKey: "API key (optional)",
    save: "Save",
    test: "Test connection",
    memoryHint:
      "Vault keeps traceable context across tasks, workspaces, and verified outcomes.",
    goalTitle: "Persistent goal",
    createGoal: "Create goal",
    goalPlaceholder: "A goal to keep working on…",
    running: "Running",
    waiting: "Waiting for approval",
    completed: "Completed",
    failed: "Failed",
    stopped: "Stopped",
    tool: "Tool",
    approval: "Approval required",
    approve: "Allow",
    deny: "Deny",
    connectHint:
      "The Host runs independently; closing the window does not stop work.",
    language: "Language",
    theme: "Theme",
    permission: "Default permission",
    openSettings: "Open settings",
    noSkills: "No Skills installed",
    noMcp: "No MCP servers configured",
    evidence: "Evidence",
    refresh: "Refresh",
    cancel: "Cancel",
    chatgptLogin: "Sign in with ChatGPT",
    chatgptDeviceLogin: "Use device code",
    chatgptOpenVerification: "Open verification page",
    chatgptLogout: "Sign out",
    chatgptCancel: "Cancel sign-in",
    chatgptConnected: "Connected to ChatGPT",
    chatgptRefreshable: "ChatGPT authorization will refresh when used",
    chatgptDisconnected: "Not signed in to ChatGPT",
    chatgptUnavailable: "OAuth sign-in unavailable",
    oauthStarted: "System browser opened; waiting for authorization…",
    attach: "Attach",
    attached: "Attached",
    approveRun: "Approve",
    rejectRun: "Deny",
    noChanges: "No uncommitted changes",
    gitStatus: "Git status",
    refreshFiles: "Refresh files",
    openFile: "Open file",
    runTest: "Run verification",
    schedule: "Schedule",
    /* model management */
    models: "Models",
    addModel: "Add model",
    addProvider: "Add provider",
    fetchModels: "Get available models",
    fetchingModels: "Fetching models…",
    searchModels: "Search models",
    modelsFound: "available models",
    modelsSelected: "selected models",
    modelAlreadyAdded: "Added",
    noMatchingModels: "No matching models",
    codexCatalogHint: "Bundled catalog; availability depends on your account",
    editModel: "Edit",
    deleteModel: "Delete",
    activeModel: "Active model",
    noModels: "No models yet",
    noModelsBody: "Add an API connection to get started.",
    selectModel: "Select model",
    enabled: "Enabled",
    disabled: "Disabled",
    /* skills management */
    installSkill: "Install Skill",
    uninstallSkill: "Uninstall",
    diagnose: "Diagnose",
    skillPath: "Local path or Git URL",
    skillScope: "Scope",
    global: "Global",
    project: "Project",
    /* mcp management */
    addMcp: "Add MCP server",
    mcpName: "Server name",
    mcpTransport: "Transport",
    mcpCommand: "Command / URL",
    connect: "Connect",
    disconnect: "Disconnect",
    connected: "Connected",
    disconnected: "Disconnected",
    tools: "Tools",
    resources: "Resources",
    prompts: "Prompts",
    backToProjects: "Back to projects",
    /* context meter */
    contextTitle: "Context",
    contextMeasuring: "Measuring",
    contextUnmeasured: "Not measured",
    contextUnmeasuredHint: "No context statistics yet",
    contextUsed: "Used",
    contextWindowLabel: "Context window",
    contextUnknownWindow: "Window unknown",
    contextEstimated: "estimated",
    contextOverflow: "Over window",
    contextTokens: "tokens",
    contextSystem: "System",
    contextUser: "User",
    contextTool: "Tool",
    contextAssistant: "Assistant",
    contextSummary: "Summary",
    contextSlidingWindow: "Sliding window",
    contextOverlay: "Overlay",
    contextOverlayNote:
      "The sliding window groups the most recent conversation content and is drawn as an overlay only; it is never counted again in the categories above.",
    contextModeNative: "Native",
    contextModeSmooth: "Smooth",
    contextPhaseGlobal: "Global",
    contextPhaseTransition: "Transition",
    contextCollapse: "Collapse context",
    contextExpand: "Expand context details",
    /* context mode selection (separate from the agent mode) */
    agentMode: "Agent mode",
    contextModeLabel: "Context mode",
    contextModeForNewSession: "Context mode for new sessions",
    contextModeExperimental: "Experimental",
    contextModeSmoothDisabled:
      "Smooth mode is not wired to real compaction yet and cannot be selected.",
    contextModeFixed:
      "The context mode is fixed when the session is created and is independent of the agent mode.",
    contextSmoothTriggered: "Smooth background compaction started",
    contextSmoothSummarized: "Smooth context compaction completed",
    contextSmoothFailed: "Smooth context compaction failed",
    contextSmoothSkipped: "Smooth context compaction skipped",
    contextSmoothDiscarded: "Smooth context result discarded",
    contextSmoothStarted: "Smooth context resumed",
    contextReset: "Reset context",
    contextResetHint: "Remove the damaged Smooth checkpoint and re-enable it",
    /* provider context window */
    contextWindowUnknown: "Unknown",
    contextWindowHint:
      "Leave empty for unknown; a value you already saved is kept.",
    contextWindowInvalid: "Enter a whole number of 1024 or more.",
  },
} as const;

export type Copy = { [K in keyof (typeof copy)["zh-CN"]]: string };

export interface LocalizedPanelCopy {
  mcp: McpSettingsCopy;
  goals: GoalPanelCopy;
  memory: MemoryPanelCopy;
  browser: BrowserPanelCopy;
  schedule: SchedulePanelCopy;
}

export const localizedPanelCopy: Record<Language, LocalizedPanelCopy> = {
  "zh-CN": {
    mcp: {
      ariaLabel: "MCP 设置",
      title: "服务",
      serverName: "MCP 服务名称",
      transport: "MCP 传输协议",
      commandOrUrl: "MCP 命令或 URL",
      command: "命令",
      endpointPlaceholder: "https://…/mcp",
      add: "添加",
      empty: "尚未配置 MCP 服务。",
      connected: "已连接",
      disconnected: "未连接",
      tools: "个工具",
      enable: "启用",
      disable: "停用",
      connect: "连接",
      disconnect: "断开",
      remove: "移除",
    },
    goals: {
      ariaLabel: "目标生命周期",
      title: "持久目标",
      empty: "还没有目标。可从 Composer 创建。",
      noProgress: "暂无进度记录",
      evidence: "证据",
      cancel: "取消",
      addEvidence: "添加证据",
      runId: "运行 ID",
      attachRun: "关联运行",
      progress: "进度",
      recordProgress: "记录进度",
      complete: "完成",
      runs: "运行记录",
      multiAgent: "多代理",
      launchTasks: "启动并行任务",
      launchHint: "每行一个任务。结果和失败信息由后台返回。",
      tasksPlaceholder: "检查测试\n审查实现",
      launching: "启动中…",
      launchAgents: "启动代理",
    },
    memory: {
      ariaLabel: "记忆",
      title: "持久记忆",
      search: "搜索",
      searchPlaceholder: "搜索记忆",
      keyPlaceholder: "键",
      contentPlaceholder: "记录一条记忆",
      remember: "记住",
      empty: "尚未加载记忆条目。",
      save: "保存当前内容",
      forget: "忘记",
      unsupported: "记忆条目仅包含元数据；后台不提供条目内容操作。",
    },
    browser: {
      ariaLabel: "浏览器",
      title: "浏览器会话",
      close: "关闭",
      url: "浏览器 URL",
      open: "打开",
      selector: "浏览器选择器",
      text: "浏览器文本",
      fillText: "填充文本",
      snapshot: "快照",
      navigate: "导航",
      click: "点击",
      fill: "填充",
      content: "内容",
      unsupported: "后台不开放任意浏览器脚本，仅支持类型化操作。",
    },
    schedule: {
      ariaLabel: "定时任务",
      title: "自动化",
      empty: "暂无定时运行。",
      local: "本地",
      every: "每",
      minutes: "分钟",
      enabled: "已启用",
      disabled: "已停用",
      next: "下次",
      runNow: "立即运行",
      edit: "编辑",
      enable: "启用",
      disable: "停用",
      delete: "删除",
      deleteConfirm: (name) => `删除 ${name}？`,
      scheduleName: "任务名称",
      template: "模板",
    },
  },
  "en-US": {
    mcp: {
      ariaLabel: "MCP settings",
      title: "Servers",
      serverName: "MCP server name",
      transport: "MCP transport",
      commandOrUrl: "MCP command or URL",
      command: "Command",
      endpointPlaceholder: "https://…/mcp",
      add: "Add",
      empty: "No MCP servers configured.",
      connected: "connected",
      disconnected: "disconnected",
      tools: "tools",
      enable: "Enable",
      disable: "Disable",
      connect: "Connect",
      disconnect: "Disconnect",
      remove: "Remove",
    },
    goals: {
      ariaLabel: "Goal lifecycle",
      title: "Persistent goals",
      empty: "No goals yet. Create one from the composer.",
      noProgress: "No progress recorded",
      evidence: "Evidence",
      cancel: "Cancel",
      addEvidence: "Add evidence",
      runId: "Run ID",
      attachRun: "Attach run",
      progress: "Progress",
      recordProgress: "Record progress",
      complete: "Complete",
      runs: "Runs",
      multiAgent: "MULTI-AGENT",
      launchTasks: "Launch parallel tasks",
      launchHint:
        "One task per line. Results and failures are returned by the Host.",
      tasksPlaceholder: "Inspect tests\nReview implementation",
      launching: "Launching…",
      launchAgents: "Launch agents",
    },
    memory: {
      ariaLabel: "Memory",
      title: "Persistent memory",
      search: "Search",
      searchPlaceholder: "Search memory",
      keyPlaceholder: "Key",
      contentPlaceholder: "Remember something",
      remember: "Remember",
      empty: "No memory entries loaded.",
      save: "Save current",
      forget: "Forget",
      unsupported:
        "Memory artifacts are metadata only; the Host does not expose artifact content operations.",
    },
    browser: {
      ariaLabel: "Browser",
      title: "Browser session",
      close: "Close",
      url: "Browser URL",
      open: "Open",
      selector: "Browser selector",
      text: "Browser text",
      fillText: "Fill text",
      snapshot: "Snapshot",
      navigate: "Navigate",
      click: "Click",
      fill: "Fill",
      content: "Content",
      unsupported:
        "Arbitrary browser script execution is not exposed by the Host; this panel supports typed actions only.",
    },
    schedule: {
      ariaLabel: "Scheduler",
      title: "Automations",
      empty: "No scheduled runs.",
      local: "local",
      every: "every",
      minutes: "min",
      enabled: "enabled",
      disabled: "disabled",
      next: "Next",
      runNow: "Run now",
      edit: "Edit",
      enable: "Enable",
      disable: "Disable",
      delete: "Delete",
      deleteConfirm: (name) => `Delete ${name}?`,
      scheduleName: "Schedule name",
      template: "Template",
    },
  },
};

/** Shared ref for the first ChatGPT account; extra accounts get their own. */
export const DEFAULT_CODEX_CREDENTIAL_REF = "oauth:openai-codex";

/** One ChatGPT account's authorization state, keyed by its credentialRef. */
export interface OAuthStatus {
  authorized: boolean;
  available: boolean;
  state?: "authorized" | "expired" | "unauthorized" | "unavailable";
  accountId?: string;
  reason?: string;
}

type View =
  | "workspace"
  | "skills"
  | "mcp"
  | "automations"
  | "goals"
  | "memory"
  | "browser"
  | "stats"
  | "plugins"
  | "settings";

function getSessionDisplayTitle(
  targetSession: Session | undefined,
  messages?: Message[],
  defaultTitle = "新会话",
): string {
  if (!targetSession) return defaultTitle;
  if (
    targetSession.title &&
    targetSession.title !== "New session" &&
    targetSession.title !== "新会话"
  ) {
    return targetSession.title;
  }
  const userMsg = messages?.find(
    (m) =>
      m.sessionId === targetSession.id && m.role === "user" && m.text.trim(),
  );
  if (userMsg) {
    const firstLine = userMsg.text.trim().split("\n")[0]?.trim();
    if (firstLine) {
      return firstLine.slice(0, 24);
    }
  }
  return targetSession.title || defaultTitle;
}

export type OnboardingStepId = "provider" | "project" | "first-task";
export type OnboardingStepStatus = "complete" | "current" | "next";

export function getOnboardingStepStates(
  hasProvider: boolean,
): { id: OnboardingStepId; status: OnboardingStepStatus }[] {
  return [
    { id: "provider", status: hasProvider ? "complete" : "current" },
    { id: "project", status: hasProvider ? "current" : "next" },
    { id: "first-task", status: "next" },
  ];
}

export function getComposerControlGroups(showAdvanced: boolean): {
  primary: string[];
  advanced: string[];
} {
  return {
    primary: ["prompt", "send"],
    advanced: showAdvanced
      ? ["attach", "files", "mode", "permission", "model"]
      : [],
  };
}

export function isComposerSendDisabled(
  input: string,
  disabled: boolean,
  isAgentRunning: boolean,
): boolean {
  return disabled || isAgentRunning || !input.trim();
}

export default function App() {
  const [snapshot, setSnapshot] = useState<AppSnapshot | undefined>();
  const [language, setLanguage] = useState<Language>("zh-CN");
  const [theme, setTheme] = useState<ThemeMode>("system");
  const [appearanceConfig, setAppearanceConfig] = useState<AppearanceConfig>(
    () => {
      try {
        const saved = localStorage.getItem("tsunami_appearance_config");
        if (saved) {
          return { ...DEFAULT_APPEARANCE_CONFIG, ...JSON.parse(saved) };
        }
      } catch {
        // ignore
      }
      return DEFAULT_APPEARANCE_CONFIG;
    },
  );
  const [view, setView] = useState<View>("workspace");
  const [selectedProject, setSelectedProject] = useState<string>();
  const [selectedSession, setSelectedSession] = useState<string>();
  const [mode, setMode] = useState<AgentMode>("execute");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      const saved = localStorage.getItem("tsunami_sidebar_width");
      if (saved) {
        const parsed = Number.parseInt(saved, 10);
        if (!Number.isNaN(parsed) && parsed >= 180 && parsed <= 700) {
          return parsed;
        }
      }
    } catch {}
    return 300;
  });
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);

  const handleSidebarResizeStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setIsResizingSidebar(true);
      const startX = e.clientX;
      const startW = sidebarWidth;

      const onMouseMove = (moveEvent: MouseEvent) => {
        const delta = moveEvent.clientX - startX;
        const newWidth = Math.max(180, Math.min(700, startW + delta));
        setSidebarWidth(newWidth);
      };

      const onMouseUp = (upEvent: MouseEvent) => {
        setIsResizingSidebar(false);
        const delta = upEvent.clientX - startX;
        const finalWidth = Math.max(180, Math.min(700, startW + delta));
        setSidebarWidth(finalWidth);
        try {
          localStorage.setItem("tsunami_sidebar_width", String(finalWidth));
        } catch {}
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("mouseup", onMouseUp);
      };

      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
    },
    [sidebarWidth],
  );
  const [isMaximized, setIsMaximized] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [runningSessionIds, setRunningSessionIds] = useState<Set<string>>(
    () => new Set(),
  );
  /**
   * Context mode handed to the next createSession call. It is chosen per
   * session and is deliberately kept apart from the AgentMode above.
   */
  const [newSessionContextMode, setNewSessionContextMode] =
    useState<ContextMode>("native");
  const [permission, setPermission] = useState<PermissionMode>("auto");
  const [input, setInput] = useState("");
  const [rightPanel, setRightPanel] = useState<
    "changes" | "files" | "runs" | "artifacts" | undefined
  >();
  const [sidebarTab, setSidebarTab] = useState<"explorer" | "changes">(
    "explorer",
  );
  const [activeDiffFile, setActiveDiffFile] = useState<string | null>(null);
  const [activeDiffContent, setActiveDiffContent] = useState<string>("");
  const [activeDiffStaged, setActiveDiffStaged] = useState<boolean>(false);
  const [gitStatusOutput, setGitStatusOutput] = useState<string>("");
  const [gitLogOutput, setGitLogOutput] = useState<string>("");
  const [gitLoading, setGitLoading] = useState<boolean>(false);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [showProvider, setShowProvider] = useState(false);
  const [editingProvider, setEditingProvider] = useState<
    ProviderConfig | undefined
  >();
  const [addingToProvider, setAddingToProvider] = useState<
    ProviderConfig | undefined
  >();
  const [showGoal, setShowGoal] = useState(false);
  const [error, setError] = useState<string>();
  const [approval, setApproval] = useState<RunEvent>();
  const [attachedFiles, setAttachedFiles] = useState<string[]>([]);
  const [activeProviderId, setActiveProviderId] = useState<string>();
  /** Every known ChatGPT account, keyed by credentialRef. */
  const [oauthStatuses, setOauthStatuses] = useState<
    Record<string, OAuthStatus>
  >({});
  const applyOAuthStatus = useCallback(
    (credentialRef: string, status: OAuthStatus) =>
      setOauthStatuses((current) => ({ ...current, [credentialRef]: status })),
    [],
  );
  const [oauthDeviceCode, setOauthDeviceCode] = useState<{
    userCode: string;
    verificationUri: string;
  }>();
  const [showSkillInstall, setShowSkillInstall] = useState(false);
  const [showMcpAdd, setShowMcpAdd] = useState(false);
  const [expandedProjects, setExpandedProjects] = useState<
    Record<string, boolean>
  >({});
  /** Context usage contract returned by the host for the active session */
  const [contextReport, setContextReport] = useState<SessionContextReport>();
  const [contextState, setContextState] = useState<
    "loading" | "ready" | "empty"
  >("empty");
  const contextRequestRef = useRef(0);
  const contextLoadRef = useRef<() => void>(() => {});
  const t = copy[language];

  const refresh = useCallback(async () => {
    try {
      const value = (await window.tsunami.request("snapshot")) as AppSnapshot;
      setSnapshot(value);
      // Each ChatGPT account owns its own credentialRef, so status is polled
      // per ref instead of once for a single implicit account.
      const codexRefs = new Set<string>([DEFAULT_CODEX_CREDENTIAL_REF]);
      for (const provider of value.providers)
        if (provider.protocol === "openai-codex" && provider.credentialRef)
          codexRefs.add(provider.credentialRef);
      const statuses = await Promise.all(
        [...codexRefs].map(async (credentialRef) => {
          try {
            return [
              credentialRef,
              (await window.tsunami.request("oauthStatus", {
                credentialRef,
              })) as OAuthStatus,
            ] as const;
          } catch {
            return undefined;
          }
        }),
      );
      setOauthStatuses(
        Object.fromEntries(statuses.filter((entry) => entry !== undefined)),
      );
      setEvents((current) => {
        const merged = new Map(
          [...current, ...value.events].map((event) => [event.eventId, event]),
        );
        return [...merged.values()]
          .sort((left, right) => left.sequence - right.sequence)
          .slice(-200);
      });
      setLanguage(value.settings.language);
      setTheme(value.settings.theme);
      setPermission(value.settings.permissionMode);
      setSelectedProject(
        (current) =>
          current ?? value.settings.lastProjectId ?? value.projects[0]?.id,
      );
      setSelectedSession((current) => current ?? value.sessions[0]?.id);
      setActiveProviderId((current) => {
        if (
          current &&
          value.providers.some((provider) => provider.id === current)
        )
          return current;
        const saved = value.settings.lastProviderId;
        return (
          value.providers.find((provider) => provider.id === saved)?.id ??
          value.providers[0]?.id
        );
      });
      setError(undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }, []);
  useEffect(() => {
    void window.tsunami?.isWindowMaximized?.().then((max) => {
      if (typeof max === "boolean") setIsMaximized(max);
    });
    const unsub = window.tsunami?.onWindowStateChange?.((max) => {
      setIsMaximized(max);
    });
    return () => {
      unsub?.();
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSidebarOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  useEffect(() => {
    void refresh();
    const unsubscribe = window.tsunami.onEvent((event) => {
      setEvents((current) => [...current.slice(-199), event]);
      if (event.type === "approval.created") setApproval(event);
      if (
        [
          "run.finished",
          "run.failed",
          "run.cancelled",
          "run.interrupted",
        ].includes(event.type)
      )
        setApproval(undefined);
      if (
        [
          "run.finished",
          "run.failed",
          "run.cancelled",
          "run.interrupted",
        ].includes(event.type) ||
        event.type === "context.smooth.summarized" ||
        event.type === "context.smooth.triggered" ||
        event.type === "context.smooth.failed"
      )
        contextLoadRef.current();
      if (event.type === "run.queued" || event.type === "run.started") {
        if (event.sessionId) {
          setRunningSessionIds((prev) => new Set(prev).add(event.sessionId!));
        }
        void refresh();
      }
      if (
        [
          "run.finished",
          "run.failed",
          "run.cancelled",
          "run.interrupted",
          "project.created",
          "session.created",
          "session.updated",
          "provider.updated",
          "goal.updated",
        ].includes(event.type)
      ) {
        if (
          event.sessionId &&
          [
            "run.finished",
            "run.failed",
            "run.cancelled",
            "run.interrupted",
          ].includes(event.type)
        ) {
          setRunningSessionIds((prev) => {
            const next = new Set(prev);
            next.delete(event.sessionId!);
            return next;
          });
        }
        void refresh();
      }
      if (
        event.type === "oauth.auth_url" &&
        typeof event.payload.url === "string"
      ) {
        void window.tsunami.openExternal(event.payload.url);
        setError(copy[language].oauthStarted);
      }
      if (event.type === "oauth.device_code") {
        if (
          typeof event.payload.userCode === "string" &&
          typeof event.payload.verificationUri === "string"
        ) {
          setOauthDeviceCode({
            userCode: event.payload.userCode,
            verificationUri: event.payload.verificationUri,
          });
          void window.tsunami.openExternal(event.payload.verificationUri);
        }
      }
    });
    return unsubscribe;
  }, [refresh, language]);
  useEffect(() => {
    const isDark =
      theme === "dark" ||
      (theme === "system" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = isDark ? "dark" : "light";
    document.documentElement.dataset.themeMode = theme;
    document.documentElement.style.colorScheme = isDark ? "dark" : "light";
    try {
      localStorage.setItem(
        "tsunami_appearance_config",
        JSON.stringify(appearanceConfig),
      );
    } catch {
      // ignore
    }
    applyAppearanceToDom(theme, appearanceConfig);
  }, [theme, appearanceConfig]);
  useEffect(() => {
    if (theme !== "system") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const handler = () => {
      const isDark = media.matches;
      document.documentElement.dataset.theme = isDark ? "dark" : "light";
      document.documentElement.style.colorScheme = isDark ? "dark" : "light";
      applyAppearanceToDom("system", appearanceConfig);
    };
    media.addEventListener("change", handler);
    return () => media.removeEventListener("change", handler);
  }, [theme, appearanceConfig]);
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
  useEffect(() => {
    if (!snapshot) return;
    void Promise.all([
      window.tsunami.request("setSetting", {
        key: "language",
        value: language,
      }),
      window.tsunami.request("setSetting", { key: "theme", value: theme }),
      window.tsunami.request("setSetting", {
        key: "permissionMode",
        value: permission,
      }),
    ]).catch(() => {});
  }, [language, permission, snapshot, theme]);

  const project = snapshot?.projects.find(
    (item) => item.id === selectedProject,
  );

  const refreshGitStatus = useCallback(async () => {
    if (!project?.id) return;
    try {
      setGitLoading(true);
      const [statusRes, logRes] = await Promise.all([
        window.tsunami.request("gitStatus", {
          projectId: project.id,
        }) as Promise<string>,
        window.tsunami.request("gitLog", {
          projectId: project.id,
        }) as Promise<string>,
      ]);
      if (typeof statusRes === "string") setGitStatusOutput(statusRes);
      if (typeof logRes === "string") setGitLogOutput(logRes);
    } catch {
      // ignore
    } finally {
      setGitLoading(false);
    }
  }, [project?.id]);

  useEffect(() => {
    void refreshGitStatus();
  }, [refreshGitStatus]);

  const parsedGitStatus = useMemo(
    () => parseGitStatus(gitStatusOutput),
    [gitStatusOutput],
  );
  const uncommittedCount = parsedGitStatus.isGitRepo
    ? parsedGitStatus.files.length
    : 0;

  useEffect(() => {
    if (!parsedGitStatus.isGitRepo && activeDiffFile) {
      setActiveDiffFile(null);
      setActiveDiffContent("");
    }
  }, [parsedGitStatus.isGitRepo, activeDiffFile]);

  const handleSelectDiffFile = useCallback(
    async (filePath: string, staged = false) => {
      if (!filePath) {
        setActiveDiffFile(null);
        setActiveDiffStaged(false);
        setActiveDiffContent("");
        return;
      }
      setActiveDiffFile(filePath);
      setActiveDiffStaged(staged);
      if (!project?.id) return;
      try {
        const diff = await window.tsunami.request("gitDiff", {
          projectId: project.id,
          filePath,
          staged,
        });
        setActiveDiffContent(typeof diff === "string" ? diff : "");
      } catch (e) {
        setActiveDiffContent(e instanceof Error ? e.message : String(e));
      }
    },
    [project?.id],
  );
  const sessions = useMemo(
    () =>
      snapshot?.sessions.filter((item) => item.projectId === selectedProject) ??
      [],
    [snapshot?.sessions, selectedProject],
  );
  const session =
    snapshot?.sessions.find((item) => item.id === selectedSession) ??
    sessions[0];
  /* Context mode of the active session, shown next to the agent mode. */
  const currentContextMode: ContextMode = isContextMode(session?.contextMode)
    ? session.contextMode
    : "native";
  const messages = useMemo(() => {
    const list =
      snapshot?.messages.filter((item) => item.sessionId === session?.id) ?? [];
    return [...list].sort((a, b) => {
      const timeDiff =
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      if (timeDiff !== 0) return timeDiff;
      return a.id.localeCompare(b.id);
    });
  }, [snapshot?.messages, session?.id]);
  const currentRun = snapshot?.runs.find(
    (run) =>
      run.sessionId === session?.id &&
      ["queued", "running", "waiting"].includes(run.status),
  );
  const isAgentRunning = Boolean(
    isSending ||
      currentRun ||
      (session &&
        (session.status === "running" || session.status === "waiting")) ||
      (session && runningSessionIds.has(session.id)),
  );
  const sessionEvents = events
    .filter((event) => {
      if (!session?.id) return false;
      if (event.sessionId) {
        return event.sessionId === session.id;
      }
      return Boolean(currentRun?.id && event.runId === currentRun.id);
    })
    .slice(-40);

  /* Context meter: load on session change and after each terminal run event. */
  const sessionId = session?.id;
  const loadSessionContext = useCallback(async () => {
    const requestId = contextRequestRef.current + 1;
    contextRequestRef.current = requestId;
    if (!sessionId) {
      setContextReport(undefined);
      setContextState("empty");
      return;
    }
    try {
      const report = await requestSessionContext(sessionId, activeProviderId);
      if (contextRequestRef.current !== requestId) return;
      setContextReport(report);
      setContextState(report ? "ready" : "empty");
    } catch {
      /* Hosts without the contract simply keep showing 未统计 / Not measured. */
      if (contextRequestRef.current !== requestId) return;
      setContextReport(undefined);
      setContextState("empty");
    }
  }, [sessionId, activeProviderId]);
  useEffect(() => {
    contextLoadRef.current = () => void loadSessionContext();
    setContextReport(undefined);
    setContextState(sessionId ? "loading" : "empty");
    void loadSessionContext();
  }, [loadSessionContext, sessionId]);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLElement>(null);

  // Auto-scroll to bottom on new messages or active run updates
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, sessionEvents.length, currentRun?.id]);

  // Immediate jump to bottom when switching session
  useEffect(() => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop =
        scrollContainerRef.current.scrollHeight;
    }
  }, [selectedSession]);

  async function addProject(): Promise<void> {
    const rootPath = await window.tsunami.pickProject();
    if (!rootPath) return;
    try {
      const created = (await window.tsunami.request("createProject", {
        rootPath,
      })) as Project;
      const createdSession = await window.tsunami.request("createSession", {
        projectId: created.id,
        title: language === "zh-CN" ? "第一次工作" : "First task",
        mode,
        contextMode: newSessionContextMode,
      });
      setSelectedProject(created.id);
      setSelectedSession((createdSession as Session).id);
      setExpandedProjects((current) => ({
        ...current,
        [created.id]: true,
      }));
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function newSession(targetProjectId?: string): Promise<void> {
    const projId = targetProjectId ?? project?.id;
    if (!projId) return;
    try {
      const created = (await window.tsunami.request("createSession", {
        projectId: projId,
        title: language === "zh-CN" ? "新会话" : "New session",
        mode,
        contextMode: newSessionContextMode,
      })) as Session;
      setSelectedProject(projId);
      setSelectedSession(created.id);
      setExpandedProjects((current) => ({
        ...current,
        [projId]: true,
      }));
      setView("workspace");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function selectContextMode(targetMode: ContextMode): Promise<void> {
    setNewSessionContextMode(targetMode);
    if (session && messages.length === 0) {
      try {
        await window.tsunami.request("setSessionContextMode", {
          sessionId: session.id,
          contextMode: targetMode,
        });
        await refresh();
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    }
  }
  async function resetSmoothContext(): Promise<void> {
    if (!session || session.contextMode !== "smooth") return;
    try {
      await window.tsunami.request("resetSmoothContext", {
        sessionId: session.id,
      });
      await loadSessionContext();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function send(): Promise<void> {
    if (!input.trim() || !session || isAgentRunning) return;
    setIsSending(true);
    try {
      await window.tsunami.request("sendMessage", {
        sessionId: session.id,
        prompt: input.trim(),
        mode,
        permissionMode: permission,
        providerId: activeProviderId,
      });
      setInput("");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setIsSending(false);
    }
  }
  async function saveProvider(data: Record<string, unknown>): Promise<void> {
    try {
      const modelIds = Array.isArray(data.modelIds)
        ? data.modelIds.filter((id): id is string => typeof id === "string")
        : [String(data.modelId ?? "")];
      const { modelIds: _modelIds, ...firstData } = data;
      /* The dialog validated the window, so it stays a number or is absent. */
      const contextWindow =
        typeof firstData.contextWindow === "number"
          ? firstData.contextWindow
          : undefined;
      let saved: ProviderConfig | undefined;
      for (const [index, modelId] of modelIds.entries()) {
        saved = (await window.tsunami.request(
          "saveProvider",
          index === 0
            ? { ...firstData, modelId }
            : {
                id: `provider-${crypto.randomUUID()}`,
                sourceProviderId: saved?.id,
                modelId,
                /* Every model of the batch carries the chosen window. */
                ...(contextWindow === undefined ? {} : { contextWindow }),
              },
        )) as ProviderConfig;
      }
      if (!saved) return;
      setActiveProviderId(saved.id);
      await window.tsunami.request("setSetting", {
        key: "lastProviderId",
        value: saved.id,
      });
      setShowProvider(false);
      setEditingProvider(undefined);
      setAddingToProvider(undefined);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  function selectProvider(id: string): void {
    setActiveProviderId(id);
    contextLoadRef.current();
    void window.tsunami
      .request("setSetting", { key: "lastProviderId", value: id })
      .catch((reason: unknown) =>
        setError(reason instanceof Error ? reason.message : String(reason)),
      );
  }
  async function deleteProvider(id: string): Promise<void> {
    try {
      await window.tsunami.request("saveProvider", { id, _delete: true });
      if (activeProviderId === id) setActiveProviderId(undefined);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function loginChatGpt(
    method: "browser" | "device_code",
    credentialRef: string = DEFAULT_CODEX_CREDENTIAL_REF,
  ): Promise<boolean> {
    setOauthDeviceCode(undefined);
    try {
      const result = (await window.tsunami.request("oauthLogin", {
        method,
        credentialRef,
      })) as { ok?: boolean; error?: string; status?: OAuthStatus };
      if (result.status) applyOAuthStatus(credentialRef, result.status);
      if (result.ok) {
        setOauthDeviceCode(undefined);
        setError(undefined);
        return true;
      }
      if (/cancelled|aborted/i.test(result.error ?? "")) {
        setError(undefined);
        return false;
      }
      setError(result.error ?? "ChatGPT login did not complete");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
    return false;
  }
  async function logoutChatGpt(
    credentialRef: string = DEFAULT_CODEX_CREDENTIAL_REF,
  ): Promise<void> {
    try {
      const result = (await window.tsunami.request("oauthLogout", {
        credentialRef,
      })) as {
        ok: boolean;
        error?: string;
        status: OAuthStatus;
      };
      applyOAuthStatus(credentialRef, result.status);
      if (!result.ok) setError(result.error ?? "ChatGPT logout failed");
      else setError(undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function cancelChatGpt(
    credentialRef: string = DEFAULT_CODEX_CREDENTIAL_REF,
  ): Promise<void> {
    try {
      await window.tsunami.request("oauthCancel", { credentialRef });
      setOauthDeviceCode(undefined);
      setError(undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function createGoal(): Promise<void> {
    if (!project || !input.trim()) return;
    await window.tsunami.request("createGoal", {
      projectId: project.id,
      objective: input.trim(),
      acceptanceCriteria: [],
    });
    setInput("");
    setShowGoal(false);
    await refresh();
  }

  async function attachFile(): Promise<void> {
    const file = await window.tsunami.pickFile();
    if (!file) return;
    try {
      await window.tsunami.request("attachFile", {
        sourcePath: file,
        projectId: project?.id,
        sessionId: session?.id,
      });
      setAttachedFiles((current) => [...current, file]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function installPlugin(): Promise<void> {
    const sourcePath = await window.tsunami.pickProject();
    if (!sourcePath) return;
    try {
      await window.tsunami.request("installPlugin", { sourcePath });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function togglePlugin(id: string, enabled: boolean): Promise<void> {
    try {
      await window.tsunami.request("togglePlugin", { id, enabled });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function resolveApproval(allowed: boolean): Promise<void> {
    if (!approval) return;
    await window.tsunami.request("approve", {
      approvalId: String(approval.payload.approvalId ?? ""),
      allowed,
    });
    setApproval(undefined);
  }

  /* --- Skills actions --- */
  async function installSkill(data: {
    source: string;
    scope: string;
  }): Promise<void> {
    try {
      await window.tsunami.request("installSkill", {
        source: data.source,
        scope: data.scope,
        projectId: project?.id,
      });
      setShowSkillInstall(false);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function uninstallSkill(id: string): Promise<void> {
    try {
      await window.tsunami.request("uninstallSkill", { id });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function toggleSkill(id: string, enabled: boolean): Promise<void> {
    try {
      await window.tsunami.request("toggleSkill", { id, enabled });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function diagnoseSkill(id: string): Promise<void> {
    try {
      const result = await window.tsunami.request("skillDiagnostics", { id });
      setError(
        typeof result === "string" ? result : JSON.stringify(result, null, 2),
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  /* --- MCP actions --- */
  async function addMcpServer(data: {
    name: string;
    transport: string;
    command: string;
  }): Promise<void> {
    try {
      await window.tsunami.request("configureMcp", {
        action: "add",
        config: {
          id:
            data.name
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "-")
              .replace(/^-|-$/g, "") || crypto.randomUUID(),
          name: data.name,
          transport: data.transport,
          ...(data.transport === "stdio"
            ? { command: data.command }
            : { url: data.command }),
        },
      });
      setShowMcpAdd(false);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function removeMcpServer(id: string): Promise<void> {
    try {
      await window.tsunami.request("configureMcp", {
        action: "remove",
        id,
      });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }
  async function toggleMcpServer(id: string, enabled: boolean): Promise<void> {
    try {
      await window.tsunami.request("configureMcp", {
        action: "toggle",
        id,
        enabled,
      });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  function selectProject(id: string) {
    setSelectedProject(id);
    setView("workspace");
    const projectSessions =
      snapshot?.sessions.filter((s) => s.projectId === id) ?? [];
    if (projectSessions.length > 0 && projectSessions[0]) {
      setSelectedSession(projectSessions[0].id);
    } else {
      setSelectedSession(undefined);
    }
    void window.tsunami
      .request("setSetting", { key: "lastProjectId", value: id })
      .catch(() => {});
  }

  if (!snapshot && !error)
    return (
      <div className="loading-screen">
        <span className="wordmark">TSUNAMI</span>
        <span className="loading-dot" />
      </div>
    );
  return (
    <div className="window-frame">
      {/* ─── Custom Titlebar ─── */}
      <header className="custom-titlebar">
        <div className="titlebar-left">
          <button
            className="titlebar-btn sidebar-toggle-btn"
            onClick={() => setSidebarOpen((open) => !open)}
            title={
              sidebarOpen
                ? language === "zh-CN"
                  ? "隐藏侧边栏 (Ctrl+B)"
                  : "Hide sidebar (Ctrl+B)"
                : language === "zh-CN"
                  ? "显示侧边栏 (Ctrl+B)"
                  : "Show sidebar (Ctrl+B)"
            }
            aria-label="Toggle sidebar"
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor">
              <path d="M2 3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3zm5 1H3v8h4V4zm1 8h5V4H8v8z" />
            </svg>
          </button>
          <span className="titlebar-brand">TSUNAMI</span>
          <span
            className={`host-dot ${snapshot?.host.status === "ready" ? "ready" : ""}`}
            title={
              snapshot?.host.status === "ready"
                ? t.hostReady
                : t.hostDisconnected
            }
          />
        </div>
        <div className="titlebar-drag-region">
          {project && (
            <span className="titlebar-title-text">
              {project.name}
              {session
                ? ` — ${getSessionDisplayTitle(
                    session,
                    snapshot?.messages,
                    language === "zh-CN" ? "新会话" : "New session",
                  )}`
                : ""}
            </span>
          )}
        </div>
        <div className="titlebar-controls">
          <button
            className="titlebar-control-btn minimize"
            onClick={() => void window.tsunami?.minimizeWindow?.()}
            title={language === "zh-CN" ? "最小化" : "Minimize"}
            tabIndex={-1}
          >
            <svg width="11" height="11" viewBox="0 0 12 12">
              <rect fill="currentColor" width="10" height="1" x="1" y="6" />
            </svg>
          </button>
          <button
            className="titlebar-control-btn maximize"
            onClick={() => void window.tsunami?.maximizeWindow?.()}
            title={
              isMaximized
                ? language === "zh-CN"
                  ? "向下还原"
                  : "Restore"
                : language === "zh-CN"
                  ? "最大化"
                  : "Maximize"
            }
            tabIndex={-1}
          >
            {isMaximized ? (
              <svg width="11" height="11" viewBox="0 0 12 12">
                <path
                  fill="currentColor"
                  d="M3 1h8v8H9v2H1V3h2V1zm1 2v6h5V3H4zm6-1H4v1h5v5h1V2z"
                />
              </svg>
            ) : (
              <svg width="11" height="11" viewBox="0 0 12 12">
                <rect
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1"
                  width="9"
                  height="9"
                  x="1.5"
                  y="1.5"
                />
              </svg>
            )}
          </button>
          <button
            className="titlebar-control-btn close"
            onClick={() => void window.tsunami?.closeWindow?.()}
            title={language === "zh-CN" ? "关闭" : "Close"}
            tabIndex={-1}
          >
            <svg width="11" height="11" viewBox="0 0 12 12">
              <path
                fill="currentColor"
                d="M11 1.41L9.59 0 6 3.59 2.41 0 1 1.41 4.59 5 1 8.59 2.41 10 6 6.41 9.59 10 11 8.59 7.41 5z"
              />
            </svg>
          </button>
        </div>
      </header>

      <div
        className={`app-shell ${sidebarOpen ? "" : "sidebar-collapsed"} ${isResizingSidebar ? "is-resizing" : ""}`}
      >
        {/* ─── Sidebar ─── */}
        {sidebarOpen && (
          <aside
            className="sidebar"
            style={{
              width: `${sidebarWidth}px`,
              minWidth: `${sidebarWidth}px`,
              maxWidth: `${sidebarWidth}px`,
            }}
          >
            {/* VS Code Style Activity Bar */}
            <div className="activity-bar">
              <div className="activity-bar-group">
                <button
                  type="button"
                  className={`activity-bar-btn ${sidebarTab === "explorer" ? "active" : ""}`}
                  onClick={() => setSidebarTab("explorer")}
                  title={
                    language === "zh-CN" ? "资源管理器 (项目)" : "Explorer"
                  }
                >
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 16 16"
                    fill="currentColor"
                  >
                    <path d="M14.5 2H5.5a1.5 1.5 0 0 0-1.5 1.5v9a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 14.5 2zm.5 10.5a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5v-9a.5.5 0 0 1 .5-.5h9a.5.5 0 0 1 .5.5v9z" />
                    <path d="M2.5 5H1.5A1.5 1.5 0 0 0 0 6.5v8A1.5 1.5 0 0 0 1.5 16h9a1.5 1.5 0 0 0 1.5-1.5v-1h-1v1a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5v-8a.5.5 0 0 1 .5-.5h1V5z" />
                  </svg>
                </button>

                <button
                  type="button"
                  className={`activity-bar-btn ${sidebarTab === "changes" ? "active" : ""}`}
                  onClick={() => setSidebarTab("changes")}
                  title={
                    language === "zh-CN"
                      ? "源代码管理 (Changes)"
                      : "Source Control (Changes)"
                  }
                >
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 16 16"
                    fill="currentColor"
                  >
                    <path
                      fillRule="evenodd"
                      clipRule="evenodd"
                      d="M11.75 1.5a2.25 2.25 0 1 0-1.748 3.666 4.25 4.25 0 0 1-3.415 3.395 2.25 2.25 0 1 0-1.087 1.488V5.951A2.25 2.25 0 1 0 4 3.75a2.25 2.25 0 0 0 1.5 2.122v4.256A2.25 2.25 0 1 0 6.913 11.8a5.75 5.75 0 0 0 4.337-4.55 2.25 2.25 0 1 0 .5-4.75zM4 2.5a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5zm1.25 11a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0zm6.5-9.75a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5z"
                    />
                  </svg>
                  {uncommittedCount > 0 && (
                    <span className="activity-badge">{uncommittedCount}</span>
                  )}
                </button>
              </div>

              <div className="activity-bar-group">
                <button
                  type="button"
                  className={`activity-bar-btn ${view === "automations" ? "active" : ""}`}
                  onClick={() => setView("automations")}
                  title={t.automations}
                >
                  <span style={{ fontSize: "16px" }}>◷</span>
                </button>
                <button
                  type="button"
                  className={`activity-bar-btn ${view === "memory" ? "active" : ""}`}
                  onClick={() => setView("memory")}
                  title={t.memory}
                >
                  <span style={{ fontSize: "16px" }}>◌</span>
                </button>
                <button
                  type="button"
                  className={`activity-bar-btn ${view === "settings" ? "active" : ""}`}
                  onClick={() => setView("settings")}
                  title={t.settings}
                >
                  <span style={{ fontSize: "16px" }}>⚙</span>
                </button>
                <button
                  type="button"
                  className="activity-bar-btn"
                  onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
                  title={t.theme}
                >
                  <span style={{ fontSize: "16px" }}>
                    {theme === "dark" ? "☼" : "◐"}
                  </span>
                </button>
              </div>
            </div>

            {/* Sidebar Content Pane */}
            <div
              className={`sidebar-pane ${sidebarTab === "changes" ? "sc-active" : ""}`}
            >
              {sidebarTab === "explorer" ? (
                <div className="project-section">
                  <div className="project-section-header">
                    <div className="section-label">
                      <span>{t.projects}</span>
                      <small className="session-count">
                        {snapshot?.projects.length || ""}
                      </small>
                    </div>
                    <button
                      type="button"
                      className="add-project-btn"
                      onClick={addProject}
                      title={t.addProject}
                    >
                      ＋
                    </button>
                  </div>
                  <div className="project-tree-scroll">
                    {(snapshot?.projects ?? []).map((item) => {
                      const children =
                        snapshot?.sessions.filter(
                          (s) => s.projectId === item.id,
                        ) ?? [];
                      const expanded =
                        expandedProjects[item.id] ??
                        item.id === selectedProject;
                      return (
                        <div className="project-tree-node" key={item.id}>
                          <div className="project-node-row">
                            <button
                              type="button"
                              className={`project-tree-project ${item.id === selectedProject ? "selected" : ""}`}
                              onClick={() => {
                                setExpandedProjects((current) => ({
                                  ...current,
                                  [item.id]: !expanded,
                                }));
                                selectProject(item.id);
                              }}
                              title={item.rootPath}
                            >
                              <span className="tree-chevron">
                                {expanded ? "⌄" : "›"}
                              </span>
                              <span className="project-avatar-small">
                                {item.name.slice(0, 1).toUpperCase()}
                              </span>
                              <span className="truncate">{item.name}</span>
                              <small>{children.length || ""}</small>
                            </button>
                            <button
                              type="button"
                              className="project-row-add-session-btn"
                              title={t.newSession}
                              onClick={(e) => {
                                e.stopPropagation();
                                void newSession(item.id);
                              }}
                            >
                              ＋
                            </button>
                          </div>
                          {expanded && (
                            <div className="project-tree-sessions">
                              {children.map((child) => (
                                <button
                                  type="button"
                                  key={child.id}
                                  className={`session-item ${child.id === session?.id ? "selected" : ""}`}
                                  onClick={() => {
                                    setSelectedProject(item.id);
                                    setSelectedSession(child.id);
                                    setActiveDiffFile(null);
                                    setView("workspace");
                                  }}
                                >
                                  <span
                                    className={`status-pill ${child.status}`}
                                  />
                                  <span className="truncate">
                                    {getSessionDisplayTitle(
                                      child,
                                      snapshot?.messages,
                                      language === "zh-CN"
                                        ? "新会话"
                                        : "New session",
                                    )}
                                  </span>
                                </button>
                              ))}
                              {children.length === 0 && (
                                <button
                                  type="button"
                                  className="session-item-empty"
                                  onClick={() => void newSession(item.id)}
                                >
                                  ＋ {t.newSession}
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {snapshot?.projects.length === 0 && (
                      <button
                        type="button"
                        className="project-tree-add"
                        onClick={addProject}
                      >
                        ＋ {t.addProject}
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <SourceControlView
                  project={project}
                  gitStatusRaw={gitStatusOutput}
                  gitLogRaw={gitLogOutput}
                  loading={gitLoading}
                  selectedFile={activeDiffFile}
                  onSelectFile={handleSelectDiffFile}
                  onRefresh={refreshGitStatus}
                  language={language}
                />
              )}
            </div>
            <div
              className={`sidebar-resizer ${isResizingSidebar ? "resizing" : ""}`}
              onMouseDown={handleSidebarResizeStart}
              title={
                language === "zh-CN"
                  ? "拖拽调整侧边栏宽度"
                  : "Drag to resize sidebar"
              }
            />
          </aside>
        )}

        {/* ─── Main area ─── */}
        <main className="main-area">
          <header className="topbar">
            <div className="breadcrumbs">
              {!sidebarOpen && (
                <button
                  className="breadcrumb-btn sidebar-expand-hint-btn"
                  onClick={() => setSidebarOpen(true)}
                  title={language === "zh-CN" ? "显示侧边栏" : "Show sidebar"}
                >
                  ☰
                </button>
              )}
              <button
                className="breadcrumb-btn"
                onClick={() => {
                  setSidebarOpen(true);
                  setView("workspace");
                }}
              >
                {t.projects}
              </button>
              {project && (
                <>
                  <span className="slash">/</span>
                  <button
                    className="breadcrumb-btn active"
                    onClick={() => setView("workspace")}
                  >
                    {project.name}
                  </button>
                </>
              )}
              {session && (
                <>
                  <span className="slash">/</span>
                  <strong>
                    {getSessionDisplayTitle(
                      session,
                      snapshot?.messages,
                      language === "zh-CN" ? "新会话" : "New session",
                    )}
                  </strong>
                </>
              )}
            </div>
            <div className="top-actions">
              {/* Model quick-switch */}
              {snapshot && snapshot.providers.length > 0 && (
                <select
                  className="model-switcher"
                  value={activeProviderId ?? ""}
                  onChange={(e) => selectProvider(e.target.value)}
                  aria-label={t.selectModel}
                >
                  {snapshot.providers
                    .filter((p) => p.enabled)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} · {p.modelId}
                      </option>
                    ))}
                </select>
              )}
              <button
                type="button"
                className={`quiet-button sc-nav-btn ${sidebarTab === "changes" && sidebarOpen ? "active" : ""}`}
                onClick={() => {
                  if (view !== "workspace") setView("workspace");
                  if (!sidebarOpen) {
                    setSidebarOpen(true);
                    setSidebarTab("changes");
                  } else if (sidebarTab === "changes") {
                    setSidebarTab("explorer");
                  } else {
                    setSidebarTab("changes");
                  }
                }}
                title={t.changes}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="currentColor"
                >
                  <path
                    fillRule="evenodd"
                    clipRule="evenodd"
                    d="M11.75 1.5a2.25 2.25 0 1 0-1.748 3.666 4.25 4.25 0 0 1-3.415 3.395 2.25 2.25 0 1 0-1.087 1.488V5.951A2.25 2.25 0 1 0 4 3.75a2.25 2.25 0 0 0 1.5 2.122v4.256A2.25 2.25 0 1 0 6.913 11.8a5.75 5.75 0 0 0 4.337-4.55 2.25 2.25 0 1 0 .5-4.75zM4 2.5a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5zm1.25 11a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0zm6.5-9.75a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5z"
                  />
                </svg>
                <span>{t.changes}</span>
                {uncommittedCount > 0 && (
                  <span className="sc-badge-bubble">{uncommittedCount}</span>
                )}
              </button>
              <button
                className={`quiet-button ${rightPanel === "files" ? "active" : ""}`}
                onClick={() => {
                  if (view !== "workspace") setView("workspace");
                  setRightPanel((prev) =>
                    prev === "files" ? undefined : "files",
                  );
                }}
              >
                {t.files}
              </button>
              <button
                className={`quiet-button ${rightPanel === "runs" ? "active" : ""}`}
                onClick={() => {
                  if (view !== "workspace") setView("workspace");
                  setRightPanel((prev) =>
                    prev === "runs" ? undefined : "runs",
                  );
                }}
              >
                {currentRun ? (
                  <>
                    <span className="spinner" /> {t.running}
                  </>
                ) : (
                  t.runDetails
                )}
              </button>
              <button
                className={`quiet-button ${rightPanel === "artifacts" ? "active" : ""}`}
                onClick={() => {
                  if (view !== "workspace") setView("workspace");
                  setRightPanel((prev) =>
                    prev === "artifacts" ? undefined : "artifacts",
                  );
                }}
              >
                Artifacts
              </button>
            </div>
          </header>
          {(currentRun || approval) && (
            <RunStatusBar
              run={currentRun}
              approval={approval}
              t={t}
              onOpenRuns={() => {
                if (view !== "workspace") setView("workspace");
                setRightPanel("runs");
              }}
              onAbort={
                currentRun
                  ? () =>
                      void window.tsunami.request("abortRun", {
                        runId: currentRun.id,
                      })
                  : undefined
              }
            />
          )}
          {error && (
            <div className="error-banner">
              <span>!</span>
              {error}
              <button onClick={() => void refresh()}>{t.refresh}</button>
            </div>
          )}
          {approval && (
            <div className="approval-banner">
              <span>!</span>
              <div>
                <strong>{t.approval}</strong>
                <small>
                  {String(approval.payload.risk ?? approval.payload.tool ?? "")}
                </small>
              </div>
              <button
                className="secondary-button"
                onClick={() => void resolveApproval(false)}
              >
                {t.rejectRun}
              </button>
              <button
                className="primary-button"
                onClick={() => void resolveApproval(true)}
              >
                {t.approveRun}
              </button>
            </div>
          )}
          {view !== "workspace" ? (
            <AuxiliaryView
              view={view}
              snapshot={snapshot}
              t={t}
              language={language}
              setLanguage={setLanguage}
              theme={theme}
              setTheme={setTheme}
              appearanceConfig={appearanceConfig}
              setAppearanceConfig={setAppearanceConfig}
              permission={permission}
              setPermission={setPermission}
              onProvider={() => {
                setEditingProvider(undefined);
                setAddingToProvider(undefined);
                setShowProvider(true);
              }}
              onAddToProvider={(p) => {
                setEditingProvider(undefined);
                setAddingToProvider(p);
                setShowProvider(true);
              }}
              onEditProvider={(p) => {
                setEditingProvider(p);
                setAddingToProvider(undefined);
                setShowProvider(true);
              }}
              onDeleteProvider={deleteProvider}
              onSetActiveProvider={selectProvider}
              activeProviderId={activeProviderId}
              projectId={project?.id}
              session={session}
              onInstallPlugin={installPlugin}
              onTogglePlugin={togglePlugin}
              /* skills */
              onShowSkillInstall={() => setShowSkillInstall(true)}
              onUninstallSkill={uninstallSkill}
              onToggleSkill={toggleSkill}
              onDiagnoseSkill={diagnoseSkill}
              /* mcp */
              onShowMcpAdd={() => setShowMcpAdd(true)}
              onRemoveMcp={removeMcpServer}
              onToggleMcp={toggleMcpServer}
              onRefresh={refresh}
              onNavigate={(nextView) => setView(nextView)}
              oauthStatuses={oauthStatuses}
              onGoalRequest={async (method, params) => {
                const value = await window.tsunami.request(method, params);
                await refresh();
                return value;
              }}
              onRunSchedule={async (scheduleId) => {
                try {
                  await window.tsunami.request("runSchedule", { scheduleId });
                  await refresh();
                } catch (reason) {
                  setError(
                    reason instanceof Error ? reason.message : String(reason),
                  );
                }
              }}
            />
          ) : (
            <div className="workspace-body">
              <div className="conversation-column">
                {!project ? (
                  <Welcome
                    t={t}
                    onAdd={addProject}
                    onProvider={() => setShowProvider(true)}
                    hasProvider={Boolean(snapshot?.providers.length)}
                  />
                ) : (
                  <>
                    <section className="conversation-header">
                      <div>
                        <h1>{session?.title ?? t.newSession}</h1>
                        <p>{project.rootPath}</p>
                      </div>
                      <div className="conversation-header-modes">
                        <div className="header-mode-group">
                          <span className="header-mode-label">
                            {t.agentMode}
                          </span>
                          <div className="mode-segment">
                            <button
                              className={mode === "plan" ? "selected" : ""}
                              onClick={() => setMode("plan")}
                            >
                              {t.plan}
                            </button>
                            <button
                              className={mode === "execute" ? "selected" : ""}
                              onClick={() => setMode("execute")}
                            >
                              {t.execute}
                            </button>
                            <button
                              className={mode === "goal" ? "selected" : ""}
                              onClick={() => setMode("goal")}
                            >
                              {t.goal}
                            </button>
                          </div>
                        </div>
                      </div>
                    </section>
                    {activeDiffFile ? (
                      <DiffViewer
                        filePath={activeDiffFile}
                        isStaged={activeDiffStaged}
                        diffText={activeDiffContent}
                        language={language}
                        onClose={() => setActiveDiffFile(null)}
                        onStage={() => {
                          void window.tsunami
                            .request("gitStage", {
                              projectId: project?.id,
                              filePath: activeDiffFile,
                            })
                            .then(() => {
                              void refreshGitStatus();
                              void handleSelectDiffFile(activeDiffFile, true);
                            });
                        }}
                        onUnstage={() => {
                          void window.tsunami
                            .request("gitUnstage", {
                              projectId: project?.id,
                              filePath: activeDiffFile,
                            })
                            .then(() => {
                              void refreshGitStatus();
                              void handleSelectDiffFile(activeDiffFile, false);
                            });
                        }}
                        onDiscard={() => {
                          void window.tsunami
                            .request("gitDiscard", {
                              projectId: project?.id,
                              filePath: activeDiffFile,
                            })
                            .then(() => {
                              setActiveDiffFile(null);
                              void refreshGitStatus();
                            });
                        }}
                      />
                    ) : (
                      <>
                        <div className="conversation-scroll-wrapper">
                          <section
                            className="conversation-scroll"
                            ref={scrollContainerRef}
                          >
                            <div className="conversation-content">
                              {messages.length === 0 && (
                                <div className="empty-session">
                                  <div className="empty-orbit">◌</div>
                                  <h2>{t.emptySession}</h2>
                                  <p>{t.welcomeBody}</p>

                                  <div className="empty-session-context-picker">
                                    <div className="context-picker-title">
                                      <span>
                                        {language === "zh-CN"
                                          ? "会话上下文模式"
                                          : "Session Context Mode"}
                                      </span>
                                      <small>
                                        {language === "zh-CN"
                                          ? "开始对话后上下文模式将固定，不可中途更改"
                                          : "Context mode is locked once dialogue begins"}
                                      </small>
                                    </div>
                                    <div className="context-picker-cards">
                                      <button
                                        type="button"
                                        className={`context-picker-card ${currentContextMode === "native" ? "selected" : ""}`}
                                        onClick={() =>
                                          void selectContextMode("native")
                                        }
                                      >
                                        <div className="picker-card-header">
                                          <span className="picker-card-tag native">
                                            {t.contextModeNative}
                                          </span>
                                          {currentContextMode === "native" && (
                                            <span className="picker-card-check">
                                              ✓
                                            </span>
                                          )}
                                        </div>
                                        <strong>
                                          {language === "zh-CN"
                                            ? "原生上下文模式"
                                            : "Native Context"}
                                        </strong>
                                        <p>
                                          {language === "zh-CN"
                                            ? "标准完整上下文传输，保留全部历史对话。适用于常规任务与轻量对话。"
                                            : "Standard full context passing, preserving complete dialogue history."}
                                        </p>
                                      </button>
                                      <button
                                        type="button"
                                        className={`context-picker-card ${currentContextMode === "smooth" ? "selected" : ""}`}
                                        onClick={() =>
                                          void selectContextMode("smooth")
                                        }
                                      >
                                        <div className="picker-card-header">
                                          <span className="picker-card-tag smooth">
                                            {t.contextModeSmooth}
                                          </span>
                                          {currentContextMode === "smooth" && (
                                            <span className="picker-card-check">
                                              ✓
                                            </span>
                                          )}
                                        </div>
                                        <strong>
                                          {language === "zh-CN"
                                            ? "平滑上下文模式"
                                            : "Smooth Context"}
                                        </strong>
                                        <p>
                                          {language === "zh-CN"
                                            ? "智能渐进式压缩与平滑滑动窗口，防止超长会话溢出。适用于复杂、长效、多步骤工程。"
                                            : "Intelligent progressive compression and sliding window to prevent overflow."}
                                        </p>
                                      </button>
                                    </div>
                                  </div>

                                  <div className="suggestions">
                                    <button
                                      onClick={() =>
                                        setInput(
                                          language === "zh-CN"
                                            ? "分析这个项目的结构并告诉我从哪里开始。"
                                            : "Analyze this project and tell me where to start.",
                                        )
                                      }
                                    >
                                      {language === "zh-CN"
                                        ? "分析项目"
                                        : "Analyze project"}
                                    </button>
                                    <button
                                      onClick={() =>
                                        setInput(
                                          language === "zh-CN"
                                            ? "运行现有测试并修复第一个失败。"
                                            : "Run the existing tests and fix the first failure.",
                                        )
                                      }
                                    >
                                      {language === "zh-CN"
                                        ? "运行测试"
                                        : "Run tests"}
                                    </button>
                                  </div>
                                </div>
                              )}
                              {messages.map((message) => (
                                <MessageRow
                                  key={message.id}
                                  message={message}
                                  t={t}
                                />
                              ))}
                              {sessionEvents.map((event) => (
                                <EventRow
                                  key={event.eventId}
                                  event={event}
                                  t={t}
                                />
                              ))}
                              {currentRun && (
                                <div className="working-row">
                                  <span className="spinner" />
                                  <span>{t.running}</span>
                                  <button
                                    onClick={() =>
                                      void window.tsunami.request("abortRun", {
                                        runId: currentRun.id,
                                      })
                                    }
                                  >
                                    {t.stopped}
                                  </button>
                                </div>
                              )}
                              <div ref={messagesEndRef} style={{ height: 1 }} />
                            </div>
                          </section>
                          <TickScrollbar
                            containerRef={scrollContainerRef}
                            messages={messages}
                          />
                        </div>
                        <Composer
                          input={input}
                          setInput={setInput}
                          send={send}
                          mode={mode}
                          setMode={setMode}
                          permission={permission}
                          setPermission={setPermission}
                          t={t}
                          language={language}
                          contextReport={contextReport}
                          contextState={contextState}
                          onResetSmooth={
                            session?.contextMode === "smooth"
                              ? resetSmoothContext
                              : undefined
                          }
                          disabled={
                            !session ||
                            isAgentRunning ||
                            !snapshot?.providers.length
                          }
                          isAgentRunning={isAgentRunning}
                          onGoal={() => setShowGoal(true)}
                          onAttach={attachFile}
                          attachedFiles={attachedFiles}
                          providers={snapshot?.providers ?? []}
                          activeProviderId={activeProviderId}
                          onProviderChange={selectProvider}
                          onNavigate={(nextView) => setView(nextView)}
                        />
                      </>
                    )}
                  </>
                )}
              </div>
              {rightPanel &&
                (rightPanel === "artifacts" ? (
                  <ArtifactPanel
                    projectId={project?.id}
                    sessionId={session?.id}
                    onRequest={(method, params) =>
                      window.tsunami.request(method, params)
                    }
                  />
                ) : (
                  <ContextPanel
                    panel={rightPanel}
                    snapshot={snapshot}
                    project={project}
                    t={t}
                    language={language}
                    onClose={() => setRightPanel(undefined)}
                  />
                ))}
            </div>
          )}
        </main>
        {showProvider && (
          <ProviderDialog
            t={t}
            existing={editingProvider}
            source={addingToProvider}
            configuredModels={snapshot?.providers ?? []}
            onClose={() => {
              setShowProvider(false);
              setEditingProvider(undefined);
              setAddingToProvider(undefined);
            }}
            onSave={saveProvider}
            onOAuth={loginChatGpt}
            onOAuthCancel={cancelChatGpt}
            onOAuthLogout={logoutChatGpt}
            oauthStatuses={oauthStatuses}
            oauthDeviceCode={oauthDeviceCode}
          />
        )}
        {showGoal && (
          <GoalDialog
            t={t}
            onClose={() => setShowGoal(false)}
            onSave={createGoal}
            input={input}
            setInput={setInput}
          />
        )}
        {showSkillInstall && (
          <SkillInstallDialog
            t={t}
            onClose={() => setShowSkillInstall(false)}
            onInstall={installSkill}
          />
        )}
        {showMcpAdd && (
          <McpAddDialog
            t={t}
            onClose={() => setShowMcpAdd(false)}
            onAdd={addMcpServer}
          />
        )}
      </div>
    </div>
  );
}

/* ─── Welcome ─── */
function Welcome({
  t,
  onAdd,
  onProvider,
  hasProvider,
}: {
  t: Copy;
  onAdd: () => void;
  onProvider: () => void;
  hasProvider: boolean;
}) {
  const steps = getOnboardingStepStates(hasProvider);
  const stepCopy: Record<OnboardingStepId, { title: string; body: string }> = {
    provider: { title: t.setupProvider, body: t.setupProviderBody },
    project: { title: t.setupProject, body: t.setupProjectBody },
    "first-task": { title: t.setupFirstTask, body: t.setupFirstTaskBody },
  };

  return (
    <div className="welcome">
      <div className="welcome-symbol">T</div>
      <h1 style={{ fontSize: "clamp(22px, 3vw, 30px)", marginBottom: 8 }}>
        {t.setupTitle}
      </h1>
      <p>{t.setupBody}</p>
      <ol
        aria-label={t.setupTitle}
        style={{
          display: "grid",
          gap: 8,
          width: "min(560px, 100%)",
          margin: "24px 0 0",
          padding: 0,
          listStyle: "none",
          textAlign: "left",
        }}
      >
        {steps.map((step, index) => {
          const content = stepCopy[step.id];
          const isComplete = step.status === "complete";
          const isCurrent = step.status === "current";
          return (
            <li
              key={step.id}
              data-setup-step={step.id}
              data-setup-status={step.status}
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 10,
                padding: "10px 12px",
                border: "1px solid var(--line)",
                borderRadius: 9,
                background: isCurrent ? "var(--surface)" : "transparent",
              }}
            >
              <span
                aria-hidden="true"
                style={{
                  display: "grid",
                  placeItems: "center",
                  width: 22,
                  height: 22,
                  flexShrink: 0,
                  borderRadius: "50%",
                  background: isComplete
                    ? "var(--accent)"
                    : isCurrent
                      ? "var(--accent-soft)"
                      : "var(--surface-2)",
                  color: isComplete ? "#fff" : "var(--accent-strong)",
                  fontSize: 11,
                  fontWeight: 700,
                }}
              >
                {isComplete ? "✓" : index + 1}
              </span>
              <span style={{ display: "grid", gap: 3, minWidth: 0 }}>
                <strong style={{ fontSize: 12 }}>{content.title}</strong>
                <small style={{ color: "var(--muted)", lineHeight: 1.45 }}>
                  {content.body}
                </small>
                {step.id === "provider" && !hasProvider && (
                  <button
                    type="button"
                    className="secondary-button"
                    style={{ justifySelf: "start", marginTop: 4 }}
                    onClick={onProvider}
                  >
                    {t.configure}
                  </button>
                )}
                {step.id === "project" && (
                  <button
                    type="button"
                    className="primary-button"
                    style={{ justifySelf: "start", marginTop: 4 }}
                    onClick={onAdd}
                  >
                    ＋ {t.addProject}
                  </button>
                )}
                {step.id === "first-task" && (
                  <small style={{ color: "var(--soft)", marginTop: 2 }}>
                    {t.setupReadyHint}
                  </small>
                )}
              </span>
            </li>
          );
        })}
      </ol>
      <div className="welcome-note">
        <span className="host-dot ready" />
        {t.connectHint}
      </div>
    </div>
  );
}

/* ─── MessageRow ─── */
function MessageRow({
  message,
  t,
}: {
  message: AppSnapshot["messages"][number];
  t: Copy;
}) {
  const isUser = message.role === "user";
  return (
    <article
      id={`message-${message.id}`}
      data-message-id={message.id}
      data-role={message.role}
      className={`message-row ${message.role}`}
    >
      <div className="message-meta">
        <span className={`role-dot ${message.role}`} />
        <span className="role-name">
          {isUser
            ? t.you
            : message.role === "tool"
              ? `${t.tool}${message.toolName ? ` · ${message.toolName}` : ""}`
              : "TSUNAMI"}
        </span>
        <time>
          {new Date(message.createdAt).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          })}
        </time>
      </div>
      <div
        className={`message-body ${message.toolState ? `tool-${message.toolState}` : ""}`}
      >
        {message.toolState && (
          <span className="tool-state">{message.toolState}</span>
        )}
        {message.role === "tool" ? (
          <pre>{message.text}</pre>
        ) : (
          <MarkdownMessage content={message.text} />
        )}
      </div>
    </article>
  );
}

/* ─── EventRow ─── */
function RunStatusBar({
  run,
  approval,
  t,
  onOpenRuns,
  onAbort,
}: {
  run?: RunSummary;
  approval?: RunEvent;
  t: Copy;
  onOpenRuns: () => void;
  onAbort?: () => void;
}) {
  const waiting = run?.status === "waiting" || Boolean(approval);
  const status = waiting
    ? t.waiting
    : run?.status === "queued"
      ? t.running
      : t.running;
  return (
    <div
      className={`run-status-bar ${waiting ? "waiting" : "running"}`}
      role="status"
    >
      <span className="run-status-indicator" aria-hidden="true" />
      <strong>{status}</strong>
      {run?.model && <span className="run-status-meta">{run.model}</span>}
      {run?.tokens !== undefined && (
        <span className="run-status-meta">
          {run.tokens.toLocaleString()} tokens
        </span>
      )}
      {approval && (
        <span className="run-status-detail">
          {String(approval.payload.tool ?? t.approval)}
        </span>
      )}
      <span className="run-status-spacer" />
      <button type="button" className="run-status-action" onClick={onOpenRuns}>
        {t.runDetails}
      </button>
      {onAbort && !waiting && (
        <button
          type="button"
          className="run-status-action danger"
          onClick={onAbort}
        >
          {t.stopped}
        </button>
      )}
    </div>
  );
}

function EventRow({ event, t }: { event: RunEvent; t: Copy }) {
  const smoothEventLabels: Record<string, string> = {
    "context.smooth.triggered": t.contextSmoothTriggered,
    "context.smooth.summarized": t.contextSmoothSummarized,
    "context.smooth.failed": t.contextSmoothFailed,
    "context.smooth.skipped": t.contextSmoothSkipped,
    "context.smooth.discarded": t.contextSmoothDiscarded,
    "context.smooth.started": t.contextSmoothStarted,
  };
  const isSmoothEvent = event.type.startsWith("context.smooth.");
  if (
    !event.type.startsWith("tool.") &&
    event.type !== "approval.created" &&
    event.type !== "provider.status" &&
    !isSmoothEvent
  )
    return null;
  if (event.type === "context.smooth.skipped") return null;
  const payload = event.payload;
  return (
    <div className={`event-row ${event.type}`}>
      <span className="event-icon">
        {isSmoothEvent
          ? "≈"
          : event.type === "approval.created"
            ? "!"
            : event.type.startsWith("tool.")
              ? "▸"
              : "·"}
      </span>
      <span>
        {isSmoothEvent
          ? (smoothEventLabels[event.type] ?? t.contextTitle)
          : event.type === "approval.created"
            ? t.approval
            : `${t.tool} ${String(payload.tool ?? payload.status ?? "")}`}
      </span>
      <span className="event-detail">
        {typeof payload.result === "string"
          ? payload.result.slice(0, 120)
          : typeof payload.text === "string"
            ? payload.text.slice(0, 120)
            : typeof payload.detail === "string"
              ? payload.detail.slice(0, 120)
              : typeof payload.reason === "string"
                ? payload.reason
                : ""}
      </span>
    </div>
  );
}

/* ─── Composer ─── */
function Composer({
  input,
  setInput,
  send,
  mode,
  setMode,
  permission,
  setPermission,
  t,
  language,
  contextReport,
  contextState,
  onResetSmooth,
  disabled,
  isAgentRunning,
  onGoal,
  onAttach,
  attachedFiles,
  providers,
  activeProviderId,
  onProviderChange,
  onNavigate,
}: {
  input: string;
  setInput: (value: string) => void;
  send: () => Promise<void>;
  mode: AgentMode;
  setMode: (mode: AgentMode) => void;
  permission: PermissionMode;
  setPermission: (mode: PermissionMode) => void;
  t: Copy;
  language: Language;
  contextReport?: SessionContextReport;
  contextState: "loading" | "ready" | "empty";
  onResetSmooth?: () => Promise<void>;
  disabled: boolean;
  isAgentRunning?: boolean;
  onGoal: () => void;
  onAttach: () => Promise<void>;
  attachedFiles: string[];
  providers: ProviderConfig[];
  activeProviderId?: string;
  onProviderChange: (id: string) => void;
  onNavigate: (view: View) => void;
}) {
  const [showContextExpanded, setShowContextExpanded] = useState(false);
  /** Highlighted entry in the slash menu; reset whenever the query changes. */
  const [slashIndex, setSlashIndex] = useState(0);
  /** Set when a command is picked, so the menu does not immediately reopen. */
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const controlGroups = getComposerControlGroups(showAdvanced);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const slashQuery = parseSlashQuery(input);
  const slashMatches = useMemo(
    () => (slashQuery === undefined ? [] : filterSlashCommands(slashQuery)),
    [slashQuery],
  );
  const slashOpen =
    !slashDismissed &&
    !disabled &&
    !isAgentRunning &&
    slashQuery !== undefined &&
    slashMatches.length > 0;
  const activeSlash = slashOpen
    ? (slashMatches[Math.min(slashIndex, slashMatches.length - 1)] ?? undefined)
    : undefined;

  /** Keep the highlight in range as the query narrows the list. */
  useEffect(() => {
    setSlashIndex(0);
  }, [slashQuery]);

  const runSlashCommand = (command: SlashCommand): void => {
    // The command itself is the whole instruction, so the composer is cleared
    // rather than left holding a token the agent would receive as a prompt.
    setInput("");
    setSlashDismissed(true);
    setSlashIndex(0);
    switch (command.id) {
      case "goal":
        onGoal();
        break;
      case "plan":
        setMode("plan");
        break;
      case "execute":
        setMode("execute");
        break;
      case "attach":
        void onAttach();
        break;
      case "context":
        setShowContextExpanded(true);
        break;
      case "reset-context":
        void onResetSmooth?.();
        break;
      case "ask":
      case "auto":
      case "full":
      case "yolo":
        setPermission(command.id);
        break;
      default:
        // Every remaining command is a view in the navigate group.
        onNavigate(command.id as View);
        break;
    }
    textareaRef.current?.focus();
  };

  return (
    <div className="composer-wrap">
      {showContextExpanded && (
        <div className="context-meter-expanded-wrapper">
          <SessionContextMeter
            report={contextReport}
            state={contextState}
            t={t}
            language={language}
            onResetSmooth={onResetSmooth}
            onClose={() => setShowContextExpanded(false)}
          />
        </div>
      )}
      {slashOpen && (
        <div className="slash-menu" role="listbox" aria-label="Commands">
          {slashMatches.map((command, index) => (
            <button
              key={command.id}
              type="button"
              role="option"
              aria-selected={command.id === activeSlash?.id}
              className={
                command.id === activeSlash?.id
                  ? "slash-item active"
                  : "slash-item"
              }
              // The menu must not steal focus from the textarea before the
              // click lands, so selection happens on mouse down.
              onMouseDown={(event) => {
                event.preventDefault();
                runSlashCommand(command);
              }}
              onMouseEnter={() => setSlashIndex(index)}
            >
              <span className="slash-item-name">/{command.name}</span>
              <span className="slash-item-label">
                {command.label[language]}
              </span>
              <span className={"slash-item-group " + command.group}>
                {command.group}
              </span>
            </button>
          ))}
        </div>
      )}
      <div className="composer-row">
        <div className="composer">
          <textarea
            ref={textareaRef}
            value={input}
            onChange={(event) => {
              // Typing again re-opens the menu that a previous pick closed.
              setSlashDismissed(false);
              setInput(event.target.value);
            }}
            onKeyDown={(event) => {
              if (slashOpen) {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setSlashIndex((current) =>
                    slashMatches.length === 0
                      ? 0
                      : (current + 1) % slashMatches.length,
                  );
                  return;
                }
                if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setSlashIndex((current) =>
                    slashMatches.length === 0
                      ? 0
                      : (current - 1 + slashMatches.length) %
                        slashMatches.length,
                  );
                  return;
                }
                if (event.key === "Tab" && activeSlash) {
                  // Tab completes the token without running it, so "/go" can
                  // become "/goal" and stay editable.
                  event.preventDefault();
                  setInput(completeSlashInput(activeSlash));
                  return;
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  setSlashDismissed(true);
                  return;
                }
                if (
                  event.key === "Enter" &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing &&
                  activeSlash
                ) {
                  event.preventDefault();
                  runSlashCommand(activeSlash);
                  return;
                }
              }
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                if (isComposerSendDisabled(input, disabled, !!isAgentRunning))
                  return;
                void (mode === "goal" ? onGoal() : send());
              }
            }}
            placeholder={
              isAgentRunning
                ? `${t.running}…`
                : disabled
                  ? t.noProviderBody
                  : t.inputPlaceholder
            }
            rows={3}
          />
          <div className="composer-toolbar">
            <div className="toolbar-left">
              <button
                className="tool-button composer-advanced-toggle"
                type="button"
                aria-expanded={showAdvanced}
                aria-controls="composer-advanced-controls"
                onClick={() => setShowAdvanced((current) => !current)}
              >
                {t.composerAdvanced} {showAdvanced ? "⌃" : "⌄"}
              </button>
            </div>
            <button
              className={`send-button ${isAgentRunning ? "running-lock" : ""}`}
              onClick={() => void (mode === "goal" ? onGoal() : send())}
              disabled={isComposerSendDisabled(
                input,
                disabled,
                !!isAgentRunning,
              )}
              title={isAgentRunning ? t.running : undefined}
            >
              {isAgentRunning ? (
                <>
                  <span className="button-spinner" />
                  <span>{t.running}</span>
                </>
              ) : (
                <>
                  {t.send}
                  <span>↵</span>
                </>
              )}
            </button>
          </div>
          {controlGroups.advanced.length > 0 && (
            <div
              id="composer-advanced-controls"
              className="composer-toolbar composer-advanced-row"
              role="group"
              aria-label={t.composerAdvanced}
            >
              <div className="toolbar-left">
                <button
                  className="tool-button"
                  type="button"
                  onClick={() => void onAttach()}
                >
                  ＋ {t.attach}
                </button>
                <button className="tool-button" type="button">
                  @ {t.files}
                </button>
                <span className="toolbar-separator" />
                <select
                  value={mode}
                  onChange={(event) => setMode(event.target.value as AgentMode)}
                  aria-label="Mode"
                >
                  <option value="plan">{t.plan}</option>
                  <option value="execute">{t.execute}</option>
                  <option value="goal">{t.goal}</option>
                </select>
                <select
                  value={permission}
                  onChange={(event) =>
                    setPermission(event.target.value as PermissionMode)
                  }
                  aria-label="Permission"
                >
                  <option value="ask">{t.ask}</option>
                  <option value="auto">{t.auto}</option>
                  <option value="full">{t.full}</option>
                  <option value="yolo">{t.yolo}</option>
                </select>
                {providers.length > 0 && (
                  <>
                    <span className="toolbar-separator" />
                    <select
                      className="model-select-composer"
                      value={activeProviderId ?? ""}
                      onChange={(e) => onProviderChange(e.target.value)}
                      aria-label={t.selectModel}
                    >
                      {providers
                        .filter((p) => p.enabled)
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} · {p.modelId}
                          </option>
                        ))}
                    </select>
                  </>
                )}
              </div>
              <span
                className="composer-advanced-hint"
                style={{ color: "var(--soft)", fontSize: 10 }}
              >
                {t.composerAdvancedHint}
              </span>
            </div>
          )}
        </div>
        <ContextStripTrigger
          report={contextReport}
          state={contextState}
          isOpen={showContextExpanded}
          onToggle={() => setShowContextExpanded((prev) => !prev)}
          t={t}
          language={language}
        />
      </div>
      <div className="composer-hint">
        <span>/</span> {t.permission}
        {attachedFiles.length > 0 && (
          <span className="attachment-hint">
            {" "}
            · {t.attached}: {attachedFiles.length}
          </span>
        )}
      </div>
    </div>
  );
}

/* ─── Session context meter ─── */
type SessionContextPhase = "global" | "transition";

interface SessionContextCategories {
  system: number;
  user: number;
  tool: number;
  assistant: number;
  summary: number;
  /** Groups the most recent conversation content; overlaps the categories above. */
  slidingWindow: number;
}

interface SessionContextReport {
  sessionId: string;
  mode: ContextMode;
  phase?: SessionContextPhase;
  contextWindow: number | null;
  estimated: boolean;
  categories: SessionContextCategories;
  total: number;
  source: string;
}

/** Stacked categories. They are mutually exclusive, so they sum to the used context. */
const CONTEXT_STACK: (keyof SessionContextCategories)[] = [
  "system",
  "summary",
  "user",
  "tool",
  "assistant",
];

function contextNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function contextPhase(value: unknown): SessionContextPhase | undefined {
  return value === "global" || value === "transition" ? value : undefined;
}

/**
 * Validates the 'sessionContext' payload. Returns undefined when the host
 * answered with something unusable, which renders as 未统计 / Not measured.
 */
function normalizeSessionContext(
  value: unknown,
  fallbackSessionId: string,
): SessionContextReport | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const rawCategories = record.categories;
  if (!rawCategories || typeof rawCategories !== "object") return undefined;
  const categoryRecord = rawCategories as Record<string, unknown>;
  const mode =
    record.mode === "smooth"
      ? "smooth"
      : record.mode === "native"
        ? "native"
        : undefined;
  if (!mode) return undefined;
  const categories: SessionContextCategories = {
    system: contextNumber(categoryRecord.system) ?? 0,
    user: contextNumber(categoryRecord.user) ?? 0,
    tool: contextNumber(categoryRecord.tool) ?? 0,
    assistant: contextNumber(categoryRecord.assistant) ?? 0,
    summary: contextNumber(categoryRecord.summary) ?? 0,
    slidingWindow: contextNumber(categoryRecord.slidingWindow) ?? 0,
  };
  const stacked = CONTEXT_STACK.reduce((sum, key) => sum + categories[key], 0);
  if (stacked <= 0 && categories.slidingWindow <= 0) return undefined;
  const window = contextNumber(record.contextWindow);
  return {
    sessionId:
      typeof record.sessionId === "string"
        ? record.sessionId
        : fallbackSessionId,
    mode,
    phase: contextPhase(record.phase),
    contextWindow: window && window > 0 ? window : null,
    estimated: record.estimated === true,
    categories,
    total: contextNumber(record.total) ?? stacked,
    source: typeof record.source === "string" ? record.source : "",
  };
}

async function requestSessionContext(
  sessionId: string,
  providerId?: string,
): Promise<SessionContextReport | undefined> {
  const value = await window.tsunami.request("sessionContext", {
    sessionId,
    ...(providerId ? { providerId } : {}),
  });
  return normalizeSessionContext(value, sessionId);
}

function formatContextTokens(value: number, language: Language): string {
  return new Intl.NumberFormat(language === "zh-CN" ? "zh-CN" : "en-US", {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
}

/**
 * Fixed usage bar pinned directly above the composer. Categories are stacked,
 * the sliding window is drawn as an overlay, and no percentage is shown while
 * the context window size is unknown.
 */
function SessionContextMeter({
  report,
  state,
  t,
  language,
  onResetSmooth,
  onClose,
}: {
  report?: SessionContextReport;
  state: "loading" | "ready" | "empty";
  t: Copy;
  language: Language;
  onResetSmooth?: () => Promise<void>;
  onClose?: () => void;
}) {
  const [windowHovered, setWindowHovered] = useState(false);

  if (!report || state !== "ready")
    return (
      <section className="context-meter is-empty" aria-label={t.contextTitle}>
        <div className="context-meter-row">
          <span className="context-meter-title">{t.contextTitle}</span>
          <span className="context-meter-chip">
            {state === "loading" ? t.contextMeasuring : t.contextUnmeasured}
          </span>
          {state === "loading" ? (
            <span className="spinner" />
          ) : (
            <>
              <span className="context-meter-hint">
                {t.contextUnmeasuredHint}
              </span>
              {onResetSmooth && (
                <button
                  className="context-meter-reset"
                  title={t.contextResetHint}
                  onClick={() => void onResetSmooth()}
                >
                  {t.contextReset}
                </button>
              )}
            </>
          )}
          {onClose && (
            <button
              type="button"
              className="context-meter-close"
              onClick={onClose}
              title={t.contextCollapse}
              aria-label={t.contextCollapse}
            >
              ×
            </button>
          )}
        </div>
      </section>
    );

  const categories = report.categories;
  const labels: Record<string, string> = {
    system: t.contextSystem,
    summary: t.contextSummary,
    user: t.contextUser,
    tool: t.contextTool,
    assistant: t.contextAssistant,
  };
  /* slidingWindow overlaps the categories above, so it never enters `used`. */
  const stacked = CONTEXT_STACK.reduce((sum, key) => sum + categories[key], 0);
  const used = stacked > 0 ? stacked : report.total;
  const window = report.contextWindow;
  const base = window && window > 0 ? window : Math.max(used, 1);
  const percent =
    window && window > 0 && used > 0 ? (used / window) * 100 : undefined;
  const over = percent !== undefined && percent > 100;
  const approx = report.estimated ? "≈" : "";
  const format = (value: number) => formatContextTokens(value, language);
  const usage =
    percent === undefined
      ? `${approx}${format(used)} ${t.contextTokens} · ${t.contextUnknownWindow}`
      : `${approx}${percent.toFixed(percent < 10 ? 1 : 0)}% · ${approx}${format(used)} / ${format(window ?? 0)}`;
  const smooth = report.mode === "smooth";

  // Calculate sliding tokens:
  const activeTurns = categories.user + categories.tool + categories.assistant;
  const slidingTokens =
    categories.slidingWindow > 0
      ? categories.slidingWindow
      : smooth || categories.slidingWindow > 0
        ? activeTurns
        : 0;
  const showSlidingWindow =
    (smooth || categories.slidingWindow > 0) && base > 0;

  // Left position: starts after system prompt and compacted summary
  const beforeTokens = categories.system + categories.summary;
  const leftPercent = Math.min(97, Math.max(0, (beforeTokens / base) * 100));

  // Width of the sliding window:
  const rawWidthPercent = (slidingTokens / base) * 100;
  const minWidthPercent = used > 0 ? Math.min(4, 100 - leftPercent) : 4;
  const windowWidthPercent = Math.min(
    100 - leftPercent,
    Math.max(rawWidthPercent, minWidthPercent),
  );

  const badgeAlign =
    leftPercent < 15
      ? "align-left"
      : leftPercent + windowWidthPercent > 85
        ? "align-right"
        : "align-center";

  const phaseLabel = report.phase
    ? {
        global: t.contextPhaseGlobal,
        transition: t.contextPhaseTransition,
      }[report.phase]
    : undefined;

  /* Categories ordered cleanly matching the track from left to right */
  const legend: (keyof SessionContextCategories)[] = [
    "system",
    ...(smooth || categories.summary > 0 ? (["summary"] as const) : []),
    "user",
    "tool",
    "assistant",
  ];

  return (
    <section className="context-meter" aria-label={t.contextTitle}>
      <div className="context-meter-row">
        <span className="context-meter-title">{t.contextTitle}</span>
        <span className={`context-meter-mode ${report.mode}`}>
          {smooth ? t.contextModeSmooth : t.contextModeNative}
          {phaseLabel ? ` · ${phaseLabel}` : ""}
        </span>
        {/* An unavailable strategy is labelled rather than implied to be running. */}
        {!isRunnableContextMode(report.mode) && (
          <span className="context-meter-chip warn">
            {t.contextModeExperimental}
          </span>
        )}
        <span className="context-meter-usage">
          {t.contextUsed} {usage}
        </span>
        {report.estimated && (
          <span className="context-meter-chip">{t.contextEstimated}</span>
        )}
        {over && (
          <span className="context-meter-chip danger">{t.contextOverflow}</span>
        )}
        {report.source && (
          <span className="context-meter-source" title={t.contextWindowLabel}>
            {report.source}
          </span>
        )}
        {onClose && (
          <button
            type="button"
            className="context-meter-close"
            onClick={onClose}
            title={t.contextCollapse}
            aria-label={t.contextCollapse}
          >
            ×
          </button>
        )}
      </div>

      {/* Progress Bar Track Container with Real Sliding Window */}
      <div className="context-meter-track-container">
        <div
          className={`context-meter-track${window ? "" : " unknown-window"}${over ? " over" : ""}`}
          role={window ? "progressbar" : "img"}
          aria-label={`${t.contextTitle} ${usage}`}
          {...(window
            ? {
                "aria-valuenow": Math.min(used, window),
                "aria-valuemin": 0,
                "aria-valuemax": window,
              }
            : {})}
          title={`${t.contextUsed} ${approx}${format(used)} · total ${approx}${format(report.total)}`}
        >
          {CONTEXT_STACK.map((key) => {
            const value = categories[key];
            if (value <= 0) return null;
            return (
              <span
                key={key}
                className="context-meter-seg"
                style={{
                  width: `${(value / base) * 100}%`,
                  background: `var(--ctx-${key})`,
                }}
                title={`${labels[key] ?? key} ${approx}${format(value)}`}
              />
            );
          })}
        </div>

        {/* Real Physical Sliding Window on the Progress Bar */}
        {showSlidingWindow && (
          <div
            className={`sliding-window-frame ${windowHovered ? "is-hovered" : ""}`}
            style={{
              left: `${leftPercent}%`,
              width: `${windowWidthPercent}%`,
            }}
            onMouseEnter={() => setWindowHovered(true)}
            onMouseLeave={() => setWindowHovered(false)}
            title={`${t.contextSlidingWindow} ${approx}${format(slidingTokens)} · ${t.contextOverlay}`}
          >
            {/* Left Bracket Grip Handle */}
            <div className="sliding-window-handle left" aria-hidden="true">
              <span className="handle-bracket">[</span>
            </div>

            {/* Middle Glass Viewport with Diagonal Striped Shimmer */}
            <div className="sliding-window-body">
              <div className="sliding-window-shimmer" />
            </div>

            {/* Right Bracket Grip Handle */}
            <div className="sliding-window-handle right" aria-hidden="true">
              <span className="handle-bracket">]</span>
            </div>

            {/* Floating Top Badge with Arrow */}
            <div className={`sliding-window-badge ${badgeAlign}`}>
              <span className="sliding-window-badge-icon">⇋</span>
              <span className="sliding-window-badge-text">
                {t.contextSlidingWindow}
              </span>
              <span className="sliding-window-badge-tokens">
                {approx}
                {format(slidingTokens)}
              </span>
            </div>
          </div>
        )}
      </div>

      <div className="context-meter-legend">
        {legend.map((key) => (
          <span className="context-meter-legend-item" key={key}>
            <i
              className="context-meter-swatch"
              style={{ background: `var(--ctx-${key})` }}
            />
            {labels[key] ?? key}
            <b>
              {approx}
              {format(categories[key])}
            </b>
          </span>
        ))}
        {smooth && (
          <span className="context-meter-legend-item overlay">
            <i
              className="context-meter-swatch overlay"
              style={{ background: "var(--ctx-sliding)" }}
            />
            {t.contextSlidingWindow}
            <b>
              {approx}
              {format(slidingTokens)}
            </b>
            <em>{t.contextOverlay}</em>
          </span>
        )}
      </div>
      {smooth && <p className="context-meter-note">{t.contextOverlayNote}</p>}
    </section>
  );
}

/* ─── ContextStripTrigger (Slim vertical bar on composer's flank) ─── */
function ContextStripTrigger({
  report,
  state,
  isOpen,
  onToggle,
  t,
  language,
}: {
  report?: SessionContextReport;
  state: "loading" | "ready" | "empty";
  isOpen: boolean;
  onToggle: () => void;
  t: Copy;
  language: Language;
}) {
  const categories = report?.categories;
  const stacked = categories
    ? CONTEXT_STACK.reduce((sum, key) => sum + (categories[key] ?? 0), 0)
    : 0;
  const used = stacked > 0 ? stacked : (report?.total ?? 0);
  const window = report?.contextWindow;
  const percent =
    window && window > 0 && used > 0 ? (used / window) * 100 : undefined;
  const smooth = report?.mode === "smooth";
  const over = percent !== undefined && percent > 100;
  const approx = report?.estimated ? "≈" : "";
  const format = (value: number) => formatContextTokens(value, language);

  const displayPercent =
    percent !== undefined
      ? Math.min(100, Math.max(used > 0 ? 5 : 0, Math.round(percent)))
      : used > 0
        ? 12
        : 0;

  const percentLabel =
    state === "loading"
      ? "…"
      : percent !== undefined
        ? `${Math.min(999, Math.round(percent))}%`
        : used > 0
          ? `${format(used)}`
          : "0%";

  const tooltipTitle =
    percent !== undefined
      ? `${t.contextTitle} ${approx}${percent.toFixed(percent < 10 ? 1 : 0)}%`
      : `${t.contextTitle} ${approx}${format(used)}`;

  const tooltipSub =
    window && window > 0
      ? `${approx}${format(used)} / ${format(window)} tokens`
      : `${approx}${format(used)} tokens · ${t.contextUnknownWindow}`;

  return (
    <button
      type="button"
      className={`context-strip-trigger${isOpen ? " is-open" : ""}${smooth ? " is-smooth" : ""}${over ? " is-over" : ""}`}
      onClick={onToggle}
      aria-label={`${t.contextTitle}: ${tooltipTitle}`}
      aria-expanded={isOpen}
      title={`${tooltipTitle} (${tooltipSub}) · ${isOpen ? t.contextCollapse : t.contextExpand}`}
    >
      <div className="context-strip-icon" aria-hidden="true">
        {smooth ? "⇋" : "◈"}
      </div>

      <div className="context-strip-track" aria-hidden="true">
        <div
          className="context-strip-fill"
          style={{ height: `${displayPercent}%` }}
        />
        {smooth &&
          categories &&
          categories.slidingWindow > 0 &&
          percent !== undefined && (
            <div
              className="context-strip-sliding-indicator"
              style={{
                bottom: `${Math.max(0, Math.min(96, displayPercent - 4))}%`,
              }}
            />
          )}
      </div>

      <div className="context-strip-percent">{percentLabel}</div>

      <div className="context-strip-tooltip" role="tooltip">
        <div className="context-strip-tooltip-title">
          <span className="tooltip-icon">{smooth ? "⇋" : "◈"}</span>
          <span>{tooltipTitle}</span>
        </div>
        <div className="context-strip-tooltip-sub">{tooltipSub}</div>
        {smooth && (
          <div className="context-strip-tooltip-smooth">
            {t.contextModeSmooth}
            {categories && categories.slidingWindow > 0
              ? ` · ${t.contextSlidingWindow} ${approx}${format(categories.slidingWindow)}`
              : ""}
          </div>
        )}
        <div className="context-strip-tooltip-action">
          {isOpen ? `▲ ${t.contextCollapse}` : `▼ ${t.contextExpand}`}
        </div>
      </div>
    </button>
  );
}

/* ─── ContextPanel ─── */

function ContextPanel({
  panel,
  snapshot,
  project,
  t,
  language,
  onClose,
}: {
  panel: "changes" | "files" | "runs";
  snapshot?: AppSnapshot;
  project?: Project;
  t: Copy;
  language: Language;
  onClose: () => void;
}) {
  const [detail, setDetail] = useState<string>("");
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    let active = true;
    if (!project)
      return () => {
        active = false;
      };
    setLoading(true);
    const load = async () => {
      try {
        const value =
          panel === "files"
            ? await window.tsunami.request("listFiles", {
                projectId: project.id,
              })
            : panel === "changes"
              ? await window.tsunami.request("gitDiff", {
                  projectId: project.id,
                })
              : undefined;
        if (active)
          setDetail(
            typeof value === "string" ? value : JSON.stringify(value, null, 2),
          );
      } catch (reason) {
        if (active)
          setDetail(reason instanceof Error ? reason.message : String(reason));
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [panel, project]);
  return (
    <aside className="context-panel">
      <div className="panel-head">
        <strong>
          {panel === "changes"
            ? t.changes
            : panel === "files"
              ? t.files
              : t.runDetails}
        </strong>
        <button onClick={onClose}>×</button>
      </div>
      {panel === "runs" ? (
        <div className="panel-list">
          {snapshot?.runs.slice(0, 20).map((run) => (
            <div className="run-card" key={run.id}>
              <span className={`status-pill ${run.status}`} />
              <div>
                <strong>{run.status}</strong>
                <small>
                  {run.provider ?? "—"} · {run.model ?? "—"}
                </small>
              </div>
              <time>{new Date(run.startedAt).toLocaleTimeString()}</time>
            </div>
          ))}
          {(!snapshot?.runs || snapshot.runs.length === 0) && (
            <div className="panel-empty-text">
              <small>
                {language === "zh-CN" ? "暂无运行记录" : "No runs recorded"}
              </small>
            </div>
          )}
        </div>
      ) : (
        <div className="panel-body">
          <div className="panel-meta">
            <span className="panel-meta-icon">
              {panel === "files" ? "⌘" : "∆"}
            </span>
            <span className="panel-meta-path" title={project?.rootPath}>
              {project ? project.rootPath : t.noProject}
            </span>
          </div>
          {loading ? (
            <div className="panel-loading">
              <span className="spinner" />
            </div>
          ) : (
            <pre className="panel-output">{detail || t.noChanges}</pre>
          )}
        </div>
      )}
    </aside>
  );
}

/* ─── AuxiliaryView ─── */
function AuxiliaryView({
  view,
  snapshot,
  t,
  language,
  setLanguage,
  theme,
  setTheme,
  appearanceConfig,
  setAppearanceConfig,
  permission,
  setPermission,
  onProvider,
  onAddToProvider,
  onEditProvider,
  onDeleteProvider,
  onSetActiveProvider,
  activeProviderId,
  projectId,
  session,
  onInstallPlugin,
  onTogglePlugin,
  onShowSkillInstall,
  onUninstallSkill,
  onToggleSkill,
  onDiagnoseSkill,
  onShowMcpAdd,
  onRemoveMcp,
  onToggleMcp,
  onRefresh,
  onNavigate,
  oauthStatuses,
  onGoalRequest,
  onRunSchedule,
}: {
  view: View;
  snapshot?: AppSnapshot;
  t: Copy;
  language: Language;
  setLanguage: (language: Language) => void;
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  appearanceConfig: AppearanceConfig;
  setAppearanceConfig: (config: AppearanceConfig) => void;
  permission: PermissionMode;
  setPermission: (mode: PermissionMode) => void;
  onProvider: () => void;
  onAddToProvider: (p: ProviderConfig) => void;
  onEditProvider: (p: ProviderConfig) => void;
  onDeleteProvider: (id: string) => Promise<void>;
  onSetActiveProvider: (id: string) => void;
  activeProviderId?: string;
  projectId?: string;
  session?: Session;
  onInstallPlugin: () => Promise<void>;
  onTogglePlugin: (id: string, enabled: boolean) => Promise<void>;
  onShowSkillInstall: () => void;
  onUninstallSkill: (id: string) => Promise<void>;
  onToggleSkill: (id: string, enabled: boolean) => Promise<void>;
  onDiagnoseSkill: (id: string) => Promise<void>;
  onShowMcpAdd: () => void;
  onRemoveMcp: (id: string) => Promise<void>;
  onToggleMcp: (id: string, enabled: boolean) => Promise<void>;
  onRefresh: () => Promise<void>;
  onNavigate: (view: View) => void;
  oauthStatuses: Record<string, OAuthStatus>;
  onGoalRequest: (
    method:
      | "startGoal"
      | "pauseGoal"
      | "resumeGoal"
      | "cancelGoal"
      | "goalEvidence"
      | "completeGoal"
      | "attachGoalRun"
      | "recordGoalRunProgress"
      | "listGoalRuns",
    params: Record<string, unknown>,
  ) => Promise<unknown>;
  onRunSchedule: (scheduleId: string) => Promise<void>;
}) {
  const [scheduleInput, setScheduleInput] = useState("");
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [stats, setStats] = useState<RuntimeStats>();
  const [settingsTab, setSettingsTab] = useState<
    "appearance" | "models" | "general"
  >("appearance");
  useEffect(() => {
    if (view !== "stats") return;
    void window.tsunami
      .request("runtimeStats", projectId ? { projectId } : {})
      .then((value) => setStats(value as RuntimeStats));
  }, [projectId, view]);

  /* ─ Stats view ─ */
  if (view === "stats")
    return (
      <div className="aux-view">
        <div className="aux-head">
          <span className="eyebrow">TSUNAMI</span>
          <h1>{t.stats}</h1>
          <p>{t.connectHint}</p>
        </div>
        <div className="settings-grid">
          {[
            [t.running, stats?.runs ?? 0],
            [t.completed, stats?.succeeded ?? 0],
            [t.failed, stats?.failed ?? 0],
            [t.tool, stats?.toolEvents ?? 0],
            ["Tokens", stats?.tokens ?? 0],
            ["Duration (ms)", stats?.durationMs ?? 0],
            [t.approval, stats?.approvals ?? 0],
          ].map(([label, value]) => (
            <section className="settings-card" key={String(label)}>
              <h3>{String(label)}</h3>
              <strong className="stat-value">{String(value)}</strong>
            </section>
          ))}
        </div>
      </div>
    );

  /* ─ Settings view (with Appearance, Models, General tabs) ─ */
  if (view === "settings")
    return (
      <div className="aux-view settings-aux-view">
        <div className="aux-head">
          <span className="eyebrow">TSUNAMI</span>
          <h1>{t.settings}</h1>
          <p>{t.connectHint}</p>
        </div>

        {/* Settings Tab Bar */}
        <div className="settings-tabs-bar">
          <button
            type="button"
            className={`settings-tab-btn ${settingsTab === "appearance" ? "active" : ""}`}
            onClick={() => setSettingsTab("appearance")}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="tab-icon"
              aria-hidden="true"
            >
              <circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
              <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
              <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
              <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
              <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" />
            </svg>
            <span>{t.appearance}</span>
          </button>
          <button
            type="button"
            className={`settings-tab-btn ${settingsTab === "models" ? "active" : ""}`}
            onClick={() => setSettingsTab("models")}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="tab-icon"
              aria-hidden="true"
            >
              <rect x="4" y="4" width="16" height="16" rx="2" />
              <rect x="9" y="9" width="6" height="6" />
              <line x1="9" y1="1" x2="9" y2="4" />
              <line x1="15" y1="1" x2="15" y2="4" />
              <line x1="9" y1="20" x2="9" y2="23" />
              <line x1="15" y1="20" x2="15" y2="23" />
              <line x1="20" y1="9" x2="23" y2="9" />
              <line x1="20" y1="14" x2="23" y2="14" />
              <line x1="1" y1="9" x2="4" y2="9" />
              <line x1="1" y1="14" x2="4" y2="14" />
            </svg>
            <span>{t.models}</span>
          </button>
          <button
            type="button"
            className={`settings-tab-btn ${settingsTab === "general" ? "active" : ""}`}
            onClick={() => setSettingsTab("general")}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="tab-icon"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            <span>{t.general}</span>
          </button>
        </div>

        {settingsTab === "appearance" && (
          <AppearanceSettingsView
            theme={theme}
            setTheme={setTheme}
            config={appearanceConfig}
            onChangeConfig={setAppearanceConfig}
          />
        )}

        {settingsTab === "general" && (
          <div className="settings-grid">
            <section className="settings-card">
              <h3>{t.language}</h3>
              <div className="choice-row">
                <button
                  className={language === "zh-CN" ? "selected" : ""}
                  onClick={() => setLanguage("zh-CN")}
                >
                  {t.chinese}
                </button>
                <button
                  className={language === "en-US" ? "selected" : ""}
                  onClick={() => setLanguage("en-US")}
                >
                  {t.english}
                </button>
              </div>
            </section>
            <section className="settings-card">
              <h3>{t.permission}</h3>
              <div className="choice-row wrap">
                <button
                  className={permission === "ask" ? "selected" : ""}
                  onClick={() => setPermission("ask")}
                >
                  {t.ask}
                </button>
                <button
                  className={permission === "auto" ? "selected" : ""}
                  onClick={() => setPermission("auto")}
                >
                  {t.auto}
                </button>
                <button
                  className={permission === "full" ? "selected" : ""}
                  onClick={() => setPermission("full")}
                >
                  {t.full}
                </button>
                <button
                  className={permission === "yolo" ? "selected" : ""}
                  onClick={() => setPermission("yolo")}
                >
                  {t.yolo}
                </button>
              </div>
            </section>
            <section className="settings-card full-width settings-management">
              <h3>{language === "zh-CN" ? "管理" : "Management"}</h3>
              <div className="settings-management-links">
                <button onClick={() => onNavigate("skills")}>
                  {t.skills}
                  <small>{snapshot?.skills.length || 0}</small>
                </button>
                <button onClick={() => onNavigate("mcp")}>
                  {t.mcp}
                  <small>{snapshot?.mcpServers.length || 0}</small>
                </button>
                <button onClick={() => onNavigate("goals")}>
                  Goals
                  <small>{snapshot?.goals.length || 0}</small>
                </button>
                <button onClick={() => onNavigate("memory")}>Memory</button>
                <button onClick={() => onNavigate("browser")}>Browser</button>
                <button onClick={() => onNavigate("stats")}>{t.stats}</button>
                <button onClick={() => onNavigate("plugins")}>
                  {t.plugins}
                  <small>{snapshot?.plugins.length || 0}</small>
                </button>
              </div>
            </section>
          </div>
        )}

        {settingsTab === "models" && (
          <ModelManagement
            snapshot={snapshot}
            t={t}
            language={language}
            activeProviderId={activeProviderId}
            onProvider={onProvider}
            onAddToProvider={onAddToProvider}
            onEditProvider={onEditProvider}
            onDeleteProvider={onDeleteProvider}
            onSetActiveProvider={onSetActiveProvider}
            onRefresh={onRefresh}
            oauthStatuses={oauthStatuses}
          />
        )}
      </div>
    );

  /* ─ Skills view ─ */
  if (view === "skills")
    return (
      <div className="aux-view">
        <div className="aux-head">
          <span className="eyebrow">WORKSPACE</span>
          <h1>{t.skills}</h1>
          <p>
            {language === "zh-CN"
              ? "安装和管理 Skills。支持本地目录或固定 Git commit。"
              : "Install and manage Skills. Supports local directories or pinned Git commits."}
          </p>
        </div>
        <div className="automation-compose">
          <button className="primary-button" onClick={onShowSkillInstall}>
            ＋ {t.installSkill}
          </button>
          <button className="secondary-button" onClick={() => void onRefresh()}>
            {t.refresh}
          </button>
        </div>
        <div className="aux-list">
          {snapshot?.skills && snapshot.skills.length > 0 ? (
            snapshot.skills.map((skill) => (
              <div className="aux-item skill-item" key={skill.id}>
                <span className="aux-item-icon">✦</span>
                <div className="aux-item-body">
                  <strong>{skill.name}</strong>
                  <small>{skill.description || skill.path}</small>
                  <div className="skill-meta">
                    <span className={`tag ${skill.scope}`}>
                      {skill.scope === "global" ? t.global : t.project}
                    </span>
                    <span className={`tag ${skill.enabled ? "on" : "off"}`}>
                      {skill.enabled ? t.enabled : t.disabled}
                    </span>
                  </div>
                </div>
                <div className="aux-item-actions">
                  <button
                    className="quiet-button"
                    onClick={() => void onToggleSkill(skill.id, !skill.enabled)}
                  >
                    {skill.enabled ? t.disable : t.enable}
                  </button>
                  <button
                    className="quiet-button"
                    onClick={() => void onDiagnoseSkill(skill.id)}
                  >
                    {t.diagnose}
                  </button>
                  <button
                    className="quiet-button danger"
                    onClick={() => void onUninstallSkill(skill.id)}
                  >
                    {t.uninstallSkill}
                  </button>
                </div>
              </div>
            ))
          ) : (
            <div className="empty-card">
              <span>✦</span>
              <p>{t.noSkills}</p>
            </div>
          )}
        </div>
      </div>
    );

  /* ─ MCP view ─ */
  if (view === "mcp")
    return (
      <div className="aux-view">
        <div className="aux-head">
          <span className="eyebrow">WORKSPACE</span>
          <h1>{t.mcp}</h1>
          <p>
            {language === "zh-CN"
              ? "管理 Model Context Protocol 服务。支持 stdio、Streamable HTTP 和 SSE。"
              : "Manage Model Context Protocol servers. Supports stdio, Streamable HTTP, and SSE."}
          </p>
        </div>
        <McpSettings
          copy={localizedPanelCopy[language].mcp}
          servers={snapshot?.mcpServers ?? []}
          onRequest={(method, params) => window.tsunami.request(method, params)}
          onChanged={onRefresh}
        />
      </div>
    );

  if (view === "goals")
    return (
      <div className="aux-view">
        <GoalPanel
          copy={localizedPanelCopy[language].goals}
          goals={snapshot?.goals ?? []}
          projectId={projectId}
          onRequest={onGoalRequest}
          onMultiAgent={async (targetProjectId, tasks, permissionMode) =>
            window.tsunami.request("runMultiAgent", {
              projectId: targetProjectId,
              tasks: tasks.map((prompt) => ({ prompt })),
              permissionMode,
            })
          }
          onChanged={onRefresh}
        />
      </div>
    );

  if (view === "memory")
    return (
      <div className="aux-view">
        <MemoryPanel
          copy={localizedPanelCopy[language].memory}
          projectId={projectId}
          sessionId={session?.id}
          entries={snapshot?.memories}
          onRequest={(method, params) => window.tsunami.request(method, params)}
        />
      </div>
    );

  if (view === "browser")
    return (
      <div className="aux-view">
        <BrowserPanel
          copy={localizedPanelCopy[language].browser}
          onRequest={(method, params) => window.tsunami.request(method, params)}
        />
      </div>
    );

  /* ─ Generic views: automations and plugins ─ */
  const title =
    view === "automations"
      ? t.automations
      : view === "plugins"
        ? t.plugins
        : t.memory;
  const items =
    view === "automations"
      ? snapshot?.schedules
      : view === "plugins"
        ? snapshot?.plugins
        : [];
  async function createSchedule(): Promise<void> {
    if (!projectId || !scheduleInput.trim()) return;
    setScheduleBusy(true);
    try {
      await window.tsunami.request("createSchedule", {
        projectId,
        name: scheduleInput.trim().slice(0, 60),
        template: scheduleInput.trim(),
        intervalMs: 60 * 60 * 1000,
      });
      setScheduleInput("");
    } finally {
      setScheduleBusy(false);
    }
  }
  return (
    <div className="aux-view">
      <div className="aux-head">
        <span className="eyebrow">WORKSPACE</span>
        <h1>{title}</h1>
        <p>{view === "plugins" ? t.connectHint : t.connectHint}</p>
      </div>
      {view === "automations" && projectId && (
        <div className="automation-compose">
          <input
            value={scheduleInput}
            onChange={(event) => setScheduleInput(event.target.value)}
            placeholder={t.inputPlaceholder}
          />
          <button
            className="primary-button"
            disabled={scheduleBusy || !scheduleInput.trim()}
            onClick={() => void createSchedule()}
          >
            {t.schedule}
          </button>
        </div>
      )}
      {view === "plugins" && (
        <div className="automation-compose">
          <button
            className="primary-button"
            onClick={() => void onInstallPlugin()}
          >
            ＋ {t.installPlugin}
          </button>
        </div>
      )}
      {view === "automations" ? (
        <SchedulePanel
          copy={localizedPanelCopy[language].schedule}
          schedules={snapshot?.schedules ?? []}
          onRun={onRunSchedule}
          onRequest={(method, params) => window.tsunami.request(method, params)}
          onChanged={onRefresh}
        />
      ) : (
        <div className="aux-list">
          {items?.length ? (
            items.map((item) => (
              <div className="aux-item" key={(item as { id: string }).id}>
                <span className="aux-item-icon">◌</span>
                <div>
                  <strong>
                    {(
                      item as {
                        name?: string;
                        objective?: string;
                        key?: string;
                      }
                    ).name ??
                      (item as { objective?: string }).objective ??
                      (item as { key?: string }).key}
                  </strong>
                  <small>
                    {(
                      item as {
                        description?: string;
                        status?: string;
                        content?: string;
                      }
                    ).description ??
                      (item as { status?: string }).status ??
                      (item as { content?: string }).content}
                  </small>
                </div>
                {view === "plugins" && (
                  <button
                    className="secondary-button"
                    onClick={() =>
                      void onTogglePlugin(
                        String((item as { id: string }).id),
                        !(item as { enabled: boolean }).enabled,
                      )
                    }
                  >
                    {(item as { enabled: boolean }).enabled
                      ? t.disable
                      : t.enable}
                  </button>
                )}
              </div>
            ))
          ) : (
            <div className="empty-card">
              <span>◌</span>
              <p>{view === "plugins" ? t.installPlugin : t.connectHint}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ─── ProviderDialog (supports create + edit) ─── */
/** Smallest context window the Host accepts for a provider. */
const CONTEXT_WINDOW_MIN = 1024;

/**
 * Reads the optional context window field. An empty field means "unknown" and
 * is reported as undefined so the save can omit the key entirely, which keeps
 * whatever the user already stored for this provider.
 */
function contextWindowValue(input: string): number | undefined {
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value >= CONTEXT_WINDOW_MIN
    ? value
    : undefined;
}

function ProviderDialog({
  t,
  existing,
  source,
  configuredModels,
  onClose,
  onSave,
  onOAuth,
  onOAuthCancel,
  onOAuthLogout,
  oauthStatuses,
  oauthDeviceCode,
}: {
  t: Copy;
  existing?: ProviderConfig;
  source?: ProviderConfig;
  configuredModels: ProviderConfig[];
  onClose: () => void;
  onSave: (data: Record<string, unknown>) => Promise<void>;
  onOAuth: (
    method: "browser" | "device_code",
    credentialRef: string,
  ) => Promise<boolean>;
  onOAuthCancel: (credentialRef: string) => Promise<void>;
  onOAuthLogout: (credentialRef: string) => Promise<void>;
  oauthStatuses: Record<string, OAuthStatus>;
  oauthDeviceCode?: { userCode: string; verificationUri: string };
}) {
  const [showApiKey, setShowApiKey] = useState(false);
  const [useWebSocket, setUseWebSocket] = useState(false);
  const [modelsText, setModelsText] = useState(() => {
    if (existing?.modelId) return existing.modelId;
    if (source?.modelId) return source.modelId;
    return "gpt-6-sol\ncodex-auto-review\ngpt-6-astra\ngpt-5.5\ngpt-5.6-terra\ngpt-5.6-sol";
  });
  const [protocol, setProtocol] = useState<ProviderProtocol>(
    existing?.protocol ?? source?.protocol ?? "openai-responses",
  );
  const [name, setName] = useState(
    existing?.name ?? source?.name ?? "ravenhash",
  );
  const [baseUrl, setBaseUrl] = useState(
    existing?.baseUrl ?? source?.baseUrl ?? "https://ai.ravenhash.org/v1",
  );
  const [modelId, setModelId] = useState(
    existing?.modelId ?? (source ? "" : "gpt-6-sol"),
  );
  /* Kept as text so an empty field can mean "unknown" instead of 0. */
  const [contextWindowInput, setContextWindowInput] = useState(() => {
    const stored = existing?.contextWindow ?? source?.contextWindow;
    return stored ? String(stored) : "";
  });
  const [apiKey, setApiKey] = useState("");
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string>();
  const [oauthPending, setOauthPending] = useState(false);
  const cancelledOAuth = useRef(false);
  const isEdit = Boolean(existing);
  /**
   * Stable for this dialog's lifetime: the OAuth login and the save that
   * follows it must derive the same per-account credentialRef.
   */
  const [draftId] = useState(
    () => existing?.id ?? `provider-${crypto.randomUUID()}`,
  );
  /**
   * The first ChatGPT account keeps the shared default ref; any additional
   * account gets its own so logging in never overwrites the other's token.
   */
  const codexCredentialRef = useMemo(() => {
    if (existing?.credentialRef) return existing.credentialRef;
    if (source?.credentialRef) return source.credentialRef;
    const defaultTaken = configuredModels.some(
      (item) =>
        item.id !== draftId &&
        item.credentialRef === DEFAULT_CODEX_CREDENTIAL_REF,
    );
    return defaultTaken
      ? `${DEFAULT_CODEX_CREDENTIAL_REF}:${draftId}`
      : DEFAULT_CODEX_CREDENTIAL_REF;
  }, [existing, source, configuredModels, draftId]);
  const oauthStatus = oauthStatuses[codexCredentialRef];

  const parsedModelList = useMemo(() => {
    return modelsText
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  }, [modelsText]);

  const fetchModels = async () => {
    setModelsLoading(true);
    setModelsError(undefined);
    try {
      const models = (await window.tsunami.request(
        "listModels",
        source ||
          (existing &&
            existing.protocol === protocol &&
            existing.baseUrl === baseUrl &&
            !apiKey)
          ? { sourceProviderId: (source ?? existing)?.id }
          : { protocol, baseUrl, apiKey },
      )) as AvailableModel[];
      if (Array.isArray(models) && models.length > 0) {
        setModelsText(models.map((m) => m.id).join("\n"));
        setModelId(models[0]?.id || "");
      } else {
        setModelsError("未能从上游获取到模型列表");
      }
    } catch (reason) {
      setModelsError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setModelsLoading(false);
    }
  };

  const parsedContextWindow = contextWindowValue(contextWindowInput);
  const contextWindowInvalid =
    contextWindowInput.trim() !== "" && parsedContextWindow === undefined;

  const providerData = () => {
    const modelIds =
      parsedModelList.length > 0
        ? parsedModelList
        : [modelId.trim() || "gpt-6-sol"];
    const data: Record<string, unknown> = {
      id: draftId,
      ...(source ? { sourceProviderId: source.id } : {}),
      ...(protocol === "openai-codex"
        ? { credentialRef: codexCredentialRef }
        : {}),
      name: name.trim() || "ravenhash",
      protocol,
      baseUrl: baseUrl.trim(),
      modelId: modelIds[0]!,
      modelIds,
      apiKey: apiKey || undefined,
      tools: true,
      images: true,
      reasoning: protocol !== "openai-chat",
      parallelTools: true,
    };
    if (parsedContextWindow !== undefined)
      data.contextWindow = parsedContextWindow;
    return data;
  };

  const connectOAuth = async (method: "browser" | "device_code") => {
    cancelledOAuth.current = false;
    setOauthPending(true);
    try {
      if (
        (await onOAuth(method, codexCredentialRef)) &&
        !cancelledOAuth.current
      )
        await onSave(providerData());
    } finally {
      setOauthPending(false);
    }
  };

  const closeDialog = () => {
    cancelledOAuth.current = true;
    if (oauthPending) void onOAuthCancel(codexCredentialRef);
    onClose();
  };

  const cancelOAuth = () => {
    cancelledOAuth.current = true;
    void onOAuthCancel(codexCredentialRef);
  };

  return (
    <div className="modal-backdrop">
      <div className="modal provider-config-modal">
        <div className="modal-head">
          <div>
            <span className="eyebrow">MODEL CONNECTION</span>
            <h2>{isEdit ? t.editModel : t.configure}</h2>
          </div>
          <button onClick={closeDialog}>×</button>
        </div>

        {/* 1. API Key Input with Eye Toggle */}
        {protocol !== "openai-codex" && !source && (
          <div className="provider-form-item">
            <label className="provider-form-label">{t.apiKey}</label>
            <div className="input-eye-wrap">
              <input
                type={showApiKey ? "text" : "password"}
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder="sk-••••••••••••••••••••••••••••••••"
              />
              <button
                type="button"
                className="eye-btn-icon"
                onClick={() => setShowApiKey(!showApiKey)}
                title={showApiKey ? "隐藏" : "显示"}
              >
                {showApiKey ? (
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
                    <line x1="1" y1="1" x2="23" y2="23" />
                  </svg>
                ) : (
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                )}
              </button>
            </div>
          </div>
        )}

        {/* 2. Base URL */}
        <div className="provider-form-item">
          <label className="provider-form-label">{t.baseUrl}</label>
          <input
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
            placeholder="https://ai.ravenhash.org/v1"
            readOnly={protocol === "openai-codex" || Boolean(source)}
          />
        </div>

        {/* 3. Protocol Capability Segmented Control */}
        <div className="provider-form-item">
          <label className="provider-form-label">协议能力</label>
          <div className="protocol-segmented">
            <button
              type="button"
              className={`protocol-pill ${protocol === "openai-responses" ? "active" : ""}`}
              onClick={() => {
                setProtocol("openai-responses");
                if (!isEdit) setName("ravenhash");
              }}
            >
              Responses 原生
            </button>
            <button
              type="button"
              className={`protocol-pill ${protocol === "openai-chat" ? "active" : ""}`}
              onClick={() => {
                setProtocol("openai-chat");
                if (!isEdit) setName("OpenAI Chat");
              }}
            >
              Chat Completions 协议
            </button>
            <button
              type="button"
              className={`protocol-pill ${protocol === "anthropic" ? "active" : ""}`}
              onClick={() => {
                setProtocol("anthropic");
                if (!isEdit) setName("Anthropic");
                setBaseUrl("https://api.anthropic.com");
              }}
            >
              Anthropic
            </button>
            <button
              type="button"
              className={`protocol-pill ${protocol === "openai-codex" ? "active" : ""}`}
              onClick={() => {
                setProtocol("openai-codex");
                if (!isEdit) {
                  const existingCodexCount = configuredModels.filter(
                    (p) => p.protocol === "openai-codex",
                  ).length;
                  setName(
                    existingCodexCount > 0
                      ? `ChatGPT / Codex ${existingCodexCount + 1}`
                      : "ChatGPT / Codex",
                  );
                  setModelsText("gpt-5-codex\ngpt-4o\ngpt-4o-mini");
                }
                setBaseUrl("https://chatgpt.com/backend-api");
              }}
            >
              ChatGPT OAuth
            </button>
          </div>
        </div>

        {/* 4. WebSocket Transmission Switch Card */}
        {protocol.startsWith("openai") && (
          <div className="websocket-card-item">
            <div className="websocket-text">
              <strong>允许 {name || "供应商"} 使用 Responses WebSocket</strong>
              <p>
                仅在供应商明确支持 Responses WebSocket 时开启；连接方式可通过
                Codex 或代理服务日志确认。
              </p>
            </div>
            <label className="toggle-switch-ui">
              <input
                type="checkbox"
                checked={useWebSocket}
                onChange={(e) => setUseWebSocket(e.target.checked)}
              />
              <span className="switch-slider-round" />
            </label>
          </div>
        )}

        {/* 5. Provider Name (Optional) */}
        <div className="provider-form-item">
          <label className="provider-form-label">
            供应商名称（自动保存时使用，可选）
          </label>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="ravenhash"
            readOnly={Boolean(source)}
          />
        </div>

        {/* 6. Models Batch Textarea Box */}
        <div className="models-box-card">
          <div className="models-box-head">
            <strong>模型列表</strong>
            <span className="models-pill-badge">
              {parsedModelList.length} 个模型
            </span>
          </div>
          <textarea
            className="models-batch-textarea"
            rows={7}
            value={modelsText}
            onChange={(e) => {
              setModelsText(e.target.value);
              const first = e.target.value.split("\n")[0]?.trim();
              if (first) setModelId(first);
            }}
            placeholder={
              "gpt-6-sol\ncodex-auto-review\ngpt-6-astra\ngpt-5.5\ngpt-5.6-terra\ngpt-5.6-sol"
            }
          />
          <div className="models-box-bottom">
            <span className="models-box-caption">
              上游结果仅填入当前草稿，可在保存前删除、补充或调整模型。
            </span>
            <button
              type="button"
              className="fetch-upstream-action-btn"
              disabled={modelsLoading}
              onClick={() => void fetchModels()}
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className={modelsLoading ? "spinning" : ""}
                aria-hidden="true"
              >
                <polyline points="23 4 23 10 17 10" />
                <polyline points="1 20 1 14 7 14" />
                <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
              </svg>
              <span>{modelsLoading ? "获取中..." : "从上游获取"}</span>
            </button>
          </div>
          {modelsError && (
            <p className="model-discovery-error" role="alert">
              {modelsError}
            </p>
          )}
        </div>

        {/* 7. Context Window (Optional) */}
        <div className="provider-form-item">
          <label className="provider-form-label">
            {t.contextWindowLabel} (可选)
          </label>
          <input
            type="number"
            min={CONTEXT_WINDOW_MIN}
            step={CONTEXT_WINDOW_MIN}
            inputMode="numeric"
            value={contextWindowInput}
            placeholder={t.contextWindowUnknown}
            aria-invalid={contextWindowInvalid}
            onChange={(event) => setContextWindowInput(event.target.value)}
          />
        </div>

        {/* 8. OAuth Controls (if OpenAI Codex selected) */}
        {protocol === "openai-codex" && (
          <div className="oauth-controls">
            <p className="oauth-status">
              {oauthStatus?.authorized
                ? `${t.chatgptConnected}${oauthStatus.accountId ? ` · ${oauthStatus.accountId}` : ""}`
                : oauthStatus?.state === "expired"
                  ? t.chatgptRefreshable
                  : oauthStatus?.available === false
                    ? t.chatgptUnavailable
                    : t.chatgptDisconnected}
            </p>
            {oauthDeviceCode && (
              <div className="oauth-device-code">
                <code>{oauthDeviceCode.userCode}</code>
                <button
                  className="quiet-button"
                  type="button"
                  onClick={() =>
                    void window.tsunami.openExternal(
                      oauthDeviceCode.verificationUri,
                    )
                  }
                >
                  {t.chatgptOpenVerification}
                </button>
              </div>
            )}
            <div className="oauth-actions">
              <button
                className="secondary-button oauth-button"
                type="button"
                disabled={oauthPending || oauthStatus?.available === false}
                onClick={() => void connectOAuth("browser")}
              >
                {t.chatgptLogin}
              </button>
              <button
                className="secondary-button oauth-button"
                type="button"
                disabled={oauthPending || oauthStatus?.available === false}
                onClick={() => void connectOAuth("device_code")}
              >
                {t.chatgptDeviceLogin}
              </button>
              {oauthStatus?.authorized && (
                <button
                  className="quiet-button danger"
                  type="button"
                  disabled={oauthPending}
                  onClick={() => void onOAuthLogout(codexCredentialRef)}
                >
                  {t.chatgptLogout}
                </button>
              )}
              {oauthPending && (
                <button
                  className="quiet-button"
                  type="button"
                  onClick={cancelOAuth}
                >
                  {t.chatgptCancel}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Modal Actions */}
        <div className="modal-actions">
          <button className="secondary-button" onClick={closeDialog}>
            {t.cancel}
          </button>
          <button
            className="primary-button"
            disabled={
              oauthPending ||
              contextWindowInvalid ||
              parsedModelList.length === 0 ||
              (protocol === "openai-codex" &&
                !oauthStatus?.authorized &&
                oauthStatus?.state !== "expired")
            }
            onClick={() => void onSave(providerData())}
          >
            {t.save}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─── GoalDialog ─── */
function GoalDialog({
  t,
  onClose,
  onSave,
  input,
  setInput,
}: {
  t: Copy;
  onClose: () => void;
  onSave: () => Promise<void>;
  input: string;
  setInput: (value: string) => void;
}) {
  return (
    <div className="modal-backdrop">
      <div className="modal">
        <div className="modal-head">
          <div>
            <span className="eyebrow">GOAL</span>
            <h2>{t.createGoal}</h2>
          </div>
          <button onClick={onClose}>×</button>
        </div>
        <textarea
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder={t.goalPlaceholder}
          rows={5}
        />
        <div className="modal-actions">
          <button className="secondary-button" onClick={onClose}>
            {t.cancel}
          </button>
          <button
            className="primary-button"
            onClick={() => void onSave()}
            disabled={!input.trim()}
          >
            {t.createGoal}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─── SkillInstallDialog ─── */
function SkillInstallDialog({
  t,
  onClose,
  onInstall,
}: {
  t: Copy;
  onClose: () => void;
  onInstall: (data: { source: string; scope: string }) => Promise<void>;
}) {
  const [source, setSource] = useState("");
  const [scope, setScope] = useState<"global" | "project">("project");
  return (
    <div className="modal-backdrop">
      <div className="modal">
        <div className="modal-head">
          <div>
            <span className="eyebrow">SKILL</span>
            <h2>{t.installSkill}</h2>
          </div>
          <button onClick={onClose}>×</button>
        </div>
        <label>
          {t.skillPath}
          <input
            value={source}
            onChange={(e) => setSource(e.target.value)}
            placeholder="C:\\skills\\my-skill  or  https://github.com/…@commit"
          />
        </label>
        <label>
          {t.skillScope}
          <div className="choice-row" style={{ marginTop: 4 }}>
            <button
              className={scope === "project" ? "selected" : ""}
              onClick={() => setScope("project")}
            >
              {t.project}
            </button>
            <button
              className={scope === "global" ? "selected" : ""}
              onClick={() => setScope("global")}
            >
              {t.global}
            </button>
          </div>
        </label>
        <div className="modal-actions">
          <button className="secondary-button" onClick={onClose}>
            {t.cancel}
          </button>
          <button
            className="primary-button"
            disabled={!source.trim()}
            onClick={() => void onInstall({ source: source.trim(), scope })}
          >
            {t.installSkill}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─── McpAddDialog ─── */
function McpAddDialog({
  t,
  onClose,
  onAdd,
}: {
  t: Copy;
  onClose: () => void;
  onAdd: (data: {
    name: string;
    transport: string;
    command: string;
  }) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<
    "stdio" | "streamable-http" | "sse"
  >("stdio");
  const [command, setCommand] = useState("");
  return (
    <div className="modal-backdrop">
      <div className="modal">
        <div className="modal-head">
          <div>
            <span className="eyebrow">MCP SERVER</span>
            <h2>{t.addMcp}</h2>
          </div>
          <button onClick={onClose}>×</button>
        </div>
        <label>
          {t.mcpName}
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="my-server"
          />
        </label>
        <label>
          {t.mcpTransport}
          <select
            value={transport}
            onChange={(e) =>
              setTransport(
                e.target.value as "stdio" | "streamable-http" | "sse",
              )
            }
          >
            <option value="stdio">stdio</option>
            <option value="streamable-http">Streamable HTTP</option>
            <option value="sse">SSE</option>
          </select>
        </label>
        <label>
          {t.mcpCommand}
          <input
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder={
              transport === "stdio"
                ? "npx -y @modelcontextprotocol/server-filesystem …"
                : "http://localhost:8080/mcp"
            }
          />
        </label>
        <div className="modal-actions">
          <button className="secondary-button" onClick={onClose}>
            {t.cancel}
          </button>
          <button
            className="primary-button"
            disabled={!name.trim() || !command.trim()}
            onClick={() =>
              void onAdd({
                name: name.trim(),
                transport,
                command: command.trim(),
              })
            }
          >
            {t.addMcp}
          </button>
        </div>
      </div>
    </div>
  );
}
