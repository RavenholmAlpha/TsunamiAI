import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { pathToFileURL } from "node:url";
import type { PermissionMode, ProviderProtocol } from "../shared/contracts.js";
import {
  buildSmoothProjectionExtension,
  SMOOTH_PROJECTION_EXTENSION_FILE,
  type SmoothProjectionModule,
  type SmoothProjectionOptions,
  type SmoothProjectionVerdict,
  validateSmoothProjectionOptions,
} from "./smooth-projection.js";

/** A JSON object received from Pi's JSONL RPC stream. */
export type PiJsonRecord = Record<string, unknown>;

/** Protocols supported by Pi's real model runtime. */
export type PiAdapterProtocol = ProviderProtocol;

export interface PiPermissionRequest {
  tool: string;
  args: Record<string, unknown>;
  risk: string;
}

export interface PiModelConfig {
  /** TSUNAMI's protocol label. It is mapped to Pi's concrete API name. */
  protocol: PiAdapterProtocol;
  baseUrl: string;
  modelId: string;
  apiKey?: string;
  providerName?: string;
  modelName?: string;
  reasoning?: boolean;
  input?: Array<"text" | "image">;
  contextWindow?: number;
  maxTokens?: number;
  /** Optional metadata passed to Pi's model declaration. */
  compat?: PiJsonRecord;
  /** A Pi OAuth credential copied from the host SecretStore for this process. */
  oauthCredential?: PiJsonRecord;
}

export interface PiAdapterOptions {
  /** Project cwd used by Pi's tools and context-file discovery. */
  projectRoot: string;
  model: PiModelConfig;
  /** Repository root containing `packages/coding-agent`. */
  piRoot?: string;
  /** Explicit Node executable. Defaults to the current Node runtime. */
  nodePath?: string;
  /** Explicit temporary agent directory. It is removed only when owned by this adapter. */
  agentDir?: string;
  /** Persist JSONL sessions independently of the temporary agent/auth directory. */
  sessionDir?: string;
  /** Keep an adapter-owned temporary agent directory after dispose for session inspection. */
  keepAgentDir?: boolean;
  /** Disable Pi's project trust prompt for headless startup. Defaults to true. */
  approveProject?: boolean;
  /** Persist Pi's JSONL session. Defaults to true. */
  persistSession?: boolean;
  sessionId?: string;
  env?: NodeJS.ProcessEnv;
  onEvent?: (event: PiAdapterEvent) => void;
  commandTimeoutMs?: number;
  /** Application permission policy enforced by a Pi tool_call extension. */
  permissionMode?: PermissionMode;
  /** Host approval callback used by ask/auto/full policy decisions. */
  onPermissionRequest?: (input: PiPermissionRequest) => Promise<boolean>;
  /** Include TSUNAMI compatibility tools such as write_file in the Pi registry. */
  includeCompatibilityTools?: boolean;
  /** Disable all Pi tools for plan-only runs. */
  enableTools?: boolean;
  /** Additional system prompt text appended to Pi's built-in prompt. */
  systemPrompt?: string;
  /** Skill directories that Pi should load into its system prompt. */
  skillPaths?: string[];
  /**
   * Request-time context projection owned by TSUNAMI's smooth context mode.
   * When set, the adapter loads a generated Pi extension into the prepared
   * agent dir, keeps Pi's own automatic compaction disabled, and lets the
   * extension decide per request whether a projected context may be sent.
   * The state file is produced outside this adapter layer.
   */
  smoothProjection?: SmoothProjectionOptions;
}

export interface PiAvailability {
  available: boolean;
  entryPath?: string;
  reason?: string;
}

export interface PiMessageUpdateEvent {
  type: "message_update";
  assistantMessageEvent: PiJsonRecord;
  usage?: unknown;
  raw: PiJsonRecord;
}

export interface PiToolExecutionEvent {
  type: "tool_execution_start" | "tool_execution_update" | "tool_execution_end";
  toolCallId?: string;
  toolName?: string;
  args?: unknown;
  result?: unknown;
  partialResult?: unknown;
  isError?: boolean;
  raw: PiJsonRecord;
}

export interface PiAgentEndEvent {
  type: "agent_end";
  messages?: unknown;
  willRetry?: boolean;
  raw: PiJsonRecord;
}

export interface PiAgentSettledEvent {
  type: "agent_settled";
  raw: PiJsonRecord;
}

export interface PiOtherEvent {
  type: string;
  raw: PiJsonRecord;
}

export type PiAdapterEvent =
  | PiMessageUpdateEvent
  | PiToolExecutionEvent
  | PiAgentEndEvent
  | PiAgentSettledEvent
  | PiOtherEvent;

export interface PiRunOptions {
  message: string;
  images?: unknown[];
  timeoutMs?: number;
  /**
   * Maximum time with no Pi event before the run is failed closed. This is an
   * idle budget, not a total runtime cap, so a legitimately long task keeps
   * running as long as it reports progress. Paused while Pi waits for a human
   * approval, which is an unbounded wait by design.
   */
  idleTimeoutMs?: number;
  onEvent?: (event: PiAdapterEvent) => void;
}

export interface PiRunResult {
  available: boolean;
  accepted: boolean;
  settled: boolean;
  events: PiAdapterEvent[];
  assistantText: string;
  cancelled?: boolean;
  agentEnd?: PiAgentEndEvent;
  error?: string;
}

interface PendingResponse {
  resolve: (response: PiJsonRecord) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ActiveRun {
  events: PiAdapterEvent[];
  onEvent?: (event: PiAdapterEvent) => void;
  settled: Promise<PiAdapterEvent | PiProcessExitEvent>;
  resolveSettled: (event: PiAdapterEvent | PiProcessExitEvent) => void;
  aborted: boolean;
  /** Timestamp of the last Pi event, used by the idle watchdog. */
  lastActivity: number;
  /** Outstanding human approval prompts; the watchdog pauses while non-zero. */
  awaitingApproval: number;
}

interface PiProcessExitEvent {
  type: "process_exit";
  error: string;
}

interface PreparedAgentDir {
  path: string;
  owned: boolean;
}

const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
/**
 * Idle budget for a single Pi turn. Pi can keep its process alive without ever
 * emitting agent_settled; without this the host awaited that event forever,
 * which left the run stuck in "running" and blocked every later message in the
 * session until the host restarted.
 */
const DEFAULT_RUN_IDLE_TIMEOUT_MS = 10 * 60_000;
/** Upper bound on how often the watchdog re-checks the idle budget. */
const IDLE_WATCHDOG_TICK_MS = 5_000;
/** Floor for the watchdog tick, so a small budget cannot busy-poll. */
const IDLE_WATCHDOG_MIN_TICK_MS = 250;
const API_KEY_ENV = "TSUNAMI_PI_API_KEY";
const DEFAULT_PERMISSION_MODE: PermissionMode = "yolo";

/**
 * Resolve the Pi RPC entry point without starting a process.
 *
 * Source checkouts normally expose `packages/coding-agent/dist/rpc-entry.js`;
 * bundled builds put the same entry point under `dist/bundle/rpc-entry.js`.
 */
export function detectPiRpcEntry(
  piRoot = resolve(process.cwd(), "pi"),
): PiAvailability {
  const roots = [
    resolve(piRoot),
    resolve(piRoot, "packages", "coding-agent"),
    resolve(process.cwd(), "pi"),
    resolve(process.cwd()),
  ];
  const candidates: string[] = [];
  const addCandidate = (candidate: string): void => {
    const normalized = resolve(candidate);
    if (!candidates.includes(normalized)) candidates.push(normalized);
  };

  // A packaged Host must use its bundled Pi even when the UI was launched
  // from a checkout that happens to contain a sibling `pi/` directory. That
  // also keeps Pi's dependency graph and native modules inside the installer.
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string })
    .resourcesPath;
  if (resourcesPath) {
    addCandidate(
      join(resourcesPath, "upstream", "pi-coding-agent", "rpc-entry.js"),
    );
    addCandidate(
      join(
        resourcesPath,
        "upstream",
        "pi-coding-agent",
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
        reason: `Pi RPC entry not found. Checked: ${candidates.join(", ")}`,
      };
}

/**
 * A small, typed process adapter around Pi's real JSONL RPC mode.
 *
 * The adapter deliberately does not implement a second agent loop. Pi owns
 * model requests, tool execution, retries, session persistence, and settled
 * semantics; this class only handles process lifecycle and wire events.
 */
export class PiAdapter {
  private readonly options: PiAdapterOptions;
  private readonly availability: PiAvailability;
  private readonly pending = new Map<string, PendingResponse>();
  private readonly decoder = new StringDecoder("utf8");
  private stdoutBuffer = "";
  private process: ChildProcessWithoutNullStreams | undefined;
  private processExit: Promise<PiProcessExitEvent> | undefined;
  private resolveProcessExit: ((event: PiProcessExitEvent) => void) | undefined;
  private activeRun: ActiveRun | undefined;
  private sequence = 0;
  private disposed = false;
  private abortRequested = false;
  private preparedAgentDir: PreparedAgentDir | undefined;
  private autoCompactionDisabled = false;
  private smoothProjectionModule: Promise<SmoothProjectionModule> | undefined;
  private stderr = "";

  constructor(options: PiAdapterOptions) {
    this.options = {
      ...options,
      projectRoot: resolve(options.projectRoot),
      commandTimeoutMs: options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
      approveProject: options.approveProject ?? true,
      persistSession: options.persistSession ?? true,
    };
    this.availability = detectPiRpcEntry(options.piRoot);
  }

  get status(): PiAvailability {
    return this.availability;
  }

  get agentDir(): string | undefined {
    return this.preparedAgentDir?.path;
  }

  get stderrOutput(): string {
    return this.stderr;
  }

  async readOAuthCredential(): Promise<PiJsonRecord | undefined> {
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

  async run(options: PiRunOptions): Promise<PiRunResult> {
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
      return this.failedRun("Pi adapter has been disposed");
    }
    if (this.activeRun) {
      return this.failedRun("Pi is already processing a prompt");
    }

    try {
      await this.ensureStarted();
    } catch (error) {
      return this.failedRun(
        error instanceof Error ? error.message : String(error),
      );
    }

    if (this.abortRequested) {
      return {
        ...this.failedRun("Pi run cancelled before prompt acceptance"),
        cancelled: true,
      };
    }

    try {
      await this.disableAutoCompactionForSmoothProjection();
      // Fail closed before the prompt: Pi swallows extension refusals, so the
      // projection is proven usable here or the run does not start.
      await this.gateSmoothProjection(options);
    } catch (error) {
      return this.failedRun(
        error instanceof Error ? error.message : String(error),
      );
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
      if (response.success !== true) {
        const error =
          typeof response.error === "string"
            ? response.error
            : "Pi rejected the prompt";
        return this.finishRun(run, false, false, error);
      }

      // Fail closed when Pi goes silent: awaiting run.settled alone hung the
      // host forever whenever Pi kept its process alive without emitting
      // agent_settled.
      const watchdog = this.startIdleWatchdog(
        run,
        options.idleTimeoutMs ?? DEFAULT_RUN_IDLE_TIMEOUT_MS,
      );
      let settled: PiAdapterEvent | PiProcessExitEvent;
      try {
        settled = await Promise.race([
          run.settled,
          watchdog.expired,
          this.processExit ??
            Promise.resolve<PiProcessExitEvent>({
              type: "process_exit",
              error: "Pi exited",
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
    if (this.activeRun) this.activeRun.aborted = true;
    let acknowledged = false;
    try {
      await this.sendCommand({ type: "abort" }, timeoutMs);
      acknowledged = true;
    } catch {
      // If Pi cannot acknowledge the abort while a provider request is blocked,
      // terminate the worker. This closes the underlying HTTP connection and
      // prevents a cancelled run from retaining a live child indefinitely.
    }
    if (!acknowledged && child.exitCode === null) {
      child.kill();
    }
  }

  async getState(
    timeoutMs = this.options.commandTimeoutMs,
  ): Promise<PiJsonRecord | undefined> {
    if (!this.process || this.process.exitCode !== null) return undefined;
    const response = await this.sendCommand({ type: "get_state" }, timeoutMs);
    if (response.success !== true || !isRecord(response.data)) return undefined;
    return response.data;
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    const child = this.process;
    this.process = undefined;
    if (child && child.exitCode === null) {
      child.stdin.end();
      await new Promise<void>((resolvePromise) => {
        const timer = setTimeout(() => {
          child.kill();
          resolvePromise();
        }, 2_000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolvePromise();
        });
      });
    }
    this.rejectPending(new Error("Pi adapter disposed"));
    for (const waiter of this.activeRun ? [this.activeRun] : []) {
      waiter.resolveSettled({
        type: "process_exit",
        error: "Pi adapter disposed",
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
    if (this.process && this.process.exitCode === null) return;
    if (!this.availability.entryPath)
      throw new Error(
        this.availability.reason ?? "Pi RPC entry is unavailable",
      );
    const prepared = await this.prepareAgentDir();
    const sessionDir =
      this.options.sessionDir ?? join(prepared.path, "sessions");
    await mkdir(sessionDir, { recursive: true });

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...this.options.env,
      PI_CODING_AGENT_DIR: prepared.path,
      PI_OFFLINE: "1",
    };
    const packageDir = resolvePackageRoot(this.availability.entryPath);
    if (packageDir) env.PI_PACKAGE_DIR = packageDir;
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
    if (this.options.persistSession === false) args.push("--no-session");
    else args.push("--session-dir", sessionDir);
    if (this.options.sessionId)
      args.push("--session-id", this.options.sessionId);
    if (this.options.approveProject) args.push("--approve");
    if (this.options.enableTools === false) args.push("--no-tools");
    if (this.options.systemPrompt?.trim()) {
      args.push("--append-system-prompt", this.options.systemPrompt);
    }
    for (const skillPath of this.options.skillPaths ?? []) {
      if (skillPath.trim()) args.push("--skill", skillPath);
    }
    args.push("--extension", join(prepared.path, "tsunami-permissions.mjs"));
    if (this.smoothProjectionConfig()) {
      args.push(
        "--extension",
        join(prepared.path, SMOOTH_PROJECTION_EXTENSION_FILE),
      );
    }

    const child = spawn(nodePath, args, {
      cwd: this.options.projectRoot,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.process = child;
    // A restarted process has Pi's default compaction settings again.
    this.autoCompactionDisabled = false;
    this.processExit = new Promise<PiProcessExitEvent>((resolveExit) => {
      this.resolveProcessExit = resolveExit;
    });
    child.stdout.on("data", (chunk: Buffer) => this.consumeStdout(chunk));
    child.stdout.on("end", () => this.flushStdout());
    child.stderr.on("data", (chunk: Buffer) => {
      this.stderr += chunk.toString("utf8");
    });
    child.on("error", (error) =>
      this.handleProcessExit(`Pi process error: ${error.message}`),
    );
    child.on("exit", (code, signal) =>
      this.handleProcessExit(
        `Pi process exited (code=${code ?? "null"}, signal=${signal ?? "null"})`,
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
              `Pi exited during startup (code=${code ?? "null"}, signal=${signal ?? "null"})`,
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
      configured ?? (await mkdtemp(join(tmpdir(), "tsunami-pi-agent-")));
    await mkdir(directory, { recursive: true });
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
          this.options.includeCompatibilityTools ?? false,
      }),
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
   * fails the run instead of quietly falling back to Pi's own context handling,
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
   * Smooth projection replaces Pi's own compaction, so Pi must not compact the
   * transcript behind the extension's back. The RPC is sent once per Pi
   * process, before its first prompt, and the run is refused when Pi cannot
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
        "Pi did not confirm set_auto_compaction(false); smooth projection requires Pi's own automatic compaction to stay disabled",
      );
    this.autoCompactionDisabled = true;
  }

  /**
   * Preflight the smooth projection before the prompt is sent.
   *
   * The generated extension evaluates the same rules, but Pi swallows
   * extension results: a refused projection simply leaves Pi on its own
   * transcript, which in a smooth session means an unsummarized and unbounded
   * request. The evaluation therefore runs here too, against Pi's own
   * transcript, and anything other than a usable projection fails the run
   * closed instead of silently degrading.
   */
  private async gateSmoothProjection(options: PiRunOptions): Promise<void> {
    const config = this.smoothProjectionConfig();
    if (!config) return;
    const verdict = await this.evaluateSmoothProjectionVerdict(options);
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
    // Nothing is projected, so Pi's own transcript would be sent: it has to fit.
    if (verdict.estimatedTokens > verdict.budgetTokens)
      throw new Error(
        `smooth context refused: ${verdict.status} with an estimated ${verdict.estimatedTokens} tokens against an input budget of ${verdict.budgetTokens}; Pi's own context does not fit` +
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
   * is not configured or no Pi process is live: without a transcript there is
   * nothing to evaluate.
   */
  async preflightSmoothProjection(
    options: PiRunOptions,
  ): Promise<SmoothProjectionVerdict | undefined> {
    if (!this.smoothProjectionConfig()) return undefined;
    if (!this.process || this.process.exitCode !== null) return undefined;
    return this.evaluateSmoothProjectionVerdict(options);
  }

  private async evaluateSmoothProjectionVerdict(
    options: PiRunOptions,
  ): Promise<SmoothProjectionVerdict> {
    const extension = await this.loadSmoothProjectionModule();
    const evaluate = extension.evaluateSmoothProjection;
    if (typeof evaluate !== "function")
      throw new Error(
        "the smooth projection extension does not expose evaluateSmoothProjection",
      );
    const transcript = await this.fetchPiTranscript();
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

  private async fetchPiTranscript(): Promise<unknown[]> {
    const response = await this.sendCommand({ type: "get_messages" });
    const data = response.data;
    if (
      response.success !== true ||
      !isRecord(data) ||
      !Array.isArray(data.messages)
    )
      throw new Error(
        "Pi did not return its transcript for the smooth projection preflight",
      );
    return data.messages;
  }

  private modelsJson(): PiJsonRecord {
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
    const modelDefinition: PiJsonRecord = {
      id: model.modelId,
      name: model.modelName ?? model.modelId,
      api,
      baseUrl: model.baseUrl,
      reasoning: model.reasoning ?? false,
      input: model.input ?? ["text"],
      contextWindow: model.contextWindow ?? 128_000,
      maxTokens: model.maxTokens ?? 16_384,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      ...(model.compat ? { compat: model.compat } : {}),
    };
    const providerDefinition: PiJsonRecord = {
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
    onEvent?: (event: PiAdapterEvent) => void,
  ): ActiveRun {
    let resolveSettled: (event: PiAdapterEvent | PiProcessExitEvent) => void =
      () => {};
    const settled = new Promise<PiAdapterEvent | PiProcessExitEvent>(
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
      lastActivity: Date.now(),
      awaitingApproval: 0,
    };
    this.activeRun = run;
    return run;
  }

  /**
   * Resolve once the run has produced no event for idleTimeoutMs. The clock is
   * suspended while Pi waits on a human approval, so an operator thinking it
   * over never trips the budget.
   */
  private startIdleWatchdog(
    run: ActiveRun,
    idleTimeoutMs: number,
  ): { expired: Promise<PiProcessExitEvent>; cancel: () => void } {
    if (!Number.isFinite(idleTimeoutMs) || idleTimeoutMs <= 0)
      return {
        expired: new Promise<PiProcessExitEvent>(() => {}),
        cancel: () => {},
      };
    // Scale the tick to the budget: a coarse fixed interval overshoots a short
    // budget by whole multiples of itself, which makes the deadline imprecise.
    const tick = Math.max(
      IDLE_WATCHDOG_MIN_TICK_MS,
      Math.min(IDLE_WATCHDOG_TICK_MS, Math.floor(idleTimeoutMs / 4)),
    );
    let timer: ReturnType<typeof setInterval> | undefined;
    const expired = new Promise<PiProcessExitEvent>((resolvePromise) => {
      timer = setInterval(() => {
        if (run.awaitingApproval > 0) {
          run.lastActivity = Date.now();
          return;
        }
        if (Date.now() - run.lastActivity < idleTimeoutMs) return;
        resolvePromise({
          type: "process_exit",
          error: `Pi produced no activity for ${Math.round(
            idleTimeoutMs / 1000,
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
  ): PiRunResult {
    const detectedError = error ?? extractPiRunError(run.events);
    const agentEnd = [...run.events]
      .reverse()
      .find((event): event is PiAgentEndEvent => event.type === "agent_end");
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

  private failedRun(error: string): PiRunResult {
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
    command: PiJsonRecord,
    timeoutMs = this.options.commandTimeoutMs,
  ): Promise<PiJsonRecord> {
    const child = this.process;
    if (!child || child.exitCode !== null || !child.stdin.writable)
      throw new Error("Pi RPC process is not running");
    const id = `tsunami_${++this.sequence}`;
    const fullCommand = { ...command, id };
    return new Promise<PiJsonRecord>((resolveResponse, rejectResponse) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectResponse(
          new Error(
            `Timed out waiting for Pi RPC response to ${String(command.type)}`,
          ),
        );
      }, timeoutMs);
      this.pending.set(id, {
        resolve: resolveResponse,
        reject: rejectResponse,
        timer,
      });
      try {
        child.stdin.write(`${JSON.stringify(fullCommand)}\n`);
      } catch (error) {
        clearTimeout(timer);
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
      // Any event is progress: the idle budget only elapses when Pi goes
      // completely silent.
      this.activeRun.lastActivity = Date.now();
    }
    this.options.onEvent?.(event);
    this.activeRun?.onEvent?.(event);
    if (event.type === "agent_settled") this.activeRun?.resolveSettled(event);
  }

  private async handleExtensionUiRequest(request: PiJsonRecord): Promise<void> {
    if (typeof request.id !== "string") return;
    if (request.method !== "confirm") {
      if (request.method === "notify") {
        this.options.onEvent?.({
          type: "extension_ui_request",
          raw: request,
        });
      }
      return;
    }
    const message =
      typeof request.message === "string"
        ? request.message
        : typeof request.title === "string"
          ? request.title
          : "Pi requests permission to run a tool.";
    let confirmed = false;
    let permission: PiPermissionRequest = {
      tool: typeof request.tool === "string" ? request.tool : "pi.tool",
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

  private writeRpc(command: PiJsonRecord): void {
    const child = this.process;
    if (!child || child.exitCode !== null || !child.stdin.writable) return;
    try {
      child.stdin.write(`${JSON.stringify(command)}\n`);
    } catch {
      // Process teardown races with an outstanding UI request are terminal.
    }
  }

  private handleProcessExit(message: string): void {
    const event: PiProcessExitEvent = {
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

function normalizeEvent(raw: PiJsonRecord): PiAdapterEvent {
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

function extractAssistantText(events: readonly PiAdapterEvent[]): string {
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
          (block): block is PiJsonRecord =>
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
      (event): event is PiMessageUpdateEvent => event.type === "message_update",
    )
    .map((event) => event.assistantMessageEvent)
    .filter(
      (event) => event.type === "text_delta" && typeof event.delta === "string",
    )
    .map((event) => String(event.delta))
    .join("");
}

/** Pi can accept a prompt and still settle after a provider error. Surface
 * that terminal error so the host cannot record an empty failed turn as a
 * successful run. */
function extractPiRunError(
  events: readonly PiAdapterEvent[],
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
  }
  return undefined;
}

function isRecord(value: unknown): value is PiJsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isProcessExitEvent(
  value: PiAdapterEvent | PiProcessExitEvent,
): value is PiProcessExitEvent {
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
}

/**
 * Build a small Pi extension instead of wrapping Pi's tools in a second loop.
 * The hook executes in Pi's process, so blocked calls never reach the tool
 * implementation. Ask/auto/full decisions are sent back through Pi's own RPC
 * extension UI channel and resolved by the host callback.
 */
function buildPermissionExtension(options: PermissionExtensionOptions): string {
  const root = JSON.stringify(options.projectRoot);
  const mode = JSON.stringify(options.permissionMode);
  const aliases = options.includeCompatibilityTools
    ? compatibilityToolsSource()
    : "";
  return `import { promises as fs } from "node:fs";
import path from "node:path";

const ROOT = ${root};
const MODE = ${mode};

function inside(value) {
  if (typeof value !== "string" || value.length === 0) return true;
  const absolute = path.resolve(ROOT, value);
  const relative = path.relative(ROOT, absolute);
  return relative === "" || (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative));
}

function dangerousCommand(value) {
  if (typeof value !== "string") return false;
  return /(^|[;&|])(\s*)(rm|rmdir|del|format|shutdown|taskkill)\\b/i.test(value)
    || /git\\s+(push|reset|clean|checkout|restore)\\b/i.test(value)
    || /(?:npm|pnpm|yarn|pip|cargo)\\s+(install|publish)\\b/i.test(value)
    || /\\b(remove-item|stop-computer|invoke-webrequest)\\b/i.test(value);
}

function decision(event) {
  const name = typeof event.toolName === "string" ? event.toolName : "unknown";
  const input = event.input && typeof event.input === "object" ? event.input : {};
  const pathValue = input.path ?? input.filePath ?? input.target;
  const outside = ["read", "write", "edit", "grep", "find", "ls", "read_file", "write_file", "list_files", "search_files"]
    .includes(name) && !inside(pathValue);
  const command = input.command ?? input.cmd;
  const dangerous = (name === "bash" || name === "powershell" || name === "run_command") && dangerousCommand(command);
  const mutating = ["write", "edit", "bash", "powershell", "write_file", "run_command"].includes(name);
  const needsApproval = MODE === "ask" ? mutating || outside : MODE === "auto" ? dangerous || outside : MODE === "full" ? dangerous || outside : false;
  const risk = outside ? "The target is outside the project root." : dangerous ? "The command may have destructive or external side effects." : "The agent requested a mutating operation.";
  return { needsApproval, risk, name, input };
}

export default function tsunamiPermissionExtension(pi) {
  pi.on("tool_call", async (event, ctx) => {
    const current = decision(event);
    if (!current.needsApproval) return;
    if (!ctx.hasUI) return { block: true, terminate: true, reason: "TSUNAMI cannot approve this operation while the UI is unavailable." };
    const request = JSON.stringify({ tool: current.name, args: current.input, risk: current.risk });
    const approved = await ctx.ui.confirm("TSUNAMI permission", request);
    if (!approved) return { block: true, terminate: MODE === "ask", reason: "TSUNAMI permission was denied." };
  });

${aliases}
}
`;
}

function compatibilityToolsSource(): string {
  return `
function result(text, details) {
  return { content: [{ type: "text", text: String(text) }], details };
}

function safeTarget(value) {
  const absolute = path.resolve(ROOT, String(value ?? ""));
  const relative = path.relative(ROOT, absolute);
  if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) throw new Error("Path is outside the project root");
  return absolute;
}

pi.registerTool({
  name: "write_file",
  label: "Write file",
  description: "Write UTF-8 content to a file in the project.",
  parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
  async execute(_id, params) {
    const target = safeTarget(params.path);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, String(params.content), "utf8");
    return result("Wrote " + path.relative(ROOT, target));
  },
});

pi.registerTool({
  name: "read_file",
  label: "Read file",
  description: "Read a UTF-8 text file from the project.",
  parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  async execute(_id, params) {
    const target = safeTarget(params.path);
    return result(await fs.readFile(target, "utf8"));
  },
});

pi.registerTool({
  name: "run_command",
  label: "Run command",
  description: "Run a command in the project working directory.",
  parameters: { type: "object", properties: { command: { type: "string" }, timeoutMs: { type: "number" } }, required: ["command"] },
  async execute(_id, params, signal, _onUpdate, ctx) {
    const command = String(params.command);
    const executable = process.platform === "win32" ? "powershell.exe" : "sh";
    const args = process.platform === "win32" ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command] : ["-lc", command];
    const executed = await ctx.exec(executable, args, { cwd: ROOT, signal, timeout: Number(params.timeoutMs ?? 120000) });
    return result((executed.stdout + executed.stderr).trim() || "(no output)", { exitCode: executed.code });
  },
});

pi.registerTool({
  name: "git_status",
  label: "Git status",
  description: "Show the current Git status.",
  parameters: { type: "object", properties: {} },
  async execute(_id, _params, signal, _onUpdate, ctx) {
    const executable = process.platform === "win32" ? "powershell.exe" : "sh";
    const args = process.platform === "win32" ? ["-NoProfile", "-NonInteractive", "-Command", "git status --short --branch"] : ["-lc", "git status --short --branch"];
    const executed = await ctx.exec(executable, args, { cwd: ROOT, signal, timeout: 30000 });
    return result((executed.stdout + executed.stderr).trim() || "(clean)", { exitCode: executed.code });
  },
});

pi.registerTool({
  name: "git_diff",
  label: "Git diff",
  description: "Show the current Git diff.",
  parameters: { type: "object", properties: { staged: { type: "boolean" } } },
  async execute(_id, params, signal, _onUpdate, ctx) {
    const command = params.staged ? "git diff --cached" : "git diff";
    const executable = process.platform === "win32" ? "powershell.exe" : "sh";
    const args = process.platform === "win32" ? ["-NoProfile", "-NonInteractive", "-Command", command] : ["-lc", command];
    const executed = await ctx.exec(executable, args, { cwd: ROOT, signal, timeout: 30000 });
    return result((executed.stdout + executed.stderr).trim() || "(no changes)", { exitCode: executed.code });
  },
});
`;
}

function pathSeparator(): string {
  return process.platform === "win32" ? "\\" : "/";
}
