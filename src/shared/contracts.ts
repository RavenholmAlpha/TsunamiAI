export type {
  AitlConcurrencyConfig,
  AitlModelRoutes,
  AitlStartSwarmInput,
} from "./aitl-contracts.js";

export interface SendMessageResult {
  runId: string;
  aitlRunId?: string;
  routedToAitl?: boolean;
  swarm?: import("./aitl-contracts.js").AitlRun;
  crossoverReason?: string;
}

export const PRODUCT = {
  name: "TSUNAMI Sci",
  shortName: "TSUNAMI Sci",
  version: "0.1.0",
  appId: "com.tsunami.sci",
  devAppName: "tsunami-sci-dev",
  pipePrefix: "tsunami-sci",
} as const;

export type Language = "zh-CN" | "en-US";
export type ThemeMode = "light" | "dark" | "system";
export type PermissionMode = "ask" | "auto" | "full" | "yolo";
/** The only list of agent modes: Host validation and the UI outbox both read it. */
export const AGENT_MODES = ["plan", "execute", "solve", "goal"] as const;
export type AgentMode = (typeof AGENT_MODES)[number];
export type EngineThinkingLevel =
  | "off"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";
export type ThinkingLevel = "auto" | EngineThinkingLevel;
export const THINKING_LEVELS: readonly ThinkingLevel[] = [
  "auto",
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];
export const DEFAULT_THINKING_LEVEL: ThinkingLevel = "auto";
export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return (
    typeof value === "string" &&
    (THINKING_LEVELS as readonly string[]).includes(value)
  );
}
export function normalizeThinkingLevel(value: unknown): ThinkingLevel {
  return isThinkingLevel(value) ? value : DEFAULT_THINKING_LEVEL;
}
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
  /** User-authorized read-only external literature roots for L0 radar scanning. */
  externalLiteratureRoots?: string[];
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
  /** Agent behaviour mode (plan / execute / goal / solve) that was used last. */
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
  content?: {
    state: "partial";
    utf8Bytes: number;
    sha256: string;
    readMethod: "readMessageContent";
    chunkByteLimit: number;
  };
  id: string;
  sessionId: string;
  role: "user" | "assistant" | "tool" | "system";
  text: string;
  toolName?: string;
  toolState?: ToolState;
  /** The call that a tool message starts or answers, where it was stored. */
  toolCallId?: string;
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

/** The window of a model as the user has entered it, or as it is known for a ChatGPT login. */
export function contextWindowOf({
  protocol,
  modelId,
  contextWindow,
}: Pick<ProviderConfig, "protocol" | "modelId" | "contextWindow">):
  | number
  | undefined {
  if (contextWindow || protocol !== "openai-codex") return contextWindow;
  return modelId.endsWith("-spark") ? 128_000 : 272_000;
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

export interface InteractionRequest {
  id: string;
  revision: number;
  projectId: string;
  sessionId: string;
  runId: string;
  method: "input" | "select" | "multiselect";
  title: string;
  options: string[];
  required: boolean;
  status: "pending" | "answered" | "cancelled" | "expired" | "interrupted";
  createdAt: string;
  expiresAt: string;
  answer?: string | string[];
}
export interface PlanVersion {
  id: string;
  projectId: string;
  sessionId: string;
  version: number;
  text: string;
  digest: string;
  status: "proposed" | "approved" | "rejected" | "consumed";
  actor?: string;
  decidedAt?: string;
}

export interface VerificationRecord {
  id: string;
  criterionId: string;
  criteriaRevision: string;
  result: "pass" | "fail" | "not_run";
  runId: string;
  command: string;
  exitCode: number | null;
  startedAt: string;
  endedAt: string;
  outputRef: string;
  summary: string;
  worktreeDigest: string;
  source: string;
  /** Optional scientific verification provenance fields (backward compatible). */
  evidenceKind?:
    | "shell"
    | "sci_compute"
    | "sci_plot"
    | "sci_script"
    | "sci_cross_check";
  mathskillRunId?: string;
  scientificStatus?: string;
  sourceBlockIds?: string[];
  metrics?: Record<string, unknown>;
}
export interface ReviewRecord {
  id: string;
  reviewer: string;
  independent: boolean;
  verdict: "pass" | "needs_revision" | "reject";
  findings: string[];
  criteriaRevision: string;
  worktreeDigest: string;
  timestamp: string;
}
export interface GoalQuality {
  criteriaRevision: string;
  criteria: { id: string; text: string }[];
  verifications: VerificationRecord[];
  reviews: ReviewRecord[];
  completionKind?: "verified" | "accepted_unverified" | "legacy_unverified";
  acceptanceDecision?: {
    actor: string;
    reason: string;
    timestamp: string;
    missingCriteria: string[];
  };
}

export interface Goal {
  quality?: GoalQuality;
  allowedActions?: string[];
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
  /** Optional scientific computing budget caps (max sci_compute/sci_plot/sci_run_script calls & CPU time). */
  sciBudget?: {
    computeRuns?: number;
    computeCpuMs?: number;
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

export interface EffectiveExecutionConfig {
  revision: 1;
  projectRoot: string;
  permissionMode: PermissionMode;
  executionMode: "trusted_local" | "isolated";
  providerId?: string;
  providerConfigRevision?: string;
  model?: string;
  parentConfigRevision?: string;
  source: "project" | "parent" | "explicit";
  limits: {
    steps?: number;
    tokens?: number;
    timeMs?: number;
    concurrency?: number;
  };
}

export interface ScheduleSummary {
  executionConfig?: EffectiveExecutionConfig;
  configurationStatus?: "ready" | "needs_configuration";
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
  /** Why the last run did not start; absent if it did. */
  lastFailure?: { at: string; error: string };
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
  /** Read-only persisted launch-policy snapshot, never current project defaults. */
  effectiveConfig?: EffectiveExecutionConfig;
  effectiveConfigStatus?: "known" | "unknown";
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
  executionMode?: "trusted_local" | "isolated";
  effectiveConfig?: EffectiveExecutionConfig;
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

export interface ApprovalSummary {
  id: string;
  revision: number;
  projectId?: string;
  sessionId: string;
  runId: string;
  agentId?: string;
  parentSessionId?: string;
  cwd?: string;
  scope: "once" | "session";
  tool: string;
  args: Record<string, unknown>;
  risk: string;
  status: "pending" | "approved" | "denied" | "interrupted";
  allowed?: boolean;
  createdAt: string;
  resolvedAt?: string;
}

export interface MessageContentRequest {
  projectId: string;
  sessionId: string;
  messageId: string;
  byteOffset?: number;
  byteLimit?: number;
  expectedSha256: string;
}
export interface MessageContentChunk {
  messageId: string;
  sessionId: string;
  text: string;
  byteOffset: number;
  nextByteOffset: number;
  utf8Bytes: number;
  sha256: string;
  complete: boolean;
}
export interface SessionMessagePage {
  byteLimit?: number;
  serializedBytes?: number;
  items: Message[];
  nextCursor?: string;
  hasMore: boolean;
}

export interface AppSnapshot {
  historyDelivery?: { mode: "paged"; complete: boolean; byteLimit: number };
  schemaVersion?: 2;
  hostEpoch?: string;
  snapshotSequence?: number;
  replayGap?: boolean;
  pendingApprovals?: ApprovalSummary[];
  activeRuns?: RunSummary[];
  host: {
    status: "starting" | "ready" | "degraded";
    pid?: number;
    endpoint: string;
    version: string;
    securityWarnings?: string[];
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
    /** Optional user-configured Python executable override for the Sci kernel. */
    sciPythonPath?: string;
    /** Active default local/remote embedding profile ID for hybrid literature search. */
    sciEmbeddingProfile?: string;
    /** Optional custom directory for the cross-project Global Knowledge Base. */
    sciGlobalKbPath?: string;
    /** "0" disables automatic Global KB grounding outside Solve mode; default enabled. */
    sciAutoGroundAllModes?: string;
    /** Model reasoning/thinking depth forwarded to Engine (--thinking); "auto" defers to model default. */
    thinkingLevel?: ThinkingLevel;
  };
}

/** Whether the app reaches the Runtime Host, which does all the work. */
export interface HostConnectionState {
  /** Unresponsive: a Host is running, but it has not answered for a while. */
  state: "connecting" | "connected" | "unresponsive" | "failed";
  /** Why the app has given up, in the words of whatever failed. */
  reason?: string;
  /** The Host that does not answer; missing if no process is the Host for certain. */
  pid?: number;
}

export interface HostConnectionApi {
  state(): Promise<HostConnectionState>;
  onState(listener: (state: HostConnectionState) => void): () => void;
  /** Starts another round after the app has given up. */
  retry(): Promise<void>;
  /** Ends the Host and starts a new one; false if it cannot be told for certain which process it is. */
  restart(): Promise<boolean>;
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
  unavailableCapabilities?: string[];
}

export type HostMethod =
  | "listInteractions"
  | "answerInteraction"
  | "proposePlan"
  | "getPlan"
  | "decidePlan"
  | "getGoalBudget"
  | "recordGoalVerification"
  | "recordGoalReview"
  | "resolveGoalBlockers"
  | "acceptGoalUnverified"
  | "getOperation"
  | "getApproval"
  | "resolveApproval"
  | "readMessageContent"
  | "listSessionMessages"
  | "getSession"
  | "getRun"
  | "listActiveRuns"
  | "executionCapabilities"
  | "sessionContext"
  | "resetSmoothContext"
  | "snapshot"
  | "createProject"
  | "setProjectPermission"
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
  | "gitShowCommit"
  | "gitCommit"
  | "gitAmend"
  | "gitUndoCommit"
  | "gitDiscard"
  | "gitDiscardAll"
  | "gitInit"
  | "gitStage"
  | "listPullRequests"
  | "createPullRequest"
  | "gitApplyHunk"
  | "gitStageAll"
  | "gitUnstage"
  | "gitUnstageAll"
  | "gitFetch"
  | "gitPull"
  | "gitPush"
  | "gitBranches"
  | "gitCheckout"
  | "gitCreateBranch"
  | "gitDeleteBranch"
  | "gitMergeBranch"
  | "gitStashList"
  | "gitStashPush"
  | "gitStashApply"
  | "gitStashPop"
  | "gitStashDrop"
  | "gitStashShow"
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
  | "readAttachment"
  | "readAttachmentImage"
  | "sciDoctor"
  | "sciInit"
  | "sciDocuments"
  | "sciSections"
  | "sciIngest"
  | "sciBatchIngest"
  | "sciKbStats"
  | "sciPromoteDocToGlobal"
  | "sciDeleteDocument"
  | "sciRadarScan"
  | "sciRadarList"
  | "sciCards"
  | "sciCardExtract"
  | "sciCardAdd"
  | "sciDeleteMethodCard"
  | "sciSearch"
  | "sciRoute"
  | "sciShow"
  | "sciCompute"
  | "sciPlot"
  | "sciRunScript"
  | "sciRuns"
  | "sciReadRun"
  | "sciJobSubmit"
  | "sciJobStatus"
  | "sciJobCancel"
  | "sciReadSourceFile"
  | "sciExternalRoots"
  | "sciUpdateExternalRoots"
  | "sciReviewList"
  | "sciReviewPropose"
  | "sciReviewSignoff"
  | "sciProfiles"
  | "sciProfileAdd"
  | "sciEmbed"
  | "sciCheck"
  | "sciRebuild"
  | "sciReportsList"
  | "sciReportRead"
  | "sciReportFigure"
  | "sciReportExportHtml"
  | "sciReportPromoteCard"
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
  | "writeProjectFile"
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
  | "aitlListRuns"
  | "aitlSnapshot"
  | "aitlTaskDiff"
  | "aitlStartSwarm"
  | "aitlLaunchChief"
  | "aitlLaunchTeamLead"
  | "aitlCancelRun"
  | "aitlHumanPreempt"
  | "aitlHumanTeamControl"
  | "aitlHumanResolveBreaker"
  | "aitlHumanDecideRfc"
  | "resumeRun"
  | "hostStatus"
  | "shutdownHost"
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
  /** OS platform reported by Electron preload (e.g. "win32", "darwin", "linux"). */
  platform?: NodeJS.Platform;
  /** Serializable transport-only cancellation; AbortSignal stays in the page. */
  cancelRequest?(requestId: string): void;
  request(
    method: HostMethod,
    params?: Record<string, unknown>,
    options?: import("./request-policy.js").HostRequestOptions,
  ): Promise<unknown>;
  onEvent(listener: (event: RunEvent) => void): () => void;
  hostConnection?: HostConnectionApi;
  pickProject(): Promise<string | undefined>;
  pickFile(): Promise<string | undefined>;
  pickLiteratureFiles?(): Promise<string[] | undefined>;
  pickLiteratureFolder?(): Promise<string | undefined>;
  getPathForFile?(file: File): string;
  revealProjectFile(projectId: string, relativePath: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  openProjectIn(
    projectId: string,
    target: "vscode" | "explorer",
  ): Promise<void>;
  openSessionWindow(sessionId: string): Promise<void>;
  closeWindow(): Promise<void>;
  quitUi(): Promise<void>;
  showWindow?(): Promise<void>;
  minimizeWindow?(): Promise<void>;
  maximizeWindow?(): Promise<void>;
  isWindowMaximized?(): Promise<boolean>;
  /** Widen (or narrow, when negative) the window on its right side; resolves to the width change actually applied. */
  growWindowRight?(delta: number): Promise<number>;
  onWindowStateChange?(listener: (isMaximized: boolean) => void): () => void;
  /** "Settings…" was chosen in the macOS menu bar. */
  onOpenSettings?(listener: () => void): () => void;
  exportReportPdf?(
    projectId: string,
    reportId: string,
    language?: Language,
  ): Promise<{ ok: boolean; path?: string; canceled?: boolean }>;
  exportReportHtmlDialog?(
    projectId: string,
    reportId: string,
    theme?: "light" | "dark",
    language?: Language,
  ): Promise<{ ok: boolean; path?: string; canceled?: boolean }>;
  browserSurface?: BrowserSurfaceApi;
}

declare global {
  interface Window {
    tsunami: IpcApi;
  }
}
