export const PRODUCT = {
  name: "TSUNAMI",
  version: "0.1.0",
  appId: "com.tsunami.agent",
} as const;

export type Language = "zh-CN" | "en-US";
export type ThemeMode = "light" | "dark" | "system";
export type PermissionMode = "ask" | "auto" | "full" | "yolo";
export type AgentMode = "plan" | "execute" | "goal";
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

export interface Session {
  id: string;
  projectId: string;
  title: string;
  mode: AgentMode;
  status: "idle" | "running" | "waiting" | "completed" | "failed" | "cancelled";
  createdAt: string;
  updatedAt: string;
}

export interface Message {
  id: string;
  sessionId: string;
  role: "user" | "assistant" | "tool" | "system";
  text: string;
  toolName?: string;
  toolState?: ToolState;
  createdAt: string;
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

export interface ScheduleSummary {
  id: string;
  projectId: string;
  name: string;
  intervalMs: number;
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
    permissionMode: PermissionMode;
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
  | "snapshot"
  | "createProject"
  | "createSession"
  | "sendMessage"
  | "abortRun"
  | "approve"
  | "saveProvider"
  | "testProvider"
  | "createGoal"
  | "updateGoal"
  | "gitStatus"
  | "gitDiff"
  | "gitCheckpoint"
  | "gitRevertCheckpoint"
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
  | "runSchedule"
  | "createSchedule"
  | "listSchedules"
  | "setSetting"
  | "oauthStatus"
  | "oauthLogin"
  | "oauthRefresh"
  | "oauthLogout"
  | "attachFile"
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
  | "startGoal"
  | "pauseGoal"
  | "resumeGoal"
  | "cancelGoal"
  | "goalEvidence"
  | "completeGoal"
  | "runMultiAgent"
  | "hostStatus"
  | "runtimeStats"
  | "updateStatus"
  | "checkUpdate"
  | "downloadUpdate"
  | "backupData"
  | "prepareUpdate"
  | "clearUpdate";

export interface IpcApi {
  request(
    method: HostMethod,
    params?: Record<string, unknown>,
  ): Promise<unknown>;
  onEvent(listener: (event: RunEvent) => void): () => void;
  pickProject(): Promise<string | undefined>;
  pickFile(): Promise<string | undefined>;
  openExternal(url: string): Promise<void>;
  closeWindow(): Promise<void>;
  quitUi(): Promise<void>;
}

declare global {
  interface Window {
    tsunami: IpcApi;
  }
}
