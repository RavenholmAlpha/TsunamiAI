export const PRODUCT = {
  name: "TSUNAMI",
  version: "0.1.0",
  appId: "com.tsunami.agent",
} as const;

export type Language = "zh-CN" | "en-US";
export type ThemeMode = "light" | "dark" | "system";
export type PermissionMode = "ask" | "auto" | "full" | "yolo";
export type AgentMode = "plan" | "execute" | "goal";
/**
 * Context handling strategy. This is a per-session choice and is unrelated to
 * AgentMode: AgentMode decides what the agent may do, ContextMode decides how
 * the context window is maintained.
 */
export type ContextMode = "native" | "smooth";
export const CONTEXT_MODES: readonly ContextMode[] = ["native", "smooth"];
/**
 * Context strategies available for execution. Native remains the default; Smooth
 * uses TSUNAMI's own bounded, asynchronous compaction and Engine request projection.
 */
export const RUNNABLE_CONTEXT_MODES: readonly ContextMode[] = [
  "native",
  "smooth",
];
export const DEFAULT_CONTEXT_MODE: ContextMode = "native";
export function isContextMode(value: unknown): value is ContextMode {
  return (
    typeof value === "string" &&
    (CONTEXT_MODES as readonly string[]).includes(value)
  );
}
export function isRunnableContextMode(value: unknown): value is ContextMode {
  return (
    typeof value === "string" &&
    (RUNNABLE_CONTEXT_MODES as readonly string[]).includes(value)
  );
}
export interface ContextUsageCategories {
  system: number;
  user: number;
  tool: number;
  assistant: number;
  summary: number;
  /** Subset of verbatim dialogue, never added to total twice. */
  slidingWindow: number;
}
export interface ContextUsage {
  sessionId: string;
  mode: ContextMode;
  /**
   * Phase published by the smooth state file. Only "global" and "transition"
   * exist (SMOOTH_PROJECTION_PHASES); stitching is not a published phase,
   * because the summary merge and the state-file replacement are one atomic
   * publish with no observable state in between.
   */
  phase?: "global" | "transition";
  contextWindow: number | null;
  estimated: boolean;
  categories: ContextUsageCategories;
  total: number;
  source: string;
}
export type ProviderProtocol =
  | "openai-chat"
  | "openai-responses"
  | "anthropic"
  | "openai-codex";

export interface Project {
  id: string;
  name: string;
  rootPath: string;
  createdAt: string;
  updatedAt: string;
  permissionMode: PermissionMode;
}

export interface ProjectTreeEntry {
  path: string;
  kind: "file" | "directory";
  size?: number;
  gitStatus?: "modified" | "added" | "deleted" | "untracked" | "ignored";
}

export interface Session {
  id: string;
  projectId: string;
  title: string;
  /** Agent behaviour mode (plan / execute / goal). */
  mode: AgentMode;
  /** Context handling mode, fixed when the session is created. */
  contextMode: ContextMode;
  /** Session that dispatched this one as a sub-agent, when known. */
  parentSessionId?: string;
  status: "idle" | "running" | "waiting" | "completed" | "failed" | "cancelled";
  createdAt: string;
  updatedAt: string;
  /** Sidebar organisation, all optional so legacy rows read back unchanged. */
  pinned?: boolean;
  archived?: boolean;
  unread?: boolean;
  /** Free-form sidebar group label; absent = ungrouped. */
  group?: string;
}

/** Fields a session's sidebar metadata update may change. */
export interface SessionMetaPatch {
  pinned?: boolean;
  archived?: boolean;
  unread?: boolean;
  /** Empty string or null clears the group. */
  group?: string | null;
}

export interface Message {
  id: string;
  sessionId: string;
  role: "user" | "assistant" | "tool" | "system";
  text: string;
  toolName?: string;
  toolState?: ToolState;
  createdAt: string;
  attachments?: AttachmentSummary[];
}

export interface AttachmentSummary {
  id: string;
  name: string;
  mimeType?: string;
  sizeBytes: number;
}

export interface ComposerAttachment extends AttachmentSummary {
  mimeType: string;
  previewUrl: string;
}

export type ToolState =
  | "prepared"
  | "running"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "interrupted"
  | "unknown";

export interface ProviderConfig {
  id: string;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  modelId: string;
  /** Effective model context window, when explicitly configured or known. */
  contextWindow?: number;
  /** USD per million tokens, used for per-run cost. Unset means unknown. */
  pricing?: {
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
  };
  credentialRef?: string;
  hasCredential: boolean;
  capabilities: {
    tools: boolean;
    images: boolean;
    reasoning: boolean;
    parallelTools: boolean;
  };
  enabled: boolean;
  updatedAt: string;
}

export interface AvailableModel {
  id: string;
  name?: string;
}

export interface CodexModelProviderUsageDetail {
  key: string;
  label: string;
  value: string;
}

export interface CodexModelProviderUsageSummary {
  mode?: "new_api" | "sub2api" | "deepseek" | "token_plan" | string | null;
  isValid?: boolean | null;
  status?: string | null;
  planName?: string | null;
  remaining?: number | null;
  balance?: number | null;
  unit?: string | null;
  quotaUnlimited?: boolean | null;
  quotaLimit?: number | null;
  quotaUsed?: number | null;
  quotaRemaining?: number | null;
  todayRequests?: number | null;
  todayTotalTokens?: number | null;
  todayCost?: number | null;
  totalRequests?: number | null;
  totalTotalTokens?: number | null;
  totalCost?: number | null;
  modelStatsCount?: number;
  latencyMs?: number;
  details?: CodexModelProviderUsageDetail[];
}

export interface NewApiQuotaSnapshot {
  granted: number | null;
  available: number | null;
  expiresAt: number | null;
}

export interface ProviderQuotaInfo {
  providerId?: string;
  protocol: ProviderProtocol;
  isOAuth: boolean;
  apiKeyMasked?: string;
  apiKey?: string;
  usageSummary?: CodexModelProviderUsageSummary;
  newApiSnapshot?: NewApiQuotaSnapshot;
  quota?: {
    used: number;
    total: number;
    currency: string;
    percentage: number;
    formattedUsed: string;
    formattedTotal: string;
    source: "upstream" | "estimated" | "unlimited";
    raw?: Record<string, unknown>;
  };
  oauth?: {
    email?: string;
    accountId?: string;
    userId?: string;
    planType?: string;
    teamName?: string;
    status: number;
    statusCode?: string;
    statusMessage?: string;
    weekly?: {
      /**
       * ChatGPT's wham/usage endpoint reports rate-limit windows only. Every
       * usage figure below is optional and absent when upstream did not
       * report it, so the UI shows "-" instead of a fabricated number.
       */
      requests?: number;
      tokensFormatted?: string;
      estimatedAmountA?: string;
      estimatedAmountB?: string;
      percentage?: number;
      resetCountdown: string;
    };
    subscription?: {
      validDays: number;
      expiryDate: string;
      isExpired: boolean;
      daysText?: string;
      tone?: "active" | "warning" | "expired" | "missing";
    };
    rateLimitResetCredits?: {
      availableCount?: number;
    };
    primaryWindow?: {
      usedPercent?: number;
      limitWindowSeconds?: number;
      resetAfterSeconds?: number;
      resetAt?: number;
    };
    secondaryWindow?: {
      usedPercent?: number;
      limitWindowSeconds?: number;
      resetAfterSeconds?: number;
      resetAt?: number;
    };
    loginType?: string;
  };
  updatedAt: string;
  error?: string;
}

export interface Goal {
  id: string;
  projectId: string;
  objective: string;
  acceptanceCriteria: string[];
  status:
    | "draft"
    | "active"
    | "paused"
    | "awaiting_approval"
    | "blocked"
    | "budget_exceeded"
    | "completed"
    | "cancelled"
    | "failed";
  budget: {
    steps: number;
    tokens: number;
    timeMs: number;
    concurrency: number;
  };
  progress: string;
  evidence: string[];
  blockers: string[];
  continuationCount: number;
  updatedAt: string;
}

export interface GoalRunSummary {
  goalId: string;
  runId: string;
  status: "active" | "succeeded" | "failed" | "cancelled";
  tokens: number;
  durationMs: number;
  progress: string;
  evidence: string[];
  startedAt: string;
  endedAt?: string;
}

export interface ScheduleSummary {
  id: string;
  projectId: string;
  name: string;
  intervalMs: number;
  expression?: string;
  timezone?: string;
  template: string;
  enabled: boolean;
  nextRunAt?: string;
  missedPolicy: string;
}

export interface MemorySummary {
  id: string;
  projectId?: string;
  sessionId?: string;
  key: string;
  content: string;
  confidence: number;
  confidenceStatus: string;
  status: string;
  source: string;
  updatedAt: string;
}

export interface RunSummary {
  id: string;
  sessionId: string;
  userMessageId?: string;
  status:
    | "queued"
    | "running"
    | "waiting"
    | "succeeded"
    | "failed"
    | "cancelled"
    | "interrupted"
    | "unknown";
  provider?: string;
  model?: string;
  startedAt: string;
  endedAt?: string;
  tokens?: number;
  durationMs?: number;
  changes?: RunChange[];
}

export interface QueuedMessageInput {
  id: string;
  sessionId: string;
  prompt: string;
  mode: AgentMode;
  permissionMode: PermissionMode;
  providerId?: string;
  providerVersion?: string;
  goalId?: string;
  attachmentIds: string[];
}

export interface QueuedMessage extends QueuedMessageInput {
  projectId: string;
  status: "queued" | "dispatching" | "sent" | "failed" | "cancelled";
  createdAt: string;
  updatedAt: string;
  runId?: string;
  error?: string;
}

export interface RunChange {
  path: string;
  status: "modified" | "added" | "deleted" | "untracked";
  added: number;
  removed: number;
}

export interface RunEvent {
  eventId: string;
  sequence: number;
  timestamp: string;
  projectId?: string;
  sessionId?: string;
  runId?: string;
  agentId?: string;
  type: string;
  schemaVersion: 1;
  payload: Record<string, unknown>;
}

export interface AppSnapshot {
  host: {
    status: "starting" | "ready" | "degraded";
    pid?: number;
    endpoint: string;
    version: string;
  };
  projects: Project[];
  sessions: Session[];
  messages: Message[];
  providers: ProviderConfig[];
  runs: RunSummary[];
  queuedMessages?: QueuedMessage[];
  goals: Goal[];
  schedules: ScheduleSummary[];
  memories: MemorySummary[];
  skills: SkillSummary[];
  mcpServers: McpServerSummary[];
  plugins: PluginSummary[];
  events: RunEvent[];
  settings: {
    language: Language;
    theme: ThemeMode;
    lastProjectId?: string;
    lastSessionId?: string;
    lastProviderId?: string;
    permissionMode: PermissionMode;
    /** JSON-backed configuration for agent-facing VAULT tools. */
    vaultTools?: string;
    /** "1" when Git commit messages are drafted by the active model. */
    aiCommitMessages?: string;
  };
}

export interface RuntimeStats {
  runs: number;
  succeeded: number;
  failed: number;
  interrupted: number;
  cancelled: number;
  tokens: number;
  durationMs: number;
  toolEvents: number;
  approvals: number;
}

export interface SkillSummary {
  id: string;
  name: string;
  description: string;
  scope: "global" | "project";
  path: string;
  enabled: boolean;
  source: string;
}

export interface McpServerSummary {
  id: string;
  name: string;
  transport: "stdio" | "streamable-http" | "sse";
  enabled: boolean;
  connected: boolean;
  tools: number;
  resources: number;
  prompts: number;
}

export interface PluginSummary {
  id: string;
  name: string;
  version: string;
  path: string;
  enabled: boolean;
  manifest: Record<string, unknown>;
}

export type HostMethod =
  | "sessionContext"
  | "resetSmoothContext"
  | "snapshot"
  | "createProject"
  | "createSession"
  | "forkSession"
  | "setSessionContextMode"
  | "sendMessage"
  | "enqueueMessage"
  | "getQueuedMessage"
  | "cancelQueuedMessage"
  | "retryQueuedMessage"
  | "abortRun"
  | "approve"
  | "saveProvider"
  | "listModels"
  | "testProvider"
  | "createGoal"
  | "updateGoal"
  | "gitStatus"
  | "gitDiff"
  | "gitLog"
  | "gitCommit"
  | "gitDiscard"
  | "gitDiscardAll"
  | "gitInit"
  | "gitStage"
  | "listPullRequests"
  | "gitApplyHunk"
  | "gitStageAll"
  | "gitUnstage"
  | "gitUnstageAll"
  | "gitPull"
  | "gitPush"
  | "gitBranches"
  | "gitCheckout"
  | "gitCreateBranch"
  | "gitCheckpoint"
  | "gitRevertCheckpoint"
  | "rewindRun"
  | "createWorktree"
  | "removeWorktree"
  | "listWorktrees"
  | "pickProject"
  | "listFiles"
  | "installSkill"
  | "updateSkill"
  | "uninstallSkill"
  | "loadSkill"
  | "readSkillReference"
  | "runSkillScript"
  | "skillDiagnostics"
  | "toggleSkill"
  | "configureMcp"
  | "mcpTools"
  | "mcpCallTool"
  | "runSchedule"
  | "createSchedule"
  | "updateSchedule"
  | "toggleSchedule"
  | "deleteSchedule"
  | "listSchedules"
  | "setSetting"
  | "providerQuota"
  | "oauthStatus"
  | "oauthLogin"
  | "oauthCancel"
  | "oauthRefresh"
  | "oauthLogout"
  | "attachFile"
  | "attachData"
  | "readAttachmentImage"
  | "renameSession"
  | "updateSessionMeta"
  | "terminalStart"
  | "terminalList"
  | "terminalWrite"
  | "terminalResize"
  | "terminalKill"
  | "generateCommitMessage"
  | "listProjectFiles"
  | "listProjectTree"
  | "readProjectFile"
  | "deleteSession"
  | "listAttachments"
  | "browserOpen"
  | "browserAction"
  | "browserClose"
  | "installPlugin"
  | "listPlugins"
  | "togglePlugin"
  | "invokePlugin"
  | "uninstallPlugin"
  | "rememberMemory"
  | "recallMemory"
  | "searchMemory"
  | "updateMemory"
  | "forgetMemory"
  | "memorySnapshot"
  | "vaultProjectGraph"
  | "workstationBoard"
  | "startGoal"
  | "pauseGoal"
  | "resumeGoal"
  | "cancelGoal"
  | "goalEvidence"
  | "completeGoal"
  | "attachGoalRun"
  | "recordGoalRunProgress"
  | "listGoalRuns"
  | "runMultiAgent"
  | "mergeAgent"
  | "discardAgent"
  | "resumeRun"
  | "hostStatus"
  | "runtimeStats"
  | "exportDiagnostics"
  | "appendDiagnosticLog"
  | "updateStatus"
  | "checkUpdate"
  | "downloadUpdate"
  | "backupData"
  | "prepareUpdate"
  | "clearUpdate";

export interface GitBranch {
  name: string;
  current: boolean;
  isRemote: boolean;
}

export interface BrowserTabState {
  id: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error?: string;
}

export interface BrowserSurfaceState {
  activeTabId?: string;
  tabs: BrowserTabState[];
}

export interface BrowserSurfaceBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserSurfaceApi {
  state(): Promise<BrowserSurfaceState>;
  createTab(url: string, projectId?: string): Promise<BrowserSurfaceState>;
  selectTab(id: string): Promise<BrowserSurfaceState>;
  closeTab(id: string): Promise<BrowserSurfaceState>;
  navigate(id: string, url: string): Promise<BrowserSurfaceState>;
  back(id: string): Promise<BrowserSurfaceState>;
  forward(id: string): Promise<BrowserSurfaceState>;
  reload(id: string): Promise<BrowserSurfaceState>;
  setBounds(bounds: BrowserSurfaceBounds): Promise<void>;
  setVisible(visible: boolean): Promise<void>;
  onState(listener: (state: BrowserSurfaceState) => void): () => void;
}

export interface IpcApi {
  request(
    method: HostMethod,
    params?: Record<string, unknown>,
  ): Promise<unknown>;
  onEvent(listener: (event: RunEvent) => void): () => void;
  pickProject(): Promise<string | undefined>;
  pickFile(): Promise<string | undefined>;
  revealProjectFile(projectId: string, relativePath: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  openProjectIn(
    projectId: string,
    target: "vscode" | "explorer",
  ): Promise<void>;
  openSessionWindow(sessionId: string): Promise<void>;
  closeWindow(): Promise<void>;
  quitUi(): Promise<void>;
  minimizeWindow?(): Promise<void>;
  maximizeWindow?(): Promise<void>;
  isWindowMaximized?(): Promise<boolean>;
  onWindowStateChange?(listener: (isMaximized: boolean) => void): () => void;
  browserSurface?: BrowserSurfaceApi;
}

declare global {
  interface Window {
    tsunami: IpcApi;
  }
}
