import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  parseVaultToolsConfig,
  serializeVaultToolsConfig,
  type VaultToolsConfig,
} from "../runtime/vault-tools.js";
import type {
  AgentMode,
  AppSnapshot,
  AvailableModel,
  ComposerAttachment,
  Language,
  Message,
  PermissionMode,
  Project,
  ProviderConfig,
  ProviderProtocol,
  RunChange,
  RunEvent,
  RunSummary,
  RuntimeStats,
  Session,
  SessionMetaPatch,
  ThemeMode,
  ThinkingLevel,
  ToolState,
} from "../shared/contracts.js";
import {
  type ContextMode,
  isContextMode,
  isRunnableContextMode,
  normalizeThinkingLevel,
  PRODUCT,
} from "../shared/contracts.js";
import { explainProviderError } from "../shared/provider-error.js";
import { providerRevision } from "../shared/provider-revision.js";
import type { SciSolveReportListItem } from "../shared/sci-report-contracts.js";
import {
  reportOfSession,
  reportStatusLabel,
  reportStatusMark,
} from "../shared/sci-report-labels.js";
import {
  type AppearanceConfig,
  AppearanceSettingsView,
  applyAppearanceToDom,
  DEFAULT_APPEARANCE_CONFIG,
  normalizeAppearanceConfig,
} from "./AppearanceSettings";
import { AppIcon, type AppIconName } from "./AppIcons";
import { ApprovalCenter } from "./ApprovalCenter";
import type { ArtifactPanelCopy } from "./ArtifactPanel";
import { isNearBottom, reduceApprovals, removeApproval } from "./approvalQueue";
import { BrowserPanel, type BrowserPanelCopy } from "./BrowserPanel";
import {
  branchBodySha256,
  clearPendingBranch,
  type PendingBranch,
  parseForkTarget,
  persistPendingBranch,
  readPendingBranch,
  readPendingBranches,
} from "./branchOperations";
import { CollaborationPanel } from "./CollaborationPanel";
import { CommandPalette } from "./CommandPalette";
import {
  bytesToBase64,
  imageFiles,
  pushHistory,
  stepHistory,
} from "./composerInput";
import { isImeComposingKeyEvent } from "./composition";
import { groupTranscript } from "./conversation";
import { GoalDialog, McpAddDialog, SkillInstallDialog } from "./dialogs";
import {
  type DockFocusHint,
  formatRevealReason,
  type PanelActivityState,
  readAutoFollowPreference,
  resolveDockReveal,
  shouldAutoSwitchDockPanel,
  writeAutoFollowPreference,
} from "./dockOrchestrator";
import { ExecutionPolicyBar } from "./ExecutionPolicyBar";
import { formatDuration, formatTokens } from "./format";
import { GoalPanel, type GoalPanelCopy } from "./GoalPanel";
import { parseGitStatus } from "./gitUtils";
import { HostStatusBanner, useHostInterruption } from "./HostStatusBanner";
import { MaintenanceSettings } from "./MaintenanceSettings";
import { MarkdownMessage } from "./MarkdownMessage";
import { McpSettings, type McpSettingsCopy } from "./McpSettings";
import { MemoryDashboard } from "./MemoryDashboard";
import type { MemoryPanelCopy } from "./MemoryPanel";
import { MessageContentReader } from "./MessageContentReader";
import { MessageQueuePanel } from "./MessageQueuePanel";
import { ModelManagement } from "./ModelManagement";
import { ModelPicker } from "./ModelPicker";
import { applyMention, parseMentionQuery } from "./mentions";
import {
  createLockedMessageSubmission,
  type MessageSubmission,
  readMessageSubmissions,
  removeMessageSubmission,
  UnconfirmedSubmissionError,
} from "./messageSubmissions";
import { INITIAL_WINDOW, WINDOW_PAGE, windowMessages } from "./messageWindow";
import { PluginAvailabilityControls } from "./PluginAvailabilityControls.js";
import { RightDock } from "./RightDock";
import { type RewindResult, rewindQuestion } from "./rewind";
import {
  DOCK_MIN_WIDTH,
  type DockPanelId,
  dockMaxWidth,
  normalizeDockPanel,
} from "./rightDockState";
import { SchedulePanel, type SchedulePanelCopy } from "./SchedulePanel";
import { DiffViewer, SourceControlView } from "./SourceControlView";
import {
  InlineSciToolResult,
  parseInlineSciResult,
} from "./sci/InlineSciToolResult";
import { LoadFailure } from "./sci/LoadFailure";
import { useLoaded } from "./sci/libraryData";
import { markTaskEnded } from "./sci/libraryTasks";
import { Tex } from "./sci/ReportPanel";
import { SciKernelSettings } from "./sci/SciKernelSettings";
import { useSessionDrafts } from "./sessionDrafts";
import {
  completeSlashInput,
  filterSlashCommands,
  parseModePrompt,
  parseSlashQuery,
  parseSwarmPrompt,
  type SlashCommand,
} from "./slashCommands";
import {
  isBufferedEvent,
  reduceStreaming,
  type StreamingText,
  streamingForSession,
} from "./streaming";
import { TaskWorkflowNav } from "./TaskWorkflowNav";
import { TickScrollbar } from "./TickScrollbar";
import { parseToolCall, type ToolCallView } from "./toolCards";
import { UnconfirmedSubmissionPanel } from "./UnconfirmedSubmissionPanel";
import {
  ConfirmDialog,
  EmptyState,
  SegmentedControl,
  Select,
  Switch,
  useConfirm,
  useModalDialog,
} from "./ui";
import { ContextMenu, type ContextMenuItem } from "./ui/ContextMenu";
import {
  type OperationState,
  type RequestFailure,
  RequestFailureBanner,
} from "./ui/RequestFailureBanner";
import {
  describeFailure,
  failureOutcome,
  failureReason,
  operationMetadata,
  TechnicalErrorDetails,
} from "./ui/TechnicalErrorDetails";
import { useMentions } from "./useMentions";
import { type HistoryRequest, useSessionHistory } from "./useSessionHistory";
import type { VaultGraphPanelCopy } from "./VaultGraphPanel";
import type { WorkstationPanelCopy } from "./WorkstationPanel";
import { recoverApprovals } from "./workspaceRecovery";
import { resolveWorkspaceSelection } from "./workspaceState";

const copy = {
  "zh-CN": {
    brand: "TSUNAMI Sci",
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
    themeStudio: "主题编辑器",
    general: "常规",
    welcome: "让科学推导、文献溯源与数值绘图皆可验证",
    welcomeBody:
      "连接模型并选择研究工作区，TSUNAMI Sci 将为你自动协同符号/数值计算、交互式科学绘图、三通道文献路由与人工签核审计。",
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
    thinkingLevel: "思考强度",
    thinkingLevelHint:
      "调节模型推理思考深度（透传给引擎 --thinking，下一轮回复立即生效）",
    thinkingAuto: "思考: 默认",
    thinkingOff: "思考: 关",
    thinkingMinimal: "思考: 极低",
    thinkingLow: "思考: 低",
    thinkingMedium: "思考: 中",
    thinkingHigh: "思考: 高",
    thinkingXHigh: "思考: 极高",
    thinkingMax: "思考: 最大",
    addProject: "添加项目",
    openProject: "打开项目",
    noProject: "还没有项目",
    noProjectBody: "从一个本地 Git 或普通文件夹开始。",
    noProvider: "还没有模型连接",
    noProviderBody: "使用 API Key 或本地兼容端点；凭据仅由后台持有。",
    configure: "配置模型",
    inputPlaceholder: "描述要完成的工作…",
    send: "发送",
    plan: "规划",
    execute: "执行",
    solve: "解题报告",
    goal: "目标",
    ask: "人工审批",
    auto: "自动审批",
    full: "完全权限",
    yolo: "YOLO（免确认）",
    changes: "变更",
    files: "文件",
    runDetails: "运行详情",
    artifacts: "工件",
    emptySession: "开始你的科学研究会话",
    hostReady: "后台已连接",
    automationsHint: "按计划运行模板任务；新建后需要先完成配置才会启用。",
    mcpHint: "连接 MCP 服务器，为 agent 提供工具、资源与提示。",
    skillsHint: "管理项目与全局技能，可单独启用或停用。",
    pluginsHint: "安装并启用本地插件；权限由插件清单声明。",
    statsHint: "当前工作区的运行统计，数据来自 Host 事件汇总。",
    statTokens: "Token 用量",
    statDurationMs: "总耗时（毫秒）",
    statsUnavailable: "统计不可用",
    statsLoading: "正在读取统计…",
    statUnknown: "—",
    modelsFetchFailed: "未能从上游获取到模型列表",
    hideValue: "隐藏",
    showValue: "显示",
    protocolCapability: "协议能力",
    protocolNative: "Responses 原生",
    protocolChat: "Chat Completions 协议",
    providerNameOptional: "供应商名称（自动保存时使用，可选）",
    providerNamePlaceholder: "例如：openai-compatible",
    modelList: "模型列表",
    modelsUnit: "个模型",
    upstreamDraftHint:
      "上游结果仅填入当前草稿，可在保存前删除、补充或调整模型。",
    fetching: "获取中…",
    fromUpstream: "从上游获取",
    optionalSuffix: "（可选）",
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
    queued: "排队中",
    waiting: "等待审批",
    completed: "已完成",
    failed: "失败",
    stopped: "已停止",
    stopTask: "停止当前任务",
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
    close: "关闭",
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
    backToWorkspace: "返回对话",
    back: "返回",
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
    brand: "TSUNAMI Sci",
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
    themeStudio: "Theme Studio",
    general: "General",
    welcome: "Verifiable scientific derivation, literature routing & plotting",
    welcomeBody:
      "Connect a model and pick a research workspace to orchestrate symbolic/numeric computing, interactive scientific plotting, 3-channel literature routing, and human sign-off.",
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
    thinkingLevel: "Thinking effort",
    thinkingLevelHint:
      "Adjust model reasoning depth (forwarded to Engine via --thinking on the next turn)",
    thinkingAuto: "Think: Auto",
    thinkingOff: "Think: Off",
    thinkingMinimal: "Think: Minimal",
    thinkingLow: "Think: Low",
    thinkingMedium: "Think: Medium",
    thinkingHigh: "Think: High",
    thinkingXHigh: "Think: XHigh",
    thinkingMax: "Think: Max",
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
    solve: "Solve Report",
    goal: "Goal",
    ask: "Ask approval",
    auto: "Auto approval",
    full: "Full access",
    yolo: "YOLO (auto-approve)",
    changes: "Changes",
    files: "Files",
    runDetails: "Run details",
    artifacts: "Artifacts",
    emptySession: "Start a scientific research session",
    hostReady: "Host connected",
    automationsHint:
      "Run template tasks on a schedule; configure one before enabling it.",
    mcpHint:
      "Connect MCP servers to give the agent tools, resources and prompts.",
    skillsHint: "Enable or disable project and global skills individually.",
    pluginsHint:
      "Install and enable local plugins; permissions are declared by the manifest.",
    statsHint:
      "Runtime statistics for this workspace, aggregated from Host events.",
    statTokens: "Token usage",
    statDurationMs: "Total duration (ms)",
    statsUnavailable: "Statistics unavailable",
    statsLoading: "Loading statistics…",
    statUnknown: "—",
    modelsFetchFailed: "Could not fetch the model list from upstream",
    hideValue: "Hide",
    showValue: "Show",
    protocolCapability: "Protocol capability",
    protocolNative: "Responses native",
    protocolChat: "Chat Completions",
    providerNameOptional: "Provider name (used for auto-save, optional)",
    providerNamePlaceholder: "e.g. openai-compatible",
    modelList: "Model list",
    modelsUnit: "models",
    upstreamDraftHint:
      "Upstream results only fill this draft; edit or remove models before saving.",
    fetching: "Fetching…",
    fromUpstream: "Fetch from upstream",
    optionalSuffix: " (optional)",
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
    queued: "Queued",
    waiting: "Waiting for approval",
    completed: "Completed",
    failed: "Failed",
    stopped: "Stopped",
    stopTask: "Stop current task",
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
    close: "Close",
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
    backToWorkspace: "Back to Chat",
    back: "Back",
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
  vaultGraph: VaultGraphPanelCopy;
  workstations: WorkstationPanelCopy;
  browser: BrowserPanelCopy;
  schedule: SchedulePanelCopy;
  artifacts: ArtifactPanelCopy;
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
      batch: "批次",
      batchRunning: "运行中",
      batchDone: "已结束",
      verified: "已验证",
      verificationPending: "待验证",
      mergeCleanupPending: "已合并，清理待处理",
      noChanges: "无改动",
      taskStatus: {
        pending: "等待",
        running: "运行中",
        succeeded: "成功",
        failed: "失败",
        skipped: "已跳过",
        cancelled: "已取消",
        interrupted: "已中断",
        unknown: "状态未知",
      },
    },
    vaultGraph: {
      ariaLabel: "VAULT 协作图",
      title: "VAULT 协作",
      refresh: "刷新",
      empty: "该项目暂无 VAULT 活动。",
      unavailable: "内嵌 VAULT 不可用",
      agents: "个代理",
      locks: "个锁",
      contested: "处争用",
      conflicts: "处冲突",
      readable: "可读取成果",
      live: "活跃",
      holders: "个持有者",
      readableEmpty: "尚未发布成果。",
      liveUpdating: "实时",
      hoverHint: "把光标移到某个代理上，查看它正在做什么。",
      holding: "持锁",
      published: "已发布",
      startedAt: "开始",
      heartbeat: "心跳",
      idle: "已结束",
    },
    workstations: {
      ariaLabel: "工位画布",
      title: "工位",
      refresh: "刷新",
      empty: "该项目暂无会话。",
      unavailable: "内嵌 VAULT 不可用",
      desks: "个工位",
      working: "在执行",
      idleActivity: "暂无动作",
      lockedFiles: "已锁文件",
      noLocks: "未持有锁",
      contested: "争用中",
      results: "项成果",
      live: "活跃",
      heartbeat: "心跳",
      child: "子代理",
      expiresIn: "剩余",
      subagents: "个子代理",
      moreLocks: "个文件",
      zoomIn: "放大",
      zoomOut: "缩小",
      fit: "适应画布",
      resetLayout: "重置布局",
      canvasHint: "拖动空白处平移 · 滚轮缩放 · 拖动卡片调整位置",
      relationships: "会话关系",
      relationLabel: "连线表示派生的子会话",
      jumpToSession: "定位会话",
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
      cancel: "取消",
      ariaLabel: "定时任务",
      title: "定时任务",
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
    artifacts: {
      ariaLabel: "工件与附件",
      title: "附件与工件",
      refresh: "刷新",
      empty: "暂无附件或工件。",
      preview: "预览",
      previewHint: "仅元数据；后台暂未提供文件内容读取。",
      removeUnavailable: "删除（暂不可用）",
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
      batch: "Batch",
      batchRunning: "Running",
      batchDone: "Finished",
      verified: "Verified",
      noChanges: "No changes",
      taskStatus: {
        pending: "Pending",
        running: "Running",
        succeeded: "Succeeded",
        failed: "Failed",
        skipped: "Skipped",
        cancelled: "Cancelled",
        interrupted: "Interrupted",
        unknown: "Unknown",
      },
    },
    vaultGraph: {
      ariaLabel: "VAULT collaboration",
      title: "VAULT collaboration",
      refresh: "Refresh",
      empty: "No VAULT activity for this project yet.",
      unavailable: "Embedded VAULT is unavailable",
      agents: "agents",
      locks: "locks",
      contested: "contested",
      conflicts: "conflicts",
      readable: "Readable results",
      live: "live",
      holders: "holders",
      readableEmpty: "No results published yet.",
      liveUpdating: "live",
      hoverHint: "Hover an agent to see what it is doing.",
      holding: "holding",
      published: "published",
      startedAt: "started",
      heartbeat: "heartbeat",
      idle: "ended",
    },
    workstations: {
      ariaLabel: "Workstation canvas",
      title: "Workstations",
      refresh: "Refresh",
      empty: "No sessions for this project yet.",
      unavailable: "Embedded VAULT is unavailable",
      desks: "desks",
      working: "working",
      idleActivity: "No activity yet",
      lockedFiles: "Locked files",
      noLocks: "Holds no locks",
      contested: "contested",
      results: "results",
      live: "live",
      heartbeat: "heartbeat",
      child: "sub-agent",
      expiresIn: "expires in",
      subagents: "sub-agents",
      moreLocks: "more",
      zoomIn: "Zoom in",
      zoomOut: "Zoom out",
      fit: "Fit",
      resetLayout: "Reset layout",
      canvasHint: "Drag background to pan · wheel to zoom · drag cards to move",
      relationships: "Session relationships",
      relationLabel: "Line = dispatched sub-agent",
      jumpToSession: "Jump to session",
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
      cancel: "Cancel",
      ariaLabel: "Scheduler",
      title: "Scheduled runs",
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
    artifacts: {
      ariaLabel: "Attachments",
      title: "Attachments",
      refresh: "Refresh",
      empty: "No attachments.",
      preview: "Preview",
      previewHint: "Metadata only; Host does not expose file contents here.",
      removeUnavailable: "Remove (unavailable)",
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

function getAuxiliaryViewTitle(
  targetView: View,
  t: Copy,
  lang: Language,
): string {
  switch (targetView) {
    case "settings":
      return t.settings;
    case "skills":
      return t.skills;
    case "mcp":
      return t.mcp;
    case "automations":
      return t.automations;
    case "goals":
      return t.goalTitle || (lang === "zh-CN" ? "持久目标" : "Goals");
    case "memory":
      return t.memory;
    case "browser":
      return lang === "zh-CN" ? "内置浏览器" : "Browser";
    case "stats":
      return t.stats;
    case "plugins":
      return t.plugins;
    default:
      return t.settings;
  }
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
  attachmentCount = 0,
): boolean {
  return disabled || isAgentRunning || (!input.trim() && attachmentCount === 0);
}

/**
 * Permission modes are ordered: a run request may be stricter than the project
 * ceiling but never looser. The UI needs the same ordering to know when a user
 * choice has to update the project policy explicitly.
 */
const PERMISSION_RANK: Record<PermissionMode, number> = {
  ask: 0,
  auto: 1,
  full: 2,
  yolo: 3,
};

/**
 * The concrete operation behind an approval request: the command, or the
 * target path, or a compact JSON of the arguments. A human cannot judge a risk
 * sentence without seeing what will actually run.
 */
export function approvalDetail(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const record = args as Record<string, unknown>;
  const primary =
    record.command ??
    record.cmd ??
    record.path ??
    record.filePath ??
    record.target;
  const text = typeof primary === "string" ? primary : JSON.stringify(record);
  if (!text || text === "{}") return "";
  return text.length > 400 ? `${text.slice(0, 397)}...` : text;
}

/** Stable subscription so panels can listen to Host events without re-subscribing. */
function subscribeHostEvents(listener: (event: RunEvent) => void): () => void {
  return window.tsunami.onEvent(listener);
}

function requestDockHost(
  method: string,
  params?: Record<string, unknown>,
  options?: import("../shared/request-policy.js").HostRequestOptions,
): Promise<unknown> {
  return window.tsunami.request(method as never, params, options);
}

export default function App() {
  const [snapshot, setSnapshot] = useState<AppSnapshot | undefined>();
  // The settings are not known before the background service answers.
  const [language, setLanguage] = useState<Language>(() =>
    localStorage.getItem("tsunami_language") === "en-US" ? "en-US" : "zh-CN",
  );
  const languageRef = useRef(language);
  languageRef.current = language;
  useEffect(() => {
    localStorage.setItem("tsunami_language", language);
  }, [language]);
  const [theme, setTheme] = useState<ThemeMode>("system");
  const [appearanceConfig, setAppearanceConfig] = useState<AppearanceConfig>(
    () => {
      try {
        const saved = localStorage.getItem("tsunami_appearance_config");
        if (saved) {
          return normalizeAppearanceConfig(JSON.parse(saved));
        }
      } catch {
        // ignore
      }
      return DEFAULT_APPEARANCE_CONFIG;
    },
  );
  const [view, setView] = useState<View>("workspace");
  const [settingsTab, setSettingsTab] = useState<
    "appearance" | "theme" | "models" | "general"
  >("appearance");
  const [selectedProject, setSelectedProject] = useState<string>();
  const [selectedSession, setSelectedSession] = useState<string | undefined>(
    () =>
      new URLSearchParams(window.location.hash.slice(1)).get("session") ??
      undefined,
  );
  const selectionRef = useRef({
    projectId: selectedProject,
    sessionId: selectedSession,
  });
  /** Last project/mode pair we aligned, so refresh cannot loop on the request. */
  const permissionSyncRef = useRef<string | undefined>(undefined);
  selectionRef.current = {
    projectId: selectedProject,
    sessionId: selectedSession,
  };
  /*
   * Auxiliary pages own their scroll container. Reusing the previous page's
   * offset leaves the new heading hidden under the topbar, which read as a
   * broken layout in the skills/mcp/statistics views. Every route entry starts
   * at the top.
   */
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      for (const element of document.querySelectorAll<HTMLElement>(".aux-view"))
        element.scrollTop = 0;
    });
    return () => cancelAnimationFrame(frame);
  }, [view, settingsTab]);
  const workspaceSelection = resolveWorkspaceSelection(
    snapshot,
    selectionRef.current,
  );
  const {
    input,
    setInput,
    setSessionInput,
    attachedFiles,
    setAttachedFiles,
    acceptSubmission,
  } = useSessionDrafts(workspaceSelection.sessionId, () =>
    setError(
      language === "zh-CN"
        ? "无法保存或恢复草稿，请检查本地存储空间。"
        : "Could not save or restore the draft. Check local storage space.",
    ),
  );
  const [mode, setMode] = useState<AgentMode>("execute");
  const [executionMode, setExecutionMode] = useState<
    "trusted_local" | "isolated"
  >("trusted_local");
  // Below 800px the sidebar is an overlay (styles.css), so it starts closed
  // there and must not cover the composer on first paint.
  const narrowQuery = "(max-width: 800px)";
  const [isNarrow, setIsNarrow] = useState(
    () =>
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia(narrowQuery).matches,
  );
  const isNarrowRef = useRef(isNarrow);
  isNarrowRef.current = isNarrow;
  const [sidebarOpen, setSidebarOpen] = useState(() => !isNarrow);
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
  const sidebarResizeCleanupRef = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      sidebarResizeCleanupRef.current?.();
      sidebarResizeCleanupRef.current = null;
    },
    [],
  );

  const handleSidebarResizeStart = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      sidebarResizeCleanupRef.current?.();
      setIsResizingSidebar(true);
      const startX = e.clientX;
      const startW = sidebarWidth;
      let latestWidth = startW;

      const onMouseMove = (moveEvent: MouseEvent) => {
        const delta = moveEvent.clientX - startX;
        latestWidth = Math.max(180, Math.min(700, startW + delta));
        setSidebarWidth(latestWidth);
      };

      const onEnd = () => {
        setIsResizingSidebar(false);
        setSidebarWidth(latestWidth);
        try {
          localStorage.setItem("tsunami_sidebar_width", String(latestWidth));
        } catch {}
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("mouseup", onEnd);
        window.removeEventListener("pointercancel", onEnd);
        window.removeEventListener("blur", onEnd);
        sidebarResizeCleanupRef.current = null;
      };

      sidebarResizeCleanupRef.current = onEnd;
      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onEnd);
      window.addEventListener("pointercancel", onEnd);
      window.addEventListener("blur", onEnd);
    },
    [sidebarWidth],
  );
  const [isMaximized, setIsMaximized] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [unconfirmedSubmissions, setUnconfirmedSubmissions] = useState(() =>
    readMessageSubmissions(window.localStorage),
  );
  const inFlightSubmissions = useRef(new Set<string>());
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
  const permissionRef = useRef<PermissionMode>(permission);
  permissionRef.current = permission;
  /** Pending project/global permission sync so immediate Enter never races ahead of setProjectPermission. */
  const pendingPermissionSyncRef = useRef<Promise<void>>(Promise.resolve());
  const [rightPanel, setRightPanel] = useState<DockPanelId | undefined>(() => {
    try {
      const saved = localStorage.getItem("tsunami_right_dock_panel");
      return normalizeDockPanel(saved);
    } catch {
      return undefined;
    }
  });
  const rightPanelRef = useRef<DockPanelId | undefined>(rightPanel);
  rightPanelRef.current = rightPanel;
  const [dockBackPanel, setDockBackPanel] = useState<DockPanelId | undefined>();
  const [userWindowGrowSeq, setUserWindowGrowSeq] = useState(0);
  const lastManualDockInteractionAtRef = useRef(0);
  const markDockUserInteract = useCallback(() => {
    lastManualDockInteractionAtRef.current = Date.now();
  }, []);
  const [activeToolBySession, setActiveToolBySession] = useState<
    Record<string, string>
  >({});
  const [contextMeterOpenSeq, setContextMeterOpenSeq] = useState(0);
  const [inlineExportState, setInlineExportState] = useState<
    "html" | "pdf" | null
  >(null);
  const [inlineExportNotice, setInlineExportNotice] = useState<
    { ok: boolean; text: string } | undefined
  >();
  const inlineExportNoticeTimerRef = useRef<number | undefined>(undefined);
  const showInlineExportNotice = useCallback((ok: boolean, text: string) => {
    setInlineExportNotice({ ok, text });
    if (inlineExportNoticeTimerRef.current !== undefined) {
      window.clearTimeout(inlineExportNoticeTimerRef.current);
    }
    inlineExportNoticeTimerRef.current = window.setTimeout(() => {
      setInlineExportNotice(undefined);
      inlineExportNoticeTimerRef.current = undefined;
    }, 3500);
  }, []);
  useEffect(
    () => () => {
      if (inlineExportNoticeTimerRef.current !== undefined) {
        window.clearTimeout(inlineExportNoticeTimerRef.current);
      }
    },
    [],
  );
  const [rightDockWidth, setRightDockWidth] = useState<number>(() => {
    try {
      const saved = Number.parseInt(
        localStorage.getItem("tsunami_right_dock_width") ?? "",
        10,
      );
      return Number.isFinite(saved) &&
        saved >= DOCK_MIN_WIDTH &&
        saved <= dockMaxWidth("files")
        ? saved
        : 380;
    } catch {
      return 380;
    }
  });
  const [autoFollowTools, setAutoFollowTools] = useState<boolean>(() =>
    readAutoFollowPreference(),
  );
  const autoFollowRef = useRef(autoFollowTools);
  autoFollowRef.current = autoFollowTools;
  const [panelActivities, setPanelActivities] = useState<
    Partial<Record<DockPanelId, PanelActivityState>>
  >({});
  const [pendingReviewCount, setPendingReviewCount] = useState<number>(0);
  const [kbGroundingBySession, setKbGroundingBySession] = useState<
    Record<
      string,
      {
        totalHits: number;
        channelA: number;
        channelM: number;
        channelB: number;
        topDocs: string[];
        topCards: string[];
        durationMs: number;
      }
    >
  >({});
  const [dockFocusHint, setDockFocusHint] = useState<
    DockFocusHint | undefined
  >();
  const [reportExpanded, setReportExpanded] = useState(false);
  const projectReports = useLoaded(
    useCallback(async () => {
      const res = await window.tsunami.request("sciReportsList", {
        projectId: selectedProject,
      });
      const list = (res as { reports?: SciSolveReportListItem[] })?.reports;
      return Array.isArray(list) ? list : [];
    }, [selectedProject]),
    Boolean(selectedProject),
  );
  const { data: reports = [], reload: reloadReports } = projectReports;
  useEffect(
    () =>
      subscribeHostEvents((event) => {
        if (
          selectedProject &&
          event.type === "sci.report.updated" &&
          event.projectId === selectedProject
        )
          void reloadReports();
      }),
    [selectedProject, reloadReports],
  );
  const sessionReport = reportOfSession(reports, workspaceSelection.sessionId);
  const [chosenReportId, setChosenReportId] = useState<string>();
  useEffect(
    () => setChosenReportId(undefined),
    [workspaceSelection.projectId, workspaceSelection.sessionId],
  );
  /** The report in the panel: the one of the conversation, unless the user chose another. */
  const openReportId = (
    reports.find((report) => report.reportId === chosenReportId) ??
    sessionReport
  )?.reportId;
  const chooseReport = useCallback(
    (reportId: string) =>
      setChosenReportId(
        reportId === sessionReport?.reportId ? undefined : reportId,
      ),
    [sessionReport?.reportId],
  );
  const [dockRevealToast, setDockRevealToast] = useState<
    { panel: DockPanelId; text: string; offerSwitch?: boolean } | undefined
  >();
  const revealToastTimerRef = useRef<number | undefined>(undefined);

  const toggleAutoFollow = useCallback((enabled: boolean) => {
    setAutoFollowTools(enabled);
    writeAutoFollowPreference(enabled);
  }, []);

  const showRevealToast = useCallback(
    (panel: DockPanelId, text: string, offerSwitch = false) => {
      setDockRevealToast({ panel, text, offerSwitch });
      if (revealToastTimerRef.current !== undefined) {
        window.clearTimeout(revealToastTimerRef.current);
      }
      revealToastTimerRef.current = window.setTimeout(() => {
        setDockRevealToast(undefined);
        revealToastTimerRef.current = undefined;
      }, 4500);
    },
    [],
  );

  const autoCollapseSidebarForDock = useCallback(() => {
    if (
      typeof window !== "undefined" &&
      !isNarrowRef.current &&
      window.innerWidth < 1360
    ) {
      setSidebarOpen(false);
    }
  }, []);

  const openDockTarget = useCallback(
    (
      panel: DockPanelId,
      focus?: {
        runId?: string;
        blockId?: string;
        browserUrl?: string;
        preferredWidth?: number;
      },
      options?: { userInitiated?: boolean },
    ) => {
      const wasClosed = !rightPanelRef.current;
      if (options?.userInitiated) {
        lastManualDockInteractionAtRef.current = Date.now();
        setUserWindowGrowSeq((seq) => seq + 1);
      }
      setRightPanel(panel);
      if (wasClosed) autoCollapseSidebarForDock();
      setPanelActivities((prev) => {
        if (!prev[panel] || prev[panel]?.kind === "running") return prev;
        const next = { ...prev };
        delete next[panel];
        return next;
      });
      if (focus?.runId || focus?.blockId || focus?.browserUrl) {
        setDockFocusHint((prev) => ({
          runId: focus.runId ?? prev?.runId,
          blockId: focus.blockId ?? prev?.blockId,
          browserUrl: focus.browserUrl ?? prev?.browserUrl,
          seq: (prev?.seq ?? 0) + 1,
        }));
      }
      if (
        !isNarrowRef.current &&
        focus?.preferredWidth &&
        typeof window !== "undefined" &&
        window.innerWidth >= 1120
      ) {
        const viewportSafeMax = Math.max(
          420,
          Math.floor((window.innerWidth - 300) * 0.52),
        );
        const targetWidth = Math.min(
          dockMaxWidth(panel),
          focus.preferredWidth,
          viewportSafeMax,
        );
        setRightDockWidth((current) =>
          current < targetWidth ? targetWidth : current,
        );
      }
    },
    [autoCollapseSidebarForDock],
  );

  const handleModeChange = useCallback(
    (nextMode: AgentMode) => {
      setMode(nextMode);
      if (nextMode === "solve") {
        openDockTarget(
          "report",
          { preferredWidth: 580 },
          { userInitiated: true },
        );
      } else {
        setReportExpanded(false);
      }
    },
    [openDockTarget],
  );

  const openSolveReport = useCallback(
    (reportId: string, expand = false) => {
      setMode("solve");
      setView("workspace");
      chooseReport(reportId);
      openDockTarget(
        "report",
        { preferredWidth: 580 },
        { userInitiated: true },
      );
      if (expand) setReportExpanded(true);
    },
    [chooseReport, openDockTarget],
  );

  const handleManualPanelChange = useCallback(
    (panel: DockPanelId | undefined) => {
      lastManualDockInteractionAtRef.current = Date.now();
      setDockBackPanel(undefined);
      setUserWindowGrowSeq((seq) => seq + 1);
      if (panel && !rightPanelRef.current) autoCollapseSidebarForDock();
      setRightPanel(panel);
      if (panel) {
        setPanelActivities((prev) => {
          if (!prev[panel] || prev[panel]?.kind === "running") return prev;
          const next = { ...prev };
          delete next[panel];
          return next;
        });
      }
    },
    [autoCollapseSidebarForDock],
  );

  useEffect(() => {
    return () => {
      if (revealToastTimerRef.current !== undefined) {
        window.clearTimeout(revealToastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!selectedProject) {
      setPendingReviewCount(0);
      return;
    }
    let active = true;
    void window.tsunami
      .request("sciReviewList" as never, { projectId: selectedProject })
      .then((res) => {
        if (!active || !res || typeof res !== "object") return;
        const proposals = (res as { proposals?: Array<{ status?: string }> })
          .proposals;
        if (Array.isArray(proposals)) {
          setPendingReviewCount(
            proposals.filter((item) => item.status === "pending").length,
          );
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [selectedProject]);
  const [sidebarTab, setSidebarTab] = useState<"explorer" | "changes">(
    "explorer",
  );
  const [activeDiffFile, setActiveDiffFile] = useState<string | null>(null);
  const [activeDiffContent, setActiveDiffContent] = useState<string>("");
  const [activeDiffStaged, setActiveDiffStaged] = useState<boolean>(false);
  const [activeDiffSubtitle, setActiveDiffSubtitle] = useState<
    string | undefined
  >(undefined);
  const [activeDiffReadOnly, setActiveDiffReadOnly] = useState<boolean>(false);
  const [gitStatusOutput, setGitStatusOutput] = useState<string>("");
  const [gitLogOutput, setGitLogOutput] = useState<string>("");
  const [gitLoading, setGitLoading] = useState<boolean>(false);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [streaming, setStreaming] = useState<StreamingText>({});
  const [showProvider, setShowProvider] = useState(false);
  const [editingProvider, setEditingProvider] = useState<
    ProviderConfig | undefined
  >();
  const [addingToProvider, setAddingToProvider] = useState<
    ProviderConfig | undefined
  >();
  const [showGoal, setShowGoal] = useState(false);
  const [swarmDraft, setSwarmDraft] = useState<{
    objective?: string;
    domain?: "code" | "sci";
    launchSeq?: number;
  }>();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [windowSize, setWindowSize] = useState(INITIAL_WINDOW);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [failure, setFailure] = useState<RequestFailure>();
  const setError = useCallback(
    (reason: string | undefined) =>
      setFailure(reason === undefined ? undefined : { reason }),
    [],
  );
  /** Why the state of the Host could not be read; gone as soon as it can. */
  const [refreshError, setRefreshError] = useState<string>();
  const [approvalQueue, setApprovalQueue] = useState<readonly RunEvent[]>([]);
  const refreshBuffers = useRef(new Set<RunEvent[]>());
  const refreshVersion = useRef(0);
  const hostEpoch = useRef<string | undefined>(undefined);
  const [connection, setConnection] = useState("loading");
  const previewUrls = useRef(new Set<string>());
  useEffect(
    () => () => {
      for (const url of previewUrls.current) URL.revokeObjectURL(url);
      previewUrls.current.clear();
    },
    [],
  );
  const [promptHistory, setPromptHistory] = useState<readonly string[]>(() => {
    try {
      const raw = JSON.parse(
        localStorage.getItem("tsunami.promptHistory") ?? "[]",
      );
      return Array.isArray(raw)
        ? raw.filter((item): item is string => typeof item === "string")
        : [];
    } catch {
      return [];
    }
  });
  const [activeProviderId, setActiveProviderId] = useState<string>();
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel>("auto");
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
  const [sessionFilter, setSessionFilter] = useState("");
  const [renamingSession, setRenamingSession] = useState<{
    id: string;
    title: string;
  }>();
  const [deletingSessionId, setDeletingSessionId] = useState<string>();
  const [sessionMenu, setSessionMenu] = useState<{
    x: number;
    y: number;
    sessionId: string;
  }>();
  const [splitSessionId, setSplitSessionId] = useState<string>();
  const [groupPrompt, setGroupPrompt] = useState<{
    sessionId: string;
    value: string;
  }>();
  const [showArchived, setShowArchived] = useState(false);
  const closeSessionMenu = useCallback(() => setSessionMenu(undefined), []);
  // Windows opened via "Open in → New window" carry #session=<id>&standalone=1.
  const [standaloneSessionId, setStandaloneSessionId] = useState(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    return params.get("standalone") === "1"
      ? (params.get("session") ?? undefined)
      : undefined;
  });
  useEffect(() => {
    if (!standaloneSessionId) return;
    setSelectedSession(standaloneSessionId);
    setSidebarOpen(false);
  }, [standaloneSessionId]);
  useEffect(() => {
    if (!standaloneSessionId) return;
    const target = snapshot?.sessions.find((s) => s.id === standaloneSessionId);
    if (target) setSelectedProject(target.projectId);
  }, [standaloneSessionId, snapshot?.sessions]);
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

  useEffect(() => {
    try {
      if (rightPanel)
        localStorage.setItem("tsunami_right_dock_panel", rightPanel);
      else localStorage.removeItem("tsunami_right_dock_panel");
      localStorage.setItem("tsunami_right_dock_width", String(rightDockWidth));
    } catch {
      // Ignore storage failures in restricted browser contexts.
    }
  }, [rightPanel, rightDockWidth]);

  const refreshInBackground = useCallback(async () => {
    const version = ++refreshVersion.current;
    const buffer: RunEvent[] = [];
    refreshBuffers.current.add(buffer);
    try {
      const value = (await window.tsunami.request("snapshot")) as AppSnapshot;
      if (version !== refreshVersion.current) return;
      if (hostEpoch.current && value.hostEpoch !== hostEpoch.current)
        setEvents([]);
      hostEpoch.current = value.hostEpoch;
      setApprovalQueue(recoverApprovals(value, buffer));
      setConnection(value.schemaVersion === 2 ? "ready" : "unsupported");
      setSnapshot(value);
      for (const submission of Object.values(
        readMessageSubmissions(window.localStorage),
      )) {
        try {
          const accepted = await window.tsunami.request("getQueuedMessage", {
            id: submission.id,
          });
          if (version !== refreshVersion.current) return;
          if (accepted) {
            if ((accepted as { status: string }).status !== "cancelled")
              acceptSubmission(submission);
            removeMessageSubmission(window.localStorage, submission);
          }
        } catch {
          // An unavailable Host leaves the request ID intact for explicit retry.
        }
      }
      if (version !== refreshVersion.current) return;
      setUnconfirmedSubmissions(readMessageSubmissions(window.localStorage));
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
      if (version !== refreshVersion.current) return;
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
      permissionRef.current = value.settings.permissionMode;
      const selection = resolveWorkspaceSelection(value, selectionRef.current);
      setSelectedProject(selection.projectId);
      setSelectedSession(selection.sessionId);
      // The owner's saved default outranks a project that was created before the
      // default was set (all early projects were created as "auto"). Align the
      // selected project once per mode change so a saved YOLO default is not
      // silently capped back to auto on every launch.
      const currentProject = value.projects.find(
        (item) => item.id === selection.projectId,
      );
      const storedMode = value.settings.permissionMode;
      if (
        currentProject &&
        PERMISSION_RANK[storedMode] >
          PERMISSION_RANK[currentProject.permissionMode]
      ) {
        const syncKey = `${currentProject.id}:${storedMode}`;
        if (permissionSyncRef.current !== syncKey) {
          permissionSyncRef.current = syncKey;
          const syncPromise = window.tsunami
            .request("setProjectPermission", {
              projectId: currentProject.id,
              permissionMode: storedMode,
            })
            .then(() => undefined)
            .catch(() => undefined);
          pendingPermissionSyncRef.current =
            pendingPermissionSyncRef.current.then(() => syncPromise);
        }
      }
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
      setThinkingLevel(normalizeThinkingLevel(value.settings.thinkingLevel));
      setRefreshError(undefined);
    } catch (reason) {
      if (version === refreshVersion.current) {
        setConnection("offline");
        setRefreshError(
          reason instanceof Error ? reason.message : String(reason),
        );
      }
    } finally {
      refreshBuffers.current.delete(buffer);
    }
  }, [acceptSubmission]);
  /** After something the user did has worked, an older failure is no longer of interest. */
  const refresh = useCallback(() => {
    setFailure(undefined);
    return refreshInBackground();
  }, [refreshInBackground]);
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
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(narrowQuery);
    const update = () => {
      setIsNarrow(media.matches);
      // Entering overlay mode closes the sidebar; leaving it restores it.
      setSidebarOpen(!media.matches);
    };
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const newSessionRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "b" && !e.shiftKey) {
        e.preventDefault();
        setSidebarOpen((open) => !open);
      } else if (key === "k" && !e.shiftKey) {
        e.preventDefault();
        setPaletteOpen((open) => !open);
      } else if (key === "," && !e.shiftKey) {
        e.preventDefault();
        setView("settings");
      } else if (key === "j" && !e.shiftKey) {
        e.preventDefault();
        setView("workspace");
        handleManualPanelChange(
          rightPanelRef.current === "terminal" ? undefined : "terminal",
        );
      } else if (
        key === "n" &&
        !e.shiftKey &&
        !document.querySelector('[role="dialog"]')
      ) {
        e.preventDefault();
        void newSessionRef.current();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleManualPanelChange]);

  useEffect(
    () => window.tsunami.onOpenSettings?.(() => setView("settings")),
    [],
  );
  const hostInterruption = useHostInterruption(refreshInBackground);

  useEffect(() => {
    if (!isNarrow || !sidebarOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented)
        setSidebarOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [isNarrow, sidebarOpen]);

  // Only narrow overlay sheets close on bare Escape; desktop docked panels stay
  // open so Escape exits modals, Wide Reading Mode, or slash/mention menus first.
  useEffect(() => {
    if (!rightPanel || !isNarrow || reportExpanded) return;
    const closeDock = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented)
        setRightPanel(undefined);
    };
    window.addEventListener("keydown", closeDock);
    return () => window.removeEventListener("keydown", closeDock);
  }, [rightPanel, isNarrow, reportExpanded]);

  useEffect(() => {
    const unsubscribe = window.tsunami.onEvent((event) => {
      for (const buffer of refreshBuffers.current) buffer.push(event);
      setStreaming((current) => reduceStreaming(current, event));
      if (isBufferedEvent(event))
        setEvents((current) => [...current.slice(-199), event]);
      setApprovalQueue((current) => reduceApprovals(current, event));
      if (event.type === "sci.task.finished" && !event.payload.lost)
        markTaskEnded(String(event.payload.jobId));
      const dockDecision = resolveDockReveal(event, {
        activeProjectId: selectionRef.current.projectId,
        activeSessionId: selectionRef.current.sessionId,
      });
      if (dockDecision) {
        const reason = formatRevealReason(dockDecision, languageRef.current);
        setPanelActivities((prev) => ({
          ...prev,
          [dockDecision.panel]: {
            kind: dockDecision.activityKind,
            label: reason,
            updatedAt: Date.now(),
          },
        }));
        if (
          dockDecision.focusRunId ||
          dockDecision.focusBlockId ||
          dockDecision.browserUrl
        ) {
          setDockFocusHint((prev) => ({
            runId: dockDecision.focusRunId ?? prev?.runId,
            blockId: dockDecision.focusBlockId ?? prev?.blockId,
            browserUrl: dockDecision.browserUrl ?? prev?.browserUrl,
            seq: (prev?.seq ?? 0) + 1,
          }));
        }
        if (event.type === "sci.kb.grounded") {
          const sid = event.sessionId ?? selectionRef.current.sessionId;
          if (sid) {
            const p = event.payload ?? {};
            const channelA = typeof p.channelA === "number" ? p.channelA : 0;
            const channelM = typeof p.channelM === "number" ? p.channelM : 0;
            const channelB = typeof p.channelB === "number" ? p.channelB : 0;
            const totalHits =
              typeof p.totalHits === "number"
                ? p.totalHits
                : channelA + channelM + channelB;
            if (totalHits > 0) {
              setKbGroundingBySession((prev) => ({
                ...prev,
                [sid]: {
                  totalHits,
                  channelA,
                  channelM,
                  channelB,
                  topDocs: Array.isArray(p.topDocs)
                    ? p.topDocs.map(String).filter(Boolean).slice(0, 2)
                    : [],
                  topCards: Array.isArray(p.topCards)
                    ? p.topCards.map(String).filter(Boolean).slice(0, 2)
                    : [],
                  durationMs:
                    typeof p.durationMs === "number" ? p.durationMs : 0,
                },
              }));
            }
          }
        }
        if (event.type === "sci.review.proposed") {
          setPendingReviewCount((count) => count + 1);
        } else if (event.type === "sci.review.signed") {
          setPendingReviewCount((count) => Math.max(0, count - 1));
        }
        if (dockDecision.autoOpen && autoFollowRef.current) {
          const shouldSwitch = shouldAutoSwitchDockPanel({
            decision: dockDecision,
            autoFollowTools: autoFollowRef.current,
            currentPanel: rightPanelRef.current,
            lastManualInteractionAt: lastManualDockInteractionAtRef.current,
          });
          if (shouldSwitch) {
            openDockTarget(dockDecision.panel, {
              runId: dockDecision.focusRunId,
              blockId: dockDecision.focusBlockId,
              browserUrl: dockDecision.browserUrl,
              preferredWidth: dockDecision.preferredWidth,
            });
            showRevealToast(dockDecision.panel, reason, false);
          } else {
            showRevealToast(dockDecision.panel, reason, true);
          }
        }
      }
      if (
        (event.type === "tool.prepared" || event.type === "tool.running") &&
        event.sessionId &&
        typeof event.payload?.tool === "string"
      ) {
        const toolName = event.payload.tool;
        const sid = event.sessionId;
        setActiveToolBySession((prev) =>
          prev[sid] === toolName ? prev : { ...prev, [sid]: toolName },
        );
      } else if (
        (event.type === "tool.succeeded" || event.type === "tool.failed") &&
        event.sessionId
      ) {
        const sid = event.sessionId;
        setActiveToolBySession((prev) => {
          if (!(sid in prev)) return prev;
          const next = { ...prev };
          delete next[sid];
          return next;
        });
      }
      if (
        [
          "run.finished",
          "run.failed",
          "run.cancelled",
          "run.interrupted",
          "run.unknown",
        ].includes(event.type)
      ) {
        if (event.sessionId) {
          const sid = event.sessionId;
          setActiveToolBySession((prev) => {
            if (!(sid in prev)) return prev;
            const next = { ...prev };
            delete next[sid];
            return next;
          });
        }
        setPanelActivities((prev) => {
          let changed = false;
          const next: Partial<Record<DockPanelId, PanelActivityState>> = {};
          for (const [k, v] of Object.entries(prev)) {
            if (v && v.kind === "running") {
              changed = true;
            } else if (v) {
              next[k as DockPanelId] = v;
            }
          }
          return changed ? next : prev;
        });
      }
      if (
        event.type === "host.ready" ||
        event.type === "host.reconnected" ||
        event.type === "replay.gap" ||
        event.type === "approval.created" ||
        event.type === "interaction.answered"
      )
        void refreshInBackground();
      // One window speaks for the app; session windows get the same events.
      if (!standaloneSessionId)
        notifyIfBackground(event, () => {
          void window.tsunami.showWindow?.();
          if (!event.sessionId) return;
          setView("workspace");
          if (event.projectId) setSelectedProject(event.projectId);
          setSelectedSession(event.sessionId);
        });
      if (
        [
          "run.finished",
          "run.failed",
          "run.cancelled",
          "run.interrupted",
          "run.unknown",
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
        void refreshInBackground();
      }
      if (
        [
          "run.finished",
          "run.failed",
          "run.cancelled",
          "run.interrupted",
          "run.unknown",
          "run.changes",
          "project.created",
          "session.created",
          "session.updated",
          "provider.updated",
          "goal.updated",
          "message.queue.updated",
          "schedule.failed",
          "schedule.needs_configuration",
        ].includes(event.type)
      ) {
        if (
          event.sessionId &&
          [
            "run.finished",
            "run.failed",
            "run.cancelled",
            "run.interrupted",
            "run.unknown",
          ].includes(event.type)
        ) {
          setRunningSessionIds((prev) => {
            const next = new Set(prev);
            next.delete(event.sessionId!);
            return next;
          });
        }
        void refreshInBackground();
      }
      if (
        event.type === "oauth.auth_url" &&
        typeof event.payload.url === "string"
      ) {
        if (!standaloneSessionId)
          void window.tsunami.openExternal(event.payload.url);
        setError(copy[languageRef.current].oauthStarted);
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
          if (!standaloneSessionId)
            void window.tsunami.openExternal(event.payload.verificationUri);
        }
      }
      if (
        event.type === "oauth.unauthorized" ||
        event.type === "oauth.logout"
      ) {
        const payload = event.payload as {
          credentialRef?: string;
          reason?: string;
        };
        const credentialRef =
          payload?.credentialRef ?? DEFAULT_CODEX_CREDENTIAL_REF;
        applyOAuthStatus(credentialRef, {
          available: true,
          authorized: false,
          state: "expired",
          reason:
            typeof payload?.reason === "string" ? payload.reason : undefined,
        });
      }
    });
    const reconnect = () => void refreshInBackground();
    reconnect();
    window.addEventListener("online", reconnect);
    window.addEventListener("focus", reconnect);
    const timer = window.setInterval(reconnect, 15000);
    return () => {
      unsubscribe();
      window.removeEventListener("online", reconnect);
      window.removeEventListener("focus", reconnect);
      window.clearInterval(timer);
    };
  }, [
    refresh,
    applyOAuthStatus,
    openDockTarget,
    showRevealToast,
    standaloneSessionId,
  ]);
  useEffect(() => {
    const isDark =
      theme === "dark" ||
      (theme === "system" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = isDark ? "dark" : "light";
    document.documentElement.dataset.themeMode = theme;
    document.documentElement.style.colorScheme = isDark ? "dark" : "light";
    try {
      applyAppearanceToDom(theme, appearanceConfig);
      localStorage.setItem(
        "tsunami_appearance_config",
        JSON.stringify(appearanceConfig),
      );
    } catch {
      // ignore
    }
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

  const applyLanguage = useCallback((next: Language) => {
    refreshVersion.current += 1;
    setLanguage(next);
    void window.tsunami
      .request("setSetting", { key: "language", value: next })
      .catch(() => {});
  }, []);

  const applyTheme = useCallback((next: ThemeMode) => {
    refreshVersion.current += 1;
    setTheme(next);
    void window.tsunami
      .request("setSetting", { key: "theme", value: next })
      .catch(() => {});
  }, []);

  const project = snapshot?.projects.find(
    (item) => item.id === workspaceSelection.projectId,
  );

  /**
   * Permission controls are owner actions. Persist BOTH global `permissionMode`
   * and the active project's policy ceiling (both raising and lowering!) and
   * track the pending promise so pressing Enter right after picking YOLO never
   * races ahead of `setProjectPermission`.
   */
  const applyPermission = useCallback(
    async (mode: PermissionMode) => {
      const previousMode = permissionRef.current;
      refreshVersion.current += 1;
      setPermission(mode);
      permissionRef.current = mode;
      const targetProject = project;
      const syncWork = (async () => {
        await window.tsunami.request("setSetting", {
          key: "permissionMode",
          value: mode,
        });
        if (targetProject && targetProject.permissionMode !== mode) {
          permissionSyncRef.current = `${targetProject.id}:${mode}`;
          await window.tsunami.request("setProjectPermission", {
            projectId: targetProject.id,
            permissionMode: mode,
          });
        }
      })();
      pendingPermissionSyncRef.current = pendingPermissionSyncRef.current
        .catch(() => undefined)
        .then(() => syncWork)
        .catch(() => undefined);
      try {
        await syncWork;
        await refresh();
      } catch (reason) {
        // Keep the UI honest: revert to previous mode if Host rejected it.
        setPermission(targetProject?.permissionMode ?? previousMode);
        permissionRef.current = targetProject?.permissionMode ?? previousMode;
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    },
    [project, refresh, setError],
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
        setActiveDiffSubtitle(undefined);
        setActiveDiffReadOnly(false);
        setActiveDiffContent("");
        return;
      }
      setActiveDiffFile(filePath);
      setActiveDiffStaged(staged);
      setActiveDiffSubtitle(undefined);
      setActiveDiffReadOnly(false);
      if (!project?.id) return;
      try {
        const diff = await window.tsunami.request("gitDiff", {
          projectId: project.id,
          filePath,
          staged,
        });
        setActiveDiffContent(typeof diff === "string" ? diff : "");
      } catch (e) {
        setActiveDiffContent(describeFailure(e, language));
      }
    },
    [project?.id, language],
  );
  const sessions = useMemo(
    () =>
      snapshot?.sessions.filter((item) => item.projectId === project?.id) ?? [],
    [snapshot?.sessions, project?.id],
  );
  const session = sessions.find(
    (item) => item.id === workspaceSelection.sessionId,
  );
  /** Active (non-terminal) Goal of the current project, forwarded to AITL Swarm launcher. */
  const activeGoalId = useMemo(() => {
    if (!project?.id || !snapshot?.goals?.length) return undefined;
    const projectGoals = snapshot.goals.filter(
      (g) =>
        g.projectId === project.id &&
        g.status !== "completed" &&
        g.status !== "cancelled" &&
        g.status !== "failed",
    );
    if (!projectGoals.length) return undefined;
    const priority: Record<string, number> = {
      active: 0,
      blocked: 1,
      awaiting_approval: 2,
      paused: 3,
      draft: 4,
      budget_exceeded: 5,
    };
    return [...projectGoals].sort((a, b) => {
      const pa = priority[a.status] ?? 9;
      const pb = priority[b.status] ?? 9;
      if (pa !== pb) return pa - pb;
      return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
    })[0]?.id;
  }, [project?.id, snapshot?.goals]);

  const [swarmRefreshSeq, setSwarmRefreshSeq] = useState(0);
  const collaborationRefreshTimerRef = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      if (collaborationRefreshTimerRef.current !== undefined) {
        window.clearTimeout(collaborationRefreshTimerRef.current);
      }
    },
    [],
  );
  const requestCollaborationHost = useCallback(
    async (
      method: string,
      params?: Record<string, unknown>,
      options?: import("../shared/request-policy.js").HostRequestOptions,
    ) => {
      const result = await requestDockHost(method, params, options);
      if (method === "answerInteraction") {
        setSwarmRefreshSeq((seq) => seq + 1);
        void refreshInBackground();
        if (collaborationRefreshTimerRef.current !== undefined) {
          window.clearTimeout(collaborationRefreshTimerRef.current);
        }
        collaborationRefreshTimerRef.current = window.setTimeout(() => {
          collaborationRefreshTimerRef.current = undefined;
          setSwarmRefreshSeq((seq) => seq + 1);
          void refreshInBackground();
        }, 300);
      }
      return result;
    },
    [refreshInBackground],
  );

  const sessionTitle =
    session &&
    getSessionDisplayTitle(
      session,
      snapshot?.messages,
      language === "zh-CN" ? "新会话" : "New session",
    );
  // The Window menu and the task switchers list windows by their titles.
  useEffect(() => {
    document.title = sessionTitle
      ? `${sessionTitle} — ${PRODUCT.name}`
      : PRODUCT.name;
  }, [sessionTitle]);
  useEffect(() => {
    if (!project || !session || standaloneSessionId) return;
    const params = new URLSearchParams(window.location.hash.slice(1));
    params.set("session", session.id);
    window.history.replaceState(null, "", "#" + params.toString());
    void Promise.all([
      window.tsunami.request("setSetting", {
        key: "lastProjectId",
        value: project.id,
      }),
      window.tsunami.request("setSetting", {
        key: "lastSessionId",
        value: session.id,
      }),
    ]).catch((reason) =>
      setError(reason instanceof Error ? reason.message : String(reason)),
    );
  }, [project?.id, session?.id, standaloneSessionId]);
  /* Context mode of the active session, shown next to the agent mode. */
  const currentContextMode: ContextMode = isContextMode(session?.contextMode)
    ? session.contextMode
    : "native";
  const history = useSessionHistory(
    requestDockHost,
    project?.id,
    session?.id,
    snapshot?.messages,
  );
  const messages = useMemo(() => {
    const list = history.items;
    return [...list].sort((a, b) => {
      const timeDiff =
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      if (timeDiff !== 0) return timeDiff;
      return 0;
    });
  }, [history.items]);
  const currentRun = (snapshot?.activeRuns ?? snapshot?.runs)?.find(
    (run) =>
      run.sessionId === session?.id &&
      ["queued", "running", "waiting"].includes(run.status),
  );
  const isAgentRunning = Boolean(
    (isSending && session && inFlightSubmissions.current.has(session.id)) ||
      currentRun ||
      (session &&
        (session.status === "running" || session.status === "waiting")) ||
      (session && runningSessionIds.has(session.id)),
  );
  const queuedMessages = (snapshot?.queuedMessages ?? []).filter(
    (item) => item.sessionId === session?.id,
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
  const streamingText = streamingForSession(streaming, session?.id);
  /**
   * Edit-and-resend: fork the session up to (not including) this user
   * message, switch to the fork and put the message back in the composer.
   */
  // Stable identity so memoized MessageRows do not re-render on every change.
  const branchRef = useRef<(id: string, text: string) => void>(() => {});
  const stableBranch = useCallback(
    (id: string, text: string) => branchRef.current(id, text),
    [],
  );
  const branchInFlight = useRef(false);
  const branchRecoveryDeferredRef = useRef(false);
  const [branchRecoveryTick, setBranchRecoveryTick] = useState(0);
  const branchMessagesRef = useRef(messages);
  branchMessagesRef.current = messages;
  const restoreBranchTarget = useCallback(
    async (record: PendingBranch) => {
      if (
        !record.target ||
        record.target.parentSessionId !== record.sourceSessionId
      )
        return false;
      const sourceMessage = branchMessagesRef.current.find(
        (item) =>
          item.id === record.sourceMessageId &&
          item.sessionId === record.sourceSessionId,
      );
      if (sourceMessage) {
        const version =
          sourceMessage.content?.state === "partial"
            ? sourceMessage.content.sha256
            : await branchBodySha256(sourceMessage.text);
        if (
          version !== record.bodySha256 ||
          (await branchBodySha256(record.text)) !== record.bodySha256
        )
          return false;
      }
      const versionProbe = (await window.tsunami.request("readMessageContent", {
        projectId: record.sourceProjectId,
        sessionId: record.sourceSessionId,
        messageId: record.sourceMessageId,
        expectedSha256: record.bodySha256,
        byteOffset: 0,
        byteLimit: 4096,
      })) as { sha256?: string; messageId?: string; sessionId?: string };
      if (
        versionProbe.sha256 !== record.bodySha256 ||
        versionProbe.messageId !== record.sourceMessageId ||
        versionProbe.sessionId !== record.sourceSessionId
      )
        return false;
      const stillOnSource =
        selectionRef.current.sessionId === record.sourceSessionId;
      try {
        setSessionInput(record.target.id, record.text);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
        return false;
      }
      record.outcome = "succeeded";
      persistPendingBranch(window.localStorage, record);
      if (stillOnSource) {
        selectionRef.current = {
          projectId: record.target.projectId,
          sessionId: record.target.id,
        };
        const params = new URLSearchParams(window.location.hash.slice(1));
        params.set("session", record.target.id);
        window.history.replaceState(null, "", "#" + params.toString());
        if (standaloneSessionId === record.sourceSessionId)
          setStandaloneSessionId(record.target.id);
        await refresh();
        if (
          selectionRef.current.sessionId === record.target.id ||
          selectionRef.current.sessionId === record.sourceSessionId
        ) {
          setSelectedProject(record.target.projectId);
          setSelectedSession(record.target.id);
        }
      }
      try {
        clearPendingBranch(window.localStorage, record);
      } catch {
        /* Durable target remains safe to recover on reload. */
      }
      return true;
    },
    [refresh, setSessionInput, standaloneSessionId],
  );
  const reconcileBranch = useCallback(
    async (record: PendingBranch, retryNotStarted: boolean) => {
      if (record.target) return restoreBranchTarget(record);
      let operation: { outcome: string; result?: unknown };
      try {
        operation = (await window.tsunami.request("getOperation", {
          operationId: record.operationId,
        })) as { outcome: string; result?: unknown };
      } catch {
        record.outcome = "unknown";
        persistPendingBranch(window.localStorage, record);
        setError(
          language === "zh-CN"
            ? "分支操作对账暂不可用，已保留原操作；未创建新分支。"
            : "Branch reconciliation is temporarily unavailable. The original operation is retained; no new fork was created.",
        );
        return false;
      }
      if (operation.outcome === "succeeded") {
        const target = parseForkTarget(
          operation.result,
          record.sourceSessionId,
        );
        if (!target || target.projectId !== record.sourceProjectId) {
          record.outcome = "unknown";
          persistPendingBranch(window.localStorage, record);
          return false;
        }
        record.target = target;
        record.outcome = "succeeded";
        persistPendingBranch(window.localStorage, record);
        return restoreBranchTarget(record);
      }
      if (operation.outcome === "not_started") {
        record.outcome = "not_started";
        persistPendingBranch(window.localStorage, record);
        if (!retryNotStarted) return false;
        return submitBranch(record);
      }
      if (operation.outcome === "failed") {
        record.outcome = "failed";
        persistPendingBranch(window.localStorage, record);
        clearPendingBranch(window.localStorage, record);
        setError(
          language === "zh-CN"
            ? "创建分支操作明确失败，可以重新尝试。"
            : "Fork operation definitively failed; it can be tried again.",
        );
        return false;
      }
      record.outcome = operation.outcome === "pending" ? "prepared" : "unknown";
      persistPendingBranch(window.localStorage, record);
      setError(
        language === "zh-CN"
          ? "分支操作结果仍未知，已保留原操作；刷新状态后可安全继续。"
          : "Fork outcome remains unknown. Its operation identity is retained; reconcile before continuing.",
      );
      return false;
    },
    [restoreBranchTarget, language],
  );
  const submitBranch = async (record: PendingBranch): Promise<boolean> => {
    try {
      const result = await window.tsunami.request("forkSession", {
        sessionId: record.sourceSessionId,
        keepUserTurns: record.keepUserTurns,
        operationId: record.operationId,
      });
      const target = parseForkTarget(result, record.sourceSessionId);
      if (!target || target.projectId !== record.sourceProjectId)
        throw new Error("Fork result did not match its source session.");
      record.target = target;
      record.outcome = "succeeded";
      persistPendingBranch(window.localStorage, record);
      return restoreBranchTarget(record);
    } catch (reason) {
      const metadata = operationMetadata(reason);
      if (
        metadata?.operationId &&
        metadata.operationId !== record.operationId
      ) {
        setError(reason instanceof Error ? reason.message : String(reason));
        return false;
      }
      const status = metadata?.outcome;
      if (status === "not_started") {
        record.outcome = "not_started";
        persistPendingBranch(window.localStorage, record);
        setError(reason instanceof Error ? reason.message : String(reason));
        return false;
      }
      record.outcome = "unknown";
      persistPendingBranch(window.localStorage, record);
      return reconcileBranch(record, false);
    }
  };
  const branchFromMessage = useCallback(
    async (messageId: string, text: string) => {
      if (!session || branchInFlight.current) return;
      branchInFlight.current = true;
      const source = session;
      try {
        const bodySha256 = await branchBodySha256(text);
        let record = readPendingBranch(
          window.localStorage,
          source.id,
          messageId,
        );
        if (record) {
          if (
            record.sourceProjectId !== source.projectId ||
            record.bodySha256 !== bodySha256 ||
            record.text !== text
          ) {
            setError(
              language === "zh-CN"
                ? "该消息的分支操作版本已变化；保留旧操作以防重复创建。"
                : "This message's branch version changed; the previous operation is retained to prevent a duplicate fork.",
            );
            return;
          }
          if (record.target) {
            await restoreBranchTarget(record);
            return;
          }
          await reconcileBranch(record, true);
          return;
        }
        const messageIndex = messages.findIndex(
          (item) =>
            item.id === messageId &&
            item.sessionId === source.id &&
            item.role === "user",
        );
        if (messageIndex < 0) {
          setError(
            language === "zh-CN"
              ? "无法验证源消息身份，未创建分支。"
              : "Could not verify the source message; no fork was started.",
          );
          return;
        }
        const sourceMessage = messages[messageIndex]!;
        const sourceVersion =
          sourceMessage.content?.state === "partial"
            ? sourceMessage.content.sha256
            : await branchBodySha256(sourceMessage.text);
        if (sourceVersion !== bodySha256) {
          setError(
            language === "zh-CN"
              ? "源消息正文版本已变化，未创建分支。"
              : "The source message body version changed; no fork was started.",
          );
          return;
        }
        const keepUserTurns = messages
          .slice(0, messageIndex)
          .filter((item) => item.role === "user").length;
        record = {
          version: 1,
          sourceProjectId: source.projectId,
          sourceSessionId: source.id,
          sourceMessageId: messageId,
          bodySha256,
          text,
          keepUserTurns,
          operationId: crypto.randomUUID(),
          outcome: "prepared",
        };
        persistPendingBranch(window.localStorage, record);
        await submitBranch(record);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        branchInFlight.current = false;
        if (branchRecoveryDeferredRef.current) {
          branchRecoveryDeferredRef.current = false;
          setBranchRecoveryTick((tick) => tick + 1);
        }
      }
    },
    [session, messages, restoreBranchTarget, reconcileBranch, language],
  );
  branchRef.current = (id, text) => void branchFromMessage(id, text);
  useEffect(() => {
    if (!session || (standaloneSessionId && standaloneSessionId !== session.id))
      return;
    if (branchInFlight.current) {
      branchRecoveryDeferredRef.current = true;
      return;
    }
    branchRecoveryDeferredRef.current = false;
    let active = true;
    void (async () => {
      let pending: PendingBranch[];
      try {
        pending = readPendingBranches(window.localStorage);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
        return;
      }
      for (const record of pending) {
        if (!active || record.sourceSessionId !== session.id) continue;
        const found = messages.find(
          (item) =>
            item.id === record.sourceMessageId &&
            item.sessionId === session.id &&
            item.role === "user",
        );
        if (!found) continue;
        const sourceVersion =
          found.content?.state === "partial"
            ? found.content.sha256
            : await branchBodySha256(found.text);
        if (!active) return;
        if (sourceVersion !== record.bodySha256) {
          setError(
            language === "zh-CN"
              ? "待恢复分支对应的源消息版本已变化，未应用旧草稿。"
              : "The source message changed since this branch operation; its old draft was not applied.",
          );
          continue;
        }
        if (branchInFlight.current) {
          branchRecoveryDeferredRef.current = true;
          return;
        }
        branchInFlight.current = true;
        try {
          if (record.target) await restoreBranchTarget(record);
          else await reconcileBranch(record, false);
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : String(reason));
        } finally {
          branchInFlight.current = false;
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [
    session?.id,
    messages,
    restoreBranchTarget,
    reconcileBranch,
    standaloneSessionId,
    branchRecoveryTick,
  ]);
  const rewindRun = useCallback(
    async (runId: string, undo?: string) => {
      const zh = language === "zh-CN";
      const target = { runId, ...(undo ? { undo } : {}) };
      try {
        const changes = (await window.tsunami.request("rewindRun", {
          ...target,
          preview: true,
        })) as RewindResult;
        if (!changes.ok) {
          setError(changes.message);
          return;
        }
        const label = undo
          ? zh
            ? "撤销回退"
            : "Undo rewind"
          : zh
            ? "回退"
            : "Rewind";
        if (
          !(await confirm({
            title: undo
              ? `${label}${zh ? "？" : "?"}`
              : zh
                ? "把项目文件回退到这次运行开始前？"
                : "Rewind project files to before this run?",
            description: rewindQuestion(changes, language),
            danger: true,
            confirmLabel: label,
            cancelLabel: zh ? "取消" : "Cancel",
          }))
        )
          return;
        const result = (await window.tsunami.request(
          "rewindRun",
          target,
        )) as RewindResult;
        if (!result.ok) setError(result.message);
        void refreshInBackground();
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    },
    [language, refresh],
  );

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
  const showPlan = () => {
    const plan = scrollContainerRef.current?.querySelector<HTMLDetailsElement>(
      ".collaboration-plan",
    );
    if (!plan) return;
    plan.open = true;
    plan
      .querySelector(".collaboration-plan-actions")
      ?.scrollIntoView({ block: "center" });
  };

  // Follow new output only while the user is at the bottom; scrolling up to
  // read history stops the view from being pulled back down.
  const stickToBottomRef = useRef(true);
  const [scrollView, setScrollView] = useState<HTMLElement | null>(null);
  const holdScrollView = useCallback((view: HTMLElement | null) => {
    scrollContainerRef.current = view;
    setScrollView(view);
  }, []);
  useEffect(() => {
    if (!scrollView) return;
    let top = scrollView.scrollTop;
    const onScroll = () => {
      const isUp = scrollView.scrollTop < top;
      top = scrollView.scrollTop;
      // The end also gets out of view when something below the conversation takes its room.
      if (isUp || isNearBottom(scrollView))
        stickToBottomRef.current = isNearBottom(scrollView);
    };
    const onResize = new ResizeObserver(() => {
      if (stickToBottomRef.current)
        scrollView.scrollTop = scrollView.scrollHeight;
    });
    scrollView.addEventListener("scroll", onScroll, { passive: true });
    onResize.observe(scrollView);
    return () => {
      scrollView.removeEventListener("scroll", onScroll);
      onResize.disconnect();
    };
  }, [scrollView]);
  useEffect(() => {
    if (!stickToBottomRef.current) return;
    const el = scrollContainerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [
    messages.length,
    sessionEvents.length,
    currentRun?.id,
    streamingText?.text.length,
    // The questions below the conversation take some of its height.
    approvalQueue.length,
  ]);

  const windowed = useMemo(
    () => windowMessages(messages, windowSize),
    [messages, windowSize],
  );
  // Reset the window whenever the selected session changes.
  useEffect(() => {
    setWindowSize(INITIAL_WINDOW);
  }, [selectedSession]);
  // Opening a session continues in its mode, until the user chooses another one. A goal is
  // continued from its own panel.
  useEffect(() => {
    if (session) setMode(session.mode === "goal" ? "execute" : session.mode);
  }, [session?.id]);

  // Immediate jump to bottom when switching session
  useEffect(() => {
    stickToBottomRef.current = true;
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
        // New projects inherit the owner's current default instead of the
        // engine default, so a fresh project can actually run in YOLO mode.
        permissionMode: permission,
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
  newSessionRef.current = () => newSession();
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
  function rememberPrompt(prompt: string): void {
    setPromptHistory((current) => {
      const next = pushHistory(current, prompt);
      if (next !== current)
        localStorage.setItem("tsunami.promptHistory", JSON.stringify(next));
      return next;
    });
  }

  async function send(): Promise<void> {
    if ((!input.trim() && attachedFiles.length === 0) || !session) return;
    const swarmCmd = parseSwarmPrompt(input);
    if (swarmCmd) {
      setSwarmDraft((prev) => ({
        objective: swarmCmd.objective || undefined,
        domain: swarmCmd.domain ?? (mode === "solve" ? "sci" : "code"),
        launchSeq: (prev?.launchSeq ?? 0) + 1,
      }));
      setInput("");
      setView("workspace");
      openDockTarget("swarm", { preferredWidth: 520 }, { userInitiated: true });
      return;
    }
    const command = parseModePrompt(input);
    if ((command?.mode ?? mode) === "goal") {
      if (command) setInput(command.prompt);
      setShowGoal(true);
      return;
    }
    if (attachedFiles.some((file) => file.id.startsWith("pending_"))) {
      setError(
        language === "zh-CN"
          ? "图片仍在上传，请稍候"
          : "Images are still uploading",
      );
      return;
    }
    const typed =
      input.trim() ||
      (language === "zh-CN"
        ? "请查看附带的图片。"
        : "Please inspect the attached image.");
    const attachmentIds = attachedFiles.map((file) => file.id);
    rememberPrompt(typed);
    if (command) {
      handleModeChange(command.mode);
      setInput(command.prompt);
    }
    await dispatchPrompt(session.id, command?.prompt ?? typed, {
      attachmentIds,
      promptMode: command?.mode,
    });
  }

  function forgetSubmission(submission: MessageSubmission): void {
    removeMessageSubmission(window.localStorage, submission);
    setUnconfirmedSubmissions(readMessageSubmissions(window.localStorage));
  }

  /** Once the Host has answered, it either has a message or will never get it. */
  async function settleSubmission(
    submission: MessageSubmission,
  ): Promise<"succeeded" | "not_started"> {
    if (
      await window.tsunami.request("getQueuedMessage", { id: submission.id })
    ) {
      void refreshInBackground();
      return "succeeded";
    }
    forgetSubmission(submission);
    return "not_started";
  }

  async function queryFailure(
    { submission }: RequestFailure,
    operationId: string,
  ): Promise<OperationState> {
    const operation = (await window.tsunami.request("getOperation", {
      operationId,
    })) as OperationState;
    if (operation.outcome === "pending") return operation;
    if (submission)
      return { ...operation, outcome: await settleSubmission(submission) };
    if (operation.outcome === "succeeded") void refreshInBackground();
    return operation;
  }

  async function dispatchPrompt(
    sessionId: string,
    prompt: string,
    {
      attachmentIds = [],
      promptMode = mode,
      clearInput = true,
      original,
    }: {
      attachmentIds?: string[];
      promptMode?: AgentMode;
      clearInput?: boolean;
      original?: MessageSubmission;
    },
  ): Promise<boolean> {
    if (inFlightSubmissions.current.has(sessionId)) return false;
    const target = snapshot?.sessions.find((item) => item.id === sessionId);
    if (!target || target.projectId !== project?.id) {
      setError(
        language === "zh-CN"
          ? "项目与会话不匹配，请重新选择会话后发送。"
          : "The project and session do not match. Select the session again.",
      );
      return false;
    }
    inFlightSubmissions.current.add(sessionId);
    setIsSending(true);
    setFailure(undefined);
    const saved = readMessageSubmissions(window.localStorage);
    let submission = original;
    try {
      // Wait for any in-flight permission change (e.g. selecting YOLO and
      // pressing Enter immediately) so Host sees the updated project policy.
      await pendingPermissionSyncRef.current;
      const provider = snapshot?.providers.find(
        (item) => item.id === activeProviderId,
      );
      submission ??= await createLockedMessageSubmission({
        sessionId,
        projectId: target.projectId,
        prompt,
        mode: promptMode,
        permissionMode: permissionRef.current,
        executionMode,
        providerId: activeProviderId,
        providerVersion: provider ? providerRevision(provider) : undefined,
        attachmentIds,
        clearInput,
      });
      setUnconfirmedSubmissions(readMessageSubmissions(window.localStorage));
      const accepted = await window.tsunami.request("enqueueMessage", {
        ...submission,
      });
      if ((accepted as { status?: string })?.status !== "cancelled")
        acceptSubmission(submission);
      forgetSubmission(submission);
      // The panel follows the problem that the user has asked now.
      if (submission.mode === "solve") setChosenReportId(undefined);
      await refresh();
      return true;
    } catch (reason) {
      let outcome = failureOutcome(reason);
      if (submission && outcome === "not_started" && !saved[submission.id])
        forgetSubmission(submission);
      else if (submission && outcome && outcome !== "unanswered")
        outcome = await settleSubmission(submission).catch(() => outcome);
      setFailure({
        reason:
          language === "zh-CN" && reason instanceof UnconfirmedSubmissionError
            ? "上一条消息是否已发送还没有确认。请先在输入框上方重试或取消它，再发送新的消息。"
            : reason instanceof Error
              ? reason.message
              : String(reason),
        outcome,
        submission,
        ...(clearInput &&
        (parseModePrompt(input)?.prompt ?? input.trim()) === prompt
          ? { draftSessionId: sessionId }
          : {}),
      });
      return false;
    } finally {
      inFlightSubmissions.current.delete(sessionId);
      setIsSending(inFlightSubmissions.current.size > 0);
    }
  }
  async function sendDockPrompt(prompt: string): Promise<boolean> {
    if (!session) return false;
    return dispatchPrompt(session.id, prompt, { clearInput: false });
  }
  const insertIntoComposer = useCallback(
    (snippet: string) => {
      const trimmed = snippet.trim();
      if (!trimmed) return;
      setView("workspace");
      setActiveDiffFile(null);
      setInput(input.trim() ? `${input.trimEnd()}\n\n${trimmed}` : trimmed);
      requestAnimationFrame(() => {
        const el =
          document.querySelector<HTMLTextAreaElement>(".composer textarea");
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
    },
    [input, setInput],
  );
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
  function selectThinkingLevel(level: ThinkingLevel): void {
    const previous = thinkingLevel;
    refreshVersion.current += 1;
    setThinkingLevel(level);
    void window.tsunami
      .request("setSetting", { key: "thinkingLevel", value: level })
      .catch((reason: unknown) => {
        setThinkingLevel(previous);
        setError(reason instanceof Error ? reason.message : String(reason));
      });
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
      setError(
        result.error ??
          (language === "zh-CN"
            ? "ChatGPT 登录没有完成"
            : "ChatGPT login did not complete"),
      );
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
      if (!result.ok)
        setError(
          result.error ??
            (language === "zh-CN"
              ? "ChatGPT 退出登录失败"
              : "ChatGPT logout failed"),
        );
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
  async function createGoal(options?: {
    objective: string;
    acceptanceCriteria: string[];
    budget: import("../shared/contracts").Goal["budget"];
  }): Promise<void> {
    if (!project || !(options?.objective ?? input).trim()) return;
    await window.tsunami.request("createGoal", {
      projectId: project.id,
      objective: options?.objective ?? input.trim(),
      acceptanceCriteria: options?.acceptanceCriteria ?? [],
      ...(options ? { budget: options.budget } : {}),
    });
    setInput("");
    setShowGoal(false);
    await refresh();
  }

  async function renameSession(
    sessionId: string,
    title: string,
  ): Promise<void> {
    setRenamingSession(undefined);
    if (!title.trim()) return;
    try {
      await window.tsunami.request("renameSession", { sessionId, title });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function deleteSession(sessionId: string): Promise<void> {
    setDeletingSessionId(undefined);
    try {
      await window.tsunami.request("deleteSession", { sessionId });
      if (selectedSession === sessionId) setSelectedSession(undefined);
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function updateSessionMeta(
    sessionId: string,
    patch: SessionMetaPatch,
  ): Promise<void> {
    try {
      await window.tsunami.request("updateSessionMeta", {
        sessionId,
        ...patch,
      });
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  async function forkSessionById(sessionId: string): Promise<void> {
    try {
      const fork = (await window.tsunami.request("forkSession", {
        sessionId,
      })) as Session;
      await refresh();
      setSelectedSession(fork.id);
      setView("workspace");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  function buildSessionMenu(target: Session): ContextMenuItem[] {
    const zh = language === "zh-CN";
    const groups = [
      ...new Set(
        (snapshot?.sessions ?? [])
          .filter((s) => s.projectId === target.projectId && s.group)
          .map((s) => s.group as string),
      ),
    ].sort();
    const title = getSessionDisplayTitle(target, snapshot?.messages, "");
    return [
      {
        label: zh ? "打开方式" : "Open in",
        submenu: [
          {
            label: zh ? "分屏视图" : "Split view",
            shortcut: "1",
            disabled: target.id === session?.id,
            onSelect: () => {
              setSplitSessionId(target.id);
              setView("workspace");
            },
          },
          {
            label: zh ? "新窗口" : "New window",
            shortcut: "2",
            onSelect: () =>
              void window.tsunami
                .openSessionWindow(target.id)
                .catch((reason) => setError(String(reason))),
          },
          { type: "separator" },
          {
            label: "VS Code",
            shortcut: "3",
            onSelect: () =>
              void window.tsunami
                .openProjectIn(target.projectId, "vscode")
                .catch((reason) => setError(String(reason))),
          },
          {
            label: zh ? "资源管理器" : "Explorer",
            shortcut: "4",
            onSelect: () =>
              void window.tsunami
                .openProjectIn(target.projectId, "explorer")
                .catch((reason) => setError(String(reason))),
          },
        ],
      },
      { type: "separator" },
      {
        label: target.pinned
          ? zh
            ? "取消置顶"
            : "Unpin"
          : zh
            ? "置顶"
            : "Pin",
        shortcut: "P",
        onSelect: () =>
          void updateSessionMeta(target.id, { pinned: !target.pinned }),
      },
      {
        label: target.unread
          ? zh
            ? "标记为已读"
            : "Mark as read"
          : zh
            ? "标记为未读"
            : "Mark as unread",
        shortcut: "U",
        onSelect: () =>
          void updateSessionMeta(target.id, { unread: !target.unread }),
      },
      {
        label: zh ? "重命名" : "Rename",
        shortcut: "R",
        onSelect: () => setRenamingSession({ id: target.id, title }),
      },
      {
        label: zh ? "分叉" : "Fork",
        shortcut: "F",
        onSelect: () => void forkSessionById(target.id),
      },
      { type: "separator" },
      {
        label: zh ? "移动到分组" : "Move to group",
        submenu: [
          ...groups.map(
            (group): ContextMenuItem => ({
              label: group === target.group ? `✓ ${group}` : group,
              disabled: group === target.group,
              onSelect: () => void updateSessionMeta(target.id, { group }),
            }),
          ),
          ...(groups.length > 0 ? [{ type: "separator" } as const] : []),
          {
            label: zh ? "新建分组…" : "New group…",
            onSelect: () => setGroupPrompt({ sessionId: target.id, value: "" }),
          },
          ...(target.group
            ? [
                {
                  label: zh ? "移出分组" : "Remove from group",
                  onSelect: () =>
                    void updateSessionMeta(target.id, { group: null }),
                },
              ]
            : []),
        ],
      },
      { type: "separator" },
      {
        label: target.archived
          ? zh
            ? "取消归档"
            : "Unarchive"
          : zh
            ? "归档"
            : "Archive",
        shortcut: "A",
        onSelect: () => {
          void updateSessionMeta(target.id, { archived: !target.archived });
          if (!target.archived && splitSessionId === target.id)
            setSplitSessionId(undefined);
        },
      },
      {
        label: zh ? "删除" : "Delete",
        shortcut: "D",
        danger: true,
        onSelect: () => setDeletingSessionId(target.id),
      },
    ];
  }

  async function attachImages(files: File[]): Promise<void> {
    if (!session || !project) return;
    if (files.length + attachedFiles.length > 8) {
      setError(
        language === "zh-CN"
          ? "每条消息最多添加 8 张图片"
          : "A message can contain up to eight images",
      );
      return;
    }
    for (const file of files) {
      const pendingId = `pending_${crypto.randomUUID()}`;
      const previewUrl = URL.createObjectURL(file);
      previewUrls.current.add(previewUrl);
      setAttachedFiles((current) => [
        ...current,
        {
          id: pendingId,
          name: file.name || "image",
          mimeType: file.type,
          sizeBytes: file.size,
          previewUrl,
        },
      ]);
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const saved = (await window.tsunami.request("attachData", {
          dataBase64: bytesToBase64(bytes),
          name: file.name || `pasted-${Date.now()}.png`,
          mimeType: file.type,
          projectId: project?.id,
          sessionId: session?.id,
        })) as { id: string };
        setAttachedFiles((current) =>
          current.map((item) =>
            item.id === pendingId ? { ...item, id: saved.id } : item,
          ),
        );
      } catch (reason) {
        URL.revokeObjectURL(previewUrl);
        previewUrls.current.delete(previewUrl);
        setAttachedFiles((current) =>
          current.filter((item) => item.id !== pendingId),
        );
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    }
  }

  function removeComposerAttachment(id: string): void {
    const file = attachedFiles.find((item) => item.id === id);
    if (file) {
      URL.revokeObjectURL(file.previewUrl);
      previewUrls.current.delete(file.previewUrl);
    }
    setAttachedFiles((current) => current.filter((item) => item.id !== id));
  }

  async function attachFile(): Promise<void> {
    if (!session || !project) return;
    const file = await window.tsunami.pickFile();
    if (!file) return;
    try {
      const saved = (await window.tsunami.request("attachFile", {
        sourcePath: file,
        projectId: project?.id,
        sessionId: session?.id,
      })) as { id: string; name: string; mimeType?: string; sizeBytes: number };
      if (
        !saved.mimeType ||
        !/^image\/(png|jpeg|gif|webp)$/.test(saved.mimeType)
      )
        throw new Error(
          language === "zh-CN"
            ? "对话附件目前仅支持 PNG、JPEG、GIF 或 WebP 图片"
            : "Conversation attachments support PNG, JPEG, GIF or WebP images",
        );
      const image = (await window.tsunami.request("readAttachmentImage", {
        attachmentId: saved.id,
        sessionId: session?.id,
      })) as { data: string; mimeType: string };
      const previewUrl = `data:${image.mimeType};base64,${image.data}`;
      setAttachedFiles((current) => [
        ...current,
        {
          id: saved.id,
          name: saved.name,
          mimeType: image.mimeType,
          sizeBytes: saved.sizeBytes,
          previewUrl,
        },
      ]);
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
      const problems = (await window.tsunami.request("skillDiagnostics", {
        id,
      })) as Array<{ message: string; path?: string }>;
      setError(
        problems
          .map(({ message, path }) => (path ? `${path}: ${message}` : message))
          .join("\n") ||
          (language === "zh-CN"
            ? "没有发现技能的问题。"
            : "No problems with the skills were found."),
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
      snapshot?.sessions.filter(
        (s) => s.projectId === id && !s.archived && !s.parentSessionId,
      ) ?? [];
    if (projectSessions.length > 0 && projectSessions[0]) {
      setSelectedSession(projectSessions[0].id);
    } else {
      setSelectedSession(undefined);
    }
    const targetProject = snapshot?.projects.find((p) => p.id === id);
    if (
      targetProject &&
      permissionRef.current === "yolo" &&
      targetProject.permissionMode !== "yolo"
    ) {
      permissionSyncRef.current = `${id}:yolo`;
      const syncPromise = window.tsunami
        .request("setProjectPermission", {
          projectId: id,
          permissionMode: "yolo",
        })
        .then(() => refreshInBackground())
        .catch(() => undefined);
      pendingPermissionSyncRef.current = pendingPermissionSyncRef.current
        .catch(() => undefined)
        .then(() => syncPromise);
    }
    void window.tsunami
      .request("setSetting", { key: "lastProjectId", value: id })
      .catch(() => {});
  }

  if (!snapshot && !refreshError)
    return (
      <div className="loading-screen">
        <span className="wordmark">TSUNAMI</span>
        <span className="loading-dot" />
        {hostInterruption && (
          <HostStatusBanner
            interruption={hostInterruption}
            language={language}
            starting
          />
        )}
      </div>
    );
  // The last snapshot says "ready" also while the Host no longer answers.
  const hostAnswers = snapshot?.host.status === "ready" && !hostInterruption;
  const isMacPlatform =
    typeof window !== "undefined" && window.tsunami?.platform === "darwin";
  const modKeyLabel = isMacPlatform ? "⌘" : "Ctrl+";
  const effectiveDark =
    theme === "dark" ||
    (theme === "system" &&
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);
  const abortCurrentRun = currentRun
    ? () => {
        void window.tsunami
          .request("abortRun", { runId: currentRun.id })
          .then(() => refresh())
          .catch((reason) =>
            setError(
              (language === "zh-CN"
                ? "停止结果未知，请查询运行状态："
                : "Stop outcome unknown. Query run status: ") + String(reason),
            ),
          );
      }
    : undefined;
  const activeToolName = session ? activeToolBySession[session.id] : undefined;
  const showFloatingApprovals =
    approvalQueue.length > 0 &&
    (view !== "workspace" || Boolean(activeDiffFile) || reportExpanded);

  const workflowNav = (
    <TaskWorkflowNav
      language={language}
      pending={approvalQueue.length}
      active={
        view === "goals"
          ? "verification"
          : rightPanel === "artifacts"
            ? "delivery"
            : rightPanel === "changes" || sidebarTab === "changes"
              ? "changes"
              : "task"
      }
      onSelect={(id) => {
        if (id === "verification") {
          setView("goals");
          return;
        }
        setView("workspace");
        if (id === "pending") {
          setActiveDiffFile(null);
          setReportExpanded(false);
          requestAnimationFrame(() => {
            const banner =
              document.querySelector<HTMLElement>(".approval-banner");
            if (!banner) return;
            banner.setAttribute("tabindex", "-1");
            banner.scrollIntoView({ block: "nearest" });
            banner.focus({ preventScroll: true });
          });
        } else if (id === "changes") {
          setSidebarTab("changes");
          setSidebarOpen(true);
        } else if (id === "delivery") handleManualPanelChange("artifacts");
        else handleManualPanelChange(undefined);
      }}
    />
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
                  ? `隐藏侧边栏 (${modKeyLabel}B)`
                  : `Hide sidebar (${modKeyLabel}B)`
                : language === "zh-CN"
                  ? `显示侧边栏 (${modKeyLabel}B)`
                  : `Show sidebar (${modKeyLabel}B)`
            }
            aria-label={language === "zh-CN" ? "切换侧边栏" : "Toggle sidebar"}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor">
              <path d="M2 3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3zm5 1H3v8h4V4zm1 8h5V4H8v8z" />
            </svg>
          </button>
          <img
            className="titlebar-brand-icon"
            src="./branding/icon.png"
            width="20"
            height="20"
            alt=""
          />
          <span className="titlebar-brand">TSUNAMI</span>
          <span
            className={`host-dot ${hostAnswers ? "ready" : ""}`}
            title={
              snapshot && hostAnswers
                ? snapshot.host.securityWarnings?.length
                  ? `${t.hostReady}\n${snapshot.host.securityWarnings.join("\n")}`
                  : t.hostReady
                : t.hostDisconnected
            }
          />
        </div>
        <div className="titlebar-drag-region">
          <button
            type="button"
            className="titlebar-command-trigger ui-focus-ring"
            onClick={() => setPaletteOpen(true)}
            title={
              language === "zh-CN"
                ? `打开命令面板 (${modKeyLabel}K)`
                : `Open command palette (${modKeyLabel}K)`
            }
          >
            <AppIcon name="search" size={12} />
            <span className="titlebar-title-text">
              {project
                ? `${project.name}${sessionTitle ? ` — ${sessionTitle}` : ""}`
                : language === "zh-CN"
                  ? "搜索命令或会话…"
                  : "Search commands or sessions…"}
            </span>
            <kbd className="titlebar-command-kbd">
              {window.tsunami?.platform === "darwin" ? "⌘ K" : "Ctrl K"}
            </kbd>
          </button>
        </div>
        {window.tsunami?.platform !== "darwin" && (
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
        )}
      </header>

      <div
        className={`app-shell ${sidebarOpen ? "" : "sidebar-collapsed"} ${isResizingSidebar ? "is-resizing" : ""}`}
      >
        {/* ─── Sidebar (keeps Activity Bar docked on desktop when drawer collapses) ─── */}
        {(sidebarOpen || !isNarrow) && (
          <aside
            className={`sidebar${sidebarOpen ? "" : " sidebar-rail-only"}`}
            style={
              sidebarOpen
                ? {
                    width: `${sidebarWidth}px`,
                    minWidth: `${sidebarWidth}px`,
                    maxWidth: `${sidebarWidth}px`,
                  }
                : undefined
            }
          >
            {/* VS Code Style Activity Bar */}
            <div
              className="activity-bar"
              role="navigation"
              aria-label={language === "zh-CN" ? "主导航" : "Main navigation"}
            >
              <div className="activity-bar-group">
                <button
                  type="button"
                  className={`activity-bar-btn ${sidebarOpen && sidebarTab === "explorer" && view === "workspace" ? "active" : ""}`}
                  onClick={() => {
                    if (
                      sidebarOpen &&
                      sidebarTab === "explorer" &&
                      view === "workspace"
                    ) {
                      setSidebarOpen(false);
                    } else {
                      setSidebarTab("explorer");
                      setSidebarOpen(true);
                      if (view !== "workspace") setView("workspace");
                    }
                  }}
                  title={
                    language === "zh-CN" ? "资源管理器 (项目)" : "Explorer"
                  }
                >
                  <AppIcon name="files" />
                </button>

                <button
                  type="button"
                  className={`activity-bar-btn ${sidebarOpen && sidebarTab === "changes" && view === "workspace" ? "active" : ""}`}
                  onClick={() => {
                    if (
                      sidebarOpen &&
                      sidebarTab === "changes" &&
                      view === "workspace"
                    ) {
                      setSidebarOpen(false);
                    } else {
                      setSidebarTab("changes");
                      setSidebarOpen(true);
                      if (view !== "workspace") setView("workspace");
                    }
                  }}
                  title={language === "zh-CN" ? "源代码管理" : "Source Control"}
                >
                  <AppIcon name="gitBranch" />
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
                  <AppIcon name="calendarClock" />
                </button>
                <button
                  type="button"
                  className={`activity-bar-btn ${view === "memory" ? "active" : ""}`}
                  onClick={() => setView("memory")}
                  title={t.memory}
                >
                  <AppIcon name="brain" />
                </button>
                <button
                  type="button"
                  className={`activity-bar-btn ${view === "browser" ? "active" : ""}`}
                  onClick={() => setView("browser")}
                  title={
                    language === "zh-CN" ? "内置浏览器" : "Built-in browser"
                  }
                  aria-label={
                    language === "zh-CN" ? "内置浏览器" : "Built-in browser"
                  }
                >
                  <AppIcon name="browser" />
                </button>
                <button
                  type="button"
                  className={`activity-bar-btn ${view === "settings" ? "active" : ""}`}
                  onClick={() => setView("settings")}
                  title={t.settings}
                >
                  <AppIcon name="settings" />
                </button>
                <button
                  type="button"
                  className="activity-bar-btn"
                  onClick={() => applyTheme(effectiveDark ? "light" : "dark")}
                  title={t.theme}
                >
                  <AppIcon name={effectiveDark ? "sun" : "moon"} />
                </button>
              </div>
            </div>

            {/* Sidebar Content Pane */}
            {sidebarOpen && (
              <>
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
                          <AppIcon name="plus" size={15} />
                        </button>
                      </div>
                      <input
                        type="search"
                        className="session-search"
                        value={sessionFilter}
                        onChange={(event) =>
                          setSessionFilter(event.target.value)
                        }
                        placeholder={
                          language === "zh-CN"
                            ? "搜索会话…"
                            : "Search sessions…"
                        }
                        aria-label={
                          language === "zh-CN" ? "搜索会话" : "Search sessions"
                        }
                      />
                      {(showArchived ||
                        (snapshot?.sessions.some((s) => s.archived) ??
                          false)) && (
                        <button
                          type="button"
                          className={`session-archive-toggle${showArchived ? " active" : ""}`}
                          aria-pressed={showArchived}
                          onClick={() => setShowArchived((value) => !value)}
                        >
                          {showArchived
                            ? language === "zh-CN"
                              ? "← 返回会话"
                              : "← Back to sessions"
                            : `${language === "zh-CN" ? "已归档" : "Archived"} (${
                                snapshot?.sessions.filter((s) => s.archived)
                                  .length ?? 0
                              })`}
                        </button>
                      )}
                      <div className="project-tree-scroll">
                        {(snapshot?.projects ?? []).map((item) => {
                          const query = sessionFilter.trim().toLowerCase();
                          const children = (
                            snapshot?.sessions.filter(
                              (s) =>
                                s.projectId === item.id &&
                                // Sub-agent sessions live in their parent's dock panel.
                                !s.parentSessionId &&
                                Boolean(s.archived) === showArchived &&
                                (!query ||
                                  getSessionDisplayTitle(
                                    s,
                                    snapshot?.messages,
                                    "",
                                  )
                                    .toLowerCase()
                                    .includes(query)),
                            ) ?? []
                          )
                            .slice()
                            .sort(
                              (a, b) =>
                                Number(Boolean(b.pinned)) -
                                  Number(Boolean(a.pinned)) ||
                                (a.group ?? "").localeCompare(b.group ?? ""),
                            );
                          if (query && children.length === 0) return null;
                          const expanded =
                            Boolean(query) ||
                            (expandedProjects[item.id] ??
                              item.id === selectedProject);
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
                                    <AppIcon
                                      name={
                                        expanded
                                          ? "chevronDown"
                                          : "chevronRight"
                                      }
                                      size={14}
                                    />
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
                                  <AppIcon name="plus" size={14} />
                                </button>
                              </div>
                              {expanded && (
                                <div className="project-tree-sessions">
                                  {children.map((child, index) => {
                                    const previous = children[index - 1];
                                    const sectionLabel = child.pinned
                                      ? previous?.pinned
                                        ? undefined
                                        : language === "zh-CN"
                                          ? "置顶"
                                          : "Pinned"
                                      : child.group &&
                                          previous?.group !== child.group
                                        ? child.group
                                        : undefined;
                                    return (
                                      <Fragment key={child.id}>
                                        {sectionLabel && (
                                          <div className="session-group-row">
                                            <span>{sectionLabel}</span>
                                            <small>
                                              {
                                                children.filter((entry) =>
                                                  child.pinned
                                                    ? entry.pinned
                                                    : entry.group ===
                                                      child.group,
                                                ).length
                                              }
                                            </small>
                                          </div>
                                        )}
                                        {renamingSession?.id === child.id ? (
                                          <form
                                            key={child.id}
                                            className="session-rename"
                                            onSubmit={(event) => {
                                              event.preventDefault();
                                              void renameSession(
                                                child.id,
                                                renamingSession.title,
                                              );
                                            }}
                                          >
                                            <input
                                              ref={(el) => el?.focus()}
                                              value={renamingSession.title}
                                              aria-label={
                                                language === "zh-CN"
                                                  ? "会话名称"
                                                  : "Session name"
                                              }
                                              onChange={(event) =>
                                                setRenamingSession({
                                                  id: child.id,
                                                  title: event.target.value,
                                                })
                                              }
                                              onKeyDown={(event) => {
                                                if (event.key === "Escape")
                                                  setRenamingSession(undefined);
                                              }}
                                              onBlur={() =>
                                                setRenamingSession(undefined)
                                              }
                                            />
                                          </form>
                                        ) : (
                                          <div
                                            className="session-item-row"
                                            key={child.id}
                                            onContextMenu={(event) => {
                                              event.preventDefault();
                                              setSessionMenu({
                                                x: event.clientX,
                                                y: event.clientY,
                                                sessionId: child.id,
                                              });
                                            }}
                                          >
                                            <button
                                              type="button"
                                              className={`session-item ${child.id === session?.id ? "selected" : ""}${child.unread ? " unread" : ""}${sessionMenu?.sessionId === child.id ? " menu-open" : ""}`}
                                              onClick={() => {
                                                setSelectedProject(item.id);
                                                setSelectedSession(child.id);
                                                setActiveDiffFile(null);
                                                setView("workspace");
                                                if (child.unread)
                                                  void updateSessionMeta(
                                                    child.id,
                                                    {
                                                      unread: false,
                                                    },
                                                  );
                                              }}
                                            >
                                              <span
                                                className={`status-pill ${child.status}`}
                                              />
                                              {child.pinned && (
                                                <span
                                                  className="session-pin"
                                                  aria-label={
                                                    language === "zh-CN"
                                                      ? "已置顶"
                                                      : "Pinned"
                                                  }
                                                >
                                                  <AppIcon
                                                    name="pin"
                                                    size={11}
                                                  />
                                                </span>
                                              )}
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
                                            <span className="session-item-actions">
                                              <button
                                                type="button"
                                                aria-label={
                                                  language === "zh-CN"
                                                    ? "重命名"
                                                    : "Rename"
                                                }
                                                title={
                                                  language === "zh-CN"
                                                    ? "重命名"
                                                    : "Rename"
                                                }
                                                onClick={() =>
                                                  setRenamingSession({
                                                    id: child.id,
                                                    title:
                                                      getSessionDisplayTitle(
                                                        child,
                                                        snapshot?.messages,
                                                        "",
                                                      ),
                                                  })
                                                }
                                              >
                                                <AppIcon
                                                  name="pencil"
                                                  size={13}
                                                />
                                              </button>
                                              <button
                                                type="button"
                                                aria-label={
                                                  language === "zh-CN"
                                                    ? "删除会话"
                                                    : "Delete session"
                                                }
                                                title={
                                                  language === "zh-CN"
                                                    ? "删除会话"
                                                    : "Delete session"
                                                }
                                                onClick={() =>
                                                  setDeletingSessionId(child.id)
                                                }
                                              >
                                                <AppIcon name="x" size={14} />
                                              </button>
                                            </span>
                                          </div>
                                        )}
                                      </Fragment>
                                    );
                                  })}
                                  {children.length === 0 && (
                                    <button
                                      type="button"
                                      className="session-item-empty"
                                      onClick={() => void newSession(item.id)}
                                    >
                                      <AppIcon name="plus" size={14} />
                                      {t.newSession}
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                        {(reports.length > 0 ||
                          projectReports.error !== undefined) && (
                          <div className="sidebar-reports-section">
                            <div className="sidebar-reports-label">
                              <span>
                                {language === "zh-CN"
                                  ? "归档报告 · REPORTS"
                                  : "REPORTS ARCHIVE"}
                              </span>
                              <small>{projectReports.data?.length}</small>
                            </div>
                            <LoadFailure
                              loaded={projectReports}
                              what={
                                language === "zh-CN"
                                  ? "解题报告列表"
                                  : "The list of solve reports"
                              }
                              language={language}
                            />
                            {reports.slice(0, 6).map((rep) => (
                              <button
                                key={rep.reportId}
                                type="button"
                                className={`sidebar-report-item${openReportId === rep.reportId && rightPanel === "report" ? " active" : ""}`}
                                onClick={() =>
                                  openSolveReport(rep.reportId, false)
                                }
                                title={rep.title}
                              >
                                <span
                                  className={`sidebar-report-dot ${reportStatusMark(rep.status)}`}
                                  aria-hidden="true"
                                />
                                <span className="sidebar-report-title">
                                  <Tex text={rep.title} />
                                </span>
                                <span className="sidebar-report-meta">
                                  {rep.status !== "completed"
                                    ? reportStatusLabel(
                                        rep.status,
                                        language === "zh-CN",
                                      )
                                    : language === "zh-CN"
                                      ? `${rep.stepCount} 步`
                                      : `${rep.stepCount}st`}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                        {snapshot?.projects.length === 0 && (
                          <button
                            type="button"
                            className="project-tree-add"
                            onClick={addProject}
                          >
                            <AppIcon name="plus" size={14} /> {t.addProject}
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
                      onOpenCustomDiff={(payload) => {
                        setActiveDiffFile(payload.title);
                        setActiveDiffSubtitle(payload.subtitle);
                        setActiveDiffReadOnly(Boolean(payload.readOnly));
                        setActiveDiffStaged(false);
                        setActiveDiffContent(payload.diffText);
                      }}
                      onRevealFile={(relPath) => {
                        if (!project) return;
                        void window.tsunami.revealProjectFile(
                          project.id,
                          relPath,
                        );
                      }}
                      onRefresh={refreshGitStatus}
                      onOpenPullRequests={() => {
                        setView("workspace");
                        setRightPanel("pull-requests");
                        if (isNarrow) setSidebarOpen(false);
                      }}
                      language={language}
                      aiCommitMessages={
                        snapshot?.settings.aiCommitMessages === "1"
                      }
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
              </>
            )}
          </aside>
        )}
        {isNarrow && sidebarOpen && (
          <button
            type="button"
            className="sidebar-backdrop"
            aria-label={language === "zh-CN" ? "关闭侧边栏" : "Close sidebar"}
            onClick={() => setSidebarOpen(false)}
          />
        )}

        {/* ─── Main area ─── */}
        <main className="main-area">
          <header className={`topbar topbar-${view}`}>
            {view === "settings" ? (
              <>
                <div className="breadcrumbs">
                  {!sidebarOpen && (
                    <button
                      type="button"
                      className="breadcrumb-btn sidebar-expand-hint-btn"
                      onClick={() => setSidebarOpen(true)}
                      title={
                        language === "zh-CN" ? "显示侧边栏" : "Show sidebar"
                      }
                    >
                      <AppIcon name="panelLeft" size={16} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="topbar-back-btn"
                    onClick={() => setView("workspace")}
                    title={t.backToWorkspace}
                  >
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <line x1="19" y1="12" x2="5" y2="12" />
                      <polyline points="12 19 5 12 12 5" />
                    </svg>
                    <span>{t.backToWorkspace}</span>
                  </button>
                  <span className="slash">/</span>
                  <button
                    type="button"
                    className="breadcrumb-btn"
                    onClick={() => setSettingsTab("appearance")}
                  >
                    {t.settings}
                  </button>
                  <span className="slash">/</span>
                  <strong className="topbar-current-page">
                    {settingsTab === "appearance"
                      ? t.appearance
                      : settingsTab === "theme"
                        ? t.themeStudio
                        : settingsTab === "models"
                          ? t.models
                          : t.general}
                  </strong>
                </div>
                <div className="top-actions">
                  <SegmentedControl
                    role="tablist"
                    size="sm"
                    className="topbar-tabs-segment"
                    value={settingsTab}
                    onChange={setSettingsTab}
                    aria-label={t.settings}
                    options={[
                      {
                        value: "appearance",
                        label: t.appearance,
                        icon: <AppIcon name="sparkles" size={13} />,
                      },
                      {
                        value: "theme",
                        label: t.themeStudio,
                        icon: <AppIcon name="pencil" size={13} />,
                      },
                      {
                        value: "models",
                        label: t.models,
                        icon: <AppIcon name="brain" size={13} />,
                      },
                      {
                        value: "general",
                        label: t.general,
                        icon: <AppIcon name="settings" size={13} />,
                      },
                    ]}
                  />
                </div>
              </>
            ) : view !== "workspace" ? (
              <>
                <div className="breadcrumbs">
                  {!sidebarOpen && (
                    <button
                      type="button"
                      className="breadcrumb-btn sidebar-expand-hint-btn"
                      onClick={() => setSidebarOpen(true)}
                      title={
                        language === "zh-CN" ? "显示侧边栏" : "Show sidebar"
                      }
                    >
                      <AppIcon name="panelLeft" size={16} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="topbar-back-btn"
                    onClick={() => setView("workspace")}
                    title={t.backToWorkspace}
                  >
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <line x1="19" y1="12" x2="5" y2="12" />
                      <polyline points="12 19 5 12 12 5" />
                    </svg>
                    <span>{t.backToWorkspace}</span>
                  </button>
                  <span className="slash">/</span>
                  <strong className="topbar-current-page">
                    {getAuxiliaryViewTitle(view, t, language)}
                  </strong>
                </div>
                {view === "goals" && workflowNav}
              </>
            ) : (
              <>
                <div className="breadcrumbs">
                  {!sidebarOpen && (
                    <button
                      type="button"
                      className="breadcrumb-btn sidebar-expand-hint-btn"
                      onClick={() => setSidebarOpen(true)}
                      title={
                        language === "zh-CN" ? "显示侧边栏" : "Show sidebar"
                      }
                    >
                      <AppIcon name="panelLeft" size={16} />
                    </button>
                  )}
                  <button
                    type="button"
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
                        type="button"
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
                {project ? workflowNav : null}
                <div className="top-actions">
                  {/* Model quick-switch */}
                  <ModelPicker
                    providers={snapshot?.providers ?? []}
                    activeId={activeProviderId}
                    language={language}
                    label={t.selectModel}
                    onChange={selectProvider}
                    onOpenManagement={() => {
                      setSettingsTab("models");
                      setView("settings");
                    }}
                  />
                </div>
              </>
            )}
          </header>
          {currentRun && (
            <RunStatusBar
              run={currentRun}
              approval={approvalQueue.find(
                (item) =>
                  item.sessionId === session?.id &&
                  item.runId === currentRun.id,
              )}
              activeTool={activeToolName}
              language={language}
              t={t}
              onOpenRuns={() => {
                if (view !== "workspace") setView("workspace");
                handleManualPanelChange("runs");
              }}
              onAbort={abortCurrentRun}
            />
          )}
          {hostInterruption && (
            <HostStatusBanner
              interruption={hostInterruption}
              language={language}
            />
          )}
          {connection !== "ready" && !hostInterruption && (
            <div className="error-banner" role="status">
              {language === "zh-CN"
                ? connection === "offline"
                  ? "运行时连接不可用，执行结果可能未知。"
                  : connection === "unsupported"
                    ? "旧版运行时不支持可靠恢复，审批已禁用。"
                    : "正在连接运行时…"
                : connection === "offline"
                  ? "Runtime unavailable; execution outcomes may be unknown."
                  : connection === "unsupported"
                    ? "Runtime does not support reliable recovery. Approval disabled."
                    : "Connecting to runtime…"}{" "}
              {refreshError && (
                <>
                  {failureReason(refreshError)}
                  <TechnicalErrorDetails
                    value={refreshError}
                    language={language}
                  />
                </>
              )}
              <button onClick={() => void refreshInBackground()}>
                {t.refresh}
              </button>
            </div>
          )}
          {failure && (
            <RequestFailureBanner
              failure={failure}
              draftKept={
                failure.draftSessionId !== undefined &&
                failure.draftSessionId === session?.id
              }
              language={language}
              onQuery={(operationId) => queryFailure(failure, operationId)}
              onDismiss={() => setFailure(undefined)}
            />
          )}
          {confirmDialog}
          {sessionMenu &&
            (() => {
              const target = snapshot?.sessions.find(
                (s) => s.id === sessionMenu.sessionId,
              );
              return target ? (
                <ContextMenu
                  x={sessionMenu.x}
                  y={sessionMenu.y}
                  items={buildSessionMenu(target)}
                  onClose={closeSessionMenu}
                  label={language === "zh-CN" ? "会话操作" : "Session actions"}
                />
              ) : null;
            })()}
          {groupPrompt && (
            <GroupPromptDialog
              value={groupPrompt.value}
              language={language}
              onChange={(value) => setGroupPrompt({ ...groupPrompt, value })}
              onClose={() => setGroupPrompt(undefined)}
              onSubmit={(name) => {
                if (name)
                  void updateSessionMeta(groupPrompt.sessionId, {
                    group: name,
                  });
                setGroupPrompt(undefined);
              }}
            />
          )}
          <CommandPalette
            open={paletteOpen}
            onClose={() => setPaletteOpen(false)}
            language={language}
            sessions={(snapshot?.sessions ?? []).map((item) => ({
              id: item.id,
              projectId: item.projectId,
              title: getSessionDisplayTitle(
                item,
                snapshot?.messages,
                language === "zh-CN" ? "新会话" : "New session",
              ),
            }))}
            onPick={(item) => {
              if (item.kind === "new-session") void newSession();
              else if (item.kind === "session") {
                setSelectedProject(item.projectId);
                setSelectedSession(item.id.slice("session:".length));
                setView("workspace");
              } else {
                const id = item.command.id;
                if (id === "plan" || id === "execute" || id === "solve")
                  handleModeChange(id);
                else if (id === "goal") setShowGoal(true);
                else if (id === "swarm") {
                  setView("workspace");
                  setSwarmDraft((prev) => ({
                    objective: prev?.objective,
                    domain: mode === "solve" ? "sci" : "code",
                    launchSeq: (prev?.launchSeq ?? 0) + 1,
                  }));
                  openDockTarget(
                    "swarm",
                    { preferredWidth: 520 },
                    { userInitiated: true },
                  );
                } else if (id === "attach") void attachFile();
                else if (id === "reset-context") void resetSmoothContext();
                else if (
                  id === "ask" ||
                  id === "auto" ||
                  id === "full" ||
                  id === "yolo"
                )
                  void applyPermission(id);
                else if (id === "context") {
                  setView("workspace");
                  setActiveDiffFile(null);
                  setContextMeterOpenSeq((seq) => seq + 1);
                } else if (
                  id === "literature" ||
                  id === "ingest" ||
                  id === "radar"
                ) {
                  setView("workspace");
                  openDockTarget(
                    "literature",
                    { preferredWidth: 520 },
                    { userInitiated: true },
                  );
                } else if (id === "compute" || id === "reviews") {
                  setView("workspace");
                  openDockTarget(id, undefined, { userInitiated: true });
                } else setView(id as View);
              }
            }}
          />
          <ConfirmDialog
            open={Boolean(deletingSessionId)}
            danger
            title={
              language === "zh-CN" ? "删除这个会话？" : "Delete this session?"
            }
            description={
              language === "zh-CN"
                ? "对话记录会被永久删除，项目文件不受影响。"
                : "The transcript is removed permanently. Project files are not touched."
            }
            confirmLabel={language === "zh-CN" ? "删除" : "Delete"}
            cancelLabel={language === "zh-CN" ? "取消" : "Cancel"}
            onConfirm={() =>
              deletingSessionId && void deleteSession(deletingSessionId)
            }
            onCancel={() => setDeletingSessionId(undefined)}
          />
          {view !== "workspace" ? (
            <AuxiliaryView
              view={view}
              snapshot={snapshot}
              t={t}
              language={language}
              setLanguage={applyLanguage}
              theme={theme}
              setTheme={applyTheme}
              appearanceConfig={appearanceConfig}
              setAppearanceConfig={setAppearanceConfig}
              permission={permission}
              setPermission={applyPermission}
              settingsTab={settingsTab}
              setSettingsTab={setSettingsTab}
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
              onOAuth={loginChatGpt}
              onGoalRequest={async (method, params) => {
                const value = await window.tsunami.request(method, params);
                if (!["getGoalBudget", "listGoalRuns"].includes(method))
                  await refresh();
                return value;
              }}
              onRunSchedule={async (scheduleId) => {
                try {
                  const { error } = (await window.tsunami.request(
                    "runSchedule",
                    { scheduleId },
                  )) as { error?: string };
                  if (error) throw new Error(error);
                } finally {
                  await refresh();
                }
              }}
            />
          ) : (
            <div className="workspace-body">
              <div className="conversation-column">
                {!snapshot ? (
                  <div className="welcome">
                    <p>
                      {language === "zh-CN"
                        ? "后台服务恢复后，这里会显示你的项目。"
                        : "Your projects appear here once the background service is back."}
                    </p>
                  </div>
                ) : !project ? (
                  <Welcome
                    t={t}
                    onAdd={addProject}
                    onProvider={() => setShowProvider(true)}
                    hasProvider={Boolean(snapshot?.providers.length)}
                    hostStatus={hostAnswers ? "ready" : undefined}
                  />
                ) : (
                  <>
                    <section className="conversation-header">
                      <div className="conversation-header-title-wrap">
                        <h1 title={session?.title ?? t.newSession}>
                          {session?.title ?? t.newSession}
                        </h1>
                        <p
                          className="conversation-header-path"
                          title={project.rootPath}
                        >
                          {project.rootPath}
                        </p>
                      </div>
                      <div className="conversation-header-modes">
                        <div className="header-mode-group">
                          <SegmentedControl
                            size="sm"
                            className="mode-segment"
                            role="group"
                            aria-label={t.agentMode}
                            value={mode}
                            onChange={handleModeChange}
                            options={[
                              { value: "plan", label: t.plan },
                              { value: "execute", label: t.execute },
                              { value: "solve", label: t.solve },
                              { value: "goal", label: t.goal },
                            ]}
                          />
                        </div>
                      </div>
                    </section>
                    <ExecutionPolicyBar
                      run={currentRun}
                      language={language}
                      cwd={project.rootPath}
                      permission={permission}
                      projectPermission={project.permissionMode}
                      onPermission={(next) => void applyPermission(next)}
                      provider={snapshot?.providers.find(
                        (item) => item.id === activeProviderId,
                      )}
                      mode={executionMode}
                      onMode={setExecutionMode}
                      request={requestDockHost}
                    />
                    {activeDiffFile ? (
                      <DiffViewer
                        filePath={activeDiffFile}
                        subtitle={activeDiffSubtitle}
                        isStaged={activeDiffStaged}
                        readOnly={activeDiffReadOnly}
                        diffText={activeDiffContent}
                        language={language}
                        onClose={() => {
                          setActiveDiffFile(null);
                          setActiveDiffSubtitle(undefined);
                          setActiveDiffReadOnly(false);
                        }}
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
                        onApplyHunk={(patch, reverse) => {
                          void window.tsunami
                            .request("gitApplyHunk", {
                              projectId: project?.id,
                              patch,
                              reverse,
                            })
                            .then((result) => {
                              const r = result as {
                                success?: boolean;
                                output?: string;
                              };
                              if (r && r.success === false)
                                setError(
                                  r.output ||
                                    (language === "zh-CN"
                                      ? "无法应用这处更改"
                                      : "git apply failed"),
                                );
                              void refreshGitStatus();
                              void handleSelectDiffFile(
                                activeDiffFile,
                                activeDiffStaged,
                              );
                            });
                        }}
                        onDiscard={async () => {
                          const file = activeDiffFile;
                          if (!file) return;
                          const ok = await confirm({
                            title:
                              language === "zh-CN"
                                ? `确定要放弃对 "${file}" 的更改吗？未跟踪文件会被永久删除，无法恢复。`
                                : `Discard changes in "${file}"? Untracked files are deleted permanently and cannot be recovered.`,
                            danger: true,
                            confirmLabel:
                              language === "zh-CN" ? "放弃更改" : "Discard",
                            cancelLabel:
                              language === "zh-CN" ? "取消" : "Cancel",
                          });
                          if (!ok) return;
                          void window.tsunami
                            .request("gitDiscard", {
                              projectId: project?.id,
                              filePath: file,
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
                            ref={holdScrollView}
                          >
                            <div className="conversation-content">
                              {session && (
                                <CollaborationPanel
                                  key={session.id}
                                  projectId={project.id}
                                  sessionId={session.id}
                                  language={language}
                                  request={requestCollaborationHost}
                                  subscribe={subscribeHostEvents}
                                  onExecute={async (plan, operationId) => {
                                    await window.tsunami.request(
                                      "sendMessage",
                                      {
                                        operationId,
                                        sessionId: session.id,
                                        projectId: project.id,
                                        prompt: plan.text,
                                        mode: "execute",
                                        permissionMode: permission,
                                        providerId: activeProviderId,
                                        executionMode,
                                        planId: plan.id,
                                        planVersion: plan.version,
                                        planDigest: plan.digest,
                                      },
                                    );
                                    await refresh();
                                  }}
                                />
                              )}
                              {!session && (
                                <div className="empty-session">
                                  <h2>
                                    {language === "zh-CN"
                                      ? "这个项目还没有会话"
                                      : "This project has no session yet"}
                                  </h2>
                                  <button
                                    type="button"
                                    className="primary-button"
                                    onClick={() => void newSession()}
                                  >
                                    {t.newSession}
                                  </button>
                                </div>
                              )}
                              {session && history.phase !== "ready" && (
                                <div
                                  className={
                                    "history-status" +
                                    (history.error ? " error" : "")
                                  }
                                  role={history.error ? "alert" : "status"}
                                >
                                  {!history.error && (
                                    <span
                                      className="history-spinner"
                                      aria-hidden="true"
                                    />
                                  )}
                                  <span>
                                    {history.error
                                      ? describeFailure(history.error, language)
                                      : language === "zh-CN"
                                        ? "正在加载会话记录…"
                                        : "Loading session history…"}
                                  </span>
                                  {history.error && (
                                    <button
                                      type="button"
                                      className="load-older"
                                      onClick={() => history.loadMore()}
                                    >
                                      {t.refresh}
                                    </button>
                                  )}
                                </div>
                              )}
                              {history.hasMore && windowed.hidden === 0 && (
                                <button
                                  type="button"
                                  className="load-older"
                                  disabled={history.phase === "loading"}
                                  onClick={() => {
                                    const el = scrollContainerRef.current;
                                    const height = el?.scrollHeight ?? 0;
                                    const top = el?.scrollTop ?? 0;
                                    void history.loadMore().then(() =>
                                      requestAnimationFrame(() => {
                                        if (el)
                                          el.scrollTop =
                                            top + el.scrollHeight - height;
                                      }),
                                    );
                                  }}
                                >
                                  {language === "zh-CN"
                                    ? "加载更早记录"
                                    : "Load earlier messages"}
                                </button>
                              )}
                              {messages.length === 0 &&
                                history.phase === "ready" && (
                                  <div className="empty-session">
                                    <svg
                                      className="empty-wave"
                                      viewBox="0 0 120 40"
                                      aria-hidden="true"
                                    >
                                      <path d="M0 26 Q15 10 30 26 T60 26 T90 26 T120 26" />
                                      <path d="M0 32 Q15 18 30 32 T60 32 T90 32 T120 32" />
                                    </svg>
                                    <h2>{t.emptySession}</h2>
                                    <p>{t.welcomeBody}</p>
                                    <div className="quick-starts">
                                      {QUICK_STARTS.map((item) => (
                                        <button
                                          key={item.id}
                                          type="button"
                                          className="quick-start-card"
                                          onClick={() => {
                                            setInput(
                                              language === "zh-CN"
                                                ? item.promptZh
                                                : item.promptEn,
                                            );
                                            requestAnimationFrame(() => {
                                              document
                                                .querySelector<HTMLTextAreaElement>(
                                                  ".composer textarea",
                                                )
                                                ?.focus();
                                            });
                                          }}
                                        >
                                          <span
                                            className="quick-start-icon"
                                            aria-hidden="true"
                                          >
                                            {item.icon}
                                          </span>
                                          <span className="quick-start-text">
                                            <strong>
                                              {language === "zh-CN"
                                                ? item.titleZh
                                                : item.titleEn}
                                            </strong>
                                            <small>
                                              {language === "zh-CN"
                                                ? item.descZh
                                                : item.descEn}
                                            </small>
                                          </span>
                                        </button>
                                      ))}
                                    </div>
                                    <div
                                      className="empty-workbench-pills"
                                      aria-label={
                                        language === "zh-CN"
                                          ? "快速打开科学工作台"
                                          : "Quick open scientific workbenches"
                                      }
                                    >
                                      <button
                                        type="button"
                                        className="empty-workbench-pill primary-pill"
                                        onClick={() =>
                                          handleModeChange("solve")
                                        }
                                      >
                                        <AppIcon name="fileText" size={14} />
                                        <span>
                                          {language === "zh-CN"
                                            ? "解题报告台"
                                            : "Solve Report"}
                                        </span>
                                      </button>
                                      <button
                                        type="button"
                                        className="empty-workbench-pill"
                                        onClick={() =>
                                          openDockTarget("literature", {
                                            preferredWidth: 460,
                                          })
                                        }
                                      >
                                        <AppIcon name="bookOpen" size={14} />
                                        <span>
                                          {language === "zh-CN"
                                            ? "文献与路由台"
                                            : "Literature & Route"}
                                        </span>
                                      </button>
                                      <button
                                        type="button"
                                        className="empty-workbench-pill"
                                        onClick={() =>
                                          openDockTarget("compute", {
                                            preferredWidth: 460,
                                          })
                                        }
                                      >
                                        <AppIcon
                                          name="functionSquare"
                                          size={14}
                                        />
                                        <span>
                                          {language === "zh-CN"
                                            ? "计算与绘图台"
                                            : "Compute & Plot"}
                                        </span>
                                      </button>
                                      <button
                                        type="button"
                                        className="empty-workbench-pill"
                                        onClick={() =>
                                          openDockTarget("reviews", {
                                            preferredWidth: 400,
                                          })
                                        }
                                      >
                                        <AppIcon name="shieldCheck" size={14} />
                                        <span>
                                          {language === "zh-CN"
                                            ? "人工核查签核台"
                                            : "Review Sign-off"}
                                        </span>
                                      </button>
                                    </div>
                                  </div>
                                )}
                              {windowed.hidden > 0 && (
                                <button
                                  type="button"
                                  className="load-older"
                                  onClick={() =>
                                    setWindowSize((size) => size + WINDOW_PAGE)
                                  }
                                >
                                  {language === "zh-CN"
                                    ? `加载更早的 ${Math.min(WINDOW_PAGE, windowed.hidden)} 条（共隐藏 ${windowed.hidden} 条）`
                                    : `Load ${Math.min(WINDOW_PAGE, windowed.hidden)} older (${windowed.hidden} hidden)`}
                                </button>
                              )}
                              {groupTranscript(
                                windowed.visible,
                                snapshot?.runs ?? [],
                              ).map((block) =>
                                block.kind === "changes" ? (
                                  <TurnChanges
                                    key={block.id}
                                    changes={block.changes}
                                    t={t}
                                  />
                                ) : block.kind === "message" ? (
                                  <MessageRow
                                    key={block.message.id}
                                    message={block.message}
                                    projectId={project.id}
                                    request={requestDockHost}
                                    onRefresh={() => void history.reload()}
                                    t={t}
                                    canBranch={
                                      block.message.role === "user" &&
                                      !isAgentRunning
                                    }
                                    onBranch={stableBranch}
                                    onOpenDockTarget={openDockTarget}
                                  />
                                ) : (
                                  <TurnActivity
                                    key={block.id}
                                    calls={block.calls}
                                    changes={block.changes}
                                    t={t}
                                    language={language}
                                    onOpenDockTarget={openDockTarget}
                                  />
                                ),
                              )}
                              {sessionEvents.map((event) => (
                                <EventRow
                                  key={event.eventId}
                                  event={event}
                                  t={t}
                                  onRewind={rewindRun}
                                />
                              ))}
                              {streamingText?.text && (
                                <article
                                  className="message-row assistant streaming"
                                  data-role="assistant"
                                  aria-live="polite"
                                  aria-busy="true"
                                >
                                  <div className="message-meta">
                                    <span className="role-dot assistant" />
                                    <span className="role-name">
                                      TSUNAMI Sci
                                    </span>
                                  </div>
                                  <div className="message-body">
                                    <MarkdownMessage
                                      content={streamingText.text}
                                      language={language}
                                    />
                                  </div>
                                </article>
                              )}
                              {currentRun && (
                                <div className="working-row">
                                  <span className="spinner" />
                                  {streamingText?.retrying === undefined ? (
                                    <span className="working-row-status">
                                      {activeToolName
                                        ? `${activeToolName}`
                                        : t.running}
                                      <span className="working-row-elapsed">
                                        {" · "}
                                        <ElapsedTimer
                                          startedAt={currentRun.startedAt}
                                        />
                                      </span>
                                    </span>
                                  ) : (
                                    <span title={streamingText.retrying}>
                                      {
                                        explainProviderError(
                                          streamingText.retrying,
                                          language,
                                        ).what
                                      }
                                      {language === "zh-CN"
                                        ? "正在重新请求…"
                                        : " Asking again…"}
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    onClick={abortCurrentRun}
                                  >
                                    {t.stopTask}
                                  </button>
                                </div>
                              )}
                              {session &&
                                (() => {
                                  if (!sessionReport) return null;
                                  return (
                                    <div
                                      className="sci-inline-report-card"
                                      data-testid="inline-solve-report-card"
                                    >
                                      <div className="sci-inline-report-top">
                                        <strong style={{ fontSize: 12 }}>
                                          {language === "zh-CN"
                                            ? "结构化解题报告"
                                            : "Solve Report"}
                                          {" · "}
                                          <Tex text={sessionReport.title} />
                                        </strong>
                                        <span className="sci-meta-tag accent">
                                          {language === "zh-CN"
                                            ? `${sessionReport.stepCount} 个步骤 · ${sessionReport.figureCount} 张图`
                                            : `Steps: ${sessionReport.stepCount} · Figures: ${sessionReport.figureCount}`}
                                        </span>
                                      </div>
                                      <div className="sci-inline-report-meta">
                                        {language === "zh-CN"
                                          ? `知识库命中 ${sessionReport.kbHits} 项 · ${reportStatusLabel(sessionReport.status, true)}`
                                          : `KB hits: ${sessionReport.kbHits} · ${reportStatusLabel(sessionReport.status, false)}`}
                                      </div>
                                      <div className="sci-inline-report-actions">
                                        <button
                                          type="button"
                                          className="sci-rep-btn primary compact"
                                          onClick={() =>
                                            openSolveReport(
                                              sessionReport.reportId,
                                              false,
                                            )
                                          }
                                        >
                                          <AppIcon name="fileText" size={11} />
                                          {language === "zh-CN"
                                            ? "查看报告"
                                            : "Open Report"}
                                        </button>
                                        <button
                                          type="button"
                                          className="sci-rep-btn compact"
                                          onClick={() =>
                                            openSolveReport(
                                              sessionReport.reportId,
                                              true,
                                            )
                                          }
                                        >
                                          <AppIcon name="maximize" size={11} />
                                          {language === "zh-CN"
                                            ? "宽屏阅读"
                                            : "Expand"}
                                        </button>
                                        <button
                                          type="button"
                                          className="sci-rep-btn compact"
                                          disabled={inlineExportState !== null}
                                          onClick={async () => {
                                            if (
                                              !project?.id ||
                                              inlineExportState !== null
                                            )
                                              return;
                                            const resolvedTheme =
                                              document.documentElement.dataset
                                                .theme === "dark"
                                                ? "dark"
                                                : "light";
                                            setInlineExportState("html");
                                            try {
                                              if (
                                                window.tsunami
                                                  ?.exportReportHtmlDialog
                                              ) {
                                                const res =
                                                  await window.tsunami.exportReportHtmlDialog(
                                                    project.id,
                                                    sessionReport.reportId,
                                                    resolvedTheme,
                                                    language,
                                                  );
                                                if (res?.ok && !res?.canceled) {
                                                  showInlineExportNotice(
                                                    true,
                                                    language === "zh-CN"
                                                      ? "HTML 报告已导出"
                                                      : "HTML report exported",
                                                  );
                                                } else if (!res?.canceled) {
                                                  showInlineExportNotice(
                                                    false,
                                                    language === "zh-CN"
                                                      ? "HTML 报告导出失败"
                                                      : "HTML report export failed",
                                                  );
                                                }
                                              } else {
                                                await window.tsunami.request(
                                                  "sciReportExportHtml",
                                                  {
                                                    projectId: project.id,
                                                    reportId:
                                                      sessionReport.reportId,
                                                    defaultTheme: resolvedTheme,
                                                    language,
                                                  },
                                                );
                                                showInlineExportNotice(
                                                  true,
                                                  language === "zh-CN"
                                                    ? "HTML 报告已导出"
                                                    : "HTML report exported",
                                                );
                                              }
                                            } catch (reason) {
                                              const msg =
                                                reason instanceof Error
                                                  ? reason.message
                                                  : String(reason);
                                              setError(msg);
                                              showInlineExportNotice(
                                                false,
                                                msg,
                                              );
                                            } finally {
                                              setInlineExportState(null);
                                            }
                                          }}
                                        >
                                          {inlineExportState === "html" ? (
                                            <span
                                              className="button-spinner"
                                              aria-hidden="true"
                                            />
                                          ) : (
                                            <AppIcon
                                              name="download"
                                              size={11}
                                            />
                                          )}
                                          {language === "zh-CN"
                                            ? inlineExportState === "html"
                                              ? "导出中…"
                                              : "导出 HTML"
                                            : inlineExportState === "html"
                                              ? "Exporting…"
                                              : "HTML"}
                                        </button>
                                        <button
                                          type="button"
                                          className="sci-rep-btn compact"
                                          disabled={inlineExportState !== null}
                                          onClick={async () => {
                                            if (
                                              !project?.id ||
                                              !window.tsunami
                                                ?.exportReportPdf ||
                                              inlineExportState !== null
                                            )
                                              return;
                                            setInlineExportState("pdf");
                                            try {
                                              const res =
                                                await window.tsunami.exportReportPdf(
                                                  project.id,
                                                  sessionReport.reportId,
                                                  language,
                                                );
                                              if (res?.ok && !res?.canceled) {
                                                showInlineExportNotice(
                                                  true,
                                                  language === "zh-CN"
                                                    ? "PDF 报告已导出"
                                                    : "PDF report exported",
                                                );
                                              } else if (!res?.canceled) {
                                                showInlineExportNotice(
                                                  false,
                                                  language === "zh-CN"
                                                    ? "PDF 报告导出失败"
                                                    : "PDF report export failed",
                                                );
                                              }
                                            } catch (reason) {
                                              const msg =
                                                reason instanceof Error
                                                  ? reason.message
                                                  : String(reason);
                                              setError(msg);
                                              showInlineExportNotice(
                                                false,
                                                msg,
                                              );
                                            } finally {
                                              setInlineExportState(null);
                                            }
                                          }}
                                        >
                                          {inlineExportState === "pdf" ? (
                                            <span
                                              className="button-spinner"
                                              aria-hidden="true"
                                            />
                                          ) : (
                                            <AppIcon name="printer" size={11} />
                                          )}
                                          {inlineExportState === "pdf"
                                            ? language === "zh-CN"
                                              ? "导出中…"
                                              : "Exporting…"
                                            : "PDF"}
                                        </button>
                                      </div>
                                      {inlineExportNotice && (
                                        <div
                                          className={`sci-inline-export-notice${inlineExportNotice.ok ? " ok" : " error"}`}
                                          role="status"
                                        >
                                          {inlineExportNotice.text}
                                        </div>
                                      )}
                                    </div>
                                  );
                                })()}
                              <div ref={messagesEndRef} style={{ height: 1 }} />
                            </div>
                          </section>
                          <TickScrollbar
                            containerRef={scrollContainerRef}
                            messages={messages}
                            language={language}
                          />
                          {splitSessionId &&
                            splitSessionId !== session?.id &&
                            (() => {
                              const other = snapshot?.sessions.find(
                                (s) => s.id === splitSessionId,
                              );
                              if (!other) return null;
                              return (
                                <SplitSessionPane
                                  other={other}
                                  snapshotMessages={snapshot?.messages}
                                  language={language}
                                  request={requestDockHost}
                                  onSwap={() => {
                                    setSplitSessionId(session?.id);
                                    setSelectedSession(other.id);
                                  }}
                                  onClose={() => setSplitSessionId(undefined)}
                                />
                              );
                            })()}
                        </div>
                        {dockRevealToast && (
                          <div className="dock-reveal-toast" role="status">
                            <span
                              className="dock-reveal-toast-dot"
                              aria-hidden="true"
                            />
                            <span className="dock-reveal-toast-text">
                              {dockRevealToast.text}
                            </span>
                            {dockRevealToast.offerSwitch ? (
                              <button
                                type="button"
                                className="dock-reveal-toast-btn"
                                onClick={() => {
                                  openDockTarget(
                                    dockRevealToast.panel,
                                    undefined,
                                    { userInitiated: true },
                                  );
                                  setDockRevealToast(undefined);
                                }}
                              >
                                {language === "zh-CN" ? "查看" : "View"}
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="dock-reveal-toast-btn"
                                onClick={() => {
                                  toggleAutoFollow(false);
                                  setDockRevealToast(undefined);
                                }}
                              >
                                {language === "zh-CN"
                                  ? "暂停自动展开"
                                  : "Pause auto-open"}
                              </button>
                            )}
                            <button
                              type="button"
                              className="dock-reveal-toast-close"
                              aria-label={
                                language === "zh-CN" ? "关闭提示" : "Dismiss"
                              }
                              onClick={() => setDockRevealToast(undefined)}
                            >
                              ×
                            </button>
                          </div>
                        )}
                        {approvalQueue.length > 0 && !showFloatingApprovals && (
                          <div className="approval-dock">
                            <ApprovalCenter
                              items={approvalQueue}
                              projects={snapshot?.projects ?? []}
                              activeSessionId={session?.id}
                              language={language}
                              request={requestDockHost}
                              onResolved={(id) =>
                                setApprovalQueue((queue) =>
                                  removeApproval(queue, id),
                                )
                              }
                              onSource={(projectId, sessionId) => {
                                setSelectedProject(projectId);
                                setSelectedSession(sessionId);
                                setView("workspace");
                              }}
                            />
                          </div>
                        )}
                        {session && kbGroundingBySession[session.id] && (
                          <div
                            className="sci-auto-ground-bar"
                            role="status"
                            aria-live="polite"
                          >
                            <span className="sci-auto-ground-badge">
                              {language === "zh-CN"
                                ? "全局知识库自动辅助"
                                : "Global KB Grounded"}
                            </span>
                            <span className="sci-auto-ground-detail">
                              {language === "zh-CN"
                                ? `命中 ${kbGroundingBySession[session.id]!.totalHits} 条（A:${kbGroundingBySession[session.id]!.channelA} · M:${kbGroundingBySession[session.id]!.channelM} · B:${kbGroundingBySession[session.id]!.channelB}）`
                                : `${kbGroundingBySession[session.id]!.totalHits} hits (A:${kbGroundingBySession[session.id]!.channelA} · M:${kbGroundingBySession[session.id]!.channelM} · B:${kbGroundingBySession[session.id]!.channelB})`}
                              {kbGroundingBySession[session.id]!.topDocs[0]
                                ? ` · ${kbGroundingBySession[session.id]!.topDocs[0]}`
                                : ""}
                            </span>
                            <div className="sci-auto-ground-actions">
                              <button
                                type="button"
                                className="sci-mini-btn"
                                onClick={() => openDockTarget("literature")}
                              >
                                {language === "zh-CN"
                                  ? "打开文献库"
                                  : "Open Library"}
                              </button>
                              <button
                                type="button"
                                className="sci-mini-btn"
                                aria-label={
                                  language === "zh-CN" ? "关闭提示" : "Dismiss"
                                }
                                onClick={() =>
                                  setKbGroundingBySession((prev) => {
                                    const next = { ...prev };
                                    delete next[session.id];
                                    return next;
                                  })
                                }
                              >
                                ×
                              </button>
                            </div>
                          </div>
                        )}
                        <MessageQueuePanel
                          messages={queuedMessages.map((message) => {
                            if (message.prompt.length <= 2048) return message;
                            const end = /[\uD800-\uDBFF]/.test(
                              message.prompt[2047]!,
                            )
                              ? 2047
                              : 2048;
                            return {
                              ...message,
                              prompt:
                                message.prompt.slice(0, end) +
                                (language === "zh-CN"
                                  ? "…（预览）"
                                  : "… (preview)"),
                            };
                          })}
                          language={language}
                          onAction={async (method, id) => {
                            await window.tsunami.request(method, { id });
                            await refresh();
                          }}
                          onShowPlan={showPlan}
                        />
                        <UnconfirmedSubmissionPanel
                          submission={
                            session
                              ? Object.values(unconfirmedSubmissions).find(
                                  (submission) =>
                                    submission.sessionId === session.id,
                                )
                              : undefined
                          }
                          language={language}
                          disabled={isSending}
                          onRetry={async (submission) => {
                            await dispatchPrompt(
                              submission.sessionId,
                              submission.prompt,
                              {
                                clearInput: submission.clearInput,
                                original: submission,
                              },
                            );
                          }}
                          onCancel={async (submission) => {
                            await window.tsunami.request(
                              "cancelQueuedMessage",
                              { ...submission },
                            );
                            forgetSubmission(submission);
                            await refresh();
                          }}
                        />
                        <Composer
                          key={session?.id}
                          input={input}
                          setInput={setInput}
                          send={send}
                          mode={mode}
                          setMode={handleModeChange}
                          permission={permission}
                          projectPermission={project?.permissionMode}
                          setPermission={applyPermission}
                          t={t}
                          language={language}
                          contextReport={contextReport}
                          contextState={contextState}
                          contextMode={currentContextMode}
                          contextMeterOpenSeq={contextMeterOpenSeq}
                          onContextModeChange={(next) =>
                            void selectContextMode(next)
                          }
                          onResetSmooth={
                            session?.contextMode === "smooth"
                              ? resetSmoothContext
                              : undefined
                          }
                          disabled={!session || !snapshot?.providers.length}
                          isAgentRunning={isAgentRunning}
                          onAbort={abortCurrentRun}
                          onGoal={() => setShowGoal(true)}
                          onAttach={attachFile}
                          attachedFiles={attachedFiles}
                          onRemoveAttachment={removeComposerAttachment}
                          providers={snapshot?.providers ?? []}
                          activeProviderId={activeProviderId}
                          onProviderChange={selectProvider}
                          thinkingLevel={thinkingLevel}
                          onThinkingLevelChange={selectThinkingLevel}
                          onOpenModelManagement={() => {
                            setSettingsTab("models");
                            setView("settings");
                          }}
                          onNavigate={(nextView) => setView(nextView)}
                          onOpenDockPanel={(panel) =>
                            openDockTarget(panel, undefined, {
                              userInitiated: true,
                            })
                          }
                          history={promptHistory}
                          projectId={project?.id}
                          onImages={(files) => void attachImages(files)}
                          queuedCount={
                            queuedMessages.filter(
                              (item) =>
                                item.status === "queued" ||
                                item.status === "dispatching",
                            ).length
                          }
                        />
                      </>
                    )}
                  </>
                )}
              </div>
              {project && (
                <RightDock
                  activePanel={rightPanel}
                  onPanelChange={handleManualPanelChange}
                  onClose={() => handleManualPanelChange(undefined)}
                  width={rightDockWidth}
                  onWidthChange={setRightDockWidth}
                  isNarrow={isNarrow}
                  projectId={project?.id}
                  sessionId={session?.id}
                  project={project}
                  snapshot={snapshot}
                  language={language}
                  request={requestDockHost}
                  subscribe={subscribeHostEvents}
                  onChatSend={sendDockPrompt}
                  onInsertPrompt={insertIntoComposer}
                  chatDisabled={!session || !snapshot?.providers.length}
                  onOpenSession={(childId) => setSelectedSession(childId)}
                  autoFollowTools={autoFollowTools}
                  onAutoFollowChange={toggleAutoFollow}
                  panelActivities={panelActivities}
                  panelCounts={
                    pendingReviewCount > 0
                      ? { reviews: pendingReviewCount }
                      : undefined
                  }
                  focusHint={dockFocusHint}
                  onPendingReviewsChange={setPendingReviewCount}
                  reports={projectReports}
                  reportId={openReportId}
                  goalId={activeGoalId}
                  providers={snapshot?.providers}
                  swarmRefreshSeq={swarmRefreshSeq}
                  onReportChange={chooseReport}
                  reportExpanded={reportExpanded}
                  onReportExpandedChange={setReportExpanded}
                  swarmDraft={swarmDraft}
                  swarmDefaultDomain={mode === "solve" ? "sci" : "code"}
                  previousPanel={dockBackPanel}
                  onBackPanel={() => {
                    if (!dockBackPanel) return;
                    const target = dockBackPanel;
                    setDockBackPanel(undefined);
                    openDockTarget(target, undefined, { userInitiated: true });
                  }}
                  userWindowGrowSeq={userWindowGrowSeq}
                  onUserInteract={markDockUserInteract}
                  onOpenSourceBlock={(blockId) => {
                    setReportExpanded(false);
                    setDockBackPanel("report");
                    openDockTarget(
                      "literature",
                      {
                        blockId,
                        preferredWidth: 560,
                      },
                      { userInitiated: true },
                    );
                  }}
                  onOpenRun={(runId) => {
                    setReportExpanded(false);
                    setDockBackPanel("report");
                    openDockTarget(
                      "compute",
                      {
                        runId,
                        preferredWidth: 560,
                      },
                      { userInitiated: true },
                    );
                  }}
                />
              )}
            </div>
          )}
          {showFloatingApprovals && (
            <div className="approval-dock approval-dock-floating">
              <ApprovalCenter
                items={approvalQueue}
                projects={snapshot?.projects ?? []}
                activeSessionId={session?.id}
                language={language}
                request={requestDockHost}
                onResolved={(id) =>
                  setApprovalQueue((queue) => removeApproval(queue, id))
                }
                onSource={(projectId, sessionId) => {
                  setSelectedProject(projectId);
                  setSelectedSession(sessionId);
                  setActiveDiffFile(null);
                  setReportExpanded(false);
                  setView("workspace");
                }}
              />
            </div>
          )}
        </main>
        {showProvider && (
          <ProviderDialog
            t={t}
            language={language}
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
  hostStatus,
}: {
  t: Copy;
  onAdd: () => void;
  onProvider: () => void;
  hasProvider: boolean;
  hostStatus?: "starting" | "ready" | "degraded";
}) {
  const steps = getOnboardingStepStates(hasProvider);
  const stepCopy: Record<OnboardingStepId, { title: string; body: string }> = {
    provider: { title: t.setupProvider, body: t.setupProviderBody },
    project: { title: t.setupProject, body: t.setupProjectBody },
    "first-task": { title: t.setupFirstTask, body: t.setupFirstTaskBody },
  };

  return (
    <div className="welcome">
      <div className="welcome-symbol" aria-hidden="true">
        T
      </div>
      <h1>{t.setupTitle}</h1>
      <p>{t.setupBody}</p>
      <ol className="welcome-steps" aria-label={t.setupTitle}>
        {steps.map((step, index) => {
          const content = stepCopy[step.id];
          const isComplete = step.status === "complete";
          const isCurrent = step.status === "current";
          return (
            <li
              key={step.id}
              data-setup-step={step.id}
              data-setup-status={step.status}
              className={`welcome-step${isCurrent ? " is-current" : ""}${isComplete ? " is-complete" : ""}`}
            >
              <span className="welcome-step-index" aria-hidden="true">
                {isComplete ? "✓" : index + 1}
              </span>
              <span className="welcome-step-body">
                <strong>{content.title}</strong>
                <small>{content.body}</small>
                {step.id === "provider" && !hasProvider && (
                  <button
                    type="button"
                    className="ui-button ui-button-secondary ui-button-sm welcome-step-action"
                    onClick={onProvider}
                  >
                    {t.configure}
                  </button>
                )}
                {step.id === "project" && (
                  <button
                    type="button"
                    className="ui-button ui-button-primary ui-button-sm welcome-step-action"
                    onClick={onAdd}
                  >
                    <AppIcon name="plus" size={14} /> {t.addProject}
                  </button>
                )}
              </span>
            </li>
          );
        })}
      </ol>
      <div className="welcome-note">
        <span className={`host-dot${hostStatus === "ready" ? " ready" : ""}`} />
        {hostStatus === "ready" ? t.hostReady : t.connectHint}
      </div>
    </div>
  );
}

/* ─── MessageRow ─── */
const MessageRow = memo(MessageRowImpl);

function MessageRowImpl({
  message,
  projectId,
  request,
  onRefresh,
  t,
  canBranch = false,
  onBranch,
  onOpenDockTarget,
}: {
  message: AppSnapshot["messages"][number];
  projectId: string;
  request: HistoryRequest;
  onRefresh: () => void;
  t: Copy;
  canBranch?: boolean;
  onBranch?: (messageId: string, text: string) => void;
  onOpenDockTarget?: (
    panel: DockPanelId,
    focus?: { runId?: string; blockId?: string },
  ) => void;
}) {
  const isUser = message.role === "user";
  const zh = t.you === "你";
  const [copied, setCopied] = useState(false);
  const [fullText, setFullText] = useState<string>();
  const displayText = fullText ?? message.text;
  const partial = message.content?.state === "partial";
  const copyMessage = () => {
    if (partial && fullText === undefined) return;
    void navigator.clipboard
      ?.writeText(displayText)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => undefined);
  };
  const toolCall = useMemo(
    () =>
      !partial &&
      message.role === "assistant" &&
      message.toolState === "prepared"
        ? parseToolCall(displayText, message.toolName)
        : undefined,
    [message.role, message.toolState, displayText, message.toolName, partial],
  );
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
              : "TSUNAMI Sci"}
        </span>
        <time>
          {new Date(message.createdAt).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          })}
        </time>
        {message.role !== "tool" && (
          <span className="message-actions">
            <button
              type="button"
              className="message-action"
              onClick={copyMessage}
              disabled={partial && fullText === undefined}
              aria-label={zh ? "复制消息" : "Copy message"}
            >
              {copied ? (zh ? "已复制" : "Copied") : zh ? "复制" : "Copy"}
            </button>
            {canBranch && onBranch && (
              <button
                type="button"
                className="message-action"
                disabled={partial && fullText === undefined}
                onClick={() => onBranch(message.id, displayText)}
                title={
                  zh
                    ? "从这条消息之前分叉出新会话，并把它放回输入框以便修改后重发"
                    : "Fork a new session before this message and put it back in the composer to edit and resend"
                }
              >
                {zh ? "编辑为新分支" : "Edit in new branch"}
              </button>
            )}
          </span>
        )}
      </div>
      <div
        className={`message-body ${message.toolState ? `tool-${message.toolState}` : ""}`}
      >
        {message.toolState && (
          <span className={`tool-state ${message.toolState}`}>
            {toolStateLabel(message.toolState, zh)}
          </span>
        )}
        {partial && fullText === undefined ? (
          <p className="message-partial-preview">{message.text}</p>
        ) : message.role === "tool" ? (
          <>
            {(() => {
              const sciSummary = parseInlineSciResult(
                message.toolName,
                displayText,
              );
              return sciSummary ? (
                <InlineSciToolResult
                  summary={sciSummary}
                  language={zh ? "zh-CN" : "en-US"}
                  onOpenPanel={onOpenDockTarget}
                />
              ) : null;
            })()}
            <ToolResultCard
              text={displayText}
              failed={message.toolState === "failed"}
              zh={zh}
            />
          </>
        ) : toolCall ? (
          <ToolCallCard call={toolCall} />
        ) : (
          <MarkdownMessage
            content={displayText}
            language={zh ? "zh-CN" : "en-US"}
          />
        )}
        <MessageContentReader
          message={message}
          projectId={projectId}
          language={zh ? "zh-CN" : "en-US"}
          request={request}
          onContent={setFullText}
          onRefresh={onRefresh}
          renderedByParent
        />
        {isUser && message.attachments && message.attachments.length > 0 && (
          <div className="message-attachments">
            {message.attachments.map((attachment) => (
              <MessageAttachmentThumbnail
                key={attachment.id}
                attachment={attachment}
                sessionId={message.sessionId}
              />
            ))}
          </div>
        )}
      </div>
    </article>
  );
}

function MessageAttachmentThumbnail({
  attachment,
  sessionId,
}: {
  attachment: NonNullable<Message["attachments"]>[number];
  sessionId: string;
}) {
  const [source, setSource] = useState<string>();
  useEffect(() => {
    if (
      !attachment.mimeType ||
      !/^image\/(png|jpeg|gif|webp)$/.test(attachment.mimeType)
    )
      return;
    let active = true;
    void window.tsunami
      .request("readAttachmentImage", {
        attachmentId: attachment.id,
        sessionId,
      })
      .then((value) => {
        const image = value as { type: string; data: string; mimeType: string };
        if (
          active &&
          image.type === "image" &&
          /^image\/(png|jpeg|gif|webp)$/.test(image.mimeType)
        )
          setSource(`data:${image.mimeType};base64,${image.data}`);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [attachment.id, attachment.mimeType, sessionId]);
  return (
    <figure className="message-attachment" title={attachment.name}>
      {source ? (
        <img src={source} alt={attachment.name} />
      ) : (
        <span className="message-attachment-placeholder">
          <AppIcon name="files" />
        </span>
      )}
      <figcaption>{attachment.name}</figcaption>
    </figure>
  );
}

/* A turn's tool calls, collapsed to a one-line summary plus the files it changed. */
function TurnChanges({ changes, t }: { changes: RunChange[]; t: Copy }) {
  const zh = t.you === "你";
  const added = changes.reduce((total, change) => total + change.added, 0);
  const removed = changes.reduce((total, change) => total + change.removed, 0);
  return (
    <details className="turn-changes-summary">
      <summary>
        <span>
          {zh
            ? `本轮修改 ${changes.length} 个文件`
            : `${changes.length} files changed`}
        </span>
        <span className="turn-change-add">+{added}</span>
        <span className="turn-change-del">−{removed}</span>
      </summary>
      {changes.length > 0 && (
        <ul
          className="turn-changes"
          aria-label={zh ? "本轮修改的文件" : "Files changed this turn"}
        >
          {changes.map((change) => (
            <li key={change.path}>
              <code>{change.path.split("/").pop()}</code>
              <span className="turn-change-path" title={change.path}>
                {change.path}
              </span>
              <span className="turn-change-add">+{change.added}</span>
              <span className="turn-change-del">−{change.removed}</span>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

function TurnActivity({
  calls,
  changes,
  t,
  language,
  onOpenDockTarget,
}: {
  calls: {
    call: AppSnapshot["messages"][number];
    result?: AppSnapshot["messages"][number];
  }[];
  changes: { path: string; added: number; removed: number }[];
  t: Copy;
  language: Language;
  onOpenDockTarget?: (
    panel: DockPanelId,
    focus?: { runId?: string; blockId?: string },
  ) => void;
}) {
  const zh = t.you === "你";
  const failed = calls.some((pair) => pair.result?.toolState === "failed");
  const names = [
    ...new Set(calls.map((pair) => pair.call.toolName).filter(Boolean)),
  ];
  const inlineSciResults = calls
    .map((pair) => ({
      id: pair.call.id,
      summary: parseInlineSciResult(
        pair.call.toolName ?? pair.result?.toolName,
        pair.result?.text,
      ),
    }))
    .filter(
      (
        item,
      ): item is {
        id: string;
        summary: NonNullable<ReturnType<typeof parseInlineSciResult>>;
      } => Boolean(item.summary),
    );

  return (
    <div className="turn-activity-group">
      <details className={"turn-activity" + (failed ? " failed" : "")}>
        <summary>
          <span className="turn-activity-count">
            {calls.length}{" "}
            {zh
              ? "次工具调用"
              : calls.length === 1
                ? "tool call"
                : "tool calls"}
          </span>
          <span className="turn-activity-names">{names.join(" · ")}</span>
          {failed && (
            <span className="turn-activity-flag">
              {zh ? "有失败" : "failed"}
            </span>
          )}
        </summary>
        <div className="turn-activity-body">
          {calls.map((pair) => (
            <ToolStepCard
              key={pair.call.id}
              call={pair.call}
              result={pair.result}
              zh={zh}
            />
          ))}
        </div>
        {changes.length > 0 && (
          <ul
            className="turn-changes"
            aria-label={zh ? "本轮修改的文件" : "Files changed this turn"}
          >
            {changes.map((change) => (
              <li key={change.path}>
                <code>{change.path.split("/").pop()}</code>
                <span className="turn-change-path" title={change.path}>
                  {change.path}
                </span>
                <span className="turn-change-add">+{change.added}</span>
                <span className="turn-change-del">−{change.removed}</span>
              </li>
            ))}
          </ul>
        )}
      </details>
      {inlineSciResults.length > 0 && (
        <div className="turn-inline-sci-stack">
          {inlineSciResults.map((item) => (
            <InlineSciToolResult
              key={item.id}
              summary={item.summary}
              language={language}
              onOpenPanel={onOpenDockTarget}
            />
          ))}
        </div>
      )}
    </div>
  );
}
const QUICK_STARTS = [
  {
    id: "derive",
    icon: "∫",
    titleZh: "符号推导与量纲验证",
    titleEn: "Symbolic derivation & units",
    descZh: "SymPy 求解方程、渐近展开并核验物理量纲",
    descEn: "Solve equations, expand series, and check physical dimensions",
    promptZh:
      "使用 sci_compute 推导阻尼谐振子 m*x'' + c*x' + k*x = 0 的通解与临界阻尼条件，并对结果进行量纲一致性核验。",
    promptEn:
      "Use sci_compute to derive the general solution and critical damping condition of m*x'' + c*x' + k*x = 0, then verify dimensional consistency.",
  },
  {
    id: "plot",
    icon: "∿",
    titleZh: "交互式科学绘图",
    titleEn: "Interactive scientific plotting",
    descZh: "生成 1D/2D 曲线热图与出版级 PNG/SVG",
    descEn: "Generate interactive 1D/2D curves and publication PNG/SVG",
    promptZh:
      "使用 sci_plot 绘制第一类贝塞尔函数 J0(x)、J1(x)、J2(x) 在 x ∈ [0, 18] 上的对比曲线，并保存高清图像留档。",
    promptEn:
      "Use sci_plot to plot Bessel functions J0(x), J1(x), and J2(x) over x in [0, 18] and archive publication figures.",
  },
  {
    id: "literature",
    icon: "▤",
    titleZh: "三通道文献路由",
    titleEn: "3-channel literature route",
    descZh: "直击检索、结构抽象与跨域方法启发",
    descEn:
      "Direct evidence, structural abstraction, and cross-domain inspiration",
    promptZh:
      "查看当前项目的科学文献库状态，执行一次三通道路由检索并给出带精确 block_id 的原文溯源摘要。",
    promptEn:
      "Inspect the project's scientific corpus status, run a 3-channel literature route, and summarize findings with exact block_id anchors.",
  },
  {
    id: "simulation",
    icon: "⚙",
    titleZh: "可控数值仿真脚本",
    titleEn: "Numeric simulation script",
    descZh: "用内置 NumPy/SciPy 运行脚本并归档误差分析",
    descEn: "Run NumPy/SciPy simulations with archived convergence analysis",
    promptZh:
      "使用 sci_run_script 编写一个带误差棒的蒙特卡洛与高斯求积收敛速率对比仿真，并输出双对数收敛图。",
    promptEn:
      "Use sci_run_script to benchmark Monte Carlo vs. Gaussian quadrature convergence with error bars and output a log-log convergence plot.",
  },
] as const;

/* ─── Tool cards ─── */
/** One row per tool call: the call and its result share a single disclosure. */
export function ToolStepCard({
  call,
  result,
  zh,
}: {
  call: AppSnapshot["messages"][number];
  result?: AppSnapshot["messages"][number];
  zh: boolean;
}) {
  const parsed = parseToolCall(call.text, call.toolName);
  const failed = result?.toolState === "failed";
  const cancelled = result?.toolState === "cancelled";
  const state = !result
    ? "running"
    : failed
      ? "failed"
      : cancelled
        ? "cancelled"
        : "done";
  const output = result?.text ?? "";
  const lineCount = output ? output.split("\n").length : 0;
  const duration = result
    ? formatToolDuration(
        Date.parse(result.createdAt) - Date.parse(call.createdAt),
      )
    : null;
  const hasDiff = Boolean(parsed?.diff?.length);
  return (
    <div
      className={`turn-activity-call${result ? "" : " running"}`}
      aria-busy={result ? undefined : true}
    >
      <details className={`tool-card tool-step ${state}`} open={failed}>
        <summary>
          <span className={`tool-status-dot ${state}`} aria-hidden="true" />
          <span className="tool-card-name">
            {parsed?.tool ?? call.toolName ?? call.text}
          </span>
          {parsed?.summary && (
            <code className="tool-card-summary">{parsed.summary}</code>
          )}
          <span className="tool-card-meta">
            {lineCount > 1 && (
              <span className="tool-card-count">
                {lineCount} {zh ? "行" : "lines"}
              </span>
            )}
            {duration && <span className="tool-card-duration">{duration}</span>}
            {failed && (
              <span className="tool-card-state">{zh ? "失败" : "Failed"}</span>
            )}
            {cancelled && (
              <span className="tool-card-state cancelled">
                {toolStateLabel("cancelled", zh)}
              </span>
            )}
          </span>
        </summary>
        <div className="tool-step-body">
          {hasDiff ? (
            <pre className="tool-diff" aria-label={`${parsed!.tool} diff`}>
              {parsed!.diff!.map((line, index) => (
                <span key={index} className={`diff-${line.kind}`}>
                  {line.kind === "add"
                    ? "+ "
                    : line.kind === "del"
                      ? "- "
                      : "  "}
                  {line.text}
                  {"\n"}
                </span>
              ))}
            </pre>
          ) : parsed ? (
            <pre className="tool-card-args">
              {JSON.stringify(parsed.args, null, 2)}
            </pre>
          ) : null}
          {result && (
            <pre className={`tool-card-output${failed ? " failed" : ""}`}>
              {output || (zh ? "（无输出）" : "(no output)")}
            </pre>
          )}
        </div>
      </details>
    </div>
  );
}

function ToolCallCard({ call }: { call: ToolCallView }) {
  const hasDiff = Boolean(call.diff?.length);
  return (
    <details className="tool-card">
      <summary>
        <span className="tool-card-name">{call.tool}</span>
        {call.summary && (
          <code className="tool-card-summary">{call.summary}</code>
        )}
      </summary>
      {hasDiff ? (
        <pre className="tool-diff" aria-label={`${call.tool} diff`}>
          {call.diff!.map((line, index) => (
            <span key={index} className={`diff-${line.kind}`}>
              {line.kind === "add" ? "+ " : line.kind === "del" ? "- " : "  "}
              {line.text}
              {"\n"}
            </span>
          ))}
        </pre>
      ) : (
        <pre className="tool-card-args">
          {JSON.stringify(call.args, null, 2)}
        </pre>
      )}
    </details>
  );
}

function ToolResultCard({
  text,
  failed,
  zh,
}: {
  text: string;
  failed: boolean;
  zh: boolean;
}) {
  const lines = text.split("\n");
  const preview =
    lines.slice(0, 1).join("").slice(0, 160) ||
    (zh ? "（无输出）" : "(no output)");
  return (
    <details
      className={`tool-card result${failed ? " failed" : ""}`}
      open={failed}
    >
      <summary>
        <span
          className={`tool-status-dot ${failed ? "failed" : "done"}`}
          aria-hidden="true"
        />
        <span className="tool-card-summary">{preview}</span>
        {lines.length > 1 && (
          <span className="tool-card-count">
            {lines.length} {zh ? "行" : "lines"}
          </span>
        )}
      </summary>
      <pre className="tool-card-output">{text}</pre>
    </details>
  );
}

function toolStateLabel(state: ToolState, zh: boolean): string {
  const labels: Record<ToolState, [string, string]> = {
    prepared: ["已准备", "Prepared"],
    running: ["运行中", "Running"],
    succeeded: ["已完成", "Done"],
    failed: ["失败", "Failed"],
    cancelled: ["已取消", "Cancelled"],
    interrupted: ["已中断", "Interrupted"],
    unknown: ["状态未知", "Unknown"],
  };
  const [zhLabel, enLabel] = labels[state];
  return zh ? zhLabel : enLabel;
}

/** Formats a tool duration compactly: 840ms, 3.2s, 1m 04s. */
export function formatToolDuration(ms: number): string | null {
  if (!Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

/** Desktop notification for events worth attention while TSUNAMI is unfocused. */
function notifyIfBackground(event: RunEvent, onClick: () => void): void {
  if (document.hasFocus() || typeof Notification === "undefined") return;
  const zh = document.documentElement.lang.startsWith("zh");
  const body =
    event.type === "approval.created"
      ? zh
        ? `需要审批：${String(event.payload.tool ?? "")}`
        : `Approval needed: ${String(event.payload.tool ?? "")}`
      : event.type === "run.finished"
        ? zh
          ? "任务已完成"
          : "Run finished"
        : event.type === "run.failed"
          ? zh
            ? "任务失败"
            : "Run failed"
          : undefined;
  if (!body) return;
  const show = () => {
    const notification = new Notification("TSUNAMI", { body, silent: false });
    notification.onclick = onClick;
  };
  if (Notification.permission === "granted") show();
  else if (Notification.permission !== "denied")
    void Notification.requestPermission().then((result) => {
      if (result === "granted") show();
    });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function formatElapsedClock(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${pad(minutes)}:${pad(seconds)}`;
}

function ElapsedTimer({ startedAt }: { startedAt?: string }) {
  const startMs = startedAt ? Date.parse(startedAt) : Number.NaN;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!Number.isFinite(startMs)) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startMs]);
  if (!Number.isFinite(startMs)) return null;
  return (
    <span className="elapsed-clock">{formatElapsedClock(now - startMs)}</span>
  );
}

function GroupPromptDialog({
  value,
  language,
  onChange,
  onClose,
  onSubmit,
}: {
  value: string;
  language: Language;
  onChange: (next: string) => void;
  onClose: () => void;
  onSubmit: (trimmedName: string) => void;
}) {
  const dialogRef = useModalDialog<HTMLFormElement>(onClose);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <form
        ref={dialogRef}
        className="modal group-prompt"
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        aria-label={language === "zh-CN" ? "新建分组" : "New group"}
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit(value.trim());
        }}
      >
        <h3>{language === "zh-CN" ? "新建分组" : "New group"}</h3>
        <input
          ref={inputRef}
          maxLength={80}
          value={value}
          placeholder={language === "zh-CN" ? "分组名称" : "Group name"}
          aria-label={language === "zh-CN" ? "分组名称" : "Group name"}
          onChange={(event) => onChange(event.target.value)}
        />
        <div className="group-prompt-actions">
          <button type="button" className="secondary-btn" onClick={onClose}>
            {language === "zh-CN" ? "取消" : "Cancel"}
          </button>
          <button type="submit" className="primary-btn">
            {language === "zh-CN" ? "创建" : "Create"}
          </button>
        </div>
      </form>
    </div>
  );
}

function SplitSessionPane({
  other,
  snapshotMessages,
  language,
  request,
  onSwap,
  onClose,
}: {
  other: Session;
  snapshotMessages?: Message[];
  language: Language;
  request: HistoryRequest;
  onSwap: () => void;
  onClose: () => void;
}) {
  const zh = language === "zh-CN";
  const history = useSessionHistory(
    request,
    other.projectId,
    other.id,
    snapshotMessages,
  );
  const otherMessages = history.items.filter(
    (m) =>
      m.sessionId === other.id &&
      (m.role === "user" || (m.role === "assistant" && !m.toolState)),
  );
  return (
    <aside
      className="split-pane"
      aria-label={zh ? "分屏会话" : "Split session"}
    >
      <header className="split-pane-header">
        <span className="truncate">
          {getSessionDisplayTitle(other, snapshotMessages, "")}
        </span>
        <button
          type="button"
          title={zh ? "切换到此会话" : "Switch to this session"}
          onClick={onSwap}
        >
          ⇄
        </button>
        <button
          type="button"
          aria-label={zh ? "关闭分屏" : "Close split"}
          onClick={onClose}
        >
          ×
        </button>
      </header>
      <div className="split-pane-body">
        {history.hasMore && (
          <button
            type="button"
            className="load-older"
            disabled={history.phase === "loading"}
            onClick={() => void history.loadMore()}
          >
            {zh ? "加载更早记录" : "Load earlier"}
          </button>
        )}
        {otherMessages.map((m) => (
          <div key={m.id} className={`message-row ${m.role}`}>
            <div className="message-body">
              <MarkdownMessage content={m.text} language={language} />
            </div>
          </div>
        ))}
        {otherMessages.length === 0 && history.phase === "ready" && (
          <div className="split-pane-empty">
            {zh ? "暂无消息" : "No messages yet"}
          </div>
        )}
      </div>
    </aside>
  );
}

/* ─── EventRow ─── */
function RunStatusBar({
  run,
  approval,
  activeTool,
  language,
  t,
  onOpenRuns,
  onAbort,
}: {
  run?: RunSummary;
  approval?: RunEvent;
  activeTool?: string;
  language: Language;
  t: Copy;
  onOpenRuns: () => void;
  onAbort?: () => void;
}) {
  const waiting =
    run?.status === "waiting" ||
    Boolean(approval && approval.runId === run?.id);
  const status = waiting
    ? t.waiting
    : run?.status === "queued"
      ? t.queued
      : t.running;
  return (
    <div
      className={`run-status-bar ${waiting ? "waiting" : run?.status === "queued" ? "queued" : "running"}`}
      role="status"
    >
      <span className="run-status-indicator" aria-hidden="true" />
      <strong>{status}</strong>
      {run?.startedAt && (
        <span className="run-status-meta run-status-elapsed">
          <ElapsedTimer startedAt={run.startedAt} />
        </span>
      )}
      {activeTool && !waiting && (
        <span
          className="run-status-detail run-status-tool"
          title={
            language === "zh-CN"
              ? `当前工具：${activeTool}`
              : `Active tool: ${activeTool}`
          }
        >
          {activeTool}
        </span>
      )}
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
      {onAbort && (
        <button
          type="button"
          className="run-status-action danger"
          onClick={onAbort}
        >
          {t.stopTask}
        </button>
      )}
    </div>
  );
}

function EventRow({
  event,
  t,
  onRewind,
}: {
  event: RunEvent;
  t: Copy;
  onRewind?: (runId: string, undo?: string) => void;
}) {
  if (event.type === "run.finished" && isRecord(event.payload.usage)) {
    const usage = event.payload.usage as Record<string, unknown>;
    const n = (key: string) =>
      typeof usage[key] === "number" ? (usage[key] as number) : 0;
    const cost =
      typeof event.payload.cost === "number" ? event.payload.cost : undefined;
    const zh = t.you === "你";
    return (
      <div className="event-row run-usage">
        <span className="event-icon" aria-hidden="true">
          Σ
        </span>
        <span>
          {zh ? "用量" : "Usage"}: {n("total").toLocaleString()}{" "}
          {zh ? "tokens" : "tokens"}
        </span>
        <span className="event-detail">
          {zh ? "输入" : "in"} {n("input").toLocaleString()} ·{" "}
          {zh ? "输出" : "out"} {n("output").toLocaleString()} ·{" "}
          {zh ? "缓存读" : "cache read"} {n("cacheRead").toLocaleString()} ·{" "}
          {zh ? "缓存写" : "cache write"} {n("cacheWrite").toLocaleString()}
          {cost !== undefined ? ` · $${cost.toFixed(4)}` : ""}
        </span>
      </div>
    );
  }
  if (
    event.type === "checkpoint.created" ||
    event.type === "checkpoint.restored"
  ) {
    const restored = event.type === "checkpoint.restored";
    const { undo, ok, backup } = event.payload;
    const zh = t.you === "你";
    return (
      <div className={`event-row ${event.type}`}>
        <span className="event-icon" aria-hidden="true">
          ⟲
        </span>
        <span>
          {restored
            ? ok === false
              ? zh
                ? "回退没有完成，部分文件已改变"
                : "The rewind did not finish; some files have changed"
              : undo
                ? zh
                  ? "已撤销回退"
                  : "Rewind undone"
                : zh
                  ? "已回退到本次运行前的文件状态"
                  : "Files rewound to before this run"
            : zh
              ? "已在运行前创建检查点"
              : "Checkpoint saved before this run"}
        </span>
        {!restored && event.runId && onRewind && (
          <button
            type="button"
            className="event-action"
            onClick={() => onRewind(event.runId!)}
          >
            {zh ? "回退文件" : "Rewind files"}
          </button>
        )}
        {!undo && typeof backup === "string" && event.runId && onRewind && (
          <button
            type="button"
            className="event-action"
            onClick={() => onRewind(event.runId!, backup)}
          >
            {zh ? "撤销回退" : "Undo rewind"}
          </button>
        )}
      </div>
    );
  }
  const smoothEventLabels: Record<string, string> = {
    "context.smooth.triggered": t.contextSmoothTriggered,
    "context.smooth.summarized": t.contextSmoothSummarized,
    "context.smooth.failed": t.contextSmoothFailed,
    "context.smooth.skipped": t.contextSmoothSkipped,
    "context.smooth.discarded": t.contextSmoothDiscarded,
    "context.smooth.started": t.contextSmoothStarted,
  };
  const isVaultEvent = event.type === "vault.session";
  const isSmoothEvent = event.type.startsWith("context.smooth.");
  if (
    !event.type.startsWith("tool.") &&
    event.type !== "approval.created" &&
    event.type !== "provider.status" &&
    !isSmoothEvent &&
    !isVaultEvent
  )
    return null;
  if (event.type === "context.smooth.skipped") return null;
  const payload = event.payload;
  const zh = t.you === "你";
  const isProvider = event.type === "provider.status";
  const tone =
    event.type.endsWith(".failed") || event.type === "tool.error"
      ? "danger"
      : event.type === "approval.created" || isProvider
        ? "warning"
        : event.type.endsWith(".started")
          ? "running"
          : "done";
  return (
    <div className={`event-row ${event.type} tone-${tone}`}>
      <span className="event-icon" aria-hidden="true">
        {isSmoothEvent
          ? "≈"
          : event.type === "approval.created" || isProvider
            ? "!"
            : tone === "danger"
              ? "✕"
              : tone === "running"
                ? "•"
                : "✓"}
      </span>
      <span className="event-label">
        {isVaultEvent
          ? "VAULT session linked"
          : isSmoothEvent
            ? (smoothEventLabels[event.type] ?? t.contextTitle)
            : event.type === "approval.created"
              ? t.approval
              : isProvider
                ? `${zh ? "模型服务" : "Provider"} · ${String(payload.status ?? "")}`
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

function LargeDraftEditor({
  text,
  onChange,
  onSubmit,
  language,
}: {
  text: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  language: Language;
}) {
  const host = useRef<HTMLDivElement>(null);
  const current = useRef({ text, onChange, onSubmit });
  current.current = { text, onChange, onSubmit };
  const composing = useRef(false);
  const localEdits = useRef(new Set<string>());
  const editor = useRef<
    import("monaco-editor").editor.IStandaloneCodeEditor | undefined
  >(undefined);
  const [error, setEditorError] = useState<string>();
  useEffect(() => {
    let disposed = false;
    let cleanup: (() => void) | undefined;
    void import("./monacoSetup")
      .then(({ monaco }) => {
        if (disposed || !host.current) return;
        const model = monaco.editor.createModel(
          current.current.text,
          "plaintext",
        );
        model.setEOL(monaco.editor.EndOfLineSequence.LF);
        const instance = monaco.editor.create(host.current, {
          model,
          automaticLayout: true,
          wordWrap: "on",
          wrappingStrategy: "simple",
          minimap: { enabled: false },
          lineNumbers: "off",
          glyphMargin: false,
          folding: false,
          scrollBeyondLastLine: false,
          fontSize: 13,
          stopRenderingLineAfter: -1,
          largeFileOptimizations: true,
          unicodeHighlight: {
            ambiguousCharacters: false,
            invisibleCharacters: false,
            nonBasicASCII: false,
          },
          ariaLabel:
            language === "zh-CN" ? "消息正文编辑器" : "Message body editor",
          theme:
            document.documentElement.dataset.theme === "dark"
              ? "vs-dark"
              : "vs",
        });
        editor.current = instance;
        const change = model.onDidChangeContent(() => {
          const value = model.getValue();
          localEdits.current.add(value);
          current.current.onChange(value);
        });
        cleanup = () => {
          change.dispose();
          instance.dispose();
          model.dispose();
          editor.current = undefined;
          localEdits.current.clear();
        };
      })
      .catch((reason) => {
        if (!disposed) setEditorError(String(reason));
      });
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, [language]);
  useEffect(() => {
    const model = editor.current?.getModel();
    if (!model) return;
    if (model.getValue() === text) {
      localEdits.current.clear();
    } else if (!localEdits.current.has(text)) {
      // Do not apply stale React echoes over newer model edits and undo groups.
      localEdits.current.clear();
      model.setValue(text);
    }
  }, [text]);
  return (
    <>
      <div
        className="large-draft-editor"
        ref={host}
        onCompositionStartCapture={() => {
          composing.current = true;
        }}
        onCompositionEndCapture={() => {
          composing.current = false;
        }}
        onKeyDownCapture={(event) => {
          if (
            event.key !== "Enter" ||
            event.shiftKey ||
            composing.current ||
            event.nativeEvent.isComposing
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          current.current.onSubmit();
        }}
      />
      {error && <div role="alert">{error}</div>}
    </>
  );
}

/* ─── Composer ─── */
const scrollToNearest = (element: HTMLElement | null) =>
  element?.scrollIntoView({ block: "nearest" });

function Composer({
  input,
  setInput,
  send,
  mode,
  setMode,
  permission,
  projectPermission,
  setPermission,
  t,
  language,
  contextReport,
  contextState,
  contextMode,
  contextMeterOpenSeq = 0,
  onContextModeChange,
  onResetSmooth,
  disabled,
  isAgentRunning,
  onAbort,
  onGoal,
  onAttach,
  attachedFiles,
  onRemoveAttachment,
  providers,
  activeProviderId,
  onProviderChange,
  thinkingLevel,
  onThinkingLevelChange,
  onOpenModelManagement,
  onNavigate,
  onOpenDockPanel,
  history,
  onImages,
  queuedCount,
  projectId,
}: {
  input: string;
  setInput: (value: string) => void;
  send: () => Promise<void>;
  mode: AgentMode;
  setMode: (mode: AgentMode) => void;
  permission: PermissionMode;
  projectPermission?: PermissionMode;
  setPermission: (mode: PermissionMode) => void;
  t: Copy;
  language: Language;
  contextReport?: SessionContextReport;
  contextState: "loading" | "ready" | "empty";
  contextMode?: ContextMode;
  contextMeterOpenSeq?: number;
  onContextModeChange?: (mode: ContextMode) => void;
  onResetSmooth?: () => Promise<void>;
  disabled: boolean;
  isAgentRunning?: boolean;
  onAbort?: () => void;
  onGoal: () => void;
  onAttach: () => Promise<void>;
  attachedFiles: ComposerAttachment[];
  onRemoveAttachment: (id: string) => void;
  providers: ProviderConfig[];
  activeProviderId?: string;
  onProviderChange: (id: string) => void;
  thinkingLevel: ThinkingLevel;
  onThinkingLevelChange: (level: ThinkingLevel) => void;
  onOpenModelManagement: () => void;
  onNavigate: (view: View) => void;
  onOpenDockPanel?: (panel: DockPanelId) => void;
  history: readonly string[];
  onImages: (files: File[]) => void;
  queuedCount: number;
  projectId?: string;
}) {
  const [caret, setCaret] = useState(0);
  const largeEditorActivated = useRef(false);
  if (input.length > 64 * 1024) largeEditorActivated.current = true;
  const useLargeEditor = largeEditorActivated.current;
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const mention = mentionDismissed
    ? undefined
    : parseMentionQuery(input, caret);
  const { mentions, error: mentionError } = useMentions(mention, projectId);
  const mentionOpen = mentions.length > 0 || mentionError !== undefined;
  const activeMention =
    mentions[Math.min(mentionIndex, mentions.length - 1)]?.target;
  useEffect(() => setMentionIndex(0), [mention?.query]);
  const pickMention = (target: string) => {
    if (!mention) return;
    const next = applyMention(input, mention, target);
    setInput(next.text);
    setCaret(next.caret);
    requestAnimationFrame(() => {
      textareaRef.current?.setSelectionRange(next.caret, next.caret);
      textareaRef.current?.focus();
    });
  };
  const [historyIndex, setHistoryIndex] = useState<number>();
  const draftRef = useRef("");
  const [showContextExpanded, setShowContextExpanded] = useState(false);
  const lastContextSeqRef = useRef(contextMeterOpenSeq);
  useEffect(() => {
    if (contextMeterOpenSeq !== lastContextSeqRef.current) {
      lastContextSeqRef.current = contextMeterOpenSeq;
      setShowContextExpanded(true);
    }
  }, [contextMeterOpenSeq]);
  /** Highlighted entry in the slash menu; reset whenever the query changes. */
  const [slashIndex, setSlashIndex] = useState(0);
  /** Set when a command is picked, so the menu does not immediately reopen. */
  const [slashDismissed, setSlashDismissed] = useState(false);
  /** Opened via the `/` toolbar button without wiping an existing draft. */
  const [slashMenuForced, setSlashMenuForced] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(() => {
    try {
      return localStorage.getItem("tsunami.composerAdvanced.v1") === "true";
    } catch {
      return false;
    }
  });
  const toggleAdvanced = () => {
    setShowAdvanced((current) => {
      const next = !current;
      try {
        localStorage.setItem("tsunami.composerAdvanced.v1", String(next));
      } catch {}
      return next;
    });
  };
  const controlGroups = getComposerControlGroups(showAdvanced);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const slashQuery = parseSlashQuery(input);
  const effectiveSlashQuery =
    slashQuery !== undefined ? slashQuery : slashMenuForced ? "" : undefined;
  const slashMatches = useMemo(() => {
    if (effectiveSlashQuery === undefined) return [];
    const all = filterSlashCommands(effectiveSlashQuery, undefined, language);
    if (!isAgentRunning) return all;
    return all.filter(
      (cmd) =>
        cmd.group === "navigate" ||
        cmd.group === "permission" ||
        cmd.id === "context" ||
        cmd.id === "literature" ||
        cmd.id === "compute" ||
        cmd.id === "reviews" ||
        cmd.id === "ingest" ||
        cmd.id === "radar" ||
        cmd.id === "swarm",
    );
  }, [effectiveSlashQuery, language, isAgentRunning]);
  const slashOpen =
    !slashDismissed &&
    !disabled &&
    effectiveSlashQuery !== undefined &&
    slashMatches.length > 0;
  const activeSlash = slashOpen
    ? (slashMatches[Math.min(slashIndex, slashMatches.length - 1)] ?? undefined)
    : undefined;

  /** Keep the highlight in range as the query narrows the list. */
  useEffect(() => {
    setSlashIndex(0);
  }, [effectiveSlashQuery]);

  const runSlashCommand = (command: SlashCommand): void => {
    // Only clear the input when the user typed a leading `/command` token;
    // preserve their draft if they opened the menu from the `/` toolbar button.
    if (slashQuery !== undefined) setInput("");
    setSlashMenuForced(false);
    setSlashDismissed(true);
    setSlashIndex(0);
    switch (command.id) {
      case "goal":
        onGoal();
        break;
      case "swarm":
        onOpenDockPanel?.("swarm");
        break;
      case "plan":
        setMode("plan");
        break;
      case "execute":
        setMode("execute");
        break;
      case "solve":
        setMode("solve");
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
      case "literature":
      case "ingest":
      case "radar":
        onOpenDockPanel?.("literature");
        break;
      case "compute":
      case "reviews":
        onOpenDockPanel?.(command.id);
        break;
      default:
        // Every remaining command is a view in the navigate group.
        onNavigate(command.id as View);
        break;
    }
    textareaRef.current?.focus();
  };

  const isPermissionCapped =
    Boolean(projectPermission) &&
    PERMISSION_RANK[permission] > PERMISSION_RANK[projectPermission!];
  const hasDraftOrFiles = Boolean(input.trim()) || attachedFiles.length > 0;
  const showStopPrimary = Boolean(
    isAgentRunning && !hasDraftOrFiles && onAbort,
  );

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
      {mentionOpen && (
        <div className="slash-menu mention-menu">
          {mentionError !== undefined && (
            <p className="mention-menu-note" role="status">
              {language === "zh-CN"
                ? "文献库搜索失败："
                : "The library could not be searched: "}
              {describeFailure(mentionError, language)}
            </p>
          )}
          <div
            role="listbox"
            aria-label={
              language === "zh-CN"
                ? "引用文件、文献或计算"
                : "Mention a file, paper or run"
            }
          >
            {mentions.map(({ target, title }) => (
              <button
                key={target}
                ref={target === activeMention ? scrollToNearest : undefined}
                type="button"
                role="option"
                aria-selected={target === activeMention}
                className={
                  target === activeMention ? "slash-item active" : "slash-item"
                }
                onMouseDown={(event) => {
                  event.preventDefault();
                  pickMention(target);
                }}
              >
                <code className="slash-item-name">{target}</code>
                {title && (
                  <span className="slash-item-label" title={title}>
                    {title}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}
      {slashOpen && (
        <div
          className="slash-menu"
          role="listbox"
          aria-label={language === "zh-CN" ? "快捷命令" : "Commands"}
        >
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
      {mode === "solve" && (
        <div className="sci-solve-mode-strip" role="status">
          <span className="sci-solve-strip-text">
            <span className="sci-solve-dot" aria-hidden="true" />
            <span className="truncate">
              {language === "zh-CN"
                ? "解题报告模式 · 自动三通道知识库检索并同步右侧结构化报告"
                : "Solve Report Mode · Auto 3-channel KB route & live structured report"}
            </span>
          </span>
          <div className="sci-solve-strip-actions">
            {onOpenDockPanel && (
              <button
                type="button"
                className="sci-solve-strip-link"
                onClick={() => onOpenDockPanel("report")}
              >
                {language === "zh-CN" ? "报告面板" : "Report"}
              </button>
            )}
            <span className="sci-solve-badge">SOLVE</span>
          </div>
        </div>
      )}
      <div className="composer-row">
        <div className="composer">
          {attachedFiles.length > 0 && (
            <div
              className="composer-attachments"
              aria-label={
                language === "zh-CN" ? "待发送图片" : "Images to send"
              }
            >
              {attachedFiles.map((file) => (
                <div className="composer-attachment" key={file.id}>
                  <img src={file.previewUrl} alt={file.name} />
                  <span title={file.name}>{file.name}</span>
                  {file.id.startsWith("pending_") && (
                    <span
                      className="composer-attachment-pending"
                      aria-label={language === "zh-CN" ? "上传中" : "Uploading"}
                    />
                  )}
                  <button
                    type="button"
                    aria-label={
                      language === "zh-CN"
                        ? `移除 ${file.name}`
                        : `Remove ${file.name}`
                    }
                    title={language === "zh-CN" ? "移除图片" : "Remove image"}
                    onClick={() => onRemoveAttachment(file.id)}
                  >
                    <AppIcon name="close" />
                  </button>
                </div>
              ))}
            </div>
          )}
          <textarea
            className={useLargeEditor ? "large-draft-value" : undefined}
            aria-hidden={useLargeEditor || undefined}
            tabIndex={useLargeEditor ? -1 : undefined}
            ref={textareaRef}
            value={input}
            onChange={(event) => {
              // Typing again re-opens the menu that a previous pick closed.
              setSlashDismissed(false);
              setSlashMenuForced(false);
              setMentionDismissed(false);
              setHistoryIndex(undefined);
              setInput(event.target.value);
              setCaret(event.target.selectionStart);
            }}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
            onKeyDown={(event) => {
              if (mentionOpen && event.key === "Escape") {
                event.preventDefault();
                setMentionDismissed(true);
                return;
              }
              if (activeMention) {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  const delta = event.key === "ArrowDown" ? 1 : -1;
                  setMentionIndex(
                    (current) =>
                      (current + delta + mentions.length) % mentions.length,
                  );
                  return;
                }
                if (
                  (event.key === "Enter" || event.key === "Tab") &&
                  !isImeComposingKeyEvent(event.nativeEvent)
                ) {
                  event.preventDefault();
                  pickMention(activeMention);
                  return;
                }
              }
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
                  setSlashMenuForced(false);
                  setInput(completeSlashInput(activeSlash));
                  return;
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  setSlashDismissed(true);
                  setSlashMenuForced(false);
                  return;
                }
                if (
                  event.key === "Enter" &&
                  !event.shiftKey &&
                  !isImeComposingKeyEvent(event.nativeEvent) &&
                  activeSlash
                ) {
                  event.preventDefault();
                  runSlashCommand(activeSlash);
                  return;
                }
              }
              const el = event.currentTarget;
              // Up on the first line / Down on the last line recalls prompts.
              if (
                (event.key === "ArrowUp" || event.key === "ArrowDown") &&
                !event.shiftKey &&
                !isImeComposingKeyEvent(event.nativeEvent) &&
                (event.key === "ArrowUp"
                  ? !el.value.slice(0, el.selectionStart).includes("\n")
                  : !el.value.slice(el.selectionEnd).includes("\n"))
              ) {
                if (historyIndex === undefined) draftRef.current = input;
                const step = stepHistory(
                  history,
                  historyIndex,
                  event.key === "ArrowUp" ? "up" : "down",
                  draftRef.current,
                );
                if (step.index !== historyIndex || step.text !== input) {
                  event.preventDefault();
                  setHistoryIndex(step.index);
                  setInput(step.text);
                }
                return;
              }
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !isImeComposingKeyEvent(event.nativeEvent)
              ) {
                event.preventDefault();
                if (
                  isComposerSendDisabled(
                    input,
                    disabled,
                    false,
                    attachedFiles.length,
                  ) ||
                  attachedFiles.some((file) => file.id.startsWith("pending_"))
                )
                  return;
                setHistoryIndex(undefined);
                void send();
              }
            }}
            onPaste={(event) => {
              const images = imageFiles(event.clipboardData?.files);
              if (images.length === 0) return;
              event.preventDefault();
              onImages(images);
            }}
            onDragOver={(event) => {
              if (Array.from(event.dataTransfer.types).includes("Files"))
                event.preventDefault();
            }}
            onDrop={(event) => {
              const images = imageFiles(event.dataTransfer?.files);
              if (images.length === 0) return;
              event.preventDefault();
              onImages(images);
            }}
            placeholder={
              isAgentRunning
                ? language === "zh-CN"
                  ? `${t.running}… 可继续输入，发送后排队`
                  : `${t.running}… type to queue a follow-up`
                : providers.length === 0
                  ? t.noProviderBody
                  : t.inputPlaceholder
            }
            rows={3}
          />
          {useLargeEditor && (
            <LargeDraftEditor
              text={input}
              onChange={(value) => {
                setHistoryIndex(undefined);
                setInput(value);
              }}
              onSubmit={() => {
                if (
                  isComposerSendDisabled(
                    input,
                    disabled,
                    false,
                    attachedFiles.length,
                  ) ||
                  attachedFiles.some((file) => file.id.startsWith("pending_"))
                )
                  return;
                setHistoryIndex(undefined);
                void send();
              }}
              language={language}
            />
          )}
          <div className="composer-toolbar">
            <div className="toolbar-left">
              <button
                className="tool-button tool-icon-button"
                type="button"
                onClick={() => void onAttach()}
                aria-label={t.attach}
                title={t.attach}
              >
                <AppIcon name="paperclip" size={16} />
              </button>
              <button
                className="tool-button composer-slash-trigger"
                type="button"
                disabled={disabled}
                onClick={() => {
                  setSlashDismissed(false);
                  if (!input.trim()) {
                    setSlashMenuForced(false);
                    setInput("/");
                  } else {
                    setSlashMenuForced((open) => !open);
                  }
                  requestAnimationFrame(() => textareaRef.current?.focus());
                }}
                title={
                  language === "zh-CN"
                    ? "快捷命令（不清空草稿）"
                    : "Slash commands (keeps draft)"
                }
                aria-label={language === "zh-CN" ? "快捷命令" : "Commands"}
              >
                <span className="composer-slash-key">/</span>
                <span className="composer-slash-label">
                  {language === "zh-CN" ? "命令" : "Cmd"}
                </span>
              </button>
              <div
                className={`composer-permission-control${permission === "yolo" || permission === "full" || isPermissionCapped ? " is-elevated" : ""}`}
                data-mode={permission}
                title={
                  permission === "yolo"
                    ? language === "zh-CN"
                      ? "YOLO：免确认自动执行工具，但保留审计日志、预算上限、AITL 路径锁与人工科研签核。"
                      : "YOLO: skips tool confirmations while keeping audit logs, budget caps, AITL path leases, and human research sign-off."
                    : t.permission
                }
              >
                <AppIcon
                  name={permission === "yolo" ? "alert" : "shieldCheck"}
                  size={13}
                  className="composer-permission-icon"
                />
                <Select
                  size="sm"
                  className="composer-permission-select"
                  value={permission}
                  onChange={(next) => setPermission(next as PermissionMode)}
                  aria-label={t.permission}
                >
                  <option value="ask">{t.ask}</option>
                  <option value="auto">{t.auto}</option>
                  <option value="full">{t.full}</option>
                  <option value="yolo">{t.yolo}</option>
                </Select>
              </div>
              <div
                className="composer-thinking-control"
                data-active={
                  thinkingLevel !== "auto" && thinkingLevel !== "off"
                    ? "true"
                    : "false"
                }
                title={t.thinkingLevelHint}
              >
                <AppIcon
                  name="brain"
                  size={14}
                  className="composer-thinking-icon"
                />
                <Select
                  size="sm"
                  className="composer-thinking-select"
                  value={thinkingLevel}
                  onChange={(next) =>
                    onThinkingLevelChange(next as ThinkingLevel)
                  }
                  aria-label={t.thinkingLevel}
                >
                  <option value="auto">{t.thinkingAuto}</option>
                  <option value="off">{t.thinkingOff}</option>
                  <option value="minimal">{t.thinkingMinimal}</option>
                  <option value="low">{t.thinkingLow}</option>
                  <option value="medium">{t.thinkingMedium}</option>
                  <option value="high">{t.thinkingHigh}</option>
                  <option value="xhigh">{t.thinkingXHigh}</option>
                  <option value="max">{t.thinkingMax}</option>
                </Select>
              </div>
              {attachedFiles.length > 0 && (
                <span className="attachment-hint">
                  {t.attached}: {attachedFiles.length}
                </span>
              )}
              {isAgentRunning && (
                <span className="composer-running" role="status">
                  <span className="composer-running-dot" aria-hidden="true" />
                  {t.running}
                </span>
              )}
              {queuedCount > 0 && (
                <span className="composer-queued" role="status">
                  {language === "zh-CN"
                    ? `已排队 ${queuedCount} 条`
                    : `${queuedCount} queued`}
                </span>
              )}
              <button
                className="tool-button composer-advanced-toggle"
                type="button"
                aria-expanded={showAdvanced}
                aria-controls="composer-advanced-controls"
                onClick={toggleAdvanced}
              >
                {t.composerAdvanced}
                <AppIcon
                  name={showAdvanced ? "chevronUp" : "chevronDown"}
                  size={13}
                />
              </button>
            </div>
            <div className="toolbar-right">
              <ContextStripTrigger
                report={contextReport}
                state={contextState}
                isOpen={showContextExpanded}
                onToggle={() => setShowContextExpanded((prev) => !prev)}
                t={t}
                language={language}
              />
              {showStopPrimary ? (
                <button
                  type="button"
                  className="send-button stop-button"
                  onClick={onAbort}
                  title={t.stopTask}
                  aria-label={t.stopTask}
                >
                  <AppIcon name="stop" size={13} />
                  {language === "zh-CN" ? "停止" : "Stop"}
                </button>
              ) : (
                <button
                  type="button"
                  className={`send-button${isAgentRunning && hasDraftOrFiles ? " queue-ready" : isAgentRunning ? " running-lock" : ""}`}
                  onClick={() => void send()}
                  disabled={
                    isComposerSendDisabled(
                      input,
                      disabled,
                      false,
                      attachedFiles.length,
                    ) ||
                    attachedFiles.some((file) => file.id.startsWith("pending_"))
                  }
                  title={
                    isAgentRunning
                      ? language === "zh-CN"
                        ? "运行中：发送会将此消息加入排队"
                        : "Running: sending queues this message"
                      : undefined
                  }
                >
                  {isAgentRunning && hasDraftOrFiles ? (
                    <>
                      {language === "zh-CN" ? "排队发送" : "Queue"}
                      <AppIcon name="arrowUp" size={14} />
                    </>
                  ) : (
                    <>
                      {t.send}
                      <AppIcon name="arrowUp" size={14} />
                    </>
                  )}
                </button>
              )}
            </div>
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
                  onClick={() => {
                    const start =
                      textareaRef.current?.selectionStart ?? input.length;
                    const end = textareaRef.current?.selectionEnd ?? start;
                    const before = input.slice(0, start);
                    const prefix = before && !/\s$/.test(before) ? " @" : "@";
                    const next = `${before}${prefix}${input.slice(end)}`;
                    const nextCaret = before.length + prefix.length;
                    setInput(next);
                    setCaret(nextCaret);
                    setMentionDismissed(false);
                    requestAnimationFrame(() => {
                      textareaRef.current?.focus();
                      textareaRef.current?.setSelectionRange(
                        nextCaret,
                        nextCaret,
                      );
                    });
                  }}
                >
                  @ {t.files}
                </button>
                <span className="toolbar-separator" />
                <Select
                  value={mode}
                  onChange={(next) => setMode(next as AgentMode)}
                  aria-label={t.agentMode}
                >
                  <option value="plan">{t.plan}</option>
                  <option value="execute">{t.execute}</option>
                  <option value="solve">{t.solve}</option>
                  <option value="goal">{t.goal}</option>
                </Select>
                <Select
                  value={permission}
                  onChange={(next) => setPermission(next as PermissionMode)}
                  aria-label={t.permission}
                >
                  <option value="ask">{t.ask}</option>
                  <option value="auto">{t.auto}</option>
                  <option value="full">{t.full}</option>
                  <option value="yolo">{t.yolo}</option>
                </Select>
                {contextMode && onContextModeChange && (
                  <Select
                    value={contextMode}
                    onChange={(next) =>
                      onContextModeChange(next as ContextMode)
                    }
                    aria-label={
                      language === "zh-CN" ? "上下文策略" : "Context strategy"
                    }
                  >
                    <option value="native">{t.contextModeNative}</option>
                    <option value="smooth">{t.contextModeSmooth}</option>
                  </Select>
                )}
                <span className="toolbar-separator" />
                <ModelPicker
                  providers={providers}
                  activeId={activeProviderId}
                  language={language}
                  label={t.selectModel}
                  onChange={onProviderChange}
                  onOpenManagement={onOpenModelManagement}
                />
              </div>
              <span className="composer-advanced-hint">
                {t.composerAdvancedHint}
              </span>
            </div>
          )}
        </div>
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
      <svg
        className="context-strip-ring"
        viewBox="0 0 20 20"
        width={18}
        height={18}
        aria-hidden="true"
      >
        <circle className="context-strip-ring-track" cx="10" cy="10" r="7.5" />
        <circle
          className="context-strip-ring-fill"
          cx="10"
          cy="10"
          r="7.5"
          pathLength={100}
          strokeDasharray={`${displayPercent} 100`}
        />
      </svg>

      <div className="context-strip-percent">{percentLabel}</div>

      <div className="context-strip-tooltip" role="tooltip">
        <div className="context-strip-tooltip-title">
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
          {isOpen ? t.contextCollapse : t.contextExpand}
        </div>
      </div>
    </button>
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
  onOAuth,
  onGoalRequest,
  onRunSchedule,
  settingsTab,
  setSettingsTab,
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
  onOpenDockPanel?: (panel: DockPanelId) => void;
  oauthStatuses: Record<string, OAuthStatus>;
  onOAuth?: (
    method: "browser" | "device_code",
    credentialRef?: string,
  ) => Promise<boolean>;
  onGoalRequest: import("./GoalPanel").GoalRequest;
  onRunSchedule: (scheduleId: string) => Promise<void>;
  settingsTab?: "appearance" | "theme" | "models" | "general";
  setSettingsTab?: (tab: "appearance" | "theme" | "models" | "general") => void;
}) {
  const [scheduleInput, setScheduleInput] = useState("");
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [scheduleTokens, setScheduleTokens] = useState(500000);
  const [scheduleError, setScheduleError] = useState<string>();
  const [stats, setStats] = useState<RuntimeStats>();
  const [statsError, setStatsError] = useState<string>();
  const [statsLoading, setStatsLoading] = useState(false);
  const [vaultToolsConfig, setVaultToolsConfig] = useState<VaultToolsConfig>(
    () => parseVaultToolsConfig(snapshot?.settings.vaultTools),
  );
  useEffect(() => {
    setVaultToolsConfig(parseVaultToolsConfig(snapshot?.settings.vaultTools));
  }, [snapshot?.settings.vaultTools]);
  const updateVaultToolsConfig = async (
    next: VaultToolsConfig,
  ): Promise<void> => {
    setVaultToolsConfig(next);
    await window.tsunami.request("setSetting", {
      key: "vaultTools",
      value: serializeVaultToolsConfig(next),
    });
    await onRefresh();
  };
  const currentSettingsTab = settingsTab ?? "appearance";
  const loadStats = useCallback(async (): Promise<void> => {
    setStatsLoading(true);
    setStatsError(undefined);
    try {
      const value = await window.tsunami.request(
        "runtimeStats",
        projectId ? { projectId } : {},
      );
      setStats(value as RuntimeStats);
    } catch (error) {
      setStatsError(error instanceof Error ? error.message : String(error));
    } finally {
      setStatsLoading(false);
    }
  }, [projectId]);
  useEffect(() => {
    if (view !== "stats") return;
    void loadStats();
  }, [view, loadStats]);

  /* ─ Stats view ─ */
  if (view === "stats") {
    const statZh = language === "zh-CN";
    const totalRuns = stats?.runs ?? 0;
    const successRate =
      stats && totalRuns > 0
        ? Math.round((stats.succeeded / totalRuns) * 100)
        : undefined;
    const kpis: {
      id: string;
      icon: AppIconName;
      label: string;
      value: string;
      hint: string;
    }[] = [
      {
        id: "runs",
        icon: "runs",
        label: statZh ? "总运行" : "Runs",
        value: typeof stats?.runs === "number" ? String(stats.runs) : "—",
        hint: statZh
          ? `成功 ${stats?.succeeded ?? 0} · 失败 ${stats?.failed ?? 0}`
          : `${stats?.succeeded ?? 0} succeeded · ${stats?.failed ?? 0} failed`,
      },
      {
        id: "success",
        icon: "check",
        label: statZh ? "成功率" : "Success rate",
        value: successRate === undefined ? "—" : `${successRate}%`,
        hint: statZh
          ? `${stats?.interrupted ?? 0} 次中断 · ${stats?.cancelled ?? 0} 次取消`
          : `${stats?.interrupted ?? 0} interrupted · ${stats?.cancelled ?? 0} cancelled`,
      },
      {
        id: "tokens",
        icon: "sparkles",
        label: t.statTokens,
        value: formatTokens(stats?.tokens),
        hint: statZh ? "按 Provider 上报累计" : "Reported by providers",
      },
      {
        id: "duration",
        icon: "calendarClock",
        label: statZh ? "总运行时长" : "Total run time",
        value: formatDuration(stats?.durationMs),
        hint: statZh
          ? "不含等待审批的空闲时间"
          : "Excludes time waiting for approval",
      },
      {
        id: "tools",
        icon: "terminal",
        label: statZh ? "工具调用" : "Tool calls",
        value:
          typeof stats?.toolEvents === "number"
            ? stats.toolEvents.toLocaleString("en-US")
            : "—",
        hint: statZh ? "跨全部运行累计" : "Across all runs",
      },
      {
        id: "approvals",
        icon: "agents",
        label: statZh ? "审批次数" : "Approvals",
        value:
          typeof stats?.approvals === "number"
            ? stats.approvals.toLocaleString("en-US")
            : "—",
        hint: statZh ? "人工与自动审批合计" : "Human and policy approvals",
      },
    ];
    return (
      <div className="aux-view stats-view">
        <div className="aux-head">
          <div className="aux-head-title-row">
            <div>
              <h1>{t.stats}</h1>
              <p>{t.statsHint}</p>
            </div>
            <button
              type="button"
              className="ui-button ui-button-secondary ui-button-sm"
              onClick={() => void loadStats()}
              disabled={statsLoading}
            >
              <AppIcon name="refresh" size={13} />
              {t.refresh}
            </button>
          </div>
        </div>
        {statsError && (
          <div className="error-banner" role="alert">
            <span>!</span>
            <span>
              {t.statsUnavailable}: {describeFailure(statsError, language)}
            </span>
            <button type="button" onClick={() => void loadStats()}>
              {t.refresh}
            </button>
          </div>
        )}
        {statsLoading && !stats ? (
          <p className="panel-empty-text" role="status">
            {t.statsLoading}
          </p>
        ) : !stats ? (
          <EmptyState
            title={statZh ? "还没有统计数据" : "No statistics yet"}
            description={
              statZh
                ? "完成一次运行后，这里会汇总耗时、Token 与审批情况。"
                : "Run a task and this page summarises duration, tokens, and approvals."
            }
            action={
              <button
                type="button"
                className="ui-button ui-button-primary ui-button-sm"
                onClick={() => void loadStats()}
              >
                {t.refresh}
              </button>
            }
          />
        ) : (
          <>
            <div className="stat-kpi-grid">
              {kpis.map((kpi) => (
                <section className="stat-kpi-card" key={kpi.id}>
                  <header>
                    <span className="stat-kpi-icon" aria-hidden="true">
                      <AppIcon name={kpi.icon} size={14} />
                    </span>
                    <h3>{kpi.label}</h3>
                  </header>
                  <strong className="stat-kpi-value">{kpi.value}</strong>
                  <p>{kpi.hint}</p>
                </section>
              ))}
            </div>
            <section className="settings-card stat-distribution">
              <div className="settings-card-heading-row">
                <div>
                  <h3>{statZh ? "运行结果分布" : "Run outcomes"}</h3>
                  <p className="settings-card-hint">
                    {statZh
                      ? "按最终状态统计，最后一次刷新来自 Host 事件汇总。"
                      : "Counted by final status, aggregated from host events."}
                  </p>
                </div>
              </div>
              {[
                [statZh ? "成功" : "Succeeded", stats.succeeded, "ok"],
                [statZh ? "失败" : "Failed", stats.failed, "error"],
                [statZh ? "中断" : "Interrupted", stats.interrupted, "waiting"],
                [statZh ? "已取消" : "Cancelled", stats.cancelled, "idle"],
              ].map(([label, value, tone]) => {
                const count = Number(value) || 0;
                const share = totalRuns > 0 ? (count / totalRuns) * 100 : 0;
                return (
                  <div className="stat-distribution-row" key={String(label)}>
                    <span className="stat-distribution-label">{label}</span>
                    <span className="stat-distribution-track">
                      <span
                        className="stat-distribution-fill"
                        data-tone={String(tone)}
                        style={{ width: `${share}%` }}
                      />
                    </span>
                    <span className="stat-distribution-value">
                      {count}
                      <small>{Math.round(share)}%</small>
                    </span>
                  </div>
                );
              })}
            </section>
          </>
        )}
      </div>
    );
  }

  /* ─ Settings view (with Appearance, Models, General tabs) ─ */
  if (view === "settings")
    return (
      <div className="aux-view settings-aux-view">
        <div className="aux-head">
          <h1>{t.settings}</h1>
          <p>{t.connectHint}</p>
        </div>

        {currentSettingsTab === "appearance" && (
          <AppearanceSettingsView
            language={language}
            theme={theme}
            setTheme={setTheme}
            config={appearanceConfig}
            onChangeConfig={setAppearanceConfig}
            section="basic"
            onOpenStudio={
              setSettingsTab ? () => setSettingsTab("theme") : undefined
            }
          />
        )}

        {currentSettingsTab === "theme" && (
          <AppearanceSettingsView
            language={language}
            theme={theme}
            setTheme={setTheme}
            config={appearanceConfig}
            onChangeConfig={setAppearanceConfig}
            section="studio"
          />
        )}

        {currentSettingsTab === "general" && (
          <div className="settings-grid general-settings-grid">
            <section className="settings-card">
              <h3>{t.language}</h3>
              <p className="settings-card-hint">
                {language === "zh-CN"
                  ? "界面与错误提示使用的语言，立即生效。"
                  : "Language for the interface and error messages. Applied immediately."}
              </p>
              <div className="choice-row">
                <button
                  type="button"
                  className={language === "zh-CN" ? "selected" : ""}
                  onClick={() => setLanguage("zh-CN")}
                >
                  {t.chinese}
                </button>
                <button
                  type="button"
                  className={language === "en-US" ? "selected" : ""}
                  onClick={() => setLanguage("en-US")}
                >
                  {t.english}
                </button>
              </div>
            </section>
            <section className="settings-card">
              <h3>{t.permission}</h3>
              <p className="settings-card-hint">
                {language === "zh-CN"
                  ? "应用内审批规则（非 OS 沙箱）。修改后会同步更新当前项目策略（支持调高或降级）。YOLO 自动跳过工具确认，但仍保留审计日志、预算上限、AITL 并发路径锁与人工科研签核。"
                  : "In-app approval policy (not an OS sandbox). Changes sync to the active project policy (raising or lowering). YOLO skips tool confirmations while keeping audit logs, budget caps, AITL path leases, and human research sign-off."}
              </p>
              <div className="choice-row permission-choice-row">
                <button
                  type="button"
                  className={permission === "ask" ? "selected" : ""}
                  onClick={() => setPermission("ask")}
                >
                  {t.ask}
                </button>
                <button
                  type="button"
                  className={permission === "auto" ? "selected" : ""}
                  onClick={() => setPermission("auto")}
                >
                  {t.auto}
                </button>
                <button
                  type="button"
                  className={permission === "full" ? "selected" : ""}
                  onClick={() => setPermission("full")}
                >
                  {t.full}
                </button>
                <button
                  type="button"
                  className={permission === "yolo" ? "selected" : ""}
                  onClick={() => setPermission("yolo")}
                >
                  {t.yolo}
                </button>
              </div>
            </section>
            <SciKernelSettings
              language={language}
              projectId={projectId ?? snapshot?.projects[0]?.id}
              initialPythonPath={snapshot?.settings.sciPythonPath}
              initialEmbeddingProfile={snapshot?.settings.sciEmbeddingProfile}
              initialGlobalKbPath={snapshot?.settings.sciGlobalKbPath}
              initialAutoGroundAllModes={
                snapshot?.settings.sciAutoGroundAllModes !== "0"
              }
              request={(method, params) =>
                window.tsunami.request(method, params ?? {})
              }
              onSettingsUpdated={onRefresh}
            />
            <section className="settings-card full-width">
              <div className="settings-card-heading-row">
                <div>
                  <h3>
                    {language === "zh-CN"
                      ? "Git 提交说明"
                      : "Git commit messages"}
                  </h3>
                  <p className="settings-card-hint">
                    {language === "zh-CN"
                      ? "开启后，源代码管理里的生成按钮会用当前模型根据差异起草提交说明。关闭时使用本地规则。"
                      : "When on, the source control generate button drafts the message from the diff with the active model. Off uses a local rule."}
                  </p>
                </div>
                <Switch
                  checked={snapshot?.settings.aiCommitMessages === "1"}
                  aria-label={
                    language === "zh-CN"
                      ? "AI 起草提交说明"
                      : "AI commit drafts"
                  }
                  label={
                    snapshot?.settings.aiCommitMessages === "1"
                      ? language === "zh-CN"
                        ? "AI 起草"
                        : "AI drafts"
                      : language === "zh-CN"
                        ? "本地规则"
                        : "Local rule"
                  }
                  onChange={(next) =>
                    void window.tsunami
                      .request("setSetting", {
                        key: "aiCommitMessages",
                        value: next ? "1" : "0",
                      })
                      .then(() => onRefresh())
                  }
                />
              </div>
            </section>
            <section className="settings-card full-width vault-tools-settings-card">
              <div className="settings-card-heading-row">
                <div>
                  <h3>
                    {language === "zh-CN"
                      ? "VAULT Agent 工具"
                      : "VAULT Agent Tools"}
                  </h3>
                  <p className="settings-card-hint">
                    {language === "zh-CN"
                      ? "控制 agent 是否读取共享协作状态、申请文件租约和提交可追溯结果。"
                      : "Control whether the agent reads shared state, claims scopes, and records traceable results."}
                  </p>
                </div>
                <Switch
                  checked={vaultToolsConfig.enabled}
                  aria-label={
                    language === "zh-CN"
                      ? "VAULT Agent 工具开关"
                      : "Toggle VAULT Agent tools"
                  }
                  label={
                    vaultToolsConfig.enabled
                      ? language === "zh-CN"
                        ? "已启用"
                        : "Enabled"
                      : language === "zh-CN"
                        ? "已停用"
                        : "Disabled"
                  }
                  onChange={(next) =>
                    void updateVaultToolsConfig({
                      ...vaultToolsConfig,
                      enabled: next,
                    })
                  }
                />
              </div>
              <div className="vault-tools-grid">
                {(
                  [
                    ["vault_snapshot", "读取共享快照", "Read shared snapshot"],
                    ["vault_search", "搜索历史提交", "Search prior commits"],
                    ["vault_claim_scope", "申请范围租约", "Claim edit scope"],
                    [
                      "vault_release_scope",
                      "释放范围租约",
                      "Release edit scope",
                    ],
                    [
                      "vault_commit",
                      "记录协作提交",
                      "Record collaboration commit",
                    ],
                    ["vault_list_leases", "查看当前租约", "List active leases"],
                  ] as const
                ).map(([name, zh, en]) => (
                  <label key={name} className="vault-tool-toggle">
                    <input
                      type="checkbox"
                      checked={vaultToolsConfig.tools[name]}
                      disabled={!vaultToolsConfig.enabled}
                      onChange={(event) =>
                        void updateVaultToolsConfig({
                          ...vaultToolsConfig,
                          tools: {
                            ...vaultToolsConfig.tools,
                            [name]: event.target.checked,
                          },
                        })
                      }
                    />
                    <span>{language === "zh-CN" ? zh : en}</span>
                  </label>
                ))}
              </div>
              <label className="vault-tools-toggle">
                <input
                  type="checkbox"
                  checked={vaultToolsConfig.promptGuidance}
                  disabled={!vaultToolsConfig.enabled}
                  onChange={(event) =>
                    void updateVaultToolsConfig({
                      ...vaultToolsConfig,
                      promptGuidance: event.target.checked,
                    })
                  }
                />
                <span>
                  {language === "zh-CN"
                    ? "在系统提示中指导 agent 主动调用 VAULT"
                    : "Tell the agent when to call VAULT"}
                </span>
              </label>
              <label className="vault-tools-toggle">
                <input
                  type="checkbox"
                  checked={vaultToolsConfig.approveMutations}
                  disabled={!vaultToolsConfig.enabled}
                  onChange={(event) =>
                    void updateVaultToolsConfig({
                      ...vaultToolsConfig,
                      approveMutations: event.target.checked,
                    })
                  }
                />
                <span>
                  {language === "zh-CN"
                    ? "写入/租约操作遵循权限确认"
                    : "Gate writes and leases with permission policy"}
                </span>
              </label>
            </section>
            <section className="settings-card full-width settings-management">
              <h3>{language === "zh-CN" ? "系统管理" : "System Management"}</h3>
              <div className="settings-management-links">
                <button type="button" onClick={() => onNavigate("skills")}>
                  <span>{language === "zh-CN" ? "技能扩展" : "Skills"}</span>
                  <small>{snapshot?.skills.length || 0}</small>
                </button>
                <button type="button" onClick={() => onNavigate("mcp")}>
                  <span>{language === "zh-CN" ? "MCP 服务" : "MCP"}</span>
                  <small>{snapshot?.mcpServers.length || 0}</small>
                </button>
                <button type="button" onClick={() => onNavigate("goals")}>
                  <span>{language === "zh-CN" ? "长期目标" : "Goals"}</span>
                  <small>{snapshot?.goals.length || 0}</small>
                </button>
                <button type="button" onClick={() => onNavigate("memory")}>
                  <span>{language === "zh-CN" ? "记忆库" : "Memory"}</span>
                </button>
                <button type="button" onClick={() => onNavigate("browser")}>
                  <span>{language === "zh-CN" ? "内置浏览器" : "Browser"}</span>
                </button>
                <button type="button" onClick={() => onNavigate("stats")}>
                  <span>
                    {language === "zh-CN" ? "配额与统计" : "Statistics"}
                  </span>
                </button>
                <button type="button" onClick={() => onNavigate("automations")}>
                  <span>
                    {language === "zh-CN" ? "自动化任务" : "Automations"}
                  </span>
                </button>
                <button type="button" onClick={() => onNavigate("plugins")}>
                  <span>{language === "zh-CN" ? "插件生态" : "Plugins"}</span>
                  <small>{snapshot?.plugins.length || 0}</small>
                </button>
              </div>
            </section>
            <MaintenanceSettings
              language={language}
              request={(method, params) =>
                window.tsunami.request(method, params ?? {})
              }
            />
          </div>
        )}

        {currentSettingsTab === "models" && (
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
            onLoginOAuth={
              onOAuth ? (ref) => onOAuth("browser", ref) : undefined
            }
          />
        )}
      </div>
    );

  /* ─ Skills view ─ */
  if (view === "skills")
    return (
      <div className="aux-view">
        <div className="aux-head">
          <div className="aux-head-title-row">
            <div>
              <h1>{t.skills}</h1>
              <p>
                {language === "zh-CN"
                  ? "安装和管理 Skills。支持本地目录或固定 Git commit；启用后才进入 agent 的可用工具。"
                  : "Install and manage Skills from local directories or pinned Git commits. Only enabled skills reach the agent."}
              </p>
            </div>
            <div className="aux-head-actions">
              <button
                type="button"
                className="ui-button ui-button-secondary ui-button-sm"
                onClick={() => void onRefresh()}
              >
                <AppIcon name="refresh" size={13} />
                {t.refresh}
              </button>
              <button
                type="button"
                className="ui-button ui-button-primary ui-button-sm"
                onClick={onShowSkillInstall}
              >
                <AppIcon name="plus" size={13} /> {t.installSkill}
              </button>
            </div>
          </div>
        </div>
        {snapshot?.skills && snapshot.skills.length > 0 ? (
          <div className="aux-list">
            {snapshot.skills.map((skill) => (
              <div className="aux-item skill-item" key={skill.id}>
                <span className="aux-item-icon">
                  <AppIcon name="sparkles" size={15} />
                </span>
                <div className="aux-item-body">
                  <div className="aux-item-title">
                    <strong>{skill.name}</strong>
                    <span className="aux-chip">
                      {skill.scope === "global" ? t.global : t.project}
                    </span>
                    <span
                      className="aux-status"
                      data-tone={skill.enabled ? "ok" : "idle"}
                    >
                      <i aria-hidden="true" />
                      {skill.enabled ? t.enabled : t.disabled}
                    </span>
                  </div>
                  <small>{skill.description || skill.path}</small>
                  <code className="aux-item-path" title={skill.path}>
                    {skill.path}
                  </code>
                </div>
                <div className="aux-item-actions">
                  <button
                    type="button"
                    className="ui-button ui-button-secondary ui-button-sm"
                    onClick={() => void onToggleSkill(skill.id, !skill.enabled)}
                  >
                    {skill.enabled ? t.disable : t.enable}
                  </button>
                  <button
                    type="button"
                    className="ui-button ui-button-ghost ui-button-sm"
                    onClick={() => void onDiagnoseSkill(skill.id)}
                  >
                    {t.diagnose}
                  </button>
                  <button
                    type="button"
                    className="ui-button ui-button-ghost ui-button-sm aux-danger"
                    onClick={() => void onUninstallSkill(skill.id)}
                  >
                    {t.uninstallSkill}
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState
            title={t.noSkills}
            description={
              language === "zh-CN"
                ? "从本地目录或固定 Git commit 安装，启用后 agent 才会调用。"
                : "Install from a local directory or a pinned Git commit; the agent only sees enabled skills."
            }
            action={
              <button
                type="button"
                className="ui-button ui-button-primary ui-button-sm"
                onClick={onShowSkillInstall}
              >
                <AppIcon name="plus" size={13} /> {t.installSkill}
              </button>
            }
          />
        )}
      </div>
    );

  /* ─ MCP view ─ */
  if (view === "mcp")
    return (
      <div className="aux-view">
        <div className="aux-head">
          <div className="aux-head-title-row">
            <div>
              <h1>{t.mcp}</h1>
              <p>
                {language === "zh-CN"
                  ? "管理 Model Context Protocol 服务。支持 stdio、Streamable HTTP 和 SSE，连接状态与工具数量实时显示。"
                  : "Manage Model Context Protocol servers over stdio, Streamable HTTP, and SSE. Connection state and tool counts are live."}
              </p>
            </div>
          </div>
        </div>
        <McpSettings
          copy={localizedPanelCopy[language].mcp}
          servers={snapshot?.mcpServers ?? []}
          onRequest={requestDockHost}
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
          defaultPermissionMode={permission}
          onRequest={onGoalRequest}
          onMultiAgent={async (
            targetProjectId,
            tasks,
            requestedPermissionMode,
            options,
          ) =>
            window.tsunami.request("runMultiAgent", {
              projectId: targetProjectId,
              tasks: tasks.map((prompt) => ({ prompt })),
              permissionMode: requestedPermissionMode,
              providerId: activeProviderId,
              ...(options ?? {}),
              ...(session ? { parentSessionId: session.id } : {}),
            })
          }
          onChanged={onRefresh}
          onMergeAgent={(parentSessionId, agentId) =>
            window.tsunami.request("mergeAgent", { parentSessionId, agentId })
          }
          onDiscardAgent={(parentSessionId, agentId) =>
            window.tsunami.request("discardAgent", { parentSessionId, agentId })
          }
          subscribe={subscribeHostEvents}
        />
      </div>
    );

  if (view === "memory")
    return (
      <div className="aux-view aux-view-wide">
        <MemoryDashboard
          language={language}
          projectId={projectId}
          rootPath={
            snapshot?.projects.find((item) => item.id === projectId)?.rootPath
          }
          copy={localizedPanelCopy[language]}
          request={requestDockHost}
        />
      </div>
    );

  if (view === "browser")
    return (
      <div className="aux-view browser-view">
        <div className="aux-head">
          <h1>{language === "zh-CN" ? "内置浏览器" : "Browser"}</h1>
          <p>
            {language === "zh-CN"
              ? "在工作区内打开网页；Agent 的浏览器工具读写同一个页面。"
              : "Open pages inside the workspace; the agent's browser tools use the same page."}
          </p>
        </div>
        <BrowserPanel
          copy={localizedPanelCopy[language].browser}
          projectId={projectId}
          language={language}
          subscribe={subscribeHostEvents}
          onRequest={requestDockHost}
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
  const pluginsList = snapshot?.plugins ?? [];
  async function createSchedule(): Promise<void> {
    if (!projectId || !scheduleInput.trim()) return;
    setScheduleBusy(true);
    try {
      await window.tsunami.request("createSchedule", {
        projectId,
        name: scheduleInput.trim().slice(0, 60),
        template: scheduleInput.trim(),
        intervalMs: 60 * 60 * 1000,
        permissionMode: permission,
        providerId: activeProviderId,
        enabled: false,
        limits: { tokens: scheduleTokens },
      });
      setScheduleInput("");
      await onRefresh();
    } catch (error) {
      setScheduleError(String(error));
    } finally {
      setScheduleBusy(false);
    }
  }
  return (
    <div className="aux-view">
      <div className="aux-head">
        <div className="aux-head-title-row">
          <div>
            <h1>{title}</h1>
            <p>
              {{
                automations: t.automationsHint,
                mcp: t.mcpHint,
                skills: t.skillsHint,
                plugins: t.pluginsHint,
              }[view as "automations" | "mcp" | "skills" | "plugins"] ??
                t.connectHint}
            </p>
          </div>
          {view === "plugins" && (
            <div className="aux-head-actions">
              <button
                type="button"
                className="ui-button ui-button-secondary ui-button-sm"
                onClick={() => void onRefresh()}
              >
                <AppIcon name="refresh" size={13} />
                {t.refresh}
              </button>
              <button
                type="button"
                className="ui-button ui-button-primary ui-button-sm"
                onClick={() => void onInstallPlugin()}
              >
                <AppIcon name="plus" size={13} /> {t.installPlugin}
              </button>
            </div>
          )}
        </div>
      </div>
      {view === "automations" && (
        <section className="automation-form" aria-label={t.schedule}>
          {projectId && (
            <div className="automation-form-row">
              <label className="field field-grow">
                <span className="field-label">
                  {language === "zh-CN" ? "要做的工作" : "Task"}
                </span>
                <input
                  value={scheduleInput}
                  onChange={(event) => setScheduleInput(event.target.value)}
                  placeholder={t.inputPlaceholder}
                />
              </label>
              <label className="field field-budget">
                <span className="field-label">
                  {language === "zh-CN" ? "Token 预算" : "Token budget"}
                </span>
                <input
                  type="number"
                  min="1"
                  step="1"
                  value={scheduleTokens}
                  onChange={(event) =>
                    setScheduleTokens(Number(event.target.value))
                  }
                />
              </label>
              <button
                className="ui-button ui-button-primary ui-button-md"
                disabled={
                  scheduleBusy ||
                  !scheduleInput.trim() ||
                  !Number.isSafeInteger(scheduleTokens) ||
                  scheduleTokens < 1
                }
                onClick={() => void createSchedule()}
              >
                <AppIcon name="calendarClock" size={14} /> {t.schedule}
              </button>
            </div>
          )}
          <p className="field-hint">
            {language === "zh-CN"
              ? "新任务保存后默认停用。模型和权限沿用项目设置，启用前请确认。启用后，关闭窗口也会按时运行；电脑睡眠或后台任务已停止时，跳过这一次。"
              : "New automations are saved disabled. They inherit the project's model and permissions; review them before enabling. Enabled ones also run while the window is closed; a time is skipped if the computer is asleep or background work was stopped."}
          </p>
          {scheduleError && (
            <div className="field-error" role="alert">
              {describeFailure(scheduleError, language)}
            </div>
          )}
        </section>
      )}
      {view === "automations" ? (
        <SchedulePanel
          copy={localizedPanelCopy[language].schedule}
          schedules={snapshot?.schedules ?? []}
          providers={snapshot?.providers ?? []}
          defaultPermissionMode={permission}
          onRun={onRunSchedule}
          onRequest={requestDockHost}
          onChanged={onRefresh}
        />
      ) : pluginsList.length ? (
        <div className="aux-list">
          {pluginsList.map((plugin) => (
            <div className="aux-item plugin-item" key={plugin.id}>
              <span className="aux-item-icon">
                <AppIcon name="sparkles" size={15} />
              </span>
              <div className="aux-item-body">
                <div className="aux-item-title">
                  <strong>{plugin.name}</strong>
                  <span className="aux-chip">v{plugin.version}</span>
                  <span
                    className="aux-status"
                    data-tone={plugin.enabled ? "ok" : "idle"}
                  >
                    <i aria-hidden="true" />
                    {plugin.enabled ? t.enabled : t.disabled}
                  </span>
                </div>
                <small title={plugin.path}>{plugin.path}</small>
                <div className="aux-item-chips">
                  {(
                    (plugin.manifest?.capabilities as string[] | undefined) ??
                    []
                  ).map((capability) => (
                    <span
                      className="aux-chip"
                      key={capability}
                      data-tone={
                        plugin.unavailableCapabilities?.includes(capability)
                          ? "warning"
                          : undefined
                      }
                    >
                      {capability}
                    </span>
                  ))}
                </div>
              </div>
              <div className="aux-item-actions plugin-actions">
                <PluginAvailabilityControls
                  language={language}
                  enabled={plugin.enabled}
                  unavailableCapabilities={plugin.unavailableCapabilities ?? []}
                  enableLabel={t.enable}
                  disableLabel={t.disable}
                  onToggle={() =>
                    void onTogglePlugin(plugin.id, !plugin.enabled)
                  }
                />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState
          title={language === "zh-CN" ? "还没有插件" : "No plugins yet"}
          description={
            language === "zh-CN"
              ? `插件以当前${window.tsunami?.platform === "darwin" ? " macOS " : window.tsunami?.platform === "linux" ? " Linux " : "系统"}用户权限运行，安装前请确认来源与清单声明的能力。`
              : `Plugins run with your ${window.tsunami?.platform === "darwin" ? "macOS" : window.tsunami?.platform === "linux" ? "Linux" : "OS"} user account. Review the source and declared capabilities before installing.`
          }
          action={
            <button
              type="button"
              className="ui-button ui-button-primary ui-button-sm"
              onClick={() => void onInstallPlugin()}
            >
              <AppIcon name="plus" size={13} /> {t.installPlugin}
            </button>
          }
        />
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
  language,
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
  language: Language;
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
  const [modelsText, setModelsText] = useState(() => {
    if (existing) {
      const groupModels = configuredModels
        .filter(
          (item) =>
            item.name === existing.name &&
            item.protocol === existing.protocol &&
            item.baseUrl === existing.baseUrl &&
            item.credentialRef === existing.credentialRef,
        )
        .map((item) => item.modelId);
      if (groupModels.length > 0) {
        return groupModels.join("\n");
      }
      return existing.modelId;
    }
    if (source?.modelId) return "";
    return "";
  });
  const [protocol, setProtocol] = useState<ProviderProtocol>(
    existing?.protocol ?? source?.protocol ?? "openai-responses",
  );
  const [name, setName] = useState(existing?.name ?? source?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(
    existing?.baseUrl ?? source?.baseUrl ?? "",
  );
  const [modelId, setModelId] = useState(
    existing?.modelId ?? (source ? "" : ""),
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
        setModelsError(t.modelsFetchFailed);
      }
    } catch (reason) {
      setModelsError(describeFailure(reason, language));
    } finally {
      setModelsLoading(false);
    }
  };

  const parsedContextWindow = contextWindowValue(contextWindowInput);
  const contextWindowInvalid =
    contextWindowInput.trim() !== "" && parsedContextWindow === undefined;

  const providerData = () => {
    const fallbackModelId = modelId.trim();
    const modelIds =
      parsedModelList.length > 0
        ? parsedModelList
        : fallbackModelId
          ? [fallbackModelId]
          : [];
    const data: Record<string, unknown> = {
      id: draftId,
      ...(source ? { sourceProviderId: source.id } : {}),
      ...(protocol === "openai-codex"
        ? { credentialRef: codexCredentialRef }
        : {}),
      name: name.trim() || t.providerName,
      protocol,
      baseUrl: baseUrl.trim(),
      modelId: modelIds[0] ?? "",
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

  const dialogRef = useModalDialog<HTMLDivElement>(closeDialog);
  return (
    <div className="modal-backdrop">
      <div
        ref={dialogRef}
        className="modal provider-config-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="provider-dialog-title"
        tabIndex={-1}
      >
        <div className="modal-head">
          <div>
            <span className="eyebrow" aria-hidden="true">
              MODEL CONNECTION
            </span>
            <h2 id="provider-dialog-title">
              {isEdit ? t.editModel : t.configure}
            </h2>
          </div>
          <button
            type="button"
            className="modal-close"
            aria-label={t.close}
            onClick={closeDialog}
          >
            <AppIcon name="x" size={14} />
          </button>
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
                title={showApiKey ? t.hideValue : t.showValue}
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
            placeholder="https://api.example.com/v1"
            readOnly={protocol === "openai-codex" || Boolean(source)}
          />
        </div>

        {/* 3. Protocol Capability Segmented Control */}
        <div className="provider-form-item">
          <label className="provider-form-label">{t.protocolCapability}</label>
          <div className="protocol-segmented">
            <button
              type="button"
              className={`protocol-pill ${protocol === "openai-responses" ? "active" : ""}`}
              onClick={() => {
                setProtocol("openai-responses");
                if (!isEdit) setName("");
              }}
            >
              {t.protocolNative}
            </button>
            <button
              type="button"
              className={`protocol-pill ${protocol === "openai-chat" ? "active" : ""}`}
              onClick={() => {
                setProtocol("openai-chat");
                if (!isEdit) setName("OpenAI Chat");
              }}
            >
              {t.protocolChat}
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

        {/* 5. Provider Name (Optional) */}
        <div className="provider-form-item">
          <label className="provider-form-label">
            {t.providerNameOptional}
          </label>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t.providerNamePlaceholder}
            readOnly={Boolean(source)}
          />
        </div>

        {/* 6. Models Batch Textarea Box */}
        <div className="models-box-card">
          <div className="models-box-head">
            <strong>{t.modelList}</strong>
            <span className="models-pill-badge">
              {parsedModelList.length} {t.modelsUnit}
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
          />
          <div className="models-box-bottom">
            <span className="models-box-caption">{t.upstreamDraftHint}</span>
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
              <span>{modelsLoading ? t.fetching : t.fromUpstream}</span>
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
            {t.contextWindowLabel}
            {t.optionalSuffix}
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
              (!baseUrl.trim() && protocol !== "openai-codex") ||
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
