import path from "node:path";
import type {
  AgentMode,
  PermissionMode,
  ProviderConfig,
  RunEvent,
  RunSummary,
  Session,
} from "../shared/contracts.js";
import type { ImageBlock } from "./attachments.js";
import {
  EngineAdapter,
  type EngineAdapterEvent,
  type EngineToolExecutionEvent,
} from "./engine-adapter.js";
import { captureRunBaseline, collectRunChanges, GitService } from "./git.js";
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
import type { SecretStore } from "./secrets.js";
import type { SkillsManager } from "./skills.js";
import type { SmoothContextController } from "./smooth-context.js";
import type { RuntimeStore } from "./store.js";
import type { SubagentService } from "./subagent-service.js";
import { createSubagentToolProvider } from "./subagent-tools.js";
import { buildSystemPrompt } from "./system-prompt.js";
import { findVaultEntrypoint, type VaultAdapter } from "./vault-adapter.js";
import {
  parseVaultToolsConfig,
  type VaultToolsConfig,
  vaultToolsPrompt,
} from "./vault-tools.js";
import { parentProjectIdFromRoot } from "./workstations.js";

export type AgentEventSink = (event: RunEvent) => void;
/** Per-run restrictions layered on top of the mode, e.g. for sub-agents. */
export interface RunOverrides {
  readOnly?: boolean;
  allowedTools?: readonly string[];
}

export interface ApprovalRequest {
  tool: string;
  args: Record<string, unknown>;
  risk: string;
}

export class AgentEngine {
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
  private mcpTools?: McpAgentToolProvider;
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
  ) {
    this.approval = approval;
    this.oauth = oauth ?? new CodexOAuthBridge({ secretStore: secrets });
  }

  /** Offer the Host's connected MCP tools to the agent on later runs. */
  setMcpTools(provider: McpAgentToolProvider | undefined): void {
    this.mcpTools = provider;
  }

  /** Offer model-facing sub-agent tools on later runs. */
  setSubagents(service: SubagentService | undefined): void {
    this.subagents = service;
  }

  start(
    sessionId: string,
    prompt: string,
    mode: AgentMode,
    permissionMode: PermissionMode,
    providerId?: string,
    attachments?: { images: ImageBlock[]; attachmentIds: string[] },
    overrides?: RunOverrides,
  ): RunSummary {
    const session = this.store.getSession(sessionId);
    if (!session) throw new Error("Session not found");
    const project = this.store
      .listProjects()
      .find((candidate) => candidate.id === session.projectId);
    if (!project) throw new Error("Project not found");
    const providers = this.store.listProviders();
    const provider = providerId
      ? providers.find(
          (candidate) => candidate.id === providerId && candidate.enabled,
        )
      : providers.find((candidate) => candidate.enabled);
    if (providerId && !provider)
      throw new Error("Selected model provider is unavailable");
    const userMessage = this.store.addMessage(sessionId, "user", prompt);
    if (attachments?.attachmentIds.length)
      this.store.linkMessageAttachments(
        userMessage.id,
        attachments.attachmentIds,
      );
    const run = this.store.createRun(
      sessionId,
      provider?.id,
      provider?.modelId,
      userMessage.id,
    );
    this.store.setRunConfig(run.id, {
      mode,
      permissionMode,
      ...(provider ? { providerId: provider.id } : {}),
    });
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
   * before the crash. `allowUnknown` must only be set after the user confirmed
   * how a tool call with an uncertain outcome should be treated.
   */
  resume(
    runId: string,
    options: { allowUnknown?: boolean; note?: string } = {},
  ): RunSummary {
    const previous = this.store.getRun(runId);
    if (!previous) throw new Error("Run not found");
    const config = this.store.getRunConfig(runId);
    if (!config) throw new Error("Run has no saved launch config to resume");
    const session = this.store.getSession(previous.sessionId);
    if (!session) throw new Error("Session not found");
    const project = this.store
      .listProjects()
      .find((candidate) => candidate.id === session.projectId);
    if (!project) throw new Error("Project not found");
    const provider = this.store
      .listProviders()
      .find(
        (candidate) =>
          candidate.enabled &&
          (config.providerId ? candidate.id === config.providerId : true),
      );
    if (!provider) throw new Error("The run's model provider is unavailable");
    if (!this.store.reopenRun(runId, options.allowUnknown === true))
      throw new Error(`Run cannot be resumed from status ${previous.status}`);
    const run = this.store.getRun(runId) as RunSummary;
    const prompt = [
      "The previous run of this task was interrupted (the host stopped before it finished).",
      "Review the conversation so far, check the current state of the workspace, and continue from where you left off.",
      "Do not repeat steps that already completed.",
      options.note ?? "",
    ]
      .filter(Boolean)
      .join(" ");
    this.fire({
      type: "run.resumed",
      projectId: project.id,
      sessionId: session.id,
      runId,
      payload: { allowUnknown: options.allowUnknown === true },
    });
    return this.launch(
      run,
      session,
      project,
      prompt,
      config.mode as AgentMode,
      config.permissionMode,
      provider,
      [],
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
  ): RunSummary {
    const sessionId = session.id;
    // A resumed run reuses its id; stop ignoring events from its earlier end.
    const ignored = this.ignoredRuns.get(run.id);
    if (ignored) clearTimeout(ignored);
    this.ignoredRuns.delete(run.id);
    this.controllers.set(run.id, new AbortController());
    const baseline = captureRunBaseline(project.rootPath, this.git).catch(
      () => undefined,
    );
    let changesPromise: Promise<void> | undefined;
    const finishChanges = () => {
      changesPromise ??= (async () => {
        const changes = await collectRunChanges(
          project.rootPath,
          await baseline,
          this.git,
        ).catch(() => []);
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
    this.fire({
      type: "run.queued",
      projectId: project.id,
      sessionId,
      runId: run.id,
      payload: { mode, permissionMode },
    });
    const execution = this.execute(
      run,
      session,
      project.id,
      project.rootPath,
      prompt,
      mode,
      permissionMode,
      provider,
      baseline,
      finishChanges,
      images,
    ).catch(async (error) => {
      await finishChanges().catch(() => undefined);
      if (this.cancelledRuns.has(run.id)) {
        this.store.updateRun(run.id, "cancelled");
        this.store.setSessionStatus(sessionId, "cancelled");
        this.controllers.delete(run.id);
        this.adapters.delete(run.id);
        this.cancelledRuns.delete(run.id);
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      // A run already recorded as succeeded stays succeeded: a failing
      // bookkeeping step after the answer must not flip it (sub-agent callers
      // have already read the result as a success).
      if (this.store.getRun(run.id)?.status === "succeeded") {
        this.fire({
          type: "run.post_success_error",
          projectId: project.id,
          sessionId,
          runId: run.id,
          payload: { error: message },
        });
        return;
      }
      this.store.updateRun(run.id, "failed");
      this.store.setSessionStatus(sessionId, "failed");
      this.store.addMessage(sessionId, "assistant", message);
      this.fire({
        type: "run.failed",
        projectId: project.id,
        sessionId,
        runId: run.id,
        payload: { error: message },
      });
    });
    this.executions.set(run.id, execution);
    void execution.finally(() => {
      this.executions.delete(run.id);
      this.changeFinalizers.delete(run.id);
      this.runOverrides.delete(run.id);
    });
    return run;
  }

  async abort(runId: string, timeoutMs = 2_000): Promise<void> {
    if (this.cancelledRuns.has(runId)) return;
    const run = this.store.getRun(runId);
    if (
      !run ||
      ["succeeded", "failed", "cancelled", "interrupted", "unknown"].includes(
        run.status,
      )
    )
      return;
    this.cancelledRuns.add(runId);
    this.controllers.get(runId)?.abort();
    const adapter = this.adapters.get(runId);
    const execution = this.executions.get(runId);
    this.store.updateRun(runId, "cancelled");
    this.fire({ type: "run.cancelled", runId, payload: {} });
    // A cancelled parent must not leave its sub-agents running unobserved.
    void this.subagents?.cancelChildren(run.sessionId);
    await adapter?.abort(timeoutMs).catch(() => undefined);
    if (execution)
      await Promise.race([
        execution,
        new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
      ]);
    await this.changeFinalizers
      .get(runId)?.()
      .catch(() => undefined);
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
  ): Promise<void> {
    await baseline;
    if (!provider)
      throw new Error(
        "No model configured. Add an API key provider or a local fixture provider in Settings.",
      );
    const controller = this.controllers.get(run.id);
    if (!controller) throw new Error("Run controller missing");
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
    const systemPrompt = buildSystemPrompt({
      cwd,
      mode,
      rules,
      editingTools: mode !== "plan",
    });
    if (session.contextMode === "smooth") {
      if (!this.smooth || !provider.contextWindow)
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
    }
    const engineResult = await this.runWithPi(
      provider,
      session,
      cwd,
      prompt,
      systemPrompt,
      projectId,
      permissionMode,
      mode,
      run.id,
      loadedSkills.filter((skill) => skill.enabled).map((skill) => skill.path),
      parseVaultToolsConfig(this.store.getSettings().vaultTools),
      images,
    );
    if (controller.signal.aborted || engineResult.cancelled) {
      await finishChanges();
      this.store.updateRun(run.id, "cancelled");
      this.store.setSessionStatus(session.id, "cancelled");
      this.vault.endSession(session.id, "interrupted");
      this.controllers.delete(run.id);
      this.adapters.delete(run.id);
      this.cancelledRuns.delete(run.id);
      return;
    }
    // A settled run with no assistant text is not a success. Substituting a
    // reassuring sentence here is what made a broken turn look completed while
    // the run stayed recorded as succeeded.
    const finalText = engineResult.text.trim();
    if (!finalText)
      throw new Error(
        "Engine settled without producing a final assistant message; the turn produced no output",
      );
    const tokens = engineResult.tokens;
    const usage = engineResult.usage;
    const cost = runCost(usage, provider.pricing);
    this.store.addMessage(session.id, "assistant", finalText);
    const durationMs = Date.now() - Date.parse(run.startedAt);
    this.store.updateRun(run.id, "succeeded", { tokens, durationMs });
    this.store.setSessionStatus(session.id, "completed");
    this.vault.appendResult(session.id, finalText);
    this.vault.endSession(session.id, "completed");
    if (session.contextMode === "smooth") await this.smooth?.onTurnSettled();
    await finishChanges();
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
      },
    });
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
  ): Promise<{
    text: string;
    tokens: number;
    usage: RunUsage;
    cancelled: boolean;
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
      const bridge =
        provider.credentialRef &&
        provider.credentialRef !== CODEX_CREDENTIAL_REF
          ? new CodexOAuthBridge({
              secretStore: this.secrets,
              credentialRef: provider.credentialRef,
            })
          : this.oauth;
      oauthBridge = bridge;
      oauthCredential = await bridge.credential(
        this.controllers.get(runId)?.signal,
      );
    } else {
      apiKey = rawCredential;
    }
    // Plan mode and read-only sub-agents inspect the code; they never write.
    const overrides = this.runOverrides.get(runId);
    const readOnly = mode === "plan" || overrides?.readOnly === true;
    // MCP tools are unavailable in plan mode; a failed listing never blocks
    // the run, it only leaves the agent without MCP tools.
    const toolProvider =
      mode === "plan"
        ? undefined
        : composeToolProviders(
            this.mcpTools,
            this.subagents
              ? createSubagentToolProvider(
                  this.subagents,
                  { sessionId: session.id, permissionMode },
                  cwd,
                  (request) =>
                    this.approval({ ...request, runId, sessionId: session.id }),
                )
              : undefined,
          );
    const mcpEndpoint = toolProvider
      ? await startMcpToolEndpoint(
          toolProvider,
          this.controllers.get(runId)?.signal,
        ).catch(() => undefined)
      : undefined;
    const adapter = new EngineAdapter({
      projectRoot: cwd,
      ...(mcpEndpoint
        ? {
            mcpTools: {
              url: mcpEndpoint.url,
              token: mcpEndpoint.token,
              tools: mcpEndpoint.tools,
            },
          }
        : {}),
      model: {
        protocol: provider.protocol,
        baseUrl: provider.baseUrl,
        modelId: provider.modelId,
        ...(provider.contextWindow
          ? { contextWindow: provider.contextWindow }
          : {}),
        apiKey,
        ...(oauthCredential ? { oauthCredential } : {}),
        providerName: provider.name,
        reasoning: provider.capabilities.reasoning,
      },
      sessionDir: path.join(this.dataDir, "engine", session.id, "sessions"),
      sessionId: session.id,
      ...(session.contextMode === "smooth" &&
      this.smooth &&
      provider.contextWindow
        ? {
            smoothProjection: {
              stateFile: this.smooth.getStatus().stateFile,
              contextWindow: provider.contextWindow,
              outputReserve: 8192,
              windowTurns: Math.max(5, this.smooth.getStatus().keepTurns + 32),
            },
          }
        : {}),
      approveProject: true,
      persistSession: true,
      permissionMode,
      readOnlyTools: readOnly,
      allowedTools: overrides?.allowedTools,
      includeCompatibilityTools: !readOnly,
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
      await mcpEndpoint?.close();
      this.adapters.delete(runId);
      throw new Error(adapter.status.reason ?? "Engine RPC is unavailable");
    }
    try {
      const policy = this.retryPolicy;
      const allEvents: EngineAdapterEvent[] = [];
      // Background sub-agents that finished since the last turn report here.
      const notes = this.subagents?.drainNotifications(session.id) ?? [];
      const firstMessage =
        notes.length > 0 ? [...notes, prompt].join("\n\n") : prompt;
      for (let attempt = 1; ; attempt += 1) {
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
          onEvent: (event) =>
            this.mapEngineEvent(event, projectId, session.id, runId),
        });
        allEvents.push(...result.events);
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
          throw new Error(`Engine agent failed: ${failure}`);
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
        await adapter.dispose();
        await mcpEndpoint?.close();
        this.adapters.delete(runId);
      }
    }
  }

  private mapEngineEvent(
    event: EngineAdapterEvent,
    projectId: string,
    sessionId: string,
    runId: string,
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
    if (
      (event.type === "tool_execution_start" ||
        event.type === "tool_execution_update" ||
        event.type === "tool_execution_end") &&
      "toolCallId" in event
    ) {
      const toolEvent = event as EngineToolExecutionEvent;
      const tool = toolEvent.toolName ?? "engine.tool";
      if (toolEvent.type === "tool_execution_start") {
        this.store.addMessage(
          sessionId,
          "assistant",
          `${tool} ${JSON.stringify(toolEvent.args ?? {})}`,
          tool,
          "prepared",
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
        const state = toolEvent.isError ? "failed" : "succeeded";
        const text = engineContentText(toolEvent.result);
        this.store.addMessage(sessionId, "tool", text, tool, state);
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
      }
      this.fire({
        type: `engine.${toolEvent.type}`,
        projectId,
        sessionId,
        runId,
        payload: {
          toolCallId: toolEvent.toolCallId,
          tool: toolEvent.toolName,
          args: toolEvent.args,
          result: toolEvent.result,
          isError: toolEvent.isError,
        },
      });
      return;
    }
    this.fire({
      type: `engine.${event.type}`,
      projectId,
      sessionId,
      runId,
      payload: { raw: event.raw },
    });
  }

  private fire(
    input: Omit<
      RunEvent,
      "eventId" | "sequence" | "timestamp" | "schemaVersion"
    >,
  ): void {
    if (input.runId && this.ignoredRuns.has(input.runId)) return;
    this.emit(this.store.emit(input));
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
    const input = count(candidate.input ?? candidate.input_tokens);
    const output = count(candidate.output ?? candidate.output_tokens);
    const cacheRead = count(candidate.cacheRead);
    const cacheWrite = count(candidate.cacheWrite);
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

function engineContentText(value: unknown): string {
  if (typeof value === "string") return value;
  if (isRecord(value)) {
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
