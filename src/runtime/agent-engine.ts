import path from "node:path";
import type {
  AgentMode,
  PermissionMode,
  ProviderConfig,
  RunEvent,
  RunSummary,
  Session,
} from "../shared/contracts.js";
import {
  CODEX_CREDENTIAL_REF,
  CodexOAuthBridge,
  type OAuthCredential,
} from "./oauth-bridge.js";
import {
  PiAdapter,
  type PiAdapterEvent,
  type PiToolExecutionEvent,
} from "./pi-adapter.js";
import type { SecretStore } from "./secrets.js";
import type { SkillsManager } from "./skills.js";
import type { SmoothContextController } from "./smooth-context.js";
import type { RuntimeStore } from "./store.js";
import type { VaultAdapter } from "./vault-adapter.js";

export type AgentEventSink = (event: RunEvent) => void;
export interface ApprovalRequest {
  tool: string;
  args: Record<string, unknown>;
  risk: string;
}

export class AgentEngine {
  private readonly controllers = new Map<string, AbortController>();
  private readonly adapters = new Map<string, PiAdapter>();
  private readonly executions = new Map<string, Promise<void>>();
  private readonly cancelledRuns = new Set<string>();
  private readonly ignoredRuns = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly oauth: CodexOAuthBridge;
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
  ) {
    this.approval = approval;
    this.oauth = oauth ?? new CodexOAuthBridge({ secretStore: secrets });
  }

  start(
    sessionId: string,
    prompt: string,
    mode: AgentMode,
    permissionMode: PermissionMode,
    providerId?: string,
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
    const run = this.store.createRun(
      sessionId,
      provider?.id,
      provider?.modelId,
    );
    this.controllers.set(run.id, new AbortController());
    this.store.addMessage(sessionId, "user", prompt);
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
    ).catch((error) => {
      if (this.cancelledRuns.has(run.id)) {
        this.store.updateRun(run.id, "cancelled");
        this.store.setSessionStatus(sessionId, "cancelled");
        this.controllers.delete(run.id);
        this.adapters.delete(run.id);
        this.cancelledRuns.delete(run.id);
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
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
    void execution.finally(() => this.executions.delete(run.id));
    return run;
  }

  async abort(runId: string, timeoutMs = 2_000): Promise<void> {
    if (this.cancelledRuns.has(runId)) return;
    const run = this.store
      .listRuns()
      .find((candidate) => candidate.id === runId);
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
    await adapter?.abort(timeoutMs).catch(() => undefined);
    if (execution)
      await Promise.race([
        execution,
        new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
      ]);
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
  ): Promise<void> {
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
    const vaultContext = this.vault.startSession(
      session.id,
      projectId,
      cwd,
      session.title,
      mode === "goal" ? prompt : undefined,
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
    const skillPrompt = loadedSkills
      .filter((skill) => skill.enabled)
      .map((skill) => `${skill.name}: ${skill.description}`)
      .join("\n");
    const rules = await loadRules(cwd);
    const systemPrompt = [
      `You are TSUNAMI, a coding agent running in ${cwd}. Use Pi's tools to inspect and modify the project. Respect the user's request and report evidence.`,
      rules,
      skillPrompt ? `Available skills (load on demand):\n${skillPrompt}` : "",
      mode === "plan"
        ? "Plan mode: inspect and explain a concrete plan. Do not modify files or run commands."
        : "",
    ]
      .filter(Boolean)
      .join("\n\n");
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
    const piResult = await this.runWithPi(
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
    );
    if (controller.signal.aborted || piResult.cancelled) {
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
    const finalText = piResult.text.trim();
    if (!finalText)
      throw new Error(
        "Pi settled without producing a final assistant message; the turn produced no output",
      );
    const tokens = piResult.tokens;
    this.store.addMessage(session.id, "assistant", finalText);
    const durationMs = Date.now() - Date.parse(run.startedAt);
    this.store.updateRun(run.id, "succeeded", { tokens, durationMs });
    this.store.setSessionStatus(session.id, "completed");
    this.vault.appendResult(session.id, finalText);
    this.vault.endSession(session.id, "completed");
    if (session.contextMode === "smooth") await this.smooth?.onTurnSettled();
    this.fire({
      type: "assistant.final",
      projectId,
      sessionId: session.id,
      runId: run.id,
      payload: { text: finalText, tokens, durationMs },
    });
    this.fire({
      type: "run.finished",
      projectId,
      sessionId: session.id,
      runId: run.id,
      payload: { status: "succeeded", tokens, durationMs },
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
  ): Promise<{ text: string; tokens: number; cancelled: boolean }> {
    const rawCredential =
      provider.protocol !== "openai-codex" && provider.credentialRef
        ? await this.secrets.get(provider.credentialRef)
        : undefined;
    let apiKey: string | undefined;
    let oauthCredential: OAuthCredential | undefined;
    if (provider.protocol === "openai-codex") {
      const bridge =
        provider.credentialRef &&
        provider.credentialRef !== CODEX_CREDENTIAL_REF
          ? new CodexOAuthBridge({
              secretStore: this.secrets,
              credentialRef: provider.credentialRef,
            })
          : this.oauth;
      oauthCredential = await bridge.credential(
        this.controllers.get(runId)?.signal,
      );
    } else {
      apiKey = rawCredential;
    }
    const adapter = new PiAdapter({
      projectRoot: cwd,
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
      sessionDir: path.join(this.dataDir, "pi", session.id, "sessions"),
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
      enableTools: mode !== "plan",
      includeCompatibilityTools: mode !== "plan",
      systemPrompt,
      skillPaths,
      onPermissionRequest: async (input) => {
        this.store.setSessionStatus(session.id, "waiting");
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
          if (!this.controllers.get(runId)?.signal.aborted)
            this.store.setSessionStatus(session.id, "running");
        }
      },
    });
    this.adapters.set(runId, adapter);
    if (!adapter.status.available) {
      await adapter.dispose();
      this.adapters.delete(runId);
      throw new Error(adapter.status.reason ?? "Pi RPC is unavailable");
    }
    try {
      const result = await adapter.run({
        message: prompt,
        timeoutMs: 15 * 60_000,
        // Idle budget, not a total runtime cap: a long task keeps running
        // while it reports progress, but a silent Pi fails closed instead of
        // hanging the session forever.
        idleTimeoutMs: 10 * 60_000,
        onEvent: (event) =>
          this.mapPiEvent(event, projectId, session.id, runId),
      });
      if (result.cancelled)
        return {
          text: result.assistantText,
          tokens: extractPiTokens(result.events),
          cancelled: true,
        };
      const piFailure = extractPiFailure(result.events);
      if (piFailure) throw new Error(`Pi agent failed: ${piFailure}`);
      if (!result.accepted && result.error)
        throw new Error(`Pi agent failed: ${result.error}`);
      if (!result.settled && !result.cancelled)
        throw new Error("Pi agent did not reach agent_settled");
      return {
        text: result.assistantText,
        tokens: extractPiTokens(result.events),
        cancelled: false,
      };
    } finally {
      try {
        if (oauthCredential) {
          const updated = await adapter.readOAuthCredential();
          if (updated)
            await this.oauth.syncCredential(updated, oauthCredential.refresh);
        }
      } finally {
        await adapter.dispose();
        this.adapters.delete(runId);
      }
    }
  }

  private mapPiEvent(
    event: PiAdapterEvent,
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
          payload: { text: delta.delta, source: "pi" },
        });
      return;
    }
    if (
      (event.type === "tool_execution_start" ||
        event.type === "tool_execution_update" ||
        event.type === "tool_execution_end") &&
      "toolCallId" in event
    ) {
      const toolEvent = event as PiToolExecutionEvent;
      const tool = toolEvent.toolName ?? "pi.tool";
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
            source: "pi",
          },
        });
        this.fire({
          type: "tool.running",
          projectId,
          sessionId,
          runId,
          payload: { toolCallId: toolEvent.toolCallId, tool, source: "pi" },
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
            text: piContentText(toolEvent.partialResult).slice(-4000),
            source: "pi",
          },
        });
      }
      if (toolEvent.type === "tool_execution_end") {
        const state = toolEvent.isError ? "failed" : "succeeded";
        const text = piContentText(toolEvent.result);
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
            source: "pi",
          },
        });
      }
      this.fire({
        type: `pi.${toolEvent.type}`,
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
      type: `pi.${event.type}`,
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

export function extractPiTokens(events: readonly PiAdapterEvent[]): number {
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

function piContentText(value: unknown): string {
  if (typeof value === "string") return value;
  if (isRecord(value)) {
    if (typeof value.text === "string") return value.text;
    if (Array.isArray(value.content)) return piContentText(value.content);
    if (typeof value.stdout === "string" || typeof value.stderr === "string")
      return `${String(value.stdout ?? "")}${String(value.stderr ?? "")}`;
    return JSON.stringify(value);
  }
  if (Array.isArray(value))
    return value
      .map((item) =>
        isRecord(item) && typeof item.text === "string"
          ? item.text
          : piContentText(item),
      )
      .join("");
  return value === undefined ? "" : String(value);
}

function extractPiFailure(
  events: readonly PiAdapterEvent[],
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
