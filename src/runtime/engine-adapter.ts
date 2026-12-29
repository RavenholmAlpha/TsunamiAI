import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { pathToFileURL } from "node:url";
import type {
  EngineThinkingLevel,
  PermissionMode,
  ProviderProtocol,
} from "../shared/contracts.js";
import { contextWindowOf } from "../shared/contracts.js";
import { SHELL_GUARD_EXTENSION_SOURCE } from "./aitl/shell-guard.js";
import { scrubbedEnv } from "./child-environment.js";
import {
  type ExecutionMode,
  requireExecutionMode,
} from "./execution-isolation.js";
import {
  buildMcpToolExtension,
  type McpToolEndpoint,
} from "./mcp-tool-source.js";
import { PATH_PERMISSION_SOURCE } from "./path-policy-source.js";
import { terminateOwnedProcess } from "./process-lifecycle.js";
import { SCI_MUTATION_RISKS, SCI_READONLY_TOOLS } from "./sci/sci-policy.js";
import { installSearchTools } from "./search-tools.js";
import { findSessionFile } from "./session-fork.js";
import {
  buildSmoothProjectionExtension,
  SMOOTH_PROJECTION_EXTENSION_FILE,
  type SmoothProjectionModule,
  type SmoothProjectionOptions,
  type SmoothProjectionVerdict,
  validateSmoothProjectionOptions,
} from "./smooth-projection.js";
import { executionToolNames } from "./tool-policy.js";
import {
  buildVaultToolExtension,
  type VaultToolRuntimeContext,
} from "./vault-tool-source.js";
import {
  enabledVaultTools,
  mutatingVaultTools,
  type VaultToolsConfig,
} from "./vault-tools.js";

/** A JSON object received from Engine's JSONL RPC stream. */
export type EngineJsonRecord = Record<string, unknown>;

/** Protocols supported by Engine's real model runtime. */
export type EngineAdapterProtocol = ProviderProtocol;

export interface EnginePermissionRequest {
  tool: string;
  args: Record<string, unknown>;
  risk: string;
}

export interface EngineModelConfig {
  /** TSUNAMI's protocol label. It is mapped to Engine's concrete API name. */
  protocol: EngineAdapterProtocol;
  baseUrl: string;
  modelId: string;
  apiKey?: string;
  providerName?: string;
  modelName?: string;
  reasoning?: boolean;
  input?: Array<"text" | "image">;
  contextWindow?: number;
  maxTokens?: number;
  /** Optional metadata passed to Engine's model declaration. */
  compat?: EngineJsonRecord;
  /** A Engine OAuth credential copied from the host SecretStore for this process. */
  oauthCredential?: EngineJsonRecord;
}

export interface EngineAdapterOptions {
  executionMode?: ExecutionMode;
  /** Project cwd used by Engine's tools and context-file discovery. */
  projectRoot: string;
  model: EngineModelConfig;
  /** Explicit reasoning/thinking level forwarded to Engine via --thinking. */
  thinkingLevel?: EngineThinkingLevel;
  /** Repository root containing `packages/coding-agent`. */
  engineRoot?: string;
  /** Explicit Node executable. Defaults to the current Node runtime. */
  nodePath?: string;
  /** Explicit temporary agent directory. It is removed only when owned by this adapter. */
  agentDir?: string;
  /** Persist JSONL sessions independently of the temporary agent/auth directory. */
  sessionDir?: string;
  /** Keep an adapter-owned temporary agent directory after dispose for session inspection. */
  keepAgentDir?: boolean;
  /** Disable Engine's project trust prompt for headless startup. Defaults to true. */
  approveProject?: boolean;
  /** Persist Engine's JSONL session. Defaults to true. */
  persistSession?: boolean;
  sessionId?: string;
  env?: NodeJS.ProcessEnv;
  onEvent?: (event: EngineAdapterEvent) => void;
  commandTimeoutMs?: number;
  /** Application permission policy enforced by a Engine tool_call extension. */
  permissionMode?: PermissionMode;
  /** Host approval callback used by ask/auto/full policy decisions. */
  onPermissionRequest?: (input: EnginePermissionRequest) => Promise<boolean>;
  onInteractionRequest?: (input: EngineJsonRecord) => Promise<EngineJsonRecord>;
  /** Include TSUNAMI compatibility tools such as write_file in the Engine registry. */
  includeCompatibilityTools?: boolean;
  /** Disable all Engine tools. */
  enableTools?: boolean;
  /**
   * Plan-mode runs: only read-only tools are registered, and the permission
   * extension blocks any mutating call that slips through.
   */
  readOnlyTools?: boolean;
  /** Role allowlist, enforced independently of approval mode and read-only policy. */
  allowedTools?: readonly string[];
  /** Additional system prompt text appended to Engine's built-in prompt. */
  systemPrompt?: string;
  /** Skill directories that Engine should load into its system prompt. */
  skillPaths?: string[];
  /**
   * Request-time context projection owned by TSUNAMI's smooth context mode.
   * When set, the adapter loads a generated Engine extension into the prepared
   * agent dir, keeps Engine's own automatic compaction disabled, and lets the
   * extension decide per request whether a projected context may be sent.
   * The state file is produced outside this adapter layer.
   */
  smoothProjection?: SmoothProjectionOptions;
  /**
   * Expose VAULT collaboration state to the agent as Engine tools. The generated
   * extension loads the same CommonJS Vault bundle the host uses, so tool calls
   * reach the real embedded services instead of a copy of the state.
   */
  vaultTools?: EngineVaultToolsOptions;
  /**
   * Expose MCP tools connected in the Host. Tool calls are forwarded to the
   * per-run loopback endpoint started by `startMcpToolEndpoint`.
   */
  mcpTools?: Pick<McpToolEndpoint, "url" | "token" | "tools" | "busy">;
  /**
   * Optional AITL L0 runtime guard injected into `tsunami-permissions.mjs`:
   * enforces 3-tier RBAC hard write-ban, exclusive path leases, shared manifest
   * redirect to `aitl_reg_intent`, dual-platform shell side-channel blocking,
   * in-flight freeze flag, and fail-closed write-before-mutate CoW snapshots.
   */
  aitlGuard?: EngineAitlGuardOptions;
}

export interface EngineAitlGuardOptions {
  runId: string;
  teamId?: string;
  taskId?: string;
  attempt?: number;
  tier: 0 | 1 | 2;
  role: "chief" | "team_lead" | "worker";
  isolation: "leased" | "team-worktree";
  allowPaths: readonly string[];
  sharedManifests: readonly string[];
  caseInsensitive: boolean;
  /** Optional sentinel file whose existence synchronously triggers AITL_PREEMPTED_IN_FLIGHT. */
  freezeFlagFile?: string;
  /** Optional loopback Host endpoint invoked before any file mutation to capture CoW snapshot. */
  snapshotHookUrl?: string;
  snapshotHookToken?: string;
}

export interface EngineVaultToolsOptions {
  /** Absolute path to vault-bundle.cjs or the Vault dist core entry. */
  bundlePath: string;
  context: VaultToolRuntimeContext;
  config: VaultToolsConfig;
  agentId: string;
  /** VAULT_* environment the child needs to resolve its database. */
  env?: Record<string, string | undefined>;
}

export interface EngineAvailability {
  available: boolean;
  entryPath?: string;
  reason?: string;
}

export interface EngineMessageUpdateEvent {
  type: "message_update";
  assistantMessageEvent: EngineJsonRecord;
  usage?: unknown;
  raw: EngineJsonRecord;
}

export interface EngineToolExecutionEvent {
  type: "tool_execution_start" | "tool_execution_update" | "tool_execution_end";
  toolCallId?: string;
  toolName?: string;
  args?: unknown;
  result?: unknown;
  partialResult?: unknown;
  isError?: boolean;
  raw: EngineJsonRecord;
}

export interface EngineAgentEndEvent {
  type: "agent_end";
  messages?: unknown;
  willRetry?: boolean;
  raw: EngineJsonRecord;
}

export interface EngineAgentSettledEvent {
  type: "agent_settled";
  raw: EngineJsonRecord;
}

export interface EngineOtherEvent {
  type: string;
  raw: EngineJsonRecord;
}

export type EngineAdapterEvent =
  | EngineMessageUpdateEvent
  | EngineToolExecutionEvent
  | EngineAgentEndEvent
  | EngineAgentSettledEvent
  | EngineOtherEvent;

export interface EngineRunOptions {
  message: string;
  images?: Array<{ type: "image"; data: string; mimeType: string }>;
  timeoutMs?: number;
  /**
   * Maximum time with no Engine event before the run is failed closed. This is an
   * idle budget, not a total runtime cap, so a legitimately long task keeps
   * running as long as it reports progress. Paused while Engine waits for a human
   * approval, which is an unbounded wait by design, or for a tool that runs in the
   * Host, such as a sub-agent. It is longer during a compaction.
   */
  idleTimeoutMs?: number;
  onEvent?: (event: EngineAdapterEvent) => void;
}

export interface EngineRunResult {
  available: boolean;
  accepted: boolean;
  settled: boolean;
  events: EngineAdapterEvent[];
  assistantText: string;
  cancelled?: boolean;
  agentEnd?: EngineAgentEndEvent;
  error?: string;
}

interface PendingResponse {
  resolve: (response: EngineJsonRecord) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ActiveRun {
  events: EngineAdapterEvent[];
  onEvent?: (event: EngineAdapterEvent) => void;
  settled: Promise<EngineAdapterEvent | EngineProcessExitEvent>;
  resolveSettled: (event: EngineAdapterEvent | EngineProcessExitEvent) => void;
  aborted: boolean;
  /** True once Engine acknowledged the prompt command and began the turn. */
  promptAccepted: boolean;
  /** Timestamp of the last Engine event, used by the idle watchdog. */
  lastActivity: number;
  /** Outstanding human approval prompts; the watchdog pauses while non-zero. */
  awaitingApproval: number;
  /** Engine writes the summary of a compaction, which it reports only when it starts and ends. */
  compacting: boolean;
}

interface EngineProcessExitEvent {
  type: "process_exit";
  error: string;
}

interface PreparedAgentDir {
  path: string;
  owned: boolean;
}

const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
/**
 * Idle budget for a single Engine turn. Engine can keep its process alive without ever
 * emitting agent_settled; without this the host awaited that event forever,
 * which left the run stuck in "running" and blocked every later message in the
 * session until the host restarted.
 */
const DEFAULT_RUN_IDLE_TIMEOUT_MS = 10 * 60_000;
/**
 * How many times longer Engine may be silent during a compaction: the summary of a long
 * conversation takes its time, and so do the retries if the provider does not answer.
 */
const COMPACTION_PATIENCE = 6;
/** Upper bound on how often the watchdog re-checks the idle budget. */
const IDLE_WATCHDOG_TICK_MS = 5_000;
/** Floor for the watchdog tick, so a small budget cannot busy-poll. */
const IDLE_WATCHDOG_MIN_TICK_MS = 250;
const API_KEY_ENV = "TSUNAMI_ENGINE_API_KEY";
const MAX_STDERR_CHARS = 64 * 1024;
/** Generated Engine extension that registers the vault_* tools. */
const VAULT_TOOL_EXTENSION_FILE = "tsunami-vault-tools.mjs";
const MCP_TOOL_EXTENSION_FILE = "tsunami-mcp-tools.mjs";
const DEFAULT_PERMISSION_MODE: PermissionMode = "auto";
/** Tools a plan-mode run may use: inspection & read-only scientific lookup only, no writes or shell. */
export const READ_ONLY_TOOL_NAMES = [
  "read",
  "grep",
  "find",
  "ls",
  "vault_snapshot",
  "vault_search",
  "vault_list_leases",
  ...SCI_READONLY_TOOLS,
] as const;

/**
 * Resolve the Engine RPC entry point without starting a process.
 *
 * Source checkouts normally expose `packages/coding-agent/dist/rpc-entry.js`;
 * bundled builds put the same entry point under `dist/bundle/rpc-entry.js`.
 */
export function detectEngineRpcEntry(
  engineRoot = resolve(process.cwd(), "engine"),
): EngineAvailability {
  const roots = [
    resolve(engineRoot),
    resolve(engineRoot, "packages", "coding-agent"),
    resolve(process.cwd(), "engine"),
    resolve(process.cwd()),
  ];
  const candidates: string[] = [];
  const addCandidate = (candidate: string): void => {
    const normalized = resolve(candidate);
    if (!candidates.includes(normalized)) candidates.push(normalized);
  };

  // A packaged Host must use its bundled Engine even when the UI was launched
  // from a checkout that happens to contain a sibling `engine/` directory. That
  // also keeps Engine's dependency graph and native modules inside the installer.
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string })
    .resourcesPath;
  if (resourcesPath) {
    addCandidate(
      join(
        resourcesPath,
        "upstream",
        "tsunami-coding-agent",
        "dist",
        "bundle",
        "rpc-entry.js",
      ),
    );
  }

  for (const root of roots) {
    addCandidate(join(root, "bundle", "rpc-entry.js"));
    addCandidate(join(root, "rpc-entry.js"));
    addCandidate(
      join(root, "packages", "coding-agent", "dist", "rpc-entry.js"),
    );
    addCandidate(
      join(root, "packages", "coding-agent", "dist", "bundle", "rpc-entry.js"),
    );
    addCandidate(join(root, "dist", "rpc-entry.js"));
    addCandidate(join(root, "dist", "bundle", "rpc-entry.js"));
  }

  const entryPath = candidates.find((candidate) => existsSync(candidate));
  return entryPath
    ? { available: true, entryPath }
    : {
        available: false,
        reason: `Engine RPC entry not found. Checked: ${candidates.join(", ")}`,
      };
}

/**
 * A small, typed process adapter around Engine's real JSONL RPC mode.
 *
 * The adapter deliberately does not implement a second agent loop. Engine owns
 * model requests, tool execution, retries, session persistence, and settled
 * semantics; this class only handles process lifecycle and wire events.
 */
export class EngineAdapter {
  private readonly options: EngineAdapterOptions;
  private readonly availability: EngineAvailability;
  private readonly pending = new Map<string, PendingResponse>();
  private readonly decoder = new StringDecoder("utf8");
  private stdoutBuffer = "";
  private process: ChildProcessWithoutNullStreams | undefined;
  private processExit: Promise<EngineProcessExitEvent> | undefined;
  private resolveProcessExit:
    | ((event: EngineProcessExitEvent) => void)
    | undefined;
  private activeRun: ActiveRun | undefined;
  private sequence = 0;
  private disposed = false;
  private disposeTask?: Promise<void>;
  private abortRequested = false;
  private preparedAgentDir: PreparedAgentDir | undefined;
  private autoCompactionDisabled = false;
  private smoothProjectionModule: Promise<SmoothProjectionModule> | undefined;
  private stderr = "";

  constructor(options: EngineAdapterOptions) {
    this.options = {
      ...options,
      projectRoot: resolve(options.projectRoot),
      commandTimeoutMs: options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
      approveProject: options.approveProject ?? true,
      persistSession: options.persistSession ?? true,
    };
    this.availability = detectEngineRpcEntry(options.engineRoot);
  }

  get status(): EngineAvailability {
    return this.availability;
  }

  get agentDir(): string | undefined {
    return this.preparedAgentDir?.path;
  }

  get stderrOutput(): string {
    return this.stderr;
  }

  async readOAuthCredential(): Promise<EngineJsonRecord | undefined> {
    if (
      !this.preparedAgentDir ||
      this.options.model.protocol !== "openai-codex"
    )
      return undefined;
    try {
      const content: unknown = JSON.parse(
        await readFile(join(this.preparedAgentDir.path, "auth.json"), "utf8"),
      );
      if (!isRecord(content)) return undefined;
      const credential = content["openai-codex"];
      return isRecord(credential) ? credential : undefined;
    } catch {
      return undefined;
    }
  }

  async run(options: EngineRunOptions): Promise<EngineRunResult> {
    if (!this.availability.available) {
      return {
        available: false,
        accepted: false,
        settled: false,
        events: [],
        assistantText: "",
        error: this.availability.reason,
      };
    }
    if (this.disposed) {
      return this.failedRun("Engine adapter has been disposed");
    }
    if (this.activeRun) {
      return this.failedRun("Engine is already processing a prompt");
    }

    try {
      await this.ensureStarted();
    } catch (error) {
      return this.failedRun(
        error instanceof Error ? error.message : String(error),
      );
    }

    try {
      await this.disableAutoCompactionForSmoothProjection();
      // Fail closed before the prompt: Engine swallows extension refusals, so the
      // projection is proven usable here or the run does not start.
      await this.gateSmoothProjection(options);
    } catch (error) {
      if (!this.abortRequested)
        return this.failedRun(
          error instanceof Error ? error.message : String(error),
        );
    }

    if (this.abortRequested) {
      return {
        ...this.failedRun("Engine run cancelled before prompt acceptance"),
        cancelled: true,
      };
    }

    const run = this.createActiveRun(options.onEvent);
    try {
      const response = await this.sendCommand(
        {
          type: "prompt",
          message: options.message,
          ...(options.images && options.images.length > 0
            ? { images: options.images }
            : {}),
        },
        options.timeoutMs,
      );
      if (this.abortRequested) {
        if (this.process && this.process.exitCode === null)
          await terminateOwnedProcess(this.process);
        return this.finishRun(run, true, false, "Engine run cancelled");
      }
      if (response.success !== true) {
        const error =
          typeof response.error === "string"
            ? response.error
            : "Engine rejected the prompt";
        return this.finishRun(run, false, false, error);
      }
      run.promptAccepted = true;

      // Fail closed when Engine goes silent: awaiting run.settled alone hung the
      // host forever whenever Engine kept its process alive without emitting
      // agent_settled.
      const watchdog = this.startIdleWatchdog(
        run,
        options.idleTimeoutMs ?? DEFAULT_RUN_IDLE_TIMEOUT_MS,
      );
      let settled: EngineAdapterEvent | EngineProcessExitEvent;
      try {
        settled = await Promise.race([
          run.settled,
          watchdog.expired,
          this.processExit ??
            Promise.resolve<EngineProcessExitEvent>({
              type: "process_exit",
              error: "Engine exited",
            }),
        ]);
      } finally {
        watchdog.cancel();
      }
      if (isProcessExitEvent(settled)) {
        return this.finishRun(run, true, false, settled.error);
      }
      return this.finishRun(run, true, true);
    } catch (error) {
      return this.finishRun(
        run,
        false,
        false,
        error instanceof Error ? error.message : String(error),
      );
    } finally {
      if (this.activeRun === run) this.activeRun = undefined;
    }
  }

  async abort(timeoutMs = this.options.commandTimeoutMs): Promise<void> {
    this.abortRequested = true;
    const child = this.process;
    if (!child || child.exitCode !== null) return;
    const run = this.activeRun;
    if (!run) {
      await terminateOwnedProcess(child);
      return;
    }
    run.aborted = true;
    let acknowledged = false;
    try {
      await this.sendCommand({ type: "abort" }, timeoutMs);
      acknowledged = true;
    } catch {
      // If Engine cannot acknowledge the abort while a provider request is blocked,
      // terminate the worker. This closes the underlying HTTP connection and
      // prevents a cancelled run from retaining a live child indefinitely.
    }
    let settled = false;
    if (acknowledged && child.exitCode === null) {
      // If abort raced prompt preflight, Engine can acknowledge while still idle
      // and then start executing the prompt right afterward; cap preflight waits
      // tightly (250ms), while giving in-flight tool aborts (e.g. Windows shell
      // tree termination) enough time to flush tool_execution_end and settle.
      const settleMs = run.promptAccepted
        ? Math.max(timeoutMs ?? 2_000, 3_000)
        : 250;
      let settleTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        settled = await Promise.race([
          run.settled.then(() => true),
          new Promise<boolean>((resolve) => {
            settleTimer = setTimeout(() => resolve(false), settleMs);
          }),
        ]);
      } finally {
        if (settleTimer) clearTimeout(settleTimer);
      }
    }
    if ((!acknowledged || !settled) && child.exitCode === null) {
      await terminateOwnedProcess(child);
    }
  }

  async getState(
    timeoutMs = this.options.commandTimeoutMs,
  ): Promise<EngineJsonRecord | undefined> {
    if (!this.process || this.process.exitCode !== null) return undefined;
    const response = await this.sendCommand({ type: "get_state" }, timeoutMs);
    if (response.success !== true || !isRecord(response.data)) return undefined;
    return response.data;
  }

  /**
   * Inject an in-flight Tier-1 Supervisor steering message into a running
   * Engine process via its native `steer` RPC (zero modifications to engine/).
   */
  async steer(
    message: string,
    timeoutMs = this.options.commandTimeoutMs,
  ): Promise<boolean> {
    if (!this.process || this.process.exitCode !== null) return false;
    const response = await this.sendCommand(
      { type: "steer", message },
      timeoutMs,
    );
    return response.success === true;
  }

  /** Clear queued steering / follow-up messages via native `clear_queue` RPC. */
  async clearQueue(
    timeoutMs = this.options.commandTimeoutMs,
  ): Promise<{ steering: string[]; followUp: string[] } | undefined> {
    if (!this.process || this.process.exitCode !== null) return undefined;
    const response = await this.sendCommand({ type: "clear_queue" }, timeoutMs);
    if (response.success !== true || !isRecord(response.data)) return undefined;
    const steering = Array.isArray(response.data.steering)
      ? response.data.steering.filter((s): s is string => typeof s === "string")
      : [];
    const followUp = Array.isArray(response.data.followUp)
      ? response.data.followUp.filter((s): s is string => typeof s === "string")
      : [];
    return { steering, followUp };
  }

  /** Read structured Engine session entries via native `get_entries` RPC. */
  async getEntries(
    since?: string,
    timeoutMs = this.options.commandTimeoutMs,
  ): Promise<EngineJsonRecord[]> {
    if (!this.process || this.process.exitCode !== null) return [];
    const response = await this.sendCommand(
      { type: "get_entries", ...(since ? { since } : {}) },
      timeoutMs,
    );
    if (
      response.success !== true ||
      !isRecord(response.data) ||
      !Array.isArray(response.data.entries)
    )
      return [];
    return response.data.entries.filter(isRecord);
  }

  /** Fork Engine's live session at a specific entry ID via native `fork` RPC. */
  async forkSession(
    entryId: string,
    timeoutMs = this.options.commandTimeoutMs,
  ): Promise<EngineJsonRecord | undefined> {
    if (!this.process || this.process.exitCode !== null) return undefined;
    const response = await this.sendCommand(
      { type: "fork", entryId },
      timeoutMs,
    );
    if (response.success !== true) return undefined;
    return isRecord(response.data) ? response.data : {};
  }

  /** Switch Engine to another persisted session JSONL via native `switch_session` RPC. */
  async switchSession(
    sessionPath: string,
    timeoutMs = this.options.commandTimeoutMs,
  ): Promise<boolean> {
    if (!this.process || this.process.exitCode !== null) return false;
    const response = await this.sendCommand(
      { type: "switch_session", sessionPath },
      timeoutMs,
    );
    return response.success === true;
  }

  /** A read-only (plan) run gets those of them that READ_ONLY_TOOL_NAMES lists. */
  private hasMcpTools(): boolean {
    return (
      this.options.enableTools !== false &&
      (this.options.mcpTools?.tools.length ?? 0) > 0
    );
  }

  dispose(): Promise<void> {
    this.disposeTask ??= this.finishDispose();
    return this.disposeTask;
  }

  private async finishDispose(): Promise<void> {
    this.disposed = true;
    const child = this.process;
    this.process = undefined;
    if (child && child.exitCode === null) {
      child.stdin.end();
      let termination: Promise<void> | undefined;
      await new Promise<void>((resolvePromise) => {
        const timer = setTimeout(() => {
          termination = terminateOwnedProcess(child);
          void termination.then(resolvePromise);
        }, 2_000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolvePromise();
        });
      });
      await termination;
    }
    this.rejectPending(new Error("Engine adapter disposed"));
    for (const waiter of this.activeRun ? [this.activeRun] : []) {
      waiter.resolveSettled({
        type: "process_exit",
        error: "Engine adapter disposed",
      });
    }
    this.activeRun = undefined;
    if (this.preparedAgentDir?.owned && !this.options.keepAgentDir) {
      await rm(this.preparedAgentDir.path, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 50,
      });
    }
  }

  private async ensureStarted(): Promise<void> {
    requireExecutionMode(this.options.executionMode);
    if (this.process && this.process.exitCode === null) return;
    if (!this.availability.entryPath)
      throw new Error(
        this.availability.reason ?? "Engine RPC entry is unavailable",
      );
    const prepared = await this.prepareAgentDir();
    const sessionDir =
      this.options.sessionDir ?? join(prepared.path, "sessions");
    await mkdir(sessionDir, { recursive: true });

    const env: NodeJS.ProcessEnv = {
      ...scrubbedEnv({ ...process.env, ...this.options.env }),
      TSUNAMI_CODING_AGENT_DIR: prepared.path,
      TSUNAMI_OFFLINE: "1",
    };
    const packageDir = resolvePackageRoot(this.availability.entryPath);
    if (packageDir) env.TSUNAMI_PACKAGE_DIR = packageDir;
    if (this.options.model.apiKey !== undefined)
      env[API_KEY_ENV] = this.options.model.apiKey;
    else delete env[API_KEY_ENV];
    if (process.versions.electron && !this.options.nodePath)
      env.ELECTRON_RUN_AS_NODE = "1";

    const nodePath = this.options.nodePath ?? process.execPath;
    const args = [
      this.availability.entryPath,
      "--mode",
      "rpc",
      "--provider",
      this.providerId(),
      "--model",
      this.options.model.modelId,
    ];
    if (this.options.thinkingLevel) {
      args.push("--thinking", this.options.thinkingLevel);
    }
    if (this.options.persistSession === false) args.push("--no-session");
    else args.push("--session-dir", sessionDir);
    if (this.options.sessionId) {
      // By ID, Engine only finds a transcript with exactly this folder name and
      // silently starts an empty one after the folder was renamed or linked.
      const transcript =
        this.options.persistSession === false
          ? undefined
          : await findSessionFile(
              sessionDir,
              this.options.sessionId,
              this.options.projectRoot,
            );
      if (transcript) args.push("--session", transcript);
      else args.push("--session-id", this.options.sessionId);
    }
    if (this.options.approveProject) args.push("--approve");
    if (this.options.enableTools === false) args.push("--no-tools");
    else if (this.options.readOnlyTools) {
      const roTools: string[] = [...READ_ONLY_TOOL_NAMES];
      if (
        this.options.aitlGuard &&
        this.hasMcpTools() &&
        this.options.mcpTools
      ) {
        for (const tool of this.options.mcpTools.tools) {
          if (
            tool.name.startsWith("aitl_") ||
            (this.options.aitlGuard.tier === 1 &&
              (tool.name === "sci_compute" || tool.name === "sci_plot"))
          ) {
            roTools.push(tool.name);
          }
        }
      }
      args.push("--tools", [...new Set(roTools)].join(","));
    } else {
      // Engine treats --tools as a registry allowlist, including extension tools.
      const tools = executionToolNames();
      if (this.options.includeCompatibilityTools)
        tools.push(
          "read_file",
          "write_file",
          "run_command",
          "git_status",
          "git_diff",
        );
      if (this.options.vaultTools)
        tools.push(
          ...enabledVaultTools(this.options.vaultTools.config).map(
            (tool) => tool.name,
          ),
        );
      if (this.hasMcpTools() && this.options.mcpTools)
        tools.push(...this.options.mcpTools.tools.map((tool) => tool.name));
      args.push("--tools", [...new Set(tools)].join(","));
    }
    if (this.options.systemPrompt?.trim()) {
      args.push("--append-system-prompt", this.options.systemPrompt);
    }
    for (const skillPath of this.options.skillPaths ?? []) {
      if (skillPath.trim()) args.push("--skill", skillPath);
    }
    args.push("--extension", join(prepared.path, "tsunami-permissions.mjs"));
    if (
      this.options.enableTools !== false &&
      this.options.vaultTools &&
      enabledVaultTools(this.options.vaultTools.config).length > 0
    )
      args.push("--extension", join(prepared.path, VAULT_TOOL_EXTENSION_FILE));
    if (this.hasMcpTools())
      args.push("--extension", join(prepared.path, MCP_TOOL_EXTENSION_FILE));
    if (this.smoothProjectionConfig()) {
      args.push(
        "--extension",
        join(prepared.path, SMOOTH_PROJECTION_EXTENSION_FILE),
      );
    }

    requireExecutionMode(this.options.executionMode);
    const child = spawn(nodePath, args, {
      cwd: this.options.projectRoot,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.process = child;
    // A restarted process has Engine's default compaction settings again.
    this.autoCompactionDisabled = false;
    this.processExit = new Promise<EngineProcessExitEvent>((resolveExit) => {
      this.resolveProcessExit = resolveExit;
    });
    child.stdin.on("error", () => {
      // EPIPE / broken pipe when the Engine exits mid-write is handled via
      // child exit/error listeners and pending command rejection.
    });
    child.stdout.on("data", (chunk: Buffer) => this.consumeStdout(chunk));
    child.stdout.on("end", () => this.flushStdout());
    child.stderr.on("data", (chunk: Buffer) => {
      // Keep only the tail: it feeds error messages, and long runs would
      // otherwise grow this string without bound.
      this.stderr = (this.stderr + chunk.toString("utf8")).slice(
        -MAX_STDERR_CHARS,
      );
    });
    child.on("error", (error) =>
      this.handleProcessExit(`Engine process error: ${error.message}`),
    );
    child.on("exit", (code, signal) =>
      this.handleProcessExit(
        `Engine process exited (code=${code ?? "null"}, signal=${signal ?? "null"})`,
      ),
    );
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(resolvePromise, 100);
      child.once("error", (error) => {
        clearTimeout(timer);
        rejectPromise(error);
      });
      child.once("exit", (code, signal) => {
        if (code !== null || signal !== null) {
          clearTimeout(timer);
          rejectPromise(
            new Error(
              `Engine exited during startup (code=${code ?? "null"}, signal=${signal ?? "null"})`,
            ),
          );
        }
      });
    });
  }

  private async prepareAgentDir(): Promise<PreparedAgentDir> {
    if (this.preparedAgentDir) return this.preparedAgentDir;
    const configured = this.options.agentDir
      ? resolve(this.options.agentDir)
      : undefined;
    const directory =
      configured ?? (await mkdtemp(join(tmpdir(), "tsunami-engine-agent-")));
    await mkdir(directory, { recursive: true });
    const resourcesPath = (
      process as NodeJS.Process & { resourcesPath?: string }
    ).resourcesPath;
    if (
      this.options.enableTools !== false &&
      resourcesPath &&
      this.availability.entryPath?.startsWith(
        resolve(resourcesPath, "upstream") + pathSeparator(),
      )
    ) {
      await installSearchTools(resourcesPath, directory);
    }
    await writeFile(
      join(directory, "models.json"),
      `${JSON.stringify(this.modelsJson(), null, 2)}\n`,
      "utf8",
    );
    if (this.options.model.protocol === "openai-codex") {
      await writeFile(
        join(directory, "auth.json"),
        `${JSON.stringify(
          this.options.model.oauthCredential
            ? { "openai-codex": this.options.model.oauthCredential }
            : {},
          null,
          2,
        )}\n`,
        { encoding: "utf8", mode: 0o600 },
      );
    }
    await writeFile(
      join(directory, "tsunami-permissions.mjs"),
      buildPermissionExtension({
        projectRoot: this.options.projectRoot,
        permissionMode: this.options.permissionMode ?? DEFAULT_PERMISSION_MODE,
        includeCompatibilityTools:
          this.options.enableTools !== false &&
          !this.options.readOnlyTools &&
          (this.options.includeCompatibilityTools ?? false),
        readOnly: this.options.readOnlyTools ?? false,
        allowedTools:
          this.options.enableTools === false ? [] : this.options.allowedTools,
        ...(this.options.model.protocol !== "openai-codex" &&
        this.options.model.apiKey !== undefined
          ? { apiKeyProviderId: this.providerId() }
          : {}),
        mutatingVaultTools: this.options.vaultTools
          ? mutatingVaultTools(this.options.vaultTools.config)
          : [],
        ...(this.options.aitlGuard
          ? { aitlGuard: this.options.aitlGuard }
          : {}),
      }),
      "utf8",
    );
    if (
      this.options.enableTools !== false &&
      this.options.vaultTools &&
      enabledVaultTools(this.options.vaultTools.config).length > 0
    ) {
      const source = buildVaultToolExtension(this.options.vaultTools);
      if (source)
        await writeFile(
          join(directory, VAULT_TOOL_EXTENSION_FILE),
          source,
          "utf8",
        );
    }
    if (this.hasMcpTools() && this.options.mcpTools)
      await writeFile(
        join(directory, MCP_TOOL_EXTENSION_FILE),
        buildMcpToolExtension(this.options.mcpTools),
        "utf8",
      );
    const smoothProjection = this.smoothProjectionConfig();
    if (smoothProjection) {
      await writeFile(
        join(directory, SMOOTH_PROJECTION_EXTENSION_FILE),
        buildSmoothProjectionExtension(smoothProjection),
        "utf8",
      );
    }
    this.preparedAgentDir = {
      path: directory,
      owned: configured === undefined,
    };
    return this.preparedAgentDir;
  }

  /**
   * Resolve the smooth projection option for this adapter. An unusable option
   * fails the run instead of quietly falling back to Engine's own context handling,
   * which would change how the context window is managed without saying so.
   */
  private smoothProjectionConfig(): SmoothProjectionOptions | undefined {
    if (!this.options.smoothProjection) return undefined;
    const validated = validateSmoothProjectionOptions(
      this.options.smoothProjection,
    );
    if (!validated.ok) throw new Error(validated.reason);
    return validated.value;
  }

  /**
   * Smooth projection replaces Engine's own compaction, so Engine must not compact the
   * transcript behind the extension's back. The RPC is sent once per Engine
   * process, before its first prompt, and the run is refused when Engine cannot
   * confirm the setting.
   */
  private async disableAutoCompactionForSmoothProjection(): Promise<void> {
    if (!this.smoothProjectionConfig()) return;
    if (this.autoCompactionDisabled) return;
    const response = await this.sendCommand({
      type: "set_auto_compaction",
      enabled: false,
    });
    if (response.success !== true)
      throw new Error(
        "Engine did not confirm set_auto_compaction(false); smooth projection requires Engine's own automatic compaction to stay disabled",
      );
    this.autoCompactionDisabled = true;
  }

  /**
   * Preflight the smooth projection before the prompt is sent.
   *
   * The generated extension evaluates the same rules, but Engine swallows
   * extension results: a refused projection simply leaves Engine on its own
   * transcript, which in a smooth session means an unsummarized and unbounded
   * request. The evaluation therefore runs here too, against Engine's own
   * transcript, and anything other than a usable projection fails the run
   * closed instead of silently degrading.
   */
  private async gateSmoothProjection(options: EngineRunOptions): Promise<void> {
    const config = this.smoothProjectionConfig();
    if (!config) return;
    let verdict = await this.evaluateSmoothProjectionVerdict(options);
    // A round always ends, and its deadline ends the waiting even when nobody writes any more.
    while ("waits" in verdict && verdict.waits && !this.abortRequested) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      verdict = await this.evaluateSmoothProjectionVerdict(options);
    }
    if (verdict.status === "projected") {
      if (verdict.keptTurns > config.windowTurns)
        throw new Error(
          `smooth context refused: ${verdict.keptTurns} unsummarized turns exceed windowTurns=${config.windowTurns}` +
            (verdict.pending
              ? ` (pending transition epoch ${String(verdict.pendingEpoch)})`
              : "") +
            "; summarize more history or raise the ceiling",
        );
      return;
    }
    if (verdict.status === "refused")
      throw new Error(
        `smooth context refused: ${verdict.reason}` +
          (verdict.pendingExpired
            ? " (a pending transition had already expired, so the frozen prefix is back in the request)"
            : ""),
      );
    // Nothing is projected, so Engine's own transcript would be sent: it has to fit.
    if (verdict.estimatedTokens > verdict.budgetTokens)
      throw new Error(
        `smooth context refused: ${verdict.status} with an estimated ${verdict.estimatedTokens} tokens against an input budget of ${verdict.budgetTokens}; Engine's own context does not fit` +
          (verdict.pendingExpired
            ? " (a pending transition had already expired)"
            : ""),
      );
  }

  /**
   * Evaluate the smooth projection for the prompt that is about to be sent.
   *
   * Public because a host may want to know before starting a turn whether the
   * foreground can switch to the provisional window a running round froze, or
   * whether a round has to land first. Returns undefined when smooth projection
   * is not configured or no Engine process is live: without a transcript there is
   * nothing to evaluate.
   */
  async preflightSmoothProjection(
    options: EngineRunOptions,
  ): Promise<SmoothProjectionVerdict | undefined> {
    if (!this.smoothProjectionConfig()) return undefined;
    if (!this.process || this.process.exitCode !== null) return undefined;
    return this.evaluateSmoothProjectionVerdict(options);
  }

  private async evaluateSmoothProjectionVerdict(
    options: EngineRunOptions,
  ): Promise<SmoothProjectionVerdict> {
    const extension = await this.loadSmoothProjectionModule();
    const evaluate = extension.evaluateSmoothProjection;
    if (typeof evaluate !== "function")
      throw new Error(
        "the smooth projection extension does not expose evaluateSmoothProjection",
      );
    const transcript = await this.fetchEngineTranscript();
    return evaluate([
      ...transcript,
      {
        role: "user",
        content:
          options.images && options.images.length > 0
            ? [{ type: "text", text: options.message }, ...options.images]
            : options.message,
        timestamp: Date.now(),
      },
    ]);
  }

  /** Import the generated extension once and reuse it for every preflight. */
  private async loadSmoothProjectionModule(): Promise<SmoothProjectionModule> {
    if (!this.smoothProjectionModule) {
      const directory = this.preparedAgentDir?.path;
      if (!directory)
        throw new Error(
          "the smooth projection extension has no prepared agent dir",
        );
      this.smoothProjectionModule = import(
        pathToFileURL(join(directory, SMOOTH_PROJECTION_EXTENSION_FILE)).href
      ) as Promise<SmoothProjectionModule>;
    }
    return this.smoothProjectionModule;
  }

  private async fetchEngineTranscript(): Promise<unknown[]> {
    const response = await this.sendCommand({ type: "get_messages" });
    const data = response.data;
    if (
      response.success !== true ||
      !isRecord(data) ||
      !Array.isArray(data.messages)
    )
      throw new Error(
        "Engine did not return its transcript for the smooth projection preflight",
      );
    return data.messages;
  }

  private modelsJson(): EngineJsonRecord {
    const model = this.options.model;
    const api =
      model.protocol === "openai-chat"
        ? "openai-completions"
        : model.protocol === "openai-responses"
          ? "openai-responses"
          : model.protocol === "anthropic"
            ? "anthropic-messages"
            : "openai-codex-responses";
    const provider = this.providerId();
    const contextWindow = contextWindowOf(model) ?? 128_000;
    const explicitThinking = this.options.thinkingLevel;
    const effectiveReasoning =
      explicitThinking && explicitThinking !== "off"
        ? true
        : (model.reasoning ?? false);
    const defaultMaxTokens =
      effectiveReasoning || contextWindow >= 200_000 ? 65_536 : 32_768;
    const modelDefinition: EngineJsonRecord = {
      id: model.modelId,
      name: model.modelName ?? model.modelId,
      api,
      baseUrl: model.baseUrl,
      reasoning: effectiveReasoning,
      ...(explicitThinking === "xhigh" || explicitThinking === "max"
        ? { thinkingLevelMap: { xhigh: "xhigh", max: "max" } }
        : {}),
      input: model.input ?? ["text"],
      contextWindow,
      maxTokens: model.maxTokens ?? defaultMaxTokens,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      ...(model.compat ? { compat: model.compat } : {}),
    };
    const providerDefinition: EngineJsonRecord = {
      name: model.providerName ?? `TSUNAMI ${model.protocol}`,
      ...(model.protocol === "openai-codex"
        ? {}
        : {
            baseUrl: model.baseUrl,
            api,
            apiKey: `$${API_KEY_ENV}`,
          }),
      models: [modelDefinition],
    };
    return { providers: { [provider]: providerDefinition } };
  }

  private providerId(): string {
    return this.options.model.protocol === "openai-codex"
      ? "openai-codex"
      : `tsunami-${this.options.model.protocol}`;
  }

  private createActiveRun(
    onEvent?: (event: EngineAdapterEvent) => void,
  ): ActiveRun {
    let resolveSettled: (
      event: EngineAdapterEvent | EngineProcessExitEvent,
    ) => void = () => {};
    const settled = new Promise<EngineAdapterEvent | EngineProcessExitEvent>(
      (resolvePromise) => {
        resolveSettled = resolvePromise;
      },
    );
    const run: ActiveRun = {
      events: [],
      onEvent,
      settled,
      resolveSettled,
      aborted: false,
      promptAccepted: false,
      lastActivity: Date.now(),
      awaitingApproval: 0,
      compacting: false,
    };
    this.activeRun = run;
    return run;
  }

  /**
   * Resolve once the run has produced no event for idleTimeoutMs. The clock is
   * suspended while Engine waits on a human approval, so an operator thinking it
   * over never trips the budget, and while the Host works on a tool call.
   */
  private startIdleWatchdog(
    run: ActiveRun,
    idleTimeoutMs: number,
  ): { expired: Promise<EngineProcessExitEvent>; cancel: () => void } {
    if (!Number.isFinite(idleTimeoutMs) || idleTimeoutMs <= 0)
      return {
        expired: new Promise<EngineProcessExitEvent>(() => {}),
        cancel: () => {},
      };
    // Scale the tick to the budget: a coarse fixed interval overshoots a short
    // budget by whole multiples of itself, which makes the deadline imprecise.
    const tick = Math.max(
      IDLE_WATCHDOG_MIN_TICK_MS,
      Math.min(IDLE_WATCHDOG_TICK_MS, Math.floor(idleTimeoutMs / 4)),
    );
    let timer: ReturnType<typeof setInterval> | undefined;
    const expired = new Promise<EngineProcessExitEvent>((resolvePromise) => {
      timer = setInterval(() => {
        if (run.awaitingApproval > 0 || this.options.mcpTools?.busy()) {
          run.lastActivity = Date.now();
          return;
        }
        const budget =
          idleTimeoutMs * (run.compacting ? COMPACTION_PATIENCE : 1);
        if (Date.now() - run.lastActivity < budget) return;
        resolvePromise({
          type: "process_exit",
          error: `Engine produced no activity for ${Math.round(
            budget / 1000,
          )}s and never reported agent_settled`,
        });
      }, tick);
      timer.unref?.();
    });
    return {
      expired,
      cancel: () => {
        if (timer) clearInterval(timer);
        timer = undefined;
      },
    };
  }

  private finishRun(
    run: ActiveRun,
    accepted: boolean,
    settled: boolean,
    error?: string,
  ): EngineRunResult {
    const detectedError = error ?? extractEngineRunError(run.events);
    const agentEnd = [...run.events]
      .reverse()
      .find(
        (event): event is EngineAgentEndEvent => event.type === "agent_end",
      );
    return {
      available: this.availability.available,
      accepted: detectedError ? false : accepted,
      settled,
      events: [...run.events],
      assistantText: extractAssistantText(run.events),
      ...(run.aborted ? { cancelled: true } : {}),
      ...(agentEnd ? { agentEnd } : {}),
      ...(detectedError ? { error: detectedError } : {}),
    };
  }

  private failedRun(error: string): EngineRunResult {
    return {
      available: this.availability.available,
      accepted: false,
      settled: false,
      events: [],
      assistantText: "",
      error,
    };
  }

  private async sendCommand(
    command: EngineJsonRecord,
    timeoutMs = this.options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
  ): Promise<EngineJsonRecord> {
    const child = this.process;
    if (!child || child.exitCode !== null || !child.stdin.writable)
      throw new Error("Engine RPC process is not running");
    const id = `tsunami_${++this.sequence}`;
    const fullCommand = { ...command, id };
    return new Promise<EngineJsonRecord>((resolveResponse, rejectResponse) => {
      const expire = () => {
        const run = this.activeRun;
        // A prompt that finds the conversation too long is accepted only after its compaction.
        if (
          command.type === "prompt" &&
          run?.compacting &&
          Date.now() - run.lastActivity < timeoutMs * COMPACTION_PATIENCE
        ) {
          pending.timer = setTimeout(expire, timeoutMs);
          return;
        }
        this.pending.delete(id);
        rejectResponse(
          new Error(
            `Timed out waiting for Engine RPC response to ${String(command.type)}`,
          ),
        );
      };
      const pending: PendingResponse = {
        resolve: resolveResponse,
        reject: rejectResponse,
        timer: setTimeout(expire, timeoutMs),
      };
      this.pending.set(id, pending);
      try {
        child.stdin.write(`${JSON.stringify(fullCommand)}\n`, (error) => {
          if (!error) return;
          const active = this.pending.get(id);
          if (!active) return;
          clearTimeout(active.timer);
          this.pending.delete(id);
          active.reject(error);
        });
      } catch (error) {
        clearTimeout(pending.timer);
        this.pending.delete(id);
        rejectResponse(
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    });
  }

  private consumeStdout(chunk: Buffer): void {
    this.stdoutBuffer += this.decoder.write(chunk);
    let newlineIndex = this.stdoutBuffer.indexOf("\n");
    while (newlineIndex >= 0) {
      const line = this.stdoutBuffer.slice(0, newlineIndex).replace(/\r$/, "");
      this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1);
      this.consumeLine(line);
      newlineIndex = this.stdoutBuffer.indexOf("\n");
    }
  }

  private flushStdout(): void {
    this.stdoutBuffer += this.decoder.end();
    if (this.stdoutBuffer.length > 0) {
      this.consumeLine(this.stdoutBuffer.replace(/\r$/, ""));
      this.stdoutBuffer = "";
    }
  }

  private consumeLine(line: string): void {
    if (!line.trim()) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(parsed)) return;
    if (parsed.type === "extension_ui_request") {
      void this.handleExtensionUiRequest(parsed);
      return;
    }
    if (parsed.type === "response" && typeof parsed.id === "string") {
      const pending = this.pending.get(parsed.id);
      if (!pending) return;
      this.pending.delete(parsed.id);
      clearTimeout(pending.timer);
      pending.resolve(parsed);
      return;
    }
    const event = normalizeEvent(parsed);
    if (this.activeRun) {
      this.activeRun.events.push(event);
      // Any event is progress: the idle budget only elapses when Engine goes
      // completely silent.
      this.activeRun.lastActivity = Date.now();
      if (event.type === "compaction_start") this.activeRun.compacting = true;
      if (event.type === "compaction_end") this.activeRun.compacting = false;
    }
    try {
      this.options.onEvent?.(event);
      this.activeRun?.onEvent?.(event);
    } catch (error) {
      // Nobody else catches this, and the run would wait for an end that nobody has noticed.
      this.activeRun?.resolveSettled({
        type: "process_exit",
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (event.type === "agent_settled") this.activeRun?.resolveSettled(event);
  }

  private async handleExtensionUiRequest(
    request: EngineJsonRecord,
  ): Promise<void> {
    if (typeof request.id !== "string") return;
    if (
      ["input", "select", "multiselect"].includes(String(request.method)) &&
      this.options.onInteractionRequest
    ) {
      const waitingRun = this.activeRun;
      if (waitingRun) waitingRun.awaitingApproval++;
      try {
        const result = await this.options.onInteractionRequest(request);
        this.writeRpc({
          type: "extension_ui_response",
          id: request.id,
          ...result,
        });
      } catch (error) {
        this.writeRpc({
          type: "extension_ui_response",
          id: request.id,
          cancelled: true,
          error: {
            code: "INTERACTION_FAILED",
            message: error instanceof Error ? error.message : String(error),
          },
        });
      } finally {
        if (waitingRun) {
          waitingRun.awaitingApproval--;
          waitingRun.lastActivity = Date.now();
        }
      }
      return;
    }
    if (request.method !== "confirm") {
      if (request.method === "notify") {
        this.options.onEvent?.({
          type: "extension_ui_request",
          raw: request,
        });
      }
      this.writeRpc({
        type: "extension_ui_response",
        id: request.id,
        cancelled: true,
        error: { code: "UNSUPPORTED_UI_METHOD", method: request.method },
      });
      return;
    }
    const message =
      typeof request.message === "string"
        ? request.message
        : typeof request.title === "string"
          ? request.title
          : "Engine requests permission to run a tool.";
    let confirmed = false;
    let permission: EnginePermissionRequest = {
      tool: typeof request.tool === "string" ? request.tool : "engine.tool",
      args: isRecord(request.args) ? request.args : {},
      risk: message,
    };
    try {
      const encoded = JSON.parse(message) as unknown;
      if (isRecord(encoded)) {
        permission = {
          tool:
            typeof encoded.tool === "string" ? encoded.tool : permission.tool,
          args: isRecord(encoded.args) ? encoded.args : permission.args,
          risk:
            typeof encoded.risk === "string" ? encoded.risk : permission.risk,
        };
      }
    } catch {
      // Older extensions can send plain text confirmation messages.
    }
    if (this.options.onPermissionRequest) {
      // Waiting on a human is unbounded by design, so it must not count
      // against the idle budget.
      const waitingRun = this.activeRun;
      if (waitingRun) waitingRun.awaitingApproval += 1;
      try {
        confirmed = await this.options.onPermissionRequest(permission);
      } catch {
        confirmed = false;
      } finally {
        if (waitingRun) {
          waitingRun.awaitingApproval = Math.max(
            0,
            waitingRun.awaitingApproval - 1,
          );
          waitingRun.lastActivity = Date.now();
        }
      }
    }
    this.writeRpc({
      type: "extension_ui_response",
      id: request.id,
      confirmed,
    });
  }

  private writeRpc(command: EngineJsonRecord): void {
    const child = this.process;
    if (!child || child.exitCode !== null || !child.stdin.writable) return;
    try {
      child.stdin.write(`${JSON.stringify(command)}\n`);
    } catch {
      // Process teardown races with an outstanding UI request are terminal.
    }
  }

  private handleProcessExit(message: string): void {
    const event: EngineProcessExitEvent = {
      type: "process_exit",
      error: `${message}${this.stderr ? `: ${this.stderr.trim()}` : ""}`,
    };
    this.resolveProcessExit?.(event);
    this.resolveProcessExit = undefined;
    this.rejectPending(new Error(event.error));
    this.activeRun?.resolveSettled(event);
  }

  private rejectPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      this.pending.delete(id);
      pending.reject(error);
    }
  }
}

function normalizeEvent(raw: EngineJsonRecord): EngineAdapterEvent {
  const type = typeof raw.type === "string" ? raw.type : "unknown";
  if (type === "message_update" && isRecord(raw.assistantMessageEvent)) {
    return {
      type,
      assistantMessageEvent: raw.assistantMessageEvent,
      usage: raw.usage,
      raw,
    };
  }
  if (
    type === "tool_execution_start" ||
    type === "tool_execution_update" ||
    type === "tool_execution_end"
  ) {
    return {
      type,
      ...(typeof raw.toolCallId === "string"
        ? { toolCallId: raw.toolCallId }
        : {}),
      ...(typeof raw.toolName === "string" ? { toolName: raw.toolName } : {}),
      ...("args" in raw ? { args: raw.args } : {}),
      ...("result" in raw ? { result: raw.result } : {}),
      ...("partialResult" in raw ? { partialResult: raw.partialResult } : {}),
      ...(typeof raw.isError === "boolean" ? { isError: raw.isError } : {}),
      raw,
    };
  }
  if (type === "agent_end") {
    return {
      type,
      ...("messages" in raw ? { messages: raw.messages } : {}),
      ...(typeof raw.willRetry === "boolean"
        ? { willRetry: raw.willRetry }
        : {}),
      raw,
    };
  }
  if (type === "agent_settled") return { type, raw };
  return { type, raw };
}

function extractAssistantText(events: readonly EngineAdapterEvent[]): string {
  const messageEnd = [...events]
    .reverse()
    .find(
      (event) => event.type === "message_end" && isRecord(event.raw.message),
    );
  if (messageEnd && isRecord(messageEnd.raw.message)) {
    const content = messageEnd.raw.message.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content
        .filter(
          (block): block is EngineJsonRecord =>
            isRecord(block) &&
            block.type === "text" &&
            typeof block.text === "string",
        )
        .map((block) => String(block.text))
        .join("");
    }
  }
  return events
    .filter(
      (event): event is EngineMessageUpdateEvent =>
        event.type === "message_update",
    )
    .map((event) => event.assistantMessageEvent)
    .filter(
      (event) => event.type === "text_delta" && typeof event.delta === "string",
    )
    .map((event) => String(event.delta))
    .join("");
}

/** Engine can accept a prompt and still settle after a provider error. Surface
 * that terminal error so the host cannot record an empty failed turn as a
 * successful run. An answer that broke off and was asked for again does not count. */
function extractEngineRunError(
  events: readonly EngineAdapterEvent[],
): string | undefined {
  for (const event of [...events].reverse()) {
    const raw = event.raw;
    const candidates: unknown[] = [raw.errorMessage, raw.error, raw.message];
    if (event.type === "agent_end" && Array.isArray(raw.messages))
      candidates.push(...raw.messages);
    for (const candidate of candidates) {
      if (!isRecord(candidate)) continue;
      const stopReason =
        candidate.stopReason ?? candidate.stop_reason ?? candidate.status;
      const detail =
        candidate.errorMessage ?? candidate.error_message ?? candidate.error;
      if (
        (stopReason === "error" ||
          stopReason === "failed" ||
          stopReason === "cancelled") &&
        typeof detail === "string" &&
        detail.trim().length > 0
      )
        return detail;
      if (
        typeof detail === "string" &&
        detail.trim().length > 0 &&
        raw.type === "error"
      )
        return detail;
    }
    if (raw.type === "error") {
      const message = raw.message ?? raw.error;
      if (typeof message === "string" && message.trim().length > 0)
        return message;
    }
    if (
      event.type === "message_end" &&
      isRecord(raw.message) &&
      raw.message.role === "assistant"
    )
      return undefined;
  }
  return undefined;
}

function isRecord(value: unknown): value is EngineJsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isProcessExitEvent(
  value: EngineAdapterEvent | EngineProcessExitEvent,
): value is EngineProcessExitEvent {
  return (
    value.type === "process_exit" &&
    "error" in value &&
    typeof value.error === "string"
  );
}

function resolvePackageRoot(entryPath: string | undefined): string | undefined {
  if (!entryPath) return undefined;
  let root = dirname(entryPath);
  if (root.endsWith(`${pathSeparator()}bundle`)) root = dirname(root);
  if (root.endsWith(`${pathSeparator()}dist`)) root = dirname(root);
  return root;
}

interface PermissionExtensionOptions {
  projectRoot: string;
  permissionMode: PermissionMode;
  includeCompatibilityTools: boolean;
  mutatingVaultTools: readonly string[];
  readOnly?: boolean;
  allowedTools?: readonly string[];
  /**
   * Provider whose API key arrives in TSUNAMI_ENGINE_API_KEY. The extension moves
   * the key into the provider registration and removes it from process.env,
   * so shell tools spawned by Engine never inherit it.
   */
  apiKeyProviderId?: string;
  /** Optional AITL 3-Tier L0 runtime guard configuration. */
  aitlGuard?: EngineAitlGuardOptions;
}

/**
 * Build a small Engine extension instead of wrapping Engine's tools in a second loop.
 * The hook executes in Engine's process, so blocked calls never reach the tool
 * implementation. Ask/auto/full decisions are sent back through Engine's own RPC
 * extension UI channel and resolved by the host callback.
 */
export function buildPermissionExtension(
  options: PermissionExtensionOptions,
): string {
  const root = JSON.stringify(options.projectRoot);
  const mode = JSON.stringify(options.permissionMode);
  const vaultMutations = JSON.stringify(options.mutatingVaultTools);
  const readOnlyList = options.readOnly
    ? [
        ...READ_ONLY_TOOL_NAMES,
        ...(options.aitlGuard
          ? options.aitlGuard.tier === 0
            ? ["aitl_contract", "aitl_team", "aitl_escalation"]
            : options.aitlGuard.tier === 1
              ? [
                  "aitl_board",
                  "aitl_worker",
                  "aitl_rfc",
                  "sci_compute",
                  "sci_plot",
                ]
              : []
          : []),
      ]
    : null;
  const readOnlyTools = JSON.stringify(readOnlyList);
  const aliases = options.includeCompatibilityTools
    ? compatibilityToolsSource()
    : "";
  return `import { promises as fs, existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
${aliases && `import { ${ENGINE_TOOL_IMPORTS.join(", ")} } from "@tsunami/coding-agent";`}

const ROOT = ${root};
const MODE = ${mode};
const VAULT_MUTATIONS = ${vaultMutations};
const READ_ONLY_TOOLS = ${readOnlyTools};
const ALLOWED_TOOLS = ${JSON.stringify(options.allowedTools ?? null)};
const AITL_GUARD = ${JSON.stringify(options.aitlGuard ?? null)};
const API_KEY_PROVIDER = ${JSON.stringify(options.apiKeyProviderId ?? null)};
// Captured once at load, then scrubbed: tool subprocesses copy process.env.
const API_KEY = process.env[${JSON.stringify(API_KEY_ENV)}];
delete process.env[${JSON.stringify(API_KEY_ENV)}];

// Engine treats "$NAME" as env interpolation and a leading "!" as a command, so a
// literal key is escaped with its documented "$$" / "$!" forms.
export function escapeConfigLiteral(value) {
  const escaped = value.replace(/\\$/g, "$$$$");
  return escaped.startsWith("!") ? "$" + escaped : escaped;
}

${PATH_PERMISSION_SOURCE}

${SHELL_GUARD_EXTENSION_SOURCE}

const AITL_FILE_WRITE_TOOLS = ["write", "edit", "write_file"];

function aitlNormRel(rel) {
  return String(rel || "").normalize("NFC").replaceAll("\\\\", "/").replace(/^\\.\\/+/, "").replace(/^\\/+/, "").replace(/\\/{2,}/g, "/").replace(/\\/+$/, "");
}

function aitlGlobToRegExp(pat, ci) {
  let rx = "^";
  let i = 0;
  while (i < pat.length) {
    const ch = pat[i];
    if (ch === "*") {
      if (pat[i + 1] === "*") {
        if (pat[i + 2] === "/") { rx += "(?:.*/)?"; i += 3; continue; }
        rx += ".*"; i += 2; continue;
      }
      rx += "[^/]*"; i += 1; continue;
    }
    if (ch === "?") { rx += "[^/]"; i += 1; continue; }
    rx += "\\\\^$.|+()[]{}".includes(ch) ? "\\\\" + ch : ch;
    i += 1;
  }
  rx += "$";
  return new RegExp(rx, ci ? "i" : "");
}

function aitlMatchesAny(rel, patterns, ci) {
  const norm = aitlNormRel(rel);
  for (const raw of patterns || []) {
    const pat = aitlNormRel(raw);
    if (!pat) continue;
    if (pat === "*" || pat === "**") return true;
    if (!pat.includes("*") && !pat.includes("?")) {
      if ((ci ? norm.toLowerCase() : norm) === (ci ? pat.toLowerCase() : pat)) return true;
    } else if (aitlGlobToRegExp(pat, ci).test(norm)) {
      return true;
    }
  }
  return false;
}

export function checkAitlGuardSync(current) {
  if (!AITL_GUARD) return undefined;
  if (AITL_GUARD.freezeFlagFile && existsSync(AITL_GUARD.freezeFlagFile)) {
    return { block: true, reason: "AITL_PREEMPTED_IN_FLIGHT: worker frozen by supervisor preemption." };
  }
  const name = current.name;
  const isWriteTool = AITL_FILE_WRITE_TOOLS.includes(name);
  const isShellTool = SHELL_TOOLS.includes(name);
  const isExternalMcp = name.startsWith("mcp_");
  const isMutatingSci = Object.hasOwn(SCI_RISKS, name);
  const isMutatingVault = VAULT_MUTATIONS.includes(name);

  if (AITL_GUARD.tier < 2) {
    if (isWriteTool || isMutatingSci || isExternalMcp || isMutatingVault) {
      return { block: true, reason: "AITL_L0_RBAC_DENIED: Depth-" + AITL_GUARD.tier + " (" + AITL_GUARD.role + ") is forbidden from mutating workspace or external state (" + name + ")." };
    }
    if (isShellTool) {
      const cmd = current.input.command ?? current.input.cmd ?? "";
      const err = checkAitlShellCommand(cmd, AITL_GUARD.tier);
      if (err) return { block: true, reason: "AITL_L0_SHELL_DENIED: " + err };
    }
    return undefined;
  }

  // Depth 2 Worker L0 guards: block tools that bypass Path Lease & CoW snapshot isolation
  if (isMutatingSci || isExternalMcp || isMutatingVault) {
    return { block: true, reason: "AITL_L0_LEASE_DENIED: " + name + " bypasses AITL Path Lease and CoW snapshot isolation and is blocked for Depth-2 workers." };
  }
  if (isShellTool) {
    const cmd = current.input.command ?? current.input.cmd ?? "";
    const err = checkAitlShellCommand(cmd, 2);
    if (err) return { block: true, reason: "AITL_L0_SHELL_DENIED: " + err };
  }

  if (isWriteTool) {
    if (!current.target) {
      return { block: true, reason: "AITL_L0_LEASE_DENIED: cannot resolve canonical write target." };
    }
    const rootReal = realPath(ROOT);
    let place;
    try {
      place = physicalPath(current.target);
    } catch {
      return { block: true, reason: "AITL_L0_LEASE_DENIED: cannot resolve canonical write target." };
    }
    if (!contained(rootReal, place)) {
      return { block: true, reason: "AITL_L0_LEASE_DENIED: write target escapes leased workspace root." };
    }
    const relRaw = path.relative(rootReal, place);
    if (!relRaw) {
      return { block: true, reason: "AITL_L0_LEASE_DENIED: write target must reference a file inside the workspace." };
    }
    // Walk both typed path segments (under ROOT) and canonical segments to catch symlinks even when pointing inside ROOT.
    const typedRel = path.relative(path.resolve(ROOT), path.resolve(ROOT, current.target));
    const walkRel = !typedRel.startsWith("..") && !path.isAbsolute(typedRel) ? typedRel : relRaw;
    let cursor = rootReal;
    for (const seg of walkRel.split(path.sep).filter(Boolean)) {
      cursor = path.join(cursor, seg);
      try {
        if (lstatSync(cursor).isSymbolicLink()) {
          return { block: true, reason: "AITL_L0_SYMLINK_DENIED: symbolic link traversal is blocked for leased writes." };
        }
      } catch (e) {
        if (e && e.code === "ENOENT") break;
        return { block: true, reason: "AITL_L0_LEASE_DENIED: cannot inspect path safety." };
      }
    }
    const rel = aitlNormRel(relRaw);
    if (aitlMatchesAny(rel, AITL_GUARD.sharedManifests, Boolean(AITL_GUARD.caseInsensitive))) {
      return { block: true, reason: "AITL_L0_MANIFEST_REDIRECT: " + rel + " is a shared manifest; submit changes via aitl_reg_intent instead of direct edits." };
    }
    if (!aitlMatchesAny(rel, AITL_GUARD.allowPaths, Boolean(AITL_GUARD.caseInsensitive))) {
      return { block: true, reason: "AITL_L0_LEASE_DENIED: " + rel + " is outside your exclusive Path Lease (" + (AITL_GUARD.allowPaths || []).join(", ") + ")." };
    }
    return { needsCowSnapshot: true, relPath: rel };
  }
  return undefined;
}

// Command words are matched at the start of the command or after a shell
// separator (; & | newline, subshell/grouping openers), ignoring whitespace.
const COMMAND_START = "(?:^|[;&|\\\\n({]|\\\\$\\\\()\\\\s*";
const DANGEROUS_COMMAND_PATTERNS = [
  new RegExp(COMMAND_START + "(?:sudo\\\\s+)?(?:rm|rmdir|rd|del|erase|ri|format|shutdown|reboot|taskkill|kill|pkill|mkfs|dd)(?:\\\\.exe)?\\\\b", "i"),
  /\\bgit\\s+(?:push|reset|clean|checkout|restore|rebase|stash\\s+(?:drop|clear)|branch\\s+-[dD])\\b/i,
  /\\b(?:npm|pnpm|yarn|bun|pip|pip3|cargo|gem|choco|winget|scoop)\\s+(?:install|add|publish|uninstall|remove)\\b/i,
  /\\b(?:remove-item|clear-content|stop-computer|restart-computer|stop-process|invoke-webrequest|invoke-restmethod|invoke-expression|start-bitstransfer|format-volume|clear-disk)\\b/i,
  new RegExp(COMMAND_START + "(?:curl|wget|iwr|irm|iex|scp|ssh)(?:\\\\.exe)?\\\\b", "i"),
  /\\|\\s*(?:sh|bash|pwsh|powershell|iex)\\b/i,
];

export function dangerousCommand(value) {
  if (typeof value !== "string") return false;
  return DANGEROUS_COMMAND_PATTERNS.some((pattern) => pattern.test(value));
}

const SCI_RISKS = ${JSON.stringify(SCI_MUTATION_RISKS)};
const MUTATING_TOOLS = ["write", "edit", "bash", "powershell", "write_file", "run_command", ...Object.keys(SCI_RISKS)];
const FILE_TOOLS = ["read", "write", "edit", "grep", "find", "ls", "read_file", "write_file", "list_files", "search_files"];
const OPTIONAL_PATH_TOOLS = ["grep", "find", "ls", "list_files", "search_files"];
const SHELL_TOOLS = ["bash", "powershell", "run_command"];

export function decision(event) {
  const name = typeof event.toolName === "string" ? event.toolName : "unknown";
  const input = event.input && typeof event.input === "object" && !Array.isArray(event.input) ? event.input : {};
  const pathValue = input.path ?? input.filePath ?? input.target;
  const omittedPath = input.path === undefined && input.filePath === undefined && input.target === undefined;
  const effectivePath = omittedPath && OPTIONAL_PATH_TOOLS.includes(name) ? "." : pathValue;
  const invalidPath = FILE_TOOLS.includes(name) && (typeof effectivePath !== "string" || !effectivePath.trim() || effectivePath.includes(String.fromCharCode(0)));
  const command = input.command ?? input.cmd;
  const invalidCommand = SHELL_TOOLS.includes(name) && (typeof command !== "string" || !command.trim() || command.includes(String.fromCharCode(0)));
  // What goes into the library can be read there.
  const source = name === "sci_ingest" && typeof input.source === "string" ? input.source.replace(/^~(?=$|[\\\\/])/, homedir()) : undefined;
  const boundary = FILE_TOOLS.includes(name) && !invalidPath ? pathBoundary(name, effectivePath) : source ? pathBoundary(name, source) : { outside: false };
  const invalid = invalidPath ? "A valid non-empty file path is required." : invalidCommand ? "A valid non-empty shell command is required." : boundary.invalid;
  const outside = boundary.outside;
  const dangerous = SHELL_TOOLS.includes(name) && dangerousCommand(command);
  const external = name.startsWith("mcp_");
  const mutating = MUTATING_TOOLS.includes(name) || VAULT_MUTATIONS.includes(name) || external;
  // auto also asks for external MCP effects; server annotations are not a trust boundary.
  // It asks before the library is changed or a script runs, too.
  // full: only escapes from the project root; yolo: nothing.
  const needsApproval = MODE === "ask" ? mutating || outside : MODE === "auto" ? dangerous || outside || external || Object.hasOwn(SCI_RISKS, name) : MODE === "full" ? outside : false;
  const risk = SCI_RISKS[name] ?? (outside ? "The target is outside the project root." : external ? "An external MCP server may read, modify or transmit data." : dangerous ? "The command may have destructive or external side effects." : "The agent requested a mutating operation.");
  return { needsApproval, risk, name, input, invalid, enginePath: typeof input.path === "string" ? boundary.enginePath : undefined, target: boundary.target };
}

// The model reads the name of the file, not the URL that carried it to the Engine.
function named(content, url, name) {
  return content.map((block) => block.type === "text" ? { ...block, text: block.text.replaceAll(url, name) } : block);
}

export default function tsunamiPermissionExtension(engine) {
  if (API_KEY_PROVIDER && typeof API_KEY === "string") {
    engine.registerProvider(API_KEY_PROVIDER, { apiKey: escapeConfigLiteral(API_KEY) });
  }
  if (ALLOWED_TOOLS) {
    engine.on("session_start", () => {
      engine.setActiveTools(engine.getActiveTools().filter((name) =>
        ALLOWED_TOOLS.includes(name) && (!READ_ONLY_TOOLS || READ_ONLY_TOOLS.includes(name))));
    });
  }
  engine.on("before_agent_start", (event) => {
    skillPaths = (event.systemPromptOptions.skills ?? []).map(({ filePath, baseDir }) => path.basename(filePath) === "SKILL.md" ? baseDir : filePath);
  });
  engine.on("tool_call", async (event, ctx) => {
    const current = decision(event);
    if (ALLOWED_TOOLS && !ALLOWED_TOOLS.includes(current.name)) {
      return { block: true, reason: "The sub-agent role does not allow " + current.name + "." };
    }
    if (READ_ONLY_TOOLS && !READ_ONLY_TOOLS.includes(current.name)) {
      return { block: true, reason: "Plan mode is read-only; " + current.name + " is not available until the plan is executed." };
    }
    if (current.invalid) return { block: true, reason: current.invalid };
    const aitlVerdict = checkAitlGuardSync(current);
    if (aitlVerdict?.block) return { block: true, reason: aitlVerdict.reason };
    const allow = async () => {
      if (aitlVerdict?.needsCowSnapshot && AITL_GUARD?.snapshotHookUrl) {
        try {
          const res = await fetch(AITL_GUARD.snapshotHookUrl, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...(AITL_GUARD.snapshotHookToken ? { authorization: "Bearer " + AITL_GUARD.snapshotHookToken } : {}),
            },
            body: JSON.stringify({
              runId: AITL_GUARD.runId,
              teamId: AITL_GUARD.teamId,
              taskId: AITL_GUARD.taskId,
              attempt: AITL_GUARD.attempt ?? 1,
              relPath: aitlVerdict.relPath,
              toolName: current.name,
              toolCallId: event.toolCallId,
            }),
          });
          if (!res.ok) {
            const detail = await res.text().catch(() => "");
            return { block: true, reason: detail || "AITL_L0_COW_FAILED: Host refused pre-mutation CoW snapshot." };
          }
        } catch (err) {
          return { block: true, reason: "AITL_L0_COW_FAILED: Could not capture write-before-mutate snapshot (" + (err?.message || String(err)) + ")." };
        }
      }
      if (!current.enginePath) return undefined;
      const typed = event.input.path;
      redirected.set(event.toolCallId, [current.enginePath, path.isAbsolute(typed) ? current.target : path.relative(ROOT, current.target) || "."]);
      event.input.path = current.enginePath;
      return undefined;
    };
    if (!current.needsApproval) return await allow();
    if (!ctx.hasUI) return { block: true, terminate: true, reason: "TSUNAMI cannot approve this operation while the UI is unavailable." };
    const request = JSON.stringify({ tool: current.name, args: current.input, risk: current.risk });
    try {
      const approved = await ctx.ui.confirm("TSUNAMI permission", request);
      if (approved !== true) return { block: true, reason: "The user refused this operation. Do not try to reach the same effect in another way; go on without it, or ask the user how to proceed." };
    } catch {
      return { block: true, terminate: true, reason: "TSUNAMI could not obtain approval; the operation was blocked." };
    }
    return await allow();
  });
  const redirected = new Map();
  engine.on("tool_result", (event) => {
    const [url, name] = redirected.get(event.toolCallId) ?? [];
    if (!redirected.delete(event.toolCallId)) return;
    return { content: named(event.content, url, name) };
  });

${aliases}
}
`;
}

/** What the compatibility tools take from the Engine, which resolves its own name for extensions. */
const ENGINE_TOOL_IMPORTS = [
  "createBashToolDefinition",
  "createLocalBashOperations",
  "createLocalPowerShellOperations",
  "createPowerShellToolDefinition",
  "createReadToolDefinition",
  "DEFAULT_MAX_BYTES",
  "DEFAULT_MAX_LINES",
  "formatSize",
];

function compatibilityToolsSource(): string {
  return `
function result(text, details) {
  return { content: [{ type: "text", text: String(text) }], details };
}

engine.registerTool({
  name: "write_file",
  label: "Write file",
  description: "Write UTF-8 content to a file in the project.",
  parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
  async execute(_id, params) {
    // Its place was judged before the call came here.
    const target = targetPath("write_file", path.resolve(ROOT, String(params.path)));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, String(params.content), "utf8");
    // The project may be open under another name than the one in this path.
    const [folder, file] = [realPath(ROOT), physicalPath(target)];
    return result("Wrote " + (contained(folder, file) ? path.relative(folder, file) : target));
  },
});

engine.registerTool({
  name: "read_file",
  label: "Read file",
  description: "Read a UTF-8 text file from the project. Output is truncated to " + DEFAULT_MAX_LINES + " lines or " + formatSize(DEFAULT_MAX_BYTES) + " (whichever is hit first). Use offset/limit for large files.",
  parameters: { type: "object", properties: { path: { type: "string" }, offset: { type: "number" }, limit: { type: "number" } }, required: ["path"] },
  async execute(id, params, signal, onUpdate, ctx) {
    // Its place was judged before the call came here.
    const target = targetPath("read_file", path.resolve(ROOT, String(params.path)));
    const url = pathToFileURL(target).href;
    const read = await createReadToolDefinition(ROOT).execute(id, { ...params, path: url }, signal, onUpdate, ctx);
    return { ...read, content: named(read.content, url, path.isAbsolute(String(params.path)) ? target : path.relative(ROOT, target)) };
  },
});

const COMMAND_TOOLS = ["run_command", "git_status", "git_diff"];
const WINDOWS = process.platform === "win32";

// The shell tool of the Engine bounds the output and ends everything that the command has started.
async function runInShell(id, command, timeout, signal, onUpdate, ctx) {
  let exitCode = null;
  const local = WINDOWS ? createLocalPowerShellOperations() : createLocalBashOperations();
  const operations = {
    async exec(...call) {
      const ended = await local.exec(...call);
      exitCode = ended.exitCode;
      return ended;
    },
  };
  const shell = (WINDOWS ? createPowerShellToolDefinition : createBashToolDefinition)(ROOT, { operations });
  try {
    const { content, details } = await shell.execute(id, { command, timeout: timeout / 1000 }, signal, onUpdate, ctx);
    return { content, details: { ...details, exitCode, killed: false } };
  } catch (error) {
    return result(error.message, { exitCode, killed: exitCode === null, failed: true });
  }
}

// The Engine drops the details of a tool that throws, and with them the exit code.
engine.on("tool_result", (event) =>
  COMMAND_TOOLS.includes(event.toolName) && event.details?.failed ? { isError: true } : undefined);

engine.registerTool({
  name: "run_command",
  label: "Run command",
  description: "Run a command in the project working directory. Returns stdout and stderr. Output is truncated to last " + DEFAULT_MAX_LINES + " lines or " + formatSize(DEFAULT_MAX_BYTES) + " (whichever is hit first). If truncated, full output is saved to a temp file.",
  parameters: { type: "object", properties: { command: { type: "string" }, timeoutMs: { type: "number" } }, required: ["command"] },
  execute: (id, params, signal, onUpdate, ctx) =>
    runInShell(id, String(params.command), Number(params.timeoutMs ?? 120000), signal, onUpdate, ctx),
});

engine.registerTool({
  name: "git_status",
  label: "Git status",
  description: "Show the current Git status.",
  parameters: { type: "object", properties: {} },
  execute: (id, _params, signal, onUpdate, ctx) =>
    runInShell(id, "git -c core.quotePath=false status --short --branch", 30000, signal, onUpdate, ctx),
});

engine.registerTool({
  name: "git_diff",
  label: "Git diff",
  description: "Show the current Git diff.",
  parameters: { type: "object", properties: { staged: { type: "boolean" } } },
  execute: (id, params, signal, onUpdate, ctx) =>
    runInShell(id, "git -c core.quotePath=false diff" + (params.staged ? " --cached" : ""), 30000, signal, onUpdate, ctx),
});
`;
}

function pathSeparator(): string {
  return process.platform === "win32" ? "\\" : "/";
}
