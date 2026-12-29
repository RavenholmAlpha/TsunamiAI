import path from "node:path";
import type {
  AgentMode,
  EngineThinkingLevel,
  PermissionMode,
  ProviderConfig,
  RunEvent,
  RunSummary,
  Session,
} from "../shared/contracts.js";
import {
  contextWindowOf,
  normalizeThinkingLevel,
} from "../shared/contracts.js";
import { explainProviderError } from "../shared/provider-error.js";
import type { SciSolveReport } from "../shared/sci-report-contracts.js";
import {
  AttachmentService,
  type ImageBlock,
  resolveMessageImages,
} from "./attachments.js";
import {
  EngineAdapter,
  type EngineAdapterEvent,
  type EngineAitlGuardOptions,
  type EngineToolExecutionEvent,
} from "./engine-adapter.js";
import {
  resolveExecutionConfig,
  validateExecutionConfig,
} from "./execution-config.js";
import { captureRunBaseline, collectRunChanges, GitService } from "./git.js";
import { sessionGoalId, startBudgetProxy } from "./goal-budget.js";
import { getInteractions } from "./interactions.js";
import {
  composeToolProviders,
  type McpAgentToolProvider,
  startMcpToolEndpoint,
} from "./mcp-tool-source.js";
import {
  CODEX_CREDENTIAL_REF,
  CodexOAuthBridge,
  type OAuthCredential,
} from "./oauth-bridge.js";
import {
  backoffDelayMs,
  classifyProviderError,
  DEFAULT_RETRY_POLICY,
  type RetryPolicy,
  retryAfterMs,
  sleep,
} from "./retry-policy.js";
import { isSciTool, type SciToolTier } from "./sci/sci-policy.js";
import {
  type ContinuedSolveReport,
  continueSolveReport,
  conversationReport,
  createGroundedSolveReport,
  endSolveReport,
  extractSolveQueries,
  formatAutoGroundPromptContext,
  formatNoReportNote,
  formatPhase0RoutePromptContext,
  reconcileSolveReportAfterRun,
  reportBeforeRun,
} from "./sci/sci-report-store.js";
import type { SciRuntimeManager } from "./sci/sci-runtime.js";
import { createSciToolProvider, type SciToolContext } from "./sci/sci-tools.js";
import type { SecretStore } from "./secrets.js";
import { knowsUserMessage } from "./session-fork.js";
import type { SkillsManager } from "./skills.js";
import type { SmoothContextController } from "./smooth-context.js";
import { brokenOff, canonicalToolArgs, type RuntimeStore } from "./store.js";
import type { SubagentService } from "./subagent-service.js";
import { createSubagentToolProvider } from "./subagent-tools.js";
import { buildSystemPrompt } from "./system-prompt.js";
import { findVaultEntrypoint, type VaultAdapter } from "./vault-adapter.js";
import {
  parseVaultToolsConfig,
  type VaultToolsConfig,
  vaultToolsPrompt,
} from "./vault-tools.js";
import {
  captureWorkspaceSnapshot,
  computeWorkspaceDigest,
  diffWorkspaceSnapshots,
} from "./workspace-digest.js";
import { parentProjectIdFromRoot } from "./workstations.js";

export type AgentEventSink = (event: RunEvent) => void;
/** Per-run restrictions layered on top of the mode, e.g. for sub-agents or AITL tiers. */
export interface RunOverrides {
  readOnly?: boolean;
  allowedTools?: readonly string[];
  /** Optional AITL L0 guard (RBAC write-ban, path leases, shell guard, CoW snapshot hook). */
  aitlGuard?: EngineAitlGuardOptions;
  /** Optional tier-restricted AITL blackboard tool provider (not serialized to SQLite). */
  aitlTools?: McpAgentToolProvider;
  /** Optional working directory override (e.g. Team-Worktree mode). */
  cwdOverride?: string;
  /** Optional async observer for AITL L1 tool_execution_end funnel. */
  onToolExecutionEnd?: (event: {
    runId: string;
    sessionId: string;
    toolCallId?: string;
    toolName: string;
    args?: unknown;
    resultText: string;
    isError: boolean;
  }) => void;
  /** Optional hook invoked when a run settles with assistant text (AITL turn-stopping guard). */
  onTurnSettled?: (event: {
    runId: string;
    sessionId: string;
    assistantText: string;
  }) => void;
  /** Optional hook invoked once when a run reaches a terminal state (including failed/cancelled/interrupted). */
  onRunEnded?: (event: {
    runId: string;
    sessionId: string;
    status: "succeeded" | "failed" | "cancelled" | "interrupted";
    assistantText?: string;
    error?: string;
    usage?: RunEndedUsage;
  }) => void;
}

export interface RunEndedUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  totalTokens?: number;
}

export interface ApprovalRequest {
  tool: string;
  args: Record<string, unknown>;
  risk: string;
}

/** What a run is given that goes on after its Host was lost. */
interface ResumedRun {
  /** Takes the place of its message if the Engine knows that already. */
  prompt: string;
  attachmentIds: string[];
  note?: string;
}

export class AgentEngine {
  private static readonly owners = new WeakMap<
    RuntimeStore,
    Set<AgentEngine>
  >();
  private static readonly closing = new WeakSet<RuntimeStore>();
  private readonly aborts = new Map<string, Promise<void>>();
  private readonly settlementErrors: unknown[] = [];

  static stopAdmission(store: RuntimeStore): void {
    AgentEngine.closing.add(store);
  }
  static async drainStore(store: RuntimeStore): Promise<void> {
    AgentEngine.stopAdmission(store);
    const errors: unknown[] = [];
    while (AgentEngine.owners.get(store)?.size) {
      const engines = [...AgentEngine.owners.get(store)!];
      const results = await Promise.allSettled(
        engines.map((engine) => engine.shutdown()),
      );
      for (const result of results)
        if (result.status === "rejected") errors.push(result.reason);
    }
    if (errors.length)
      throw new AggregateError(errors, "Agent execution cleanup failed");
  }

  async settled(): Promise<void> {
    await Promise.allSettled([
      ...this.executions.values(),
      ...this.aborts.values(),
    ]);
    if (this.settlementErrors.length)
      throw new AggregateError(
        this.settlementErrors,
        "Run finalization failed",
      );
  }

  private async shutdown(): Promise<void> {
    try {
      const results = await Promise.allSettled(
        [...this.executions.keys()].map((id) => this.abort(id)),
      );
      await this.settled();
      const failures = results.filter(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      );
      if (failures.length)
        throw new AggregateError(
          failures.map((result) => result.reason),
          "Cancellation failed",
        );
    } finally {
      AgentEngine.owners.get(this.store)?.delete(this);
    }
  }

  private releaseOwnership(): void {
    if (
      this.executions.size ||
      this.aborts.size ||
      this.settlementErrors.length
    )
      return;
    AgentEngine.owners.get(this.store)?.delete(this);
  }
  private readonly executionVersions = new Map<string, string | undefined>();
  private readonly toolStarts = new Map<
    string,
    {
      args: Record<string, unknown>;
      tool: string;
      startedAt: string;
      digest: Promise<string | undefined>;
      executionBaseline?: string;
      ended?: boolean;
    }
  >();
  private readonly toolEvidenceTasks = new Set<Promise<void>>();
  private readonly toolEvidenceErrors: unknown[] = [];
  private async drainToolEvidence(): Promise<void> {
    while (this.toolEvidenceTasks.size)
      await Promise.allSettled([...this.toolEvidenceTasks]);
    if (this.toolEvidenceErrors.length)
      throw new AggregateError(
        this.toolEvidenceErrors.splice(0),
        "Tool evidence persistence failed",
      );
  }
  private readonly controllers = new Map<string, AbortController>();
  private readonly runOverrides = new Map<string, RunOverrides>();
  private readonly adapters = new Map<string, EngineAdapter>();
  private readonly executions = new Map<string, Promise<void>>();
  private readonly cancelledRuns = new Set<string>();
  private readonly changeFinalizers = new Map<string, () => Promise<void>>();
  private readonly ignoredRuns = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly oauth: CodexOAuthBridge;
  private readonly localOAuthBridges = new Map<string, CodexOAuthBridge>();
  private mcpTools?: McpAgentToolProvider;
  private sciRuntime?: SciRuntimeManager;
  private getGlobalKbRoot?: () => string;
  private embeddingApiKeyResolver?: (
    projectRoot: string,
    profileId?: string,
  ) => Promise<string | undefined>;
  private subagents?: SubagentService;
  /** Backoff for transient provider failures; tests shorten the delays. */
  retryPolicy: RetryPolicy = DEFAULT_RETRY_POLICY;
  private readonly git = new GitService();
  private readonly approval: (
    input: ApprovalRequest & { runId: string; sessionId: string },
  ) => Promise<boolean>;

  constructor(
    private readonly store: RuntimeStore,
    private readonly secrets: SecretStore,
    private readonly vault: VaultAdapter,
    private readonly skills: SkillsManager,
    approval: (
      input: ApprovalRequest & { runId: string; sessionId: string },
    ) => Promise<boolean>,
    private readonly emit: AgentEventSink,
    private readonly dataDir = ".runtime",
    oauth?: CodexOAuthBridge,
    private readonly smooth?: SmoothContextController,
    private readonly vaultToolsConfig: VaultToolsConfig = parseVaultToolsConfig(
      undefined,
    ),
    private readonly oauthBridgeProvider?: (
      credentialRef?: string,
    ) => CodexOAuthBridge,
  ) {
    this.approval = approval;
    this.oauth =
      oauth ??
      oauthBridgeProvider?.(CODEX_CREDENTIAL_REF) ??
      new CodexOAuthBridge({ secretStore: secrets });
  }

  /** Offer the Host's connected MCP tools to the agent on later runs. */
  setMcpTools(provider: McpAgentToolProvider | undefined): void {
    this.mcpTools = provider;
  }

  /** Offer model-facing sub-agent tools on later runs. */
  setSubagents(service: SubagentService | undefined): void {
    this.subagents = service;
  }

  /** Offer the Host's built-in Python scientific computing & literature kernel to the agent. */
  setSciRuntime(
    runtime: SciRuntimeManager | undefined,
    getGlobalKbRoot?: () => string,
    embeddingApiKeyResolver?: (
      projectRoot: string,
      profileId?: string,
    ) => Promise<string | undefined>,
  ): void {
    this.sciRuntime = runtime;
    this.getGlobalKbRoot = getGlobalKbRoot;
    this.embeddingApiKeyResolver = embeddingApiKeyResolver;
  }

  private async resolveEmbeddingApiKey(
    cwd: string,
    profileId?: string,
  ): Promise<string | undefined> {
    if (!profileId || !this.embeddingApiKeyResolver) return undefined;
    const globalKbRoot = this.resolveGlobalKbRoot();
    return (
      (globalKbRoot
        ? await this.embeddingApiKeyResolver(globalKbRoot, profileId)
        : undefined) ?? (await this.embeddingApiKeyResolver(cwd, profileId))
    );
  }

  private resolveOAuthBridge(credentialRef?: string): CodexOAuthBridge {
    const ref = credentialRef || CODEX_CREDENTIAL_REF;
    if (this.oauthBridgeProvider) return this.oauthBridgeProvider(ref);
    if (ref === CODEX_CREDENTIAL_REF) return this.oauth;
    let bridge = this.localOAuthBridges.get(ref);
    if (!bridge) {
      bridge = new CodexOAuthBridge({
        secretStore: this.secrets,
        credentialRef: ref,
      });
      this.localOAuthBridges.set(ref, bridge);
    }
    return bridge;
  }

  /**
   * Deliver an in-flight Tier-1 Supervisor steering prompt to a live Engine
   * process via its native `steer` RPC (zero modifications to engine/).
   */
  async steerRun(runId: string, message: string): Promise<boolean> {
    const adapter = this.adapters.get(runId);
    if (!adapter) return false;
    try {
      return await adapter.steer(message);
    } catch {
      return false;
    }
  }

  /** Read structured Engine session entries for a live run (used to record t_bif entry IDs). */
  async getRunEngineEntries(
    runId: string,
    since?: string,
  ): Promise<Record<string, unknown>[]> {
    const adapter = this.adapters.get(runId);
    if (!adapter) return [];
    try {
      return await adapter.getEntries(since);
    } catch {
      return [];
    }
  }

  private resolveGlobalKbRoot(): string | undefined {
    if (this.getGlobalKbRoot) return this.getGlobalKbRoot();
    const configured = this.store.getSettings().sciGlobalKbPath?.trim();
    if (configured) return configured;
    return this.dataDir ? path.join(this.dataDir, "sci-global-kb") : undefined;
  }

  start(
    sessionId: string,
    prompt: string,
    mode: AgentMode,
    permissionMode: PermissionMode,
    providerId?: string,
    attachments?: { images: ImageBlock[]; attachmentIds: string[] },
    overrides?: RunOverrides,
    /** Records what the caller keeps of the run; if it throws, the run does not start. */
    record?: (runId: string) => void,
  ): RunSummary {
    if (AgentEngine.closing.has(this.store))
      throw new Error("Runtime Host is stopping");
    const session = this.store.getSession(sessionId);
    if (!session) throw new Error("Session not found");
    const project = this.store
      .listProjects()
      .find((candidate) => candidate.id === session.projectId);
    if (!project) throw new Error("Project not found");
    const effectiveConfig = resolveExecutionConfig(this.store, project.id, {
      permissionMode,
      providerId,
      parentSessionId: session.parentSessionId,
    });
    permissionMode = effectiveConfig.permissionMode;
    providerId = effectiveConfig.providerId;
    const providers = this.store.listProviders();
    const provider = providerId
      ? providers.find(
          (candidate) => candidate.id === providerId && candidate.enabled,
        )
      : providers.find((candidate) => candidate.enabled);
    if (providerId && !provider)
      throw new Error("Selected model provider is unavailable");
    // Recorded as a whole or not at all: a run that nothing works on blocks its session.
    const run = this.store.db
      .transaction(() => {
        const userMessage = this.store.addMessage(sessionId, "user", prompt);
        if (attachments?.attachmentIds.length)
          this.store.linkMessageAttachments(
            userMessage.id,
            attachments.attachmentIds,
          );
        const queued = this.store.createRun(
          sessionId,
          provider?.id,
          provider?.modelId,
          userMessage.id,
        );
        const persistedOverrides: RunOverrides | undefined = overrides
          ? {
              ...(overrides.readOnly !== undefined
                ? { readOnly: overrides.readOnly }
                : {}),
              ...(overrides.allowedTools
                ? { allowedTools: [...overrides.allowedTools] }
                : {}),
              ...(overrides.aitlGuard
                ? { aitlGuard: overrides.aitlGuard }
                : {}),
              ...(overrides.cwdOverride
                ? { cwdOverride: overrides.cwdOverride }
                : {}),
            }
          : undefined;
        this.store.setRunConfig(queued.id, {
          effectiveConfig,
          mode,
          permissionMode,
          ...(provider ? { providerId: provider.id } : {}),
          ...(persistedOverrides ? { overrides: persistedOverrides } : {}),
        });
        record?.(queued.id);
        return queued;
      })
      .immediate();
    this.runOverrides.set(run.id, overrides ?? {});
    return this.launch(
      run,
      session,
      project,
      prompt,
      mode,
      permissionMode,
      provider,
      attachments?.images ?? [],
    );
  }

  /**
   * Continue an interrupted run in its existing Engine session. Engine reloads the
   * persisted transcript by session id, so the agent sees everything it did
   * before the crash; if its message is not there yet, the run is given it again.
   * `allowUnknown` must only be set after the user confirmed
   * how a tool call with an uncertain outcome should be treated.
   */
  resume(
    runId: string,
    options: { allowUnknown?: boolean; note?: string } = {},
  ): RunSummary {
    if (AgentEngine.closing.has(this.store))
      throw new Error("Runtime Host is stopping");
    const previous = this.store.getRun(runId);
    if (!previous) throw new Error("Run not found");
    const config = this.store.getRunConfig(runId);
    if (!config) throw new Error("Run has no saved launch config to resume");
    if (config.effectiveConfig)
      validateExecutionConfig(this.store, config.effectiveConfig);
    const session = this.store.getSession(previous.sessionId);
    if (!session) throw new Error("Session not found");
    const project = this.store
      .listProjects()
      .find((candidate) => candidate.id === session.projectId);
    if (!project) throw new Error("Project not found");
    const effectiveConfig = resolveExecutionConfig(this.store, project.id, {
      permissionMode: config.permissionMode,
      providerId: config.providerId,
      executionMode: config.effectiveConfig?.executionMode,
      parentSessionId: session.parentSessionId,
    });
    const provider = this.store
      .listProviders()
      .find(
        (candidate) =>
          candidate.enabled &&
          (config.providerId ? candidate.id === config.providerId : true),
      );
    if (!provider) throw new Error("The run's model provider is unavailable");
    // As a whole, like a start: a run that cannot be resumed now can be resumed later.
    const resumed = this.store.db
      .transaction(() => {
        if (!this.store.reopenRun(runId, options.allowUnknown === true))
          throw new Error(
            `Run cannot be resumed from status ${previous.status}`,
          );
        this.store.setRunConfig(runId, {
          ...config,
          permissionMode: effectiveConfig.permissionMode,
          effectiveConfig,
        });
        return this.store.emit({
          type: "run.resumed",
          projectId: project.id,
          sessionId: session.id,
          runId,
          payload: { allowUnknown: options.allowUnknown === true },
        });
      })
      .immediate();
    this.emit(resumed);
    // Runs of earlier versions have them only in the record of their sub-agent.
    const overrides: RunOverrides =
      config.overrides ?? this.subagents?.forSession(session.id) ?? {};
    this.runOverrides.set(runId, overrides);
    const run = this.store.getRun(runId) as RunSummary;
    const message = this.store
      .listMessages(session.id)
      .find(({ id }) => id === run.userMessageId);
    const prompt = [
      "The previous run of this task was interrupted (the host stopped before it finished).",
      "Review the conversation so far, check the current state of the workspace, and continue from where you left off.",
      "Do not repeat steps that already completed.",
      options.note ?? "",
    ]
      .filter(Boolean)
      .join(" ");
    return this.launch(
      run,
      session,
      project,
      message?.text ?? prompt,
      config.mode as AgentMode,
      effectiveConfig.permissionMode,
      provider,
      [],
      message && {
        prompt,
        attachmentIds: (message.attachments ?? []).map(({ id }) => id),
        note: options.note,
      },
    );
  }

  private launch(
    run: RunSummary,
    session: Session,
    project: { id: string; rootPath: string },
    prompt: string,
    mode: AgentMode,
    permissionMode: PermissionMode,
    provider: ProviderConfig | undefined,
    images: ImageBlock[],
    resumed?: ResumedRun,
  ): RunSummary {
    const owners = AgentEngine.owners.get(this.store) ?? new Set<AgentEngine>();
    owners.add(this);
    AgentEngine.owners.set(this.store, owners);
    const sessionId = session.id;
    const effectiveCwd =
      this.runOverrides.get(run.id)?.cwdOverride ?? project.rootPath;
    let runEndedNotified = false;
    let latestUsage: RunEndedUsage | undefined;
    const notifyRunEnded = (
      status: "succeeded" | "failed" | "cancelled" | "interrupted",
      extra?: {
        assistantText?: string;
        error?: string;
        usage?: RunEndedUsage;
      },
    ) => {
      if (runEndedNotified) return;
      runEndedNotified = true;
      const usage = extra?.usage ?? latestUsage;
      try {
        this.runOverrides.get(run.id)?.onRunEnded?.({
          runId: run.id,
          sessionId,
          status,
          ...(extra?.assistantText !== undefined
            ? { assistantText: extra.assistantText }
            : {}),
          ...(extra?.error !== undefined ? { error: extra.error } : {}),
          ...(usage !== undefined ? { usage } : {}),
        });
      } catch {
        // Observer failures must not corrupt run settlement.
      }
    };
    // A resumed run reuses its id; stop ignoring events from its earlier end.
    const ignored = this.ignoredRuns.get(run.id);
    if (ignored) clearTimeout(ignored);
    this.ignoredRuns.delete(run.id);
    this.controllers.set(run.id, new AbortController());
    const gitBaseline = captureRunBaseline(effectiveCwd, this.git).catch(
      () => undefined,
    );
    const baseline = gitBaseline
      .then(
        (gitTree) => gitTree ?? computeWorkspaceDigest(effectiveCwd, this.git),
      )
      .catch(() => computeWorkspaceDigest(effectiveCwd, this.git));
    const fsBaseline = gitBaseline.then((gitTree) =>
      gitTree ? undefined : captureWorkspaceSnapshot(effectiveCwd),
    );
    let changesPromise: Promise<void> | undefined;
    const finishChanges = () => {
      changesPromise ??= (async () => {
        const gitTree = await gitBaseline;
        const changes = gitTree
          ? await collectRunChanges(effectiveCwd, gitTree, this.git).catch(
              () => [],
            )
          : await (async () => {
              const before = await fsBaseline;
              if (!before) return [];
              const after = await captureWorkspaceSnapshot(effectiveCwd);
              return diffWorkspaceSnapshots(before, after);
            })().catch(() => []);
        this.store.recordRunChanges(run.id, changes);
        this.emit(
          this.store.emit({
            type: "run.changes",
            projectId: project.id,
            sessionId,
            runId: run.id,
            payload: { changes },
          }),
        );
      })();
      return changesPromise;
    };
    this.changeFinalizers.set(run.id, finishChanges);
    // Part of the execution, so that an error here ends the run like any other.
    const queue = async () => {
      this.store.setSessionMode(sessionId, mode);
      this.fire({
        type: "run.queued",
        projectId: project.id,
        sessionId,
        runId: run.id,
        payload: { mode, permissionMode },
      });
    };
    const endAfterError = (error: unknown) => {
      if (this.cancelledRuns.has(run.id)) {
        this.store.updateRun(run.id, "cancelled");
        this.store.setSessionStatus(sessionId, "cancelled");
        this.controllers.delete(run.id);
        this.adapters.delete(run.id);
        this.cancelledRuns.delete(run.id);
        notifyRunEnded("cancelled");
        return;
      }
      const message = this.describeEnding(error);
      // A run already recorded as succeeded stays succeeded: a failing
      // bookkeeping step after the answer must not flip it (sub-agent callers
      // have already read the result as a success).
      const ended = this.store.getRun(run.id);
      if (ended?.status === "succeeded") {
        this.fire({
          type: "run.post_success_error",
          projectId: project.id,
          sessionId,
          runId: run.id,
          payload: { error: message },
        });
        this.fire({
          type: "run.finished",
          projectId: project.id,
          sessionId,
          runId: run.id,
          payload: {
            status: "succeeded",
            tokens: ended.tokens,
            durationMs: ended.durationMs,
          },
        });
        notifyRunEnded("succeeded");
        return;
      }
      this.store.updateRun(run.id, "failed");
      this.store.setSessionStatus(sessionId, "failed");
      this.controllers.delete(run.id);
      this.adapters.delete(run.id);
      try {
        this.store.keepUnfinishedAnswer(run.id, "failed");
        this.store.addMessage(sessionId, "assistant", message);
      } catch {
        // The event below tells the user.
      }
      this.fire({
        type: "run.failed",
        projectId: project.id,
        sessionId,
        runId: run.id,
        payload: { error: message },
      });
      notifyRunEnded("failed", { error: message });
    };
    const execution = queue()
      .then(() =>
        this.execute(
          run,
          session,
          project.id,
          effectiveCwd,
          prompt,
          mode,
          permissionMode,
          provider,
          baseline,
          finishChanges,
          images,
          resumed,
          notifyRunEnded,
          (usage) => {
            if (usage) latestUsage = usage;
          },
        ),
      )
      .catch(async (error) => {
        try {
          await finishChanges();
        } catch {
          // The run has to end also without a list of the files it changed.
        }
        endAfterError(error);
        if (
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "RUN_FINALIZATION_FAILED"
        )
          throw error;
      });
    this.executions.set(run.id, execution);
    const finish = () => {
      if (!runEndedNotified) {
        const finalStatus = this.store.getRun(run.id)?.status;
        notifyRunEnded(
          finalStatus === "succeeded"
            ? "succeeded"
            : finalStatus === "cancelled"
              ? "cancelled"
              : finalStatus === "interrupted"
                ? "interrupted"
                : "failed",
        );
      }
      const prefix = `${run.id}:`;
      for (const key of this.toolStarts.keys()) {
        if (key.startsWith(prefix)) this.toolStarts.delete(key);
      }
      this.controllers.delete(run.id);
      this.adapters.delete(run.id);
      this.cancelledRuns.delete(run.id);
      this.executions.delete(run.id);
      this.changeFinalizers.delete(run.id);
      this.runOverrides.delete(run.id);
      this.executionVersions.delete(run.id);
      this.releaseOwnership();
    };
    void execution.then(finish, (error) => {
      if (!this.settlementErrors.includes(error))
        this.settlementErrors.push(error);
      finish();
    });
    return run;
  }

  abort(runId: string, timeoutMs = 1_000): Promise<void> {
    const pending = this.aborts.get(runId);
    if (pending) return pending;
    const task = this.cancelAndJoin(runId, timeoutMs);
    this.aborts.set(runId, task);
    const finish = () => {
      this.aborts.delete(runId);
      this.releaseOwnership();
    };
    void task.then(finish, (error) => {
      if (!this.settlementErrors.includes(error))
        this.settlementErrors.push(error);
      finish();
    });
    return task;
  }

  private async cancelAndJoin(runId: string, timeoutMs: number): Promise<void> {
    const run = this.store.getRun(runId);
    if (
      !run ||
      ["succeeded", "failed", "cancelled", "interrupted", "unknown"].includes(
        run.status,
      )
    ) {
      await this.executions.get(runId);
      return;
    }
    this.cancelledRuns.add(runId);
    this.controllers.get(runId)?.abort();
    // Its tool calls end with the Engine; what they left to the background would go on.
    this.sciRuntime?.cancelRun(runId);
    const adapter = this.adapters.get(runId);
    const execution = this.executions.get(runId);
    this.store.updateRun(runId, "cancelled");
    this.store.keepUnfinishedAnswer(runId, "cancelled");
    this.fire({
      type: "run.cancelled",
      sessionId: run.sessionId,
      runId,
      payload: {},
    });
    // A cancelled parent must not leave its sub-agents running unobserved.
    await Promise.all([
      this.subagents?.cancelChildren(run.sessionId),
      adapter?.abort(timeoutMs),
    ]);
    await execution;
    await this.changeFinalizers.get(runId)?.();
  }

  private async execute(
    run: RunSummary,
    session: Session,
    projectId: string,
    cwd: string,
    prompt: string,
    mode: AgentMode,
    permissionMode: PermissionMode,
    provider: ProviderConfig | undefined,
    baseline: Promise<string | undefined>,
    finishChanges: () => Promise<void>,
    images: ImageBlock[],
    resumed?: ResumedRun,
    notifyRunEnded?: (
      status: "succeeded" | "failed" | "cancelled" | "interrupted",
      extra?: {
        assistantText?: string;
        error?: string;
        usage?: RunEndedUsage;
      },
    ) => void,
    recordUsage?: (usage: RunEndedUsage | undefined) => void,
  ): Promise<void> {
    this.executionVersions.set(run.id, await baseline);
    if (!provider)
      throw new Error(
        "No model configured. Add an API key provider or a local fixture provider in Settings.",
      );
    const controller = this.controllers.get(run.id);
    if (!controller) throw new Error("Run controller missing");
    if (controller.signal.aborted) throw new Error("Run cancelled");
    this.store.updateRun(run.id, "running");
    this.fire({
      type: "run.started",
      projectId,
      sessionId: session.id,
      runId: run.id,
      payload: { provider: provider.name, model: provider.modelId, mode },
    });
    // A multi-agent worker lives in <dataDir>/worktrees/<parentId>/<taskId>;
    // it joins the dispatching project's Vault task so scope leases conflict
    // across siblings and with the dispatcher.
    const parentProjectId = parentProjectIdFromRoot(cwd, this.dataDir);
    const parentProject = parentProjectId
      ? this.store
          .listProjects()
          .find((candidate) => candidate.id === parentProjectId)
      : undefined;
    const vaultContext = this.vault.startSession(
      session.id,
      projectId,
      cwd,
      session.title,
      mode === "goal" ? prompt : undefined,
      parentProject
        ? { projectId: parentProject.id, rootPath: parentProject.rootPath }
        : undefined,
    );
    if (vaultContext)
      this.fire({
        type: "vault.session",
        projectId,
        sessionId: session.id,
        runId: run.id,
        payload: {
          taskId: vaultContext.taskId,
          snapshotVersion: vaultContext.snapshotVersion,
        },
      });
    const loadedSkills = await this.skills.discover(cwd);
    // Engine injects its own <available_skills> block (name, description and an
    // absolute location) from skillPaths, so TSUNAMI no longer repeats a
    // path-less list the agent could not act on.
    const rules = await loadRules(cwd);
    const toolsEnabled = provider.capabilities.tools && mode !== "plan";
    const systemPrompt = buildSystemPrompt({
      cwd,
      mode,
      rules,
      editingTools: toolsEnabled,
    });
    if (session.contextMode === "smooth") {
      if (!this.smooth || !contextWindowOf(provider))
        throw new Error(
          "SmoothContext controller or model context window is missing",
        );
      const status = await this.smooth.prepareForTurn();
      if (
        status.lastSkip &&
        status.lastSkip.reason === "session-file-unreadable"
      )
        throw new Error(
          `SmoothContext refused session recovery: ${status.lastSkip.detail}`,
        );
      // A failed background round stops the controller from scheduling new
      // rounds, but it is not a reason to refuse the turn: the previous
      // checkpoint and any live provisional window are both still valid, and the
      // adapter's own preflight is what fails the run closed when the request
      // genuinely does not fit. Refusing here is what made a single summarizer
      // failure block every later message in the session until the user reset
      // Smooth mode by hand.
      if (status.degraded)
        this.fire({
          type: "context.smooth.degraded",
          projectId,
          sessionId: session.id,
          runId: run.id,
          payload: {
            reason: status.failure?.reason ?? "unknown",
            detail: status.failure?.detail ?? "background summary failed",
            pending: status.pending,
            pendingUntil: status.pendingUntil,
            summaryChars: status.summaryChars,
            cutoffTimestamp: status.cutoffTimestamp,
            continuing: true,
          },
        });
    }
    // Snapshot the working tree before the agent can edit it, so the run can
    // be rewound later. A failed snapshot never blocks the run.
    if (mode !== "plan") {
      const checkpoint = await this.git
        .snapshot(cwd, `run-${run.id}`)
        .catch(() => undefined);
      if (checkpoint)
        this.fire({
          type: "checkpoint.created",
          projectId,
          sessionId: session.id,
          runId: run.id,
          payload: { ref: checkpoint.ref, commit: checkpoint.commit },
        });
      if (checkpoint?.filtersBypassed)
        this.fire({
          type: "git.snapshot.filters_bypassed",
          projectId,
          sessionId: session.id,
          runId: run.id,
          payload: {
            reason:
              "Raw-byte checkpoint capture and restore bypass configured Git clean/process/smudge filters.",
          },
        });
    }
    const transcript = {
      dir: path.join(this.dataDir, "engine", session.id, "sessions"),
      sessionId: session.id,
      projectRoot: cwd,
    };
    const goesOn =
      resumed !== undefined &&
      (await knowsUserMessage({
        ...transcript,
        text: prompt,
        since: run.startedAt,
      }));
    const picturesOf = (attachmentIds: string[], owner = session.id) =>
      resolveMessageImages(
        new AttachmentService(this.store, this.dataDir),
        attachmentIds,
        provider,
        owner,
        projectId,
      );
    if (resumed && !goesOn) images = await picturesOf(resumed.attachmentIds);
    const unheard = goesOn
      ? []
      : await this.unheardMessages(run, transcript, provider.contextWindow);
    if (provider.capabilities.images) {
      const earlier = await Promise.all(
        unheard.map(({ pictures, sessionId: owner }) =>
          picturesOf(pictures, owner).catch(() => []),
        ),
      );
      images = [...earlier.flat(), ...images];
    }
    const request = goesOn
      ? resumed.prompt
      : [
          unheard.length > 0 &&
            "The user wrote this earlier in the conversation. You did not receive it, because the run was stopped or failed before that:",
          ...unheard.map(
            ({ text }) => `<earlier_message>\n${text}\n</earlier_message>`,
          ),
          prompt,
          resumed?.note,
        ]
          .filter(Boolean)
          .join("\n\n");
    let effectivePrompt = request;
    let activeReportId: string | undefined;
    let continued: ContinuedSolveReport | undefined;
    const executedSciRunIds: string[] = [];

    const globalKbRoot = this.resolveGlobalKbRoot();

    // Phase 0 Automatic Knowledge Grounding:
    // - Solve Report Mode: always routes across federated Global + Project KB and seeds a live report.
    // - General Modes (execute / plan / goal): automatically checks Global + Project KB when enabled,
    //   injecting compact literature & MethodCard context only when actual hits exist or a Chinese question may find more in English.
    if (mode === "solve") {
      let latest: SciSolveReport | undefined;
      try {
        latest = conversationReport({
          projectRoot: cwd,
          sessionId: session.id,
          parentOf: (id) => this.store.getSession(id)?.parentSessionId,
          askedIn: (id) =>
            this.store.listMessages(id).filter(({ role }) => role === "user"),
        });
      } catch {
        // The message can be answered without the reports of earlier ones.
      }
      const earlier = latest && reportBeforeRun(latest, run.id);
      const queries = extractSolveQueries(
        prompt,
        earlier?.before.goal.question,
      );
      const t0 = Date.now();
      let routeResult: unknown;
      let routeError: string | undefined;
      if (this.sciRuntime) {
        try {
          const settings = this.store.getSettings();
          const apiKey = await this.resolveEmbeddingApiKey(
            cwd,
            settings.sciEmbeddingProfile,
          );
          routeResult = await this.sciRuntime.call(
            "route",
            {
              project_root: cwd,
              ...(globalKbRoot ? { global_kb_root: globalKbRoot } : {}),
              query: queries.rawQuery,
              abstract_query: queries.abstractQuery,
              slots: [3, 2, 3],
              profile_id: settings.sciEmbeddingProfile,
              ...(apiKey ? { api_key: apiKey } : {}),
              include_radar: true,
            },
            { timeoutMs: 20_000, signal: controller.signal },
          );
        } catch (err) {
          routeError = err instanceof Error ? err.message : String(err);
        }
      }
      const durationMs = Date.now() - t0;
      try {
        const outcome = { routeResult, durationMs, routeError };
        let grounded: SciSolveReport;
        let route: SciSolveReport["knowledgeRoute"];
        if (latest) {
          ({ report: grounded, knowledgeRoute: route } = continueSolveReport(
            latest,
            {
              projectRoot: cwd,
              runId: run.id,
              prompt,
              queries,
              ...outcome,
            },
          ));
          continued = earlier && {
            ...earlier,
            message: prompt,
            knowledgeRoute: route,
          };
        } else {
          grounded = createGroundedSolveReport({
            projectRoot: cwd,
            projectId,
            sessionId: session.id,
            runId: run.id,
            prompt,
            ...outcome,
          });
          route = grounded.knowledgeRoute;
        }
        activeReportId = grounded.reportId;
        const kbHits =
          route.channelA.length + route.channelM.length + route.channelB.length;
        if (kbHits > 0) {
          this.fire({
            type: "sci.kb.grounded",
            projectId,
            sessionId: session.id,
            runId: run.id,
            payload: {
              mode,
              totalHits: kbHits,
              channelA: route.channelA.length,
              channelM: route.channelM.length,
              channelB: route.channelB.length,
              topDocs: route.channelA.map((a) => a.title),
              topCards: route.channelB.map((b) => b.title),
              durationMs,
              query: queries.rawQuery,
            },
          });
        }
        this.fire({
          type: "sci.report.updated",
          projectId,
          sessionId: session.id,
          runId: run.id,
          payload: {
            reportId: grounded.reportId,
            status: grounded.status,
            title: grounded.title,
            kbHits,
            channelA: route.channelA.length,
            channelM: route.channelM.length,
            channelB: route.channelB.length,
            durationMs,
            routeStatus: route.status,
          },
        });
        const continues = Boolean(earlier) || grounded.steps.length > 0;
        effectivePrompt = `${formatPhase0RoutePromptContext(grounded, route, continues)}\n\n${goesOn ? "" : "User problem:\n"}${request}`;
      } catch (error) {
        // The problem can be solved without a report, for example if the project folder is read-only.
        if (!activeReportId)
          try {
            this.store.addMessage(
              session.id,
              "assistant",
              formatNoReportNote(this.store.getSettings().language, error),
            );
          } catch {
            // The answer counts, with or without the note.
          }
      }
    } else if (
      !goesOn &&
      this.sciRuntime &&
      this.store.getSettings().sciAutoGroundAllModes !== "0" &&
      prompt.trim().length >= 6
    ) {
      const queries = extractSolveQueries(prompt);
      const t0 = Date.now();
      try {
        const settings = this.store.getSettings();
        const apiKey = await this.resolveEmbeddingApiKey(
          cwd,
          settings.sciEmbeddingProfile,
        );
        const routeResult = await this.sciRuntime.call(
          "route",
          {
            project_root: cwd,
            ...(globalKbRoot ? { global_kb_root: globalKbRoot } : {}),
            query: queries.rawQuery,
            abstract_query: queries.abstractQuery,
            slots: [3, 2, 3],
            profile_id: settings.sciEmbeddingProfile,
            ...(apiKey ? { api_key: apiKey } : {}),
            include_radar: true,
          },
          { timeoutMs: 12_000, signal: controller.signal },
        );
        const durationMs = Date.now() - t0;
        const autoContext = formatAutoGroundPromptContext(
          routeResult,
          durationMs,
          prompt,
        );
        if (autoContext)
          effectivePrompt = `${autoContext.text}\n\nUser request:\n${request}`;
        if (autoContext && autoContext.totalHits > 0) {
          this.fire({
            type: "sci.kb.grounded",
            projectId,
            sessionId: session.id,
            runId: run.id,
            payload: {
              mode,
              totalHits: autoContext.totalHits,
              channelA: autoContext.channelA,
              channelM: autoContext.channelM,
              channelB: autoContext.channelB,
              topDocs: autoContext.topDocs,
              topCards: autoContext.topCards,
              scopes: autoContext.scopes,
              durationMs,
              query: queries.rawQuery,
            },
          });
        }
      } catch {
        // Non-fatal: never block normal agent execution if KB routing fails or times out
      }
    }

    /** The report says how the run ended, whatever the end was. */
    const settleReport = (
      end: (reportId: string) => SciSolveReport | undefined,
    ): void => {
      if (!activeReportId) return;
      let report: SciSolveReport | undefined;
      try {
        report = end(activeReportId);
      } catch {
        // The outcome of the run counts, whether or not its report can be written.
      }
      // Not fire(): the end of a stopped run is announced before its report is settled.
      this.emit(
        this.store.emit({
          type: "sci.report.updated",
          projectId,
          sessionId: session.id,
          runId: run.id,
          payload: {
            reportId: activeReportId,
            // Also for a report out of reach: the window still shows it as being written.
            status: report?.status ?? "unfinished",
            title: report?.title,
            stepCount: report?.steps.length,
            figureCount: report?.steps.reduce(
              (acc, s) => acc + (s.figures?.length ?? 0),
              0,
            ),
          },
        }),
      );
    };
    const engineResult = await this.runWithPi(
      provider,
      session,
      cwd,
      effectivePrompt,
      systemPrompt,
      projectId,
      permissionMode,
      mode,
      run.id,
      loadedSkills.filter((skill) => skill.enabled).map((skill) => skill.path),
      parseVaultToolsConfig(this.store.getSettings().vaultTools),
      images,
      {
        activeReportId,
        continued,
        prompt,
        onContinued: (next) => {
          continued = next;
        },
        onReportActive: (id, anotherProblem) => {
          // The model went on in another report; nothing ends this one any more.
          if (id !== activeReportId)
            settleReport((previous) =>
              anotherProblem
                ? reconcileSolveReportAfterRun(cwd, previous, {
                    executedRunIds: executedSciRunIds.splice(0),
                    before: continued?.before,
                  })
                : endSolveReport(
                    cwd,
                    previous,
                    "unfinished",
                    continued?.before,
                  ),
            );
          activeReportId = id;
        },
        onSciRunCompleted: (sciRunId) => {
          if (sciRunId) executedSciRunIds.push(sciRunId);
        },
        onUsageUpdated: (usage, tokens) => {
          recordUsage?.(toRunEndedUsage(usage, tokens));
        },
      },
    ).catch((error: unknown) => {
      const status = controller.signal.aborted ? "unfinished" : "failed";
      settleReport((id) => endSolveReport(cwd, id, status, continued?.before));
      throw error;
    });
    if (controller.signal.aborted || engineResult.cancelled) {
      settleReport((id) =>
        endSolveReport(cwd, id, "unfinished", continued?.before),
      );
      await finishChanges();
      this.store.updateRun(run.id, "cancelled");
      this.store.setSessionStatus(session.id, "cancelled");
      this.vault.endSession(session.id, "interrupted");
      this.controllers.delete(run.id);
      this.adapters.delete(run.id);
      this.cancelledRuns.delete(run.id);
      notifyRunEnded?.("cancelled", {
        usage: toRunEndedUsage(engineResult.usage, engineResult.tokens),
      });
      return;
    }
    // A settled run with no assistant text is not a success. Substituting a
    // reassuring sentence here is what made a broken turn look completed while
    // the run stayed recorded as succeeded.
    const answer = engineResult.text.trim();
    if (!answer) {
      settleReport((id) =>
        endSolveReport(cwd, id, "failed", continued?.before),
      );
      throw new Error(
        this.describeFailure(
          engineResult.cutOff
            ? "The model reached its output limit before it wrote an answer (finish reason: length)"
            : "Engine settled without producing a final assistant message; the turn produced no output",
        ),
      );
    }
    const finalText = engineResult.cutOff
      ? brokenOff(answer, "cutOff", this.store.getSettings().language)
      : answer;
    settleReport((id) =>
      reconcileSolveReportAfterRun(cwd, id, {
        finalText,
        executedRunIds: executedSciRunIds,
        before: continued?.before,
      }),
    );
    const tokens = engineResult.tokens;
    const usage = engineResult.usage;
    const cost = runCost(usage, provider.pricing);
    this.store.addMessage(session.id, "assistant", finalText);
    const durationMs = Date.now() - Date.parse(run.startedAt);
    this.store.updateRun(run.id, "succeeded", { tokens, durationMs });
    this.store.setSessionStatus(session.id, "completed");
    this.runOverrides.get(run.id)?.onTurnSettled?.({
      runId: run.id,
      sessionId: session.id,
      assistantText: finalText,
    });
    notifyRunEnded?.("succeeded", {
      assistantText: finalText,
      usage: toRunEndedUsage(usage, tokens),
    });
    this.fire({
      type: "assistant.final",
      projectId,
      sessionId: session.id,
      runId: run.id,
      payload: {
        text: finalText,
        tokens,
        durationMs,
        usage,
        ...(cost !== undefined ? { cost } : {}),
        ...(activeReportId ? { reportId: activeReportId } : {}),
      },
    });
    this.vault.appendResult(session.id, finalText);
    this.vault.endSession(session.id, "completed");
    if (session.contextMode === "smooth") await this.smooth?.onTurnSettled();
    await finishChanges();
    this.fire({
      type: "run.finished",
      projectId,
      sessionId: session.id,
      runId: run.id,
      payload: {
        status: "succeeded",
        tokens,
        durationMs,
        usage,
        ...(cost !== undefined ? { cost } : {}),
      },
    });
    this.controllers.delete(run.id);
    this.adapters.delete(run.id);
  }

  /**
   * The messages right before the one of a run that never reached the model, oldest first, each with
   * the pictures of it and the conversation they belong to. What is too long for the model is cut.
   */
  private async unheardMessages(
    run: RunSummary,
    transcript: { dir: string; sessionId: string; projectRoot: string },
    contextWindow: number | undefined,
  ): Promise<Array<{ text: string; pictures: string[]; sessionId: string }>> {
    const asked = this.store
      .listMessages(run.sessionId)
      .filter(({ role }) => role === "user");
    const own = asked.findIndex(({ id }) => id === run.userMessageId);
    // A message that did not fit would be refused again, and every one that follows with it.
    let room = (contextWindow ?? 128_000) / 4;
    const unheard: Array<{
      text: string;
      pictures: string[];
      sessionId: string;
    }> = [];
    for (let index = own - 1; index >= 0; index -= 1) {
      const message = asked[index];
      if (!message) break;
      const { text, createdAt: since } = message;
      const theirs = this.store.runOfMessage(message);
      // A branch has copies of messages whose runs belong to the conversation that it comes from,
      // or are gone with it. Only the Engine's own transcript tells whether it got such a message.
      const isCopied = theirs?.sessionId !== run.sessionId;
      if (!isCopied && theirs?.status === "succeeded") break;
      if (
        await knowsUserMessage({
          ...transcript,
          since,
          // The Engine writes a command such as /skill:name in words of its own.
          ...(text.startsWith("/")
            ? { until: asked[index + 1]?.createdAt }
            : { text }),
        })
      )
        break;
      // Without a transcript the Engine knows none of them; what has no run was not stopped.
      if (!theirs && !(await knowsUserMessage({ ...transcript, since: "" })))
        break;
      // Often it is just sent again.
      if (
        text === asked[own]?.text ||
        unheard.some((other) => other.text === text)
      )
        continue;
      const original =
        isCopied && theirs
          ? this.store
              .listMessages(theirs.sessionId)
              .find(({ id }) => id === theirs.userMessageId)
          : message;
      const tokens = Math.ceil(text.length / 2);
      const isCut = tokens > room;
      room -= isCut ? 1000 : tokens;
      unheard.unshift({
        text: isCut
          ? `${text.slice(0, 2000)}\n[… ${text.length - 2000} more characters of this message are left out, because it is too long]`
          : text,
        pictures: (original?.attachments ?? []).map(({ id }) => id),
        sessionId: original?.sessionId ?? run.sessionId,
      });
    }
    return unheard;
  }

  private async runWithPi(
    provider: ProviderConfig,
    session: Session,
    cwd: string,
    prompt: string,
    systemPrompt: string,
    projectId: string,
    permissionMode: PermissionMode,
    mode: AgentMode,
    runId: string,
    skillPaths: string[],
    vaultToolsConfig: VaultToolsConfig = this.vaultToolsConfig,
    images: ImageBlock[] = [],
    solveHooks?: {
      activeReportId?: string;
      continued?: ContinuedSolveReport;
      onReportActive?: SciToolContext["onReportActive"];
      prompt?: string;
      onContinued?: SciToolContext["onContinued"];
      onSciRunCompleted?: (sciRunId: string) => void;
      onUsageUpdated?: (usage: RunUsage, tokens: number) => void;
    },
  ): Promise<{
    text: string;
    tokens: number;
    usage: RunUsage;
    cancelled: boolean;
    /** The model service has ended the answer at its length limit. */
    cutOff?: boolean;
  }> {
    const rawCredential =
      provider.protocol !== "openai-codex" && provider.credentialRef
        ? await this.secrets.get(provider.credentialRef)
        : undefined;
    let apiKey: string | undefined;
    let oauthCredential: OAuthCredential | undefined;
    // The refreshed credential must be written back to the same slot it was
    // read from, so the bridge is kept for the finally block below.
    let oauthBridge: CodexOAuthBridge | undefined;
    if (provider.protocol === "openai-codex") {
      const bridge = this.resolveOAuthBridge(provider.credentialRef);
      oauthBridge = bridge;
      oauthCredential = await bridge.credential(
        this.controllers.get(runId)?.signal,
      );
    } else {
      apiKey = rawCredential;
    }
    // Plan mode and read-only sub-agents inspect project files and call read-only sci_* lookup tools.
    // AITL Depth-1 Team Leads stay readOnly on workspace files while accessing verifier Sci tools (sci_compute/sci_plot).
    const overrides = this.runOverrides.get(runId);
    const effectiveCwd = overrides?.cwdOverride ?? cwd;
    const readOnly = mode === "plan" || overrides?.readOnly === true;
    const sciTier: SciToolTier =
      overrides?.aitlGuard?.tier === 1
        ? "verifier"
        : readOnly
          ? "readonly"
          : overrides?.allowedTools &&
              !overrides.allowedTools.includes("write") &&
              overrides.allowedTools.includes("sci_compute")
            ? "verifier"
            : "full";
    const settings = this.store.getSettings();
    const projectRecord = this.store
      .listProjects()
      .find((p) => p.id === projectId);
    const externalRootsOf = (owner: string) =>
      this.store.getDocument<string[]>("sci-external-roots", owner);
    const sciProvider =
      this.sciRuntime && provider.capabilities.tools
        ? createSciToolProvider(this.sciRuntime, {
            projectId,
            projectRoot: effectiveCwd,
            globalKbRoot: this.resolveGlobalKbRoot(),
            sessionId: session.id,
            runId,
            tier: sciTier,
            activeReportId: solveHooks?.activeReportId,
            continued: solveHooks?.continued,
            onReportActive: solveHooks?.onReportActive,
            prompt: solveHooks?.prompt,
            onContinued: solveHooks?.onContinued,
            externalLiteratureRoots: [
              ...new Set([
                ...(externalRootsOf("__global__") ?? []),
                ...(externalRootsOf(projectId) ??
                  projectRecord?.externalLiteratureRoots ??
                  []),
              ]),
            ],
            defaultEmbeddingProfile: settings.sciEmbeddingProfile,
            resolveEmbeddingApiKey: (profileId) =>
              this.resolveEmbeddingApiKey(effectiveCwd, profileId),
            store: this.store,
            onEvent: (type, payload) => {
              if (
                (type === "sci.compute.completed" ||
                  type === "sci.plot.completed" ||
                  type === "sci.script.completed") &&
                typeof payload.runId === "string"
              ) {
                solveHooks?.onSciRunCompleted?.(payload.runId);
              }
              // A library task may end after the run that started it.
              this.fire({
                type,
                projectId,
                ...(this.executions.has(runId) && !this.ignoredRuns.has(runId)
                  ? { sessionId: session.id, runId }
                  : {}),
                payload,
              });
            },
          })
        : undefined;
    // In plan/readOnly mode only read-only sci_* tools (plus any tier-restricted AITL tools) are exposed;
    // external MCP and legacy subagents stay disabled unless explicitly permitted.
    const toolProvider = !provider.capabilities.tools
      ? undefined
      : readOnly
        ? composeToolProviders(sciProvider, overrides?.aitlTools)
        : composeToolProviders(
            this.mcpTools,
            sciProvider,
            overrides?.aitlTools,
            this.subagents && !overrides?.aitlGuard
              ? createSubagentToolProvider(
                  this.subagents,
                  { sessionId: session.id, permissionMode },
                  overrides?.cwdOverride ?? cwd,
                  (request) =>
                    this.approval({ ...request, runId, sessionId: session.id }),
                )
              : undefined,
          );
    // Before the tools are offered: a budget that does not fit the model ends the run here.
    const goalId = sessionGoalId(this.store, session.id);
    const budgetProxy = goalId
      ? await startBudgetProxy(
          this.store,
          goalId,
          runId,
          provider,
          this.controllers.get(runId)!.signal,
        )
      : undefined;
    const mcpEndpoint = toolProvider
      ? await startMcpToolEndpoint(
          toolProvider,
          this.controllers.get(runId)?.signal,
        ).catch((error: unknown) => {
          this.fire({
            type: "mcp.tools.unavailable",
            projectId,
            sessionId: session.id,
            runId,
            payload: {
              reason: "tool declarations unavailable",
              error:
                error instanceof Error
                  ? error.message
                  : "Unknown MCP discovery error",
            },
          });
          return undefined;
        })
      : undefined;
    const configuredThinking = normalizeThinkingLevel(settings.thinkingLevel);
    const thinkingLevel: EngineThinkingLevel | undefined =
      configuredThinking === "auto" ? undefined : configuredThinking;
    const contextWindow = contextWindowOf(provider);
    const adapter = new EngineAdapter({
      projectRoot: effectiveCwd,
      ...(thinkingLevel ? { thinkingLevel } : {}),
      ...(mcpEndpoint ? { mcpTools: mcpEndpoint } : {}),
      ...(overrides?.aitlGuard ? { aitlGuard: overrides.aitlGuard } : {}),
      model: {
        protocol: provider.protocol,
        baseUrl: budgetProxy?.baseUrl ?? provider.baseUrl,
        modelId: provider.modelId,
        ...(provider.contextWindow
          ? { contextWindow: provider.contextWindow }
          : {}),
        apiKey,
        ...(oauthCredential ? { oauthCredential } : {}),
        providerName: provider.name,
        reasoning: provider.capabilities.reasoning,
        ...(provider.capabilities.images ? { input: ["text", "image"] } : {}),
      },
      sessionDir: path.join(this.dataDir, "engine", session.id, "sessions"),
      sessionId: session.id,
      ...(session.contextMode === "smooth" && this.smooth && contextWindow
        ? {
            smoothProjection: {
              stateFile: this.smooth.getStatus().stateFile,
              contextWindow,
              outputReserve: 8192,
              // One run may take hundreds of small steps. Their size counts, not their number.
              windowTurns: Number.MAX_SAFE_INTEGER,
            },
          }
        : {}),
      approveProject: true,
      persistSession: true,
      permissionMode,
      enableTools: provider.capabilities.tools,
      readOnlyTools: readOnly,
      allowedTools: overrides?.allowedTools,
      includeCompatibilityTools: provider.capabilities.tools && !readOnly,
      vaultTools: (() => {
        const context = this.vault.getSessionContext(session.id);
        const bundlePath = findVaultEntrypoint(this.dataDir, {
          workspaceRoot: cwd,
        });
        return context && bundlePath
          ? {
              bundlePath,
              context,
              config: vaultToolsConfig,
              agentId: "tsunami-main",
              env: {
                VAULT_DATA_DIR: process.env.VAULT_DATA_DIR,
                VAULT_DB_PATH: process.env.VAULT_DB_PATH,
                VAULT_ARTIFACT_DIR: process.env.VAULT_ARTIFACT_DIR,
              },
            }
          : undefined;
      })(),
      systemPrompt: [systemPrompt, vaultToolsPrompt(vaultToolsConfig)]
        .filter(Boolean)
        .join("\n\n"),
      skillPaths,
      onInteractionRequest: async (input) => {
        this.store.updateRun(runId, "waiting");
        this.store.setSessionStatus(session.id, "waiting");
        try {
          return await getInteractions(this.store).request(
            session.id,
            runId,
            input,
            this.controllers.get(runId)!.signal,
          );
        } finally {
          if (!this.controllers.get(runId)?.signal.aborted) {
            this.store.updateRun(runId, "running");
            this.store.setSessionStatus(session.id, "running");
          }
        }
      },
      onPermissionRequest: async (input) => {
        this.store.setSessionStatus(session.id, "waiting");
        this.store.updateRun(runId, "waiting");
        this.fire({
          type: "approval.requested",
          projectId,
          sessionId: session.id,
          runId,
          payload: { ...input },
        });
        try {
          return await this.approval({
            ...input,
            runId,
            sessionId: session.id,
          });
        } finally {
          if (!this.controllers.get(runId)?.signal.aborted) {
            this.store.updateRun(runId, "running");
            this.store.setSessionStatus(session.id, "running");
          }
        }
      },
    });
    this.adapters.set(runId, adapter);
    if (!adapter.status.available) {
      await adapter.dispose();
      await budgetProxy?.dispose();
      await mcpEndpoint?.close();
      this.adapters.delete(runId);
      throw new Error(adapter.status.reason ?? "Engine RPC is unavailable");
    }
    const hostTools = new Set(mcpEndpoint?.tools.map(({ name }) => name));
    try {
      const policy = this.retryPolicy;
      const allEvents: EngineAdapterEvent[] = [];
      // Background sub-agents that finished since the last turn report here.
      const notes = this.subagents?.drainNotifications(session.id) ?? [];
      const firstMessage =
        notes.length > 0 ? [...notes, prompt].join("\n\n") : prompt;
      for (let attempt = 1; ; attempt += 1) {
        // Stopped while this was prepared, when there was no Engine yet to tell so.
        if (this.controllers.get(runId)?.signal.aborted)
          return {
            text: "",
            tokens: extractEngineTokens(allEvents),
            usage: extractEngineUsage(allEvents),
            cancelled: true,
          };
        budgetProxy?.setAttempt(attempt);
        const result = await adapter.run({
          message:
            attempt === 1
              ? firstMessage
              : "The previous model request failed with a transient provider error. Tool results already recorded in this session are final; do not repeat them. Continue the task from where you left off.",
          images: attempt === 1 ? images : [],
          timeoutMs: 15 * 60_000,
          // Idle budget, not a total runtime cap: a long task keeps running
          // while it reports progress, but a silent Engine fails closed instead of
          // hanging the session forever.
          idleTimeoutMs: 10 * 60_000,
          onEvent: (event) => {
            this.mapEngineEvent(event, projectId, session.id, runId, hostTools);
            if (session.contextMode === "smooth" && event.type === "turn_end")
              this.summarizeDuringRun(event.raw.message);
          },
        });
        await this.drainToolEvidence();
        allEvents.push(...result.events);
        solveHooks?.onUsageUpdated?.(
          extractEngineUsage(allEvents),
          extractEngineTokens(allEvents),
        );
        if (result.cancelled)
          return {
            text: result.assistantText,
            tokens: extractEngineTokens(allEvents),
            usage: extractEngineUsage(allEvents),
            cancelled: true,
          };
        const failure =
          extractEngineFailure(result.events) ??
          (!result.accepted && result.error ? result.error : undefined) ??
          (!result.settled
            ? "Engine agent did not reach agent_settled"
            : undefined);
        if (!failure)
          return {
            text: result.assistantText,
            tokens: extractEngineTokens(allEvents),
            usage: extractEngineUsage(allEvents),
            cancelled: false,
            cutOff: wasCutOff(result.events),
          };
        // The Engine session is persisted, so a retry continues after the tool
        // results already recorded instead of replaying them. Only a failure
        // while a tool is still in flight is unsafe to retry.
        const signal = this.controllers.get(runId)?.signal;
        if (
          hasToolInFlight(result.events) ||
          attempt >= policy.maxAttempts ||
          signal?.aborted ||
          classifyProviderError(failure) !== "transient"
        )
          throw new Error(this.describeFailure(failure));
        const delayMs = backoffDelayMs(attempt, policy, retryAfterMs(failure));
        this.store.updateRun(runId, "waiting");
        this.fire({
          type: "run.retrying",
          projectId,
          sessionId: session.id,
          runId,
          payload: {
            attempt,
            maxAttempts: policy.maxAttempts,
            delayMs,
            nextAttemptAt: new Date(Date.now() + delayMs).toISOString(),
            error: failure,
          },
        });
        try {
          await sleep(delayMs, signal);
        } catch {
          return {
            text: "",
            tokens: extractEngineTokens(allEvents),
            usage: extractEngineUsage(allEvents),
            cancelled: true,
          };
        }
        this.store.updateRun(runId, "running");
      }
    } finally {
      try {
        if (oauthCredential && oauthBridge) {
          const updated = await adapter.readOAuthCredential();
          if (updated)
            await oauthBridge.syncCredential(updated, oauthCredential.refresh);
        }
      } finally {
        const cleanup = await Promise.allSettled([
          this.drainToolEvidence(),
          adapter.dispose(),
          budgetProxy?.dispose(),
          mcpEndpoint?.close(),
        ]);
        this.adapters.delete(runId);
        const failures = cleanup.filter(
          (result): result is PromiseRejectedResult =>
            result.status === "rejected",
        );
        if (failures.length)
          throw Object.assign(
            new AggregateError(
              failures.map((result) => result.reason),
              "Run resource finalization failed",
            ),
            { code: "RUN_FINALIZATION_FAILED" },
          );
      }
    }
  }

  private describeEnding(error: unknown): string {
    if (!(error instanceof AggregateError))
      return error instanceof Error ? error.message : String(error);
    const reasons = (cause: unknown): string =>
      cause instanceof AggregateError
        ? cause.errors.map(reasons).join("\n")
        : String(cause);
    const what =
      this.store.getSettings().language === "zh-CN"
        ? "这次任务没有正常结束，所以标为失败。已显示的回答和已写入的文件仍然保留。"
        : "This task did not end in order and is marked as failed. The answer shown and the files written are kept.";
    return `${what}\n\n${reasons(error)}`;
  }

  private describeFailure(failure: string): string {
    const { what, advice } = explainProviderError(
      failure,
      this.store.getSettings().language,
    );
    return `${what}${advice}\n\n${failure}`;
  }

  /** Tells the smooth mode how large the request was that the model has just answered. */
  private summarizeDuringRun(answer: unknown): void {
    const { usage, timestamp } = answer as {
      usage?: { totalTokens?: number };
      timestamp?: number;
    };
    void this.smooth
      ?.onStep(usage?.totalTokens ?? 0, timestamp ?? 0)
      // The run does not depend on it, and the next step tries again.
      .catch(() => undefined);
  }

  private mapEngineEvent(
    event: EngineAdapterEvent,
    projectId: string,
    sessionId: string,
    runId: string,
    hostTools: ReadonlySet<string>,
  ): void {
    if (event.type === "message_update") {
      if (!("assistantMessageEvent" in event)) return;
      const delta = event.assistantMessageEvent;
      if (delta.type === "text_delta" && typeof delta.delta === "string")
        this.fire({
          type: "assistant.delta",
          projectId,
          sessionId,
          runId,
          payload: { text: delta.delta, source: "engine" },
        });
      return;
    }
    if (event.type === "auto_retry_start") {
      const { attempt, maxAttempts, delayMs, errorMessage } = event.raw;
      this.fire({
        type: "run.retrying",
        projectId,
        sessionId,
        runId,
        payload: { attempt, maxAttempts, delayMs, error: errorMessage },
      });
      return;
    }
    if (
      (event.type === "tool_execution_start" ||
        event.type === "tool_execution_update" ||
        event.type === "tool_execution_end") &&
      "toolCallId" in event
    ) {
      const toolEvent = event as EngineToolExecutionEvent;
      const tool = toolEvent.toolName ?? "engine.tool";
      const evidenceKey = runId + ":" + toolEvent.toolCallId;
      if (toolEvent.type === "tool_execution_start") {
        const root =
          this.runOverrides.get(runId)?.cwdOverride ??
          this.store.getRunConfig(runId)?.effectiveConfig?.projectRoot;
        if (
          root &&
          toolEvent.toolCallId &&
          toolEvent.args &&
          !this.toolStarts.has(evidenceKey)
        ) {
          this.toolStarts.set(evidenceKey, {
            tool,
            args: JSON.parse(canonicalToolArgs(toolEvent.args)),
            startedAt: new Date().toISOString(),
            executionBaseline: this.executionVersions.get(runId),
            digest: computeWorkspaceDigest(root, this.git).then(
              (digest) => digest,
              (error) => {
                this.toolEvidenceErrors.push(error);
                return undefined;
              },
            ),
          });
        }
        this.store.addMessage(
          sessionId,
          "assistant",
          `${tool} ${JSON.stringify(toolEvent.args ?? {})}`,
          tool,
          "prepared",
          toolEvent.toolCallId,
        );
        this.fire({
          type: "tool.prepared",
          projectId,
          sessionId,
          runId,
          payload: {
            toolCallId: toolEvent.toolCallId,
            tool,
            args: toolEvent.args,
            source: "engine",
          },
        });
        this.fire({
          type: "tool.running",
          projectId,
          sessionId,
          runId,
          payload: { toolCallId: toolEvent.toolCallId, tool, source: "engine" },
        });
      }
      if (
        toolEvent.type === "tool_execution_update" &&
        toolEvent.partialResult
      ) {
        this.fire({
          type: "tool.output",
          projectId,
          sessionId,
          runId,
          payload: {
            toolCallId: toolEvent.toolCallId,
            tool,
            text: engineContentText(toolEvent.partialResult).slice(-4000),
            source: "engine",
          },
        });
      }
      if (toolEvent.type === "tool_execution_end") {
        // The stop of the run ended this call. All that a tool of the Host says then is meant for
        // the model; the user reads it in the state.
        const stopped =
          toolEvent.isError === true &&
          this.controllers.get(runId)?.signal.aborted === true;
        const state = stopped
          ? "cancelled"
          : toolEvent.isError
            ? "failed"
            : "succeeded";
        const text =
          stopped && hostTools.has(tool)
            ? ""
            : engineContentText(toolEvent.result);
        this.store.addMessage(
          sessionId,
          "tool",
          text,
          tool,
          state,
          toolEvent.toolCallId,
        );
        this.fire({
          type: `tool.${state}`,
          projectId,
          sessionId,
          runId,
          payload: {
            toolCallId: toolEvent.toolCallId,
            tool,
            result: text,
            isError: toolEvent.isError,
            source: "engine",
          },
        });
        const startMeta = this.toolStarts.get(evidenceKey);
        this.runOverrides.get(runId)?.onToolExecutionEnd?.({
          runId,
          sessionId,
          toolCallId: toolEvent.toolCallId,
          toolName: tool,
          args: startMeta?.args,
          resultText: text,
          isError: Boolean(toolEvent.isError),
        });
      }
      const durable = this.fire({
        type: `engine.${toolEvent.type}`,
        projectId,
        sessionId,
        runId,
        payload: {
          toolCallId: toolEvent.toolCallId,
          tool: toolEvent.toolName,
          args: toolEvent.args,
          result: withoutBinary(toolEvent.result),
          isError: toolEvent.isError,
        },
      });
      if (
        toolEvent.type === "tool_execution_end" &&
        durable &&
        toolEvent.toolCallId
      ) {
        const start = this.toolStarts.get(evidenceKey);
        // Some models use an ID again in their next answer. It names the first call only.
        if (
          start?.ended ||
          this.store.hasTrustedToolExecution(runId, toolEvent.toolCallId)
        )
          return;
        if (start) start.ended = true;
        const root =
          this.runOverrides.get(runId)?.cwdOverride ??
          this.store.getRunConfig(runId)?.effectiveConfig?.projectRoot;
        const endDigest = root
          ? computeWorkspaceDigest(root, this.git)
          : Promise.resolve(undefined);
        const result = toolEvent.result as
          | {
              details?: {
                exitCode?: unknown;
                killed?: unknown;
                failed?: unknown;
              };
            }
          | undefined;
        const effectiveTool = start?.tool ?? tool;
        const sciCommandLabel = isSciTool(effectiveTool)
          ? (() => {
              const taskObj = start?.args.task as
                | Record<string, unknown>
                | undefined;
              const op =
                typeof taskObj?.operation === "string"
                  ? taskObj.operation
                  : typeof start?.args.title === "string"
                    ? start.args.title
                    : "exec";
              return `${effectiveTool}:${op}`;
            })()
          : "";
        const isErr =
          toolEvent.isError === true ||
          result?.details?.killed === true ||
          result?.details?.failed === true;
        const task = (async () => {
          const [before, after] = await Promise.all([start?.digest, endDigest]);
          const versionKnown =
            before && before === after && before === start?.executionBaseline;
          this.store.saveTrustedToolExecution({
            runId,
            sessionId,
            toolCallId: toolEvent.toolCallId!,
            tool: effectiveTool,
            args: start?.args ?? {},
            command:
              typeof start?.args.command === "string"
                ? start.args.command
                : sciCommandLabel,
            startedAt: start?.startedAt ?? durable.timestamp,
            endedAt: durable.timestamp,
            outputRef: durable.eventId,
            exitCode: Number.isSafeInteger(result?.details?.exitCode)
              ? Number(result!.details!.exitCode)
              : isSciTool(effectiveTool)
                ? isErr
                  ? 1
                  : 0
                : null,
            isError: isErr,
            versionStatus: versionKnown ? "known" : "unverified",
            ...(versionKnown ? { worktreeDigest: after } : {}),
          });
        })();
        this.toolEvidenceTasks.add(task);
        void task.then(
          () => this.toolEvidenceTasks.delete(task),
          (error) => {
            this.toolEvidenceTasks.delete(task);
            this.toolEvidenceErrors.push(error);
          },
        );
      }
      return;
    }
    this.fire({
      type: `engine.${event.type}`,
      projectId,
      sessionId,
      runId,
      payload: { raw: withoutBinary(event.raw) },
    });
  }

  private fire(
    input: Omit<
      RunEvent,
      "eventId" | "sequence" | "timestamp" | "schemaVersion"
    >,
  ): RunEvent | undefined {
    if (input.runId && this.ignoredRuns.has(input.runId)) return;
    const event = this.store.emit(input);
    // Before the listener is called: if it throws, the end is not announced a second time.
    if (
      input.runId &&
      [
        "run.finished",
        "run.failed",
        "run.cancelled",
        "run.interrupted",
        "run.unknown",
      ].includes(input.type)
    ) {
      const previous = this.ignoredRuns.get(input.runId);
      if (previous) clearTimeout(previous);
      const cleanup = setTimeout(() => {
        this.ignoredRuns.delete(input.runId as string);
      }, 60_000);
      cleanup.unref?.();
      this.ignoredRuns.set(input.runId, cleanup);
    }
    this.emit(event);
    return event;
  }
}

export function extractEngineTokens(
  events: readonly EngineAdapterEvent[],
): number {
  const messageTotals: number[] = [];
  let lastUsage = 0;
  for (const event of events) {
    const candidates: unknown[] = [];
    if (event.type === "message_update" && "usage" in event)
      candidates.push(event.usage);
    candidates.push(event.raw.usage);
    if (isRecord(event.raw.message)) candidates.push(event.raw.message.usage);
    let total = 0;
    for (const candidate of candidates) {
      if (!isRecord(candidate)) continue;
      const value = Number(
        candidate.totalTokens ??
          candidate.total_tokens ??
          (isRecord(candidate.input)
            ? Number(candidate.input.totalTokens ?? 0)
            : 0) +
            (isRecord(candidate.output)
              ? Number(candidate.output.totalTokens ?? 0)
              : 0),
      );
      if (Number.isFinite(value) && value > 0) {
        total = value;
        break;
      }
    }
    if (total > 0) {
      lastUsage = total;
      const eventType = isRecord(event.raw.assistantMessageEvent)
        ? event.raw.assistantMessageEvent.type
        : event.raw.type;
      if (eventType === "message_end") messageTotals.push(total);
    }
  }
  if (messageTotals.length > 0)
    return messageTotals.reduce((sum, value) => sum + value, 0);
  return lastUsage;
}

/** Per-category token usage for one run, summed over completed messages. */
export interface RunUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

/** USD per million tokens; absent categories cost nothing. */
export interface ModelPricing {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/**
 * Break a run's usage down by category. Like `extractEngineTokens`, only
 * message_end usage is summed, so streamed partial usage is not double
 * counted across a tool loop.
 */
export function extractEngineUsage(
  events: readonly EngineAdapterEvent[],
): RunUsage {
  const usage: RunUsage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    total: 0,
  };
  const count = (value: unknown) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  for (const event of events) {
    const eventType = isRecord(event.raw.assistantMessageEvent)
      ? event.raw.assistantMessageEvent.type
      : event.raw.type;
    if (eventType !== "message_end") continue;
    const candidate = [
      "usage" in event ? event.usage : undefined,
      event.raw.usage,
      isRecord(event.raw.message) ? event.raw.message.usage : undefined,
    ].find(isRecord);
    if (!candidate) continue;
    const promptDetails = isRecord(candidate.prompt_tokens_details)
      ? candidate.prompt_tokens_details
      : isRecord(candidate.input_tokens_details)
        ? candidate.input_tokens_details
        : undefined;
    const rawInput = count(
      candidate.input ??
        candidate.input_tokens ??
        candidate.inputTokens ??
        candidate.prompt_tokens,
    );
    const output = count(
      candidate.output ??
        candidate.output_tokens ??
        candidate.outputTokens ??
        candidate.completion_tokens,
    );
    const cacheRead = count(
      candidate.cacheRead ??
        candidate.cachedTokens ??
        candidate.cached_tokens ??
        candidate.cache_read_input_tokens ??
        promptDetails?.cached_tokens,
    );
    const cacheWrite = count(
      candidate.cacheWrite ?? candidate.cache_creation_input_tokens,
    );
    const inputIncludesCached =
      candidate.input === undefined &&
      candidate.cacheRead === undefined &&
      candidate.cache_read_input_tokens === undefined &&
      cacheRead > 0 &&
      rawInput >= cacheRead;
    const input = inputIncludesCached ? rawInput - cacheRead : rawInput;
    usage.input += input;
    usage.output += output;
    usage.cacheRead += cacheRead;
    usage.cacheWrite += cacheWrite;
    usage.total +=
      count(candidate.totalTokens ?? candidate.total_tokens) ||
      input + output + cacheRead + cacheWrite;
  }
  return usage;
}

/** Map accumulated Engine `RunUsage` into `onRunEnded.usage` telemetry where `inputTokens` is total prompt tokens. */
export function toRunEndedUsage(
  usage: RunUsage | undefined,
  tokens?: number,
): RunEndedUsage | undefined {
  if (!usage && tokens === undefined) return undefined;
  const inputTokens = usage
    ? usage.input + usage.cacheRead + usage.cacheWrite
    : 0;
  const outputTokens = usage?.output ?? 0;
  const cachedTokens = usage?.cacheRead ?? 0;
  const totalTokens = Math.max(usage?.total ?? 0, tokens ?? 0);
  if (
    inputTokens === 0 &&
    outputTokens === 0 &&
    cachedTokens === 0 &&
    totalTokens === 0
  )
    return undefined;
  return { inputTokens, outputTokens, cachedTokens, totalTokens };
}

/** Cost in USD, or undefined when the model has no pricing configured. */
export function runCost(
  usage: RunUsage,
  pricing: ModelPricing | undefined,
): number | undefined {
  if (!pricing) return undefined;
  const rate = (value: number | undefined) =>
    typeof value === "number" && Number.isFinite(value) && value > 0
      ? value
      : 0;
  const cost =
    (usage.input * rate(pricing.input) +
      usage.output * rate(pricing.output) +
      usage.cacheRead * rate(pricing.cacheRead) +
      usage.cacheWrite * rate(pricing.cacheWrite)) /
    1_000_000;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

/**
 * A picture goes from the tool to the model inside the Engine. In the events it would only be a
 * long text that nobody shows, repeated by every event that quotes the tool result.
 */
function withoutBinary(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutBinary);
  if (!isRecord(value)) return value;
  if (typeof value.data === "string" && typeof value.mimeType === "string")
    return { ...value, data: `[${value.data.length} characters omitted]` };
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, withoutBinary(item)]),
  );
}

function engineContentText(value: unknown): string {
  if (typeof value === "string") return value;
  if (isRecord(value)) {
    if (typeof value.data === "string" && typeof value.mimeType === "string")
      return "";
    if (typeof value.text === "string") return value.text;
    if (Array.isArray(value.content)) return engineContentText(value.content);
    if (typeof value.stdout === "string" || typeof value.stderr === "string")
      return `${String(value.stdout ?? "")}${String(value.stderr ?? "")}`;
    return JSON.stringify(value);
  }
  if (Array.isArray(value))
    return value
      .map((item) =>
        isRecord(item) && typeof item.text === "string"
          ? item.text
          : engineContentText(item),
      )
      .join("");
  return value === undefined ? "" : String(value);
}

/** True when a tool started in these events has not reported its end. */
export function hasToolInFlight(
  events: readonly { type: string; toolCallId?: string }[],
): boolean {
  const open = new Set<string>();
  let anonymous = 0;
  for (const event of events) {
    if (event.type === "tool_execution_start") {
      if (event.toolCallId) open.add(event.toolCallId);
      else anonymous += 1;
    } else if (event.type === "tool_execution_end") {
      if (event.toolCallId) open.delete(event.toolCallId);
      else anonymous = Math.max(0, anonymous - 1);
    }
  }
  return open.size > 0 || anonymous > 0;
}

/** Whether the model service ended the last answer at its length limit. */
function wasCutOff(events: readonly EngineAdapterEvent[]): boolean {
  const last = [...events]
    .reverse()
    .find(({ type, raw }) => type === "message_end" && isRecord(raw.message));
  return (
    isRecord(last?.raw.message) && last.raw.message.stopReason === "length"
  );
}

/** The error of the last answer. An answer that broke off and was asked for again does not count. */
function extractEngineFailure(
  events: readonly EngineAdapterEvent[],
): string | undefined {
  for (const event of [...events].reverse()) {
    const raw = event.raw;
    const message = isRecord(raw.message) ? raw.message : undefined;
    const errorMessage =
      (message && typeof message.errorMessage === "string"
        ? message.errorMessage
        : undefined) ??
      (typeof raw.errorMessage === "string" ? raw.errorMessage : undefined);
    const stopReason =
      (message && typeof message.stopReason === "string"
        ? message.stopReason
        : undefined) ??
      (typeof raw.stopReason === "string" ? raw.stopReason : undefined);
    if (
      errorMessage &&
      (stopReason === "error" || event.type === "message_end")
    )
      return errorMessage;
    if (event.type === "message_end" && message?.role === "assistant")
      return undefined;
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function loadRules(cwd: string): Promise<string> {
  const files: string[] = [];
  let current = cwd;
  while (true) {
    for (const name of [
      "AGENTS.override.md",
      "AGENTS.md",
      "AGENTS.MD",
      "CLAUDE.md",
      "CLAUDE.MD",
    ]) {
      const candidate = path.join(current, name);
      try {
        const content = await import("node:fs/promises").then((module) =>
          module.readFile(candidate, "utf8"),
        );
        files.unshift(`Rules from ${candidate}:\n${content.slice(0, 12000)}`);
        break;
      } catch {
        /* next candidate */
      }
    }
    const parent = path.dirname(current);
    if (!parent || parent === current) break;
    current = parent;
  }
  return files.join("\n\n");
}
