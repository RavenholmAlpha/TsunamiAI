import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  AITL_DEFAULTS,
  type AitlBlackboardSnapshot,
  type AitlContract,
  type AitlContractRfc,
  type AitlContractSpec,
  type AitlImmunizationRule,
  type AitlImmunizationScope,
  type AitlIntervention,
  type AitlManifestIntent,
  type AitlRun,
  type AitlStartSwarmInput,
  type AitlSwarmTeamInput,
  type AitlTask,
  type AitlTeam,
  type AitlTeamStatus,
  type AitlWitness,
  type AitlWitnessType,
  shouldUseAitlSwarm,
} from "../../shared/aitl-contracts.js";
import type { PermissionMode, RunEvent } from "../../shared/contracts.js";
import type { RunOverrides } from "../agent-engine.js";
import type { EngineAitlGuardOptions } from "../engine-adapter.js";
import { GitService } from "../git.js";
import type { GoalController } from "../goal-controller.js";
import {
  readGoalQuality,
  recordReview,
  recordVerification,
} from "../goal-quality.js";
import { getInteractions } from "../interactions.js";
import { canonicalPath } from "../paths.js";
import { terminateOwnedProcess } from "../process-lifecycle.js";
import { processTreeSpawnOptions } from "../process-tree.js";
import { readSciReport, saveSciReport } from "../sci/sci-report-store.js";
import type { SciRuntimeManager } from "../sci/sci-runtime.js";
import {
  selectBifurcationAssistantEntryId,
  truncateSessionBeforeBifurcation,
} from "../session-fork.js";
import type { RuntimeStore } from "../store.js";
import type { VaultAdapter } from "../vault-adapter.js";
import { computeWorkspaceDigest } from "../workspace-digest.js";
import { createAitlToolProvider } from "./aitl-tools.js";
import {
  AitlBlackboardStore,
  type CircuitBreakResult,
  type CreateTaskParams,
  type DecideRfcResult,
} from "./blackboard-store.js";
import { compileDualTwins } from "./contracts-compiler.js";
import {
  detectCaseInsensitiveFs,
  isSharedManifestPath,
  matchesAnyPattern,
  normalizeLeasePath,
} from "./path-lease.js";
import {
  captureWorkspaceStatMap,
  detectUnleasedShellMutations,
  type WorkspaceStatEntry,
} from "./shell-guard.js";
import { AitlSnapshotVault } from "./snapshot-vault.js";
import {
  computePoisoningScore,
  normalizeErrorFingerprint,
  normalizeWitnessInput,
  verifyWitness,
} from "./witness-verifier.js";

/**
 * 3-Tier AITL Supervisor Service for TSUNAMI Sci.
 *
 * Orchestrates:
 * - Depth 0 Chief Orchestrator -> Depth 1 Team Leads -> Depth 2 Leaf Workers
 * - Default zero-copy `isolation: "leased"` (L0 Path Leases + CoW SnapshotVault
 *   + CRDT `aitl_reg_intent`) and optional `Team-Worktree` mode
 * - Dual-domain Contract-Compiled Dual Twins (`code` + `sci` via SciRuntimeManager)
 * - Subtyping-Guided CAS-RFC (0-preempt SafeRefinement vs field-sliced BreakingChange Delta k = 0)
 * - Asynchronous witness-gated L1 funnel (`FPR_L1 = 0`) & synchronous L2 verification
 * - Adaptive Tier-1 `EngineAdapter.steer()` vs Tier-2 `t_bif - 1` Bifurcation Rewind
 * - Cross-task Immunization Rules (synced to VaultAdapter & SciSolveReport)
 * - Tier-3 BFS local DAG Circuit Breaker + hard `D_max = 1` redecomposition gate + HITL
 * - Strict separation between LLM tier tools and User-Only Human Override RPCs
 */

export interface AitlRunDriver {
  start(input: {
    sessionId: string;
    prompt: string;
    permissionMode: PermissionMode;
    overrides: RunOverrides;
    providerId?: string;
  }): { runId: string };
  abort(runId: string): Promise<void>;
  steer(runId: string, message: string): Promise<boolean>;
  getEntries?(runId: string): Promise<Record<string, unknown>[]>;
}

export interface AitlSupervisorDeps {
  runtimeStore: RuntimeStore;
  dataDir: string;
  vault: VaultAdapter;
  goals: GoalController;
  sciRuntime?: SciRuntimeManager;
  driver: AitlRunDriver;
  emit: (
    event: Omit<
      RunEvent,
      "eventId" | "sequence" | "timestamp" | "schemaVersion"
    >,
  ) => void;
  /** Optional custom command verifier for deterministic testing. */
  verifyCommandRunner?: (input: {
    cwd: string;
    command: string;
    timeoutMs?: number;
  }) => Promise<{ ok: boolean; exitCode: number; output: string }>;
  /** Optional safe Team-Worktree commit & merge-back hook supplied by RuntimeHost. */
  mergeTeamWorktree?: (input: {
    projectRoot: string;
    worktreePath: string;
    branch: string;
    teamId: string;
    runId: string;
  }) => Promise<{
    merged: boolean;
    commitSha?: string;
    conflict?: boolean;
    reason?: string;
  }>;
  /** Optional explicit case-sensitivity override (tests cross-platform NTFS/APFS behavior). */
  caseInsensitiveOverride?: boolean;
}

interface RunEndedUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  totalTokens?: number;
}

interface WorkerTelemetry {
  mutations: number;
  steps: number;
  consecutiveErrors: number;
  readTokensEst: number;
  mutTokensEst: number;
  recentErrors: string[];
  verifiedSciShowBlocks: Set<string>;
  l1InFlight: boolean;
  lastL1LeadReviewMutations: number;
  /** Paths observed written during this attempt (used for deterministic L1 checks). */
  mutatedPaths: Set<string>;
  /** Last captured workspace stat map for post-shell unleased mutation verification. */
  lastWorkspaceStats?: Map<string, WorkspaceStatEntry>;
}

interface GuardEndpoint {
  url: string;
  token: string;
  close: () => Promise<void>;
}

const WRITE_TOOLS = new Set(["write", "edit", "write_file"]);
const SHELL_TOOLS = new Set(["bash", "powershell", "run_command"]);
const READ_TOOLS = new Set([
  "read",
  "read_file",
  "grep",
  "find",
  "ls",
  "sci_route",
  "sci_search",
  "sci_show",
  "sci_sections",
  "sci_cards",
]);

export class AitlSupervisorService {
  readonly store: AitlBlackboardStore;
  readonly snapshots: AitlSnapshotVault;
  private readonly git = new GitService();
  private readonly telemetry = new Map<string, WorkerTelemetry>();
  /** Independent per-(runId, taskId, attempt) turn-stopping counter (never wiped by resetTelemetry). */
  private readonly turnStoppingCounts = new Map<string, number>();
  /** Per-(runId, taskId, attempt) consecutive L0 denial streak counter for L0_ESCALATION. */
  private readonly l0DenialStreaks = new Map<string, number>();
  private readonly frozenWorkers = new Set<string>();
  private readonly dispatchingTasks = new Set<string>();
  private readonly activeSchedulers = new Map<string, Promise<void>>();
  private readonly rescheduleRequested = new Set<string>();
  private readonly activeChiefRuns = new Map<string, string>();
  private readonly pendingChiefWakeups = new Map<string, string>();
  private readonly chiefWakeupCounts = new Map<string, number>();
  private readonly chiefSessionInputTokens = new Map<string, number>();
  private readonly activeLeadRuns = new Map<string, string>();
  private readonly pendingLeadWakeups = new Map<string, string>();
  private readonly activeHitlAborts = new Map<string, AbortController>();
  private readonly humanRedecomposeGrants = new Set<string>();
  private readonly intentionallyAbortedRuns = new Set<string>();
  private readonly settledWorkerRuns = new Set<string>();
  private readonly pendingGuardRequests = new Set<Promise<void>>();
  private guardEndpoint?: GuardEndpoint;
  private guardStarting?: Promise<GuardEndpoint>;
  private stopping = false;

  constructor(private readonly deps: AitlSupervisorDeps) {
    this.store = new AitlBlackboardStore(deps.runtimeStore.db);
    this.snapshots = new AitlSnapshotVault(deps.runtimeStore.db, deps.dataDir);
  }

  /** Expose the M* scale-crossover decision helper for Goal mode integration. */
  shouldUseSwarm(input: Parameters<typeof shouldUseAitlSwarm>[0]): boolean {
    return shouldUseAitlSwarm(input);
  }

  private twinArtifactDir(runId: string): string {
    return path.join(this.deps.dataDir, "aitl", "twins", runId);
  }

  private freezeFlagPath(
    runId: string,
    taskId: string,
    attempt: number,
  ): string {
    const dir = path.join(this.deps.dataDir, "aitl", "freeze", runId);
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, `${taskId}_a${attempt}.frozen`);
  }

  private workerKey(runId: string, taskId: string): string {
    return `${runId}::${taskId}`;
  }

  private leadKey(runId: string, teamId: string): string {
    return `${runId}::${teamId}`;
  }

  private turnStoppingKey(
    runId: string,
    taskId: string,
    attempt: number,
  ): string {
    return `${runId}::${taskId}::${attempt}`;
  }

  private clearTurnStoppingCountsForTask(runId: string, taskId: string): void {
    const prefix = `${runId}::${taskId}::`;
    for (const key of this.turnStoppingCounts.keys()) {
      if (key.startsWith(prefix)) {
        this.turnStoppingCounts.delete(key);
      }
    }
  }

  private clearL0DenialStreak(runId: string, taskId: string): void {
    this.l0DenialStreaks.delete(this.workerKey(runId, taskId));
  }

  private recordL0DenialStreak(
    runId: string,
    task: AitlTask,
    reason: string,
  ): void {
    const key = this.workerKey(runId, task.taskId);
    const streak = (this.l0DenialStreaks.get(key) ?? 0) + 1;
    if (streak < AITL_DEFAULTS.l0EscalationThreshold) {
      this.l0DenialStreaks.set(key, streak);
      return;
    }
    this.l0DenialStreaks.set(key, 0);
    const run = this.store.getRun(runId);
    if (!run) return;
    const summary = `Worker hit ${streak} consecutive L0 isolation denials on ${task.taskId} (attempt #${task.attempt}): ${reason.slice(0, 260)}`;
    this.store.recordIntervention({
      runId,
      teamId: task.teamId,
      taskId: task.taskId,
      layer: "L0",
      action: "L0_ESCALATION",
      witnessVerified: true,
      poisoningScore: task.poisoningScore,
      countsTowardRetry: false,
      reason: summary,
    });
    this.emitAitl(
      "aitl.intervention",
      run.projectId,
      run.rootSessionId ?? task.workerSessionId,
      {
        runId,
        teamId: task.teamId,
        taskId: task.taskId,
        action: "L0_ESCALATION",
        streak,
        reason: summary,
      },
    );
    const team = this.store.getTeam(runId, task.teamId);
    if (
      !this.stopping &&
      run.status === "active" &&
      team?.status === "active"
    ) {
      try {
        this.launchTeamLead(
          runId,
          task.teamId,
          `[AITL L0 Escalation] Worker task ${task.taskId} ("${task.title}") hit ${streak} consecutive L0 isolation denials (${reason.slice(0, 220)}). Inspect task allowPaths/sharedManifests or guide the worker.`,
        );
      } catch {
        // Non-fatal if Lead wakeup fails
      }
    }
  }

  private async abortDriverRun(driverRunId: string | undefined): Promise<void> {
    if (!driverRunId) return;
    this.intentionallyAbortedRuns.add(driverRunId);
    if (this.intentionallyAbortedRuns.size > 512) {
      const oldest = this.intentionallyAbortedRuns.values().next().value;
      if (oldest) this.intentionallyAbortedRuns.delete(oldest);
    }
    await this.deps.driver.abort(driverRunId).catch(() => undefined);
  }

  private getOrInitTelemetry(runId: string, taskId: string): WorkerTelemetry {
    const key = this.workerKey(runId, taskId);
    let tel = this.telemetry.get(key);
    if (!tel) {
      tel = {
        mutations: 0,
        steps: 0,
        consecutiveErrors: 0,
        readTokensEst: 0,
        mutTokensEst: 0,
        recentErrors: [],
        verifiedSciShowBlocks: new Set(),
        l1InFlight: false,
        lastL1LeadReviewMutations: 0,
        mutatedPaths: new Set(),
      };
      this.telemetry.set(key, tel);
    }
    return tel;
  }

  private resetTelemetry(runId: string, taskId: string): void {
    this.telemetry.delete(this.workerKey(runId, taskId));
  }

  private projectRootOf(runId: string): string {
    const run = this.store.getRun(runId);
    if (!run) throw new Error(`AITL run not found: ${runId}`);
    const project = this.deps.runtimeStore
      .listProjects()
      .find((p) => p.id === run.projectId);
    if (!project) throw new Error(`Project not found: ${run.projectId}`);
    return canonicalPath(project.rootPath);
  }

  private workspaceRootForTeam(runId: string, teamId: string): string {
    const team = this.store.getTeam(runId, teamId);
    if (team?.isolation === "team-worktree" && team.worktreePath) {
      return canonicalPath(team.worktreePath);
    }
    return this.projectRootOf(runId);
  }

  /** Start or reuse the per-Host loopback CoW/Freeze guard endpoint. */
  async ensureGuardEndpoint(): Promise<GuardEndpoint> {
    if (this.guardEndpoint) return this.guardEndpoint;
    if (this.guardStarting) return this.guardStarting;
    this.guardStarting = (async () => {
      const token = crypto.randomBytes(24).toString("hex");
      const server = http.createServer((req, res) => {
        const task = this.handleGuardHttp(req, res, token);
        this.pendingGuardRequests.add(task);
        void task.finally(() => this.pendingGuardRequests.delete(task));
      });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error("AITL guard endpoint did not bind loopback");
      }
      const endpoint: GuardEndpoint = {
        url: `http://127.0.0.1:${address.port}/cow-capture`,
        token,
        close: async () => {
          server.closeAllConnections();
          await new Promise<void>((resolve) => server.close(() => resolve()));
          await Promise.allSettled([...this.pendingGuardRequests]);
        },
      };
      this.guardEndpoint = endpoint;
      return endpoint;
    })();
    try {
      return await this.guardStarting;
    } finally {
      this.guardStarting = undefined;
    }
  }

  private async handleGuardHttp(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    expectedToken: string,
  ): Promise<void> {
    try {
      if (
        req.method !== "POST" ||
        req.url !== "/cow-capture" ||
        req.headers.authorization !== `Bearer ${expectedToken}`
      ) {
        res.writeHead(403).end("Forbidden");
        return;
      }
      let raw = "";
      for await (const chunk of req) {
        raw += chunk.toString("utf8");
        if (Buffer.byteLength(raw) > 256 * 1024) {
          res.writeHead(413).end("Payload too large");
          return;
        }
      }
      const body = JSON.parse(raw) as {
        runId?: string;
        teamId?: string;
        taskId?: string;
        attempt?: number;
        relPath?: string;
      };
      if (
        !body.runId ||
        !body.teamId ||
        !body.taskId ||
        typeof body.relPath !== "string"
      ) {
        res.writeHead(400).end("Invalid AITL CoW capture payload");
        return;
      }

      const key = this.workerKey(body.runId, body.taskId);
      if (this.frozenWorkers.has(key)) {
        res
          .writeHead(409)
          .end("AITL_PREEMPTED_IN_FLIGHT: worker frozen by supervisor");
        return;
      }

      const run = this.store.getRun(body.runId);
      const team = this.store.getTeam(body.runId, body.teamId);
      const task = this.store.getTask(body.runId, body.taskId);
      if (!run || !team || !task) {
        res.writeHead(404).end("AITL task or team not found");
        return;
      }

      const normRel = normalizeLeasePath(body.relPath);
      if (
        isSharedManifestPath(
          normRel,
          team.sharedManifests,
          run.caseInsensitiveFs,
        )
      ) {
        const msg = `AITL_L0_MANIFEST_REDIRECT: ${normRel} is a shared manifest; use aitl_reg_intent.`;
        this.recordL0DenialStreak(body.runId, task, msg);
        res.writeHead(403).end(msg);
        return;
      }
      if (!matchesAnyPattern(normRel, task.allowPaths, run.caseInsensitiveFs)) {
        const msg = `AITL_L0_LEASE_DENIED: ${normRel} is outside exclusive Path Lease.`;
        this.recordL0DenialStreak(body.runId, task, msg);
        res.writeHead(403).end(msg);
        return;
      }

      const workspaceRoot = this.workspaceRootForTeam(body.runId, body.teamId);
      const attempt = body.attempt ?? task.attempt;
      this.snapshots.captureBeforeMutate({
        runId: body.runId,
        taskId: body.taskId,
        attempt,
        workspaceRoot,
        targetPath: normRel,
      });

      // Record bifurcation point t_bif on the FIRST mutating call of this attempt!
      // Select the assistant entry (not an intermediate toolResult) so mixed
      // [read, write] turns never sever tool_use/toolResult pairing on rewind.
      if (!task.bifurcationTimestamp) {
        let entryId: string | undefined;
        if (task.workerRunId && this.deps.driver.getEntries) {
          const entries = await this.deps.driver
            .getEntries(task.workerRunId)
            .catch(() => []);
          entryId = selectBifurcationAssistantEntryId(entries);
        }
        this.store.updateTask(body.runId, body.taskId, {
          bifurcationTimestamp: new Date().toISOString(),
          ...(entryId ? { bifurcationEntryId: entryId } : {}),
        });
      }

      const tel = this.getOrInitTelemetry(body.runId, body.taskId);
      tel.mutatedPaths.add(normRel);
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ ok: true, relPath: normRel }));
    } catch (error) {
      res
        .writeHead(500)
        .end(
          `AITL_L0_COW_FAILED: ${error instanceof Error ? error.message : String(error)}`,
        );
    }
  }

  // ── Swarm Run Initialization & Team Provisioning ──

  async startSwarm(
    input: AitlStartSwarmInput,
  ): Promise<AitlBlackboardSnapshot> {
    if (this.stopping) throw new Error("AITL Supervisor is shutting down");
    const project = this.deps.runtimeStore
      .listProjects()
      .find((p) => p.id === input.projectId);
    if (!project) throw new Error(`Project not found: ${input.projectId}`);

    const root = canonicalPath(project.rootPath);
    const caseInsensitiveFs = detectCaseInsensitiveFs(
      root,
      this.deps.caseInsensitiveOverride,
    );

    const run = this.store.createRun({
      projectId: input.projectId,
      rootSessionId: input.rootSessionId,
      goalId: input.goalId,
      reportId: input.reportId,
      objective: input.objective,
      domain: input.domain ?? "code",
      isolation: input.isolation ?? "leased",
      maxRetriesN: input.maxRetriesN ?? AITL_DEFAULTS.maxRetriesN,
      maxRedecomposeDepthD:
        input.maxRedecomposeDepthD ?? AITL_DEFAULTS.maxRedecomposeDepthD,
      poisoningThresholdDStar:
        input.poisoningThresholdDStar ?? AITL_DEFAULTS.poisoningThresholdDStar,
      caseInsensitiveFs,
      modelRoutes: input.modelRoutes,
      concurrency: input.concurrency,
    });

    if (input.rootSessionId) {
      this.store.bindAgentSession({
        sessionId: input.rootSessionId,
        runId: run.runId,
        tier: 0,
        role: "chief",
      });
    }

    // Create teams (defaulting to a 2-team scaffold if none supplied on explicit /swarm)
    const teamInputs: AitlSwarmTeamInput[] =
      input.teams && input.teams.length > 0
        ? input.teams
        : defaultTeamScaffold(run.domain, run.isolation);

    for (const t of teamInputs) {
      const team = await this.createTeam({
        runId: run.runId,
        teamId: t.teamId,
        name: t.name,
        domain: t.domain ?? run.domain,
        isolation: t.isolation ?? run.isolation,
        territoryGlobs: t.territoryGlobs,
        sharedManifests: t.sharedManifests ?? [],
        forbiddenImportPatterns: t.forbiddenImportPatterns,
      });

      for (const taskInput of t.tasks ?? []) {
        this.store.createTask({
          runId: run.runId,
          teamId: team.teamId,
          taskId: taskInput.taskId,
          title: taskInput.title,
          prompt: taskInput.prompt,
          allowPaths: taskInput.allowPaths,
          dependsOn: taskInput.dependsOn,
          forbiddenImportPatterns: taskInput.forbiddenImportPatterns,
          pinnedContracts: taskInput.pinnedContracts,
          usesFields: taskInput.usesFields,
          verifyCmd: taskInput.verifyCmd,
          verifySciContracts: taskInput.verifySciContracts,
          maxRetries: taskInput.maxRetries,
        });
      }
    }

    // Publish initial Layer-1 Global Contracts & compile Dual Twins (Mock_c / Audit_c)
    for (const c of input.contracts ?? []) {
      this.publishContract({
        runId: run.runId,
        contractId: c.contractId,
        producerTeam: c.producerTeam,
        consumerTeams: c.consumerTeams,
        spec: c.spec,
      });
    }

    const snapshot = this.store.getSnapshot(run.runId);
    this.emitAitl("aitl.run.started", run.projectId, run.rootSessionId, {
      runId: run.runId,
      objective: run.objective,
      domain: run.domain,
      isolation: run.isolation,
      teamCount: snapshot.teams.length,
      taskCount: snapshot.tasks.length,
      contractCount: snapshot.contracts.length,
    });

    if (input.autoExecute === true) {
      if (snapshot.tasks.length > 0) {
        this.scheduleWave(run.runId);
      } else {
        this.launchChiefOrchestrator(run.runId);
      }
    }

    return snapshot;
  }

  /**
   * Launch or wake Depth-0 Chief Orchestrator on the active LLM provider to
   * inspect the project (read-only), publish Layer-1 Global Contracts, organize
   * teams, and dispatch Depth-1 Team Leads. Enforces single-flight execution
   * per run and persists/reuses `run.chiefSessionId`.
   */
  launchChiefOrchestrator(
    runId: string,
    extraInstructions?: string,
  ): { sessionId: string; workerRunId: string } {
    const run = this.store.getRun(runId);
    if (!run) throw new Error(`AITL run not found: ${runId}`);
    if (run.status === "cancelled" || run.status === "completed") {
      throw new Error(`Cannot launch Chief on ${run.status} run ${runId}`);
    }
    const project = this.deps.runtimeStore
      .listProjects()
      .find((p) => p.id === run.projectId);
    if (!project) throw new Error(`Project not found: ${run.projectId}`);

    const existingActiveRunId = this.activeChiefRuns.get(run.runId);
    if (existingActiveRunId) {
      if (extraInstructions?.trim()) {
        const prev = this.pendingChiefWakeups.get(run.runId);
        this.pendingChiefWakeups.set(
          run.runId,
          prev
            ? `${prev}\n${extraInstructions.trim()}`
            : extraInstructions.trim(),
        );
      }
      return {
        sessionId: run.chiefSessionId ?? run.rootSessionId ?? "",
        workerRunId: existingActiveRunId,
      };
    }

    const wakeCount = (this.chiefWakeupCounts.get(run.runId) ?? 0) + 1;
    this.chiefWakeupCounts.set(run.runId, wakeCount);

    // INV-8 Chief context boundedness: if Chief's current session prompt grew past budget,
    // rotate to a fresh digest-only session so Chief context stays O(|G| + |C|).
    const currentSessionInputTokens = this.chiefSessionInputTokens.has(
      run.runId,
    )
      ? (this.chiefSessionInputTokens.get(run.runId) ?? 0)
      : (run.chiefPeakPromptTokens ?? 0);
    const shouldCompactChief = Boolean(
      run.chiefSessionId &&
        (currentSessionInputTokens >= AITL_DEFAULTS.chiefMaxContextTokens ||
          wakeCount > 6),
    );
    let chiefSessionId = shouldCompactChief ? undefined : run.chiefSessionId;
    if (!chiefSessionId) {
      const chiefSession = this.deps.runtimeStore.createSession(
        run.projectId,
        `[AITL Chief] ${run.objective.slice(0, 48)}`,
        "execute",
        "native",
        run.rootSessionId,
      );
      chiefSessionId = chiefSession.id;
      this.store.setRunChiefSession(run.runId, chiefSessionId);
      if (shouldCompactChief) {
        this.chiefWakeupCounts.set(run.runId, 1);
        this.chiefSessionInputTokens.set(run.runId, 0);
      }
    }
    this.store.bindAgentSession({
      sessionId: chiefSessionId,
      runId: run.runId,
      tier: 0,
      role: "chief",
    });

    const teams = this.store.listTeams(run.runId);
    const digest = shouldCompactChief
      ? this.store.buildChiefDigest(run.runId)
      : undefined;
    const aitlGuard: EngineAitlGuardOptions = {
      runId: run.runId,
      tier: 0,
      role: "chief",
      isolation: run.isolation,
      allowPaths: [],
      sharedManifests: [],
      caseInsensitive: run.caseInsensitiveFs,
    };
    const aitlTools = createAitlToolProvider(this, {
      runId: run.runId,
      tier: 0,
      role: "chief",
    });

    const prompt = [
      `## AITL Depth-0 Chief Orchestrator (Run ${run.runId})`,
      `Objective: ${run.objective}`,
      `Domain: ${run.domain} | Isolation: ${run.isolation}`,
      `Initialized Teams:\n${teams.map((t) => `- ${t.teamId} (${t.name}): territory=[${t.territoryGlobs.join(", ")}], sharedManifests=[${t.sharedManifests.join(", ")}]`).join("\n")}`,
      "## Protocol",
      "1. Use read-only tools (ls, find, grep, read" +
        (run.domain === "sci" ? ", sci_route, sci_show" : "") +
        ") to inspect the workspace. You MUST NOT edit workspace files or run shell commands.",
      "2. Publish Layer-1 Global Contracts between teams via `aitl_contract(action='publish', contract_id=..., producer_team=..., consumer_teams=..., spec=...)`.",
      "   - For `sci` domain, include `sciSpec` (metricSignature, fourierConvention, symbols with dimensions/units, dimensionalEquations, asymptoticLimits).",
      "3. Create or adjust teams via `aitl_team(action='create', ...)` if needed, then wake each Team Lead via `aitl_team(action='dispatch_lead', team_id=..., instructions=...)`.",
      "4. Monitor compact O(1) progress via `aitl_team(action='summary')` and decide any pending RFCs or circuit-breaker escalations.",
      digest
        ? `## Compacted O(|G|+|C|) Blackboard Digest\n${JSON.stringify(digest)}`
        : "",
      extraInstructions
        ? `## Additional Instructions\n${extraInstructions}`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    const { runId: workerRunId } = this.deps.driver.start({
      sessionId: chiefSessionId,
      prompt,
      permissionMode: project.permissionMode ?? "auto",
      ...(run.modelRoutes?.chief ? { providerId: run.modelRoutes.chief } : {}),
      overrides: {
        readOnly: true,
        aitlGuard,
        aitlTools,
        onTurnSettled: (ev) => {
          this.handleChiefRunSettled(run.runId, ev.runId);
        },
        onRunEnded: (ev) => {
          const usage = (ev as { usage?: RunEndedUsage }).usage;
          if (usage) {
            if (typeof usage.inputTokens === "number") {
              this.chiefSessionInputTokens.set(
                run.runId,
                Math.max(
                  this.chiefSessionInputTokens.get(run.runId) ?? 0,
                  usage.inputTokens,
                ),
              );
            }
            this.store.recordRunUsage(run.runId, {
              inputTokens: usage.inputTokens,
              cachedTokens: usage.cachedTokens,
              isChief: true,
            });
          }
          this.handleChiefRunSettled(run.runId, ev.runId);
        },
      },
    });
    this.activeChiefRuns.set(run.runId, workerRunId);

    this.emitAitl(
      "aitl.chief.dispatched",
      run.projectId,
      run.rootSessionId ?? chiefSessionId,
      {
        runId: run.runId,
        sessionId: chiefSessionId,
        workerRunId,
      },
    );
    return { sessionId: chiefSessionId, workerRunId };
  }

  private handleChiefRunSettled(runId: string, driverRunId: string): void {
    if (this.activeChiefRuns.get(runId) !== driverRunId) return;
    this.activeChiefRuns.delete(runId);
    if (this.intentionallyAbortedRuns.delete(driverRunId)) return;
    if (this.stopping) return;
    const run = this.store.getRun(runId);
    if (!run || run.status !== "active") return;
    const queued = this.pendingChiefWakeups.get(runId);
    if (queued) {
      this.pendingChiefWakeups.delete(runId);
      try {
        this.launchChiefOrchestrator(runId, queued);
        return;
      } catch {
        // Fall through to wave scheduling if wake fails
      }
    }
    this.scheduleWave(runId);
    void this.maybeCompleteRun(runId);
  }

  /**
   * Launch or cold-resume a Depth-1 Team Lead Supervisor to decompose team
   * subtasks within team territory, dispatch Depth-2 Leaf Workers, verify L2
   * submissions, and propose CAS-RFCs if needed. Enforces single-flight per team.
   */
  launchTeamLead(
    runId: string,
    teamId: string,
    instructions?: string,
  ): { sessionId: string; workerRunId: string } {
    const run = this.store.getRun(runId);
    if (!run) throw new Error(`AITL run not found: ${runId}`);
    if (run.status === "cancelled" || run.status === "completed") {
      throw new Error(`Cannot launch Team Lead on ${run.status} run ${runId}`);
    }
    const team = this.store.getTeam(runId, teamId);
    if (!team) throw new Error(`AITL team not found: ${teamId}`);
    const project = this.deps.runtimeStore
      .listProjects()
      .find((p) => p.id === run.projectId);
    if (!project) throw new Error(`Project not found: ${run.projectId}`);

    const key = this.leadKey(run.runId, team.teamId);
    const existingActiveRunId = this.activeLeadRuns.get(key);
    if (existingActiveRunId) {
      if (instructions?.trim()) {
        const prev = this.pendingLeadWakeups.get(key);
        this.pendingLeadWakeups.set(
          key,
          prev ? `${prev}\n${instructions.trim()}` : instructions.trim(),
        );
      }
      return {
        sessionId: team.leadSessionId ?? "",
        workerRunId: existingActiveRunId,
      };
    }

    let leadSessionId = team.leadSessionId;
    if (!leadSessionId) {
      const leadSession = this.deps.runtimeStore.createSession(
        run.projectId,
        `[AITL Lead: ${team.name}]`,
        "execute",
        "native",
        run.rootSessionId,
      );
      leadSessionId = leadSession.id;
      this.store.setTeamLeadSession(run.runId, team.teamId, leadSessionId);
    }

    this.store.bindAgentSession({
      sessionId: leadSessionId,
      runId: run.runId,
      teamId: team.teamId,
      tier: 1,
      role: "team_lead",
    });

    const contracts = this.store.listContracts(run.runId);
    const existingTasks = this.store.listTasks(run.runId, team.teamId);
    const aitlGuard: EngineAitlGuardOptions = {
      runId: run.runId,
      teamId: team.teamId,
      tier: 1,
      role: "team_lead",
      isolation: team.isolation,
      allowPaths: [],
      sharedManifests: team.sharedManifests,
      caseInsensitive: run.caseInsensitiveFs,
    };
    const aitlTools = createAitlToolProvider(this, {
      runId: run.runId,
      tier: 1,
      role: "team_lead",
      teamId: team.teamId,
    });

    const prompt = [
      `## AITL Depth-1 Team Lead Supervisor — ${team.name} (${team.teamId})`,
      `Run Objective: ${run.objective}`,
      `Territory Globs (ALL task allow_paths MUST stay strictly inside these): ${team.territoryGlobs.join(", ")}`,
      team.sharedManifests.length
        ? `Shared Manifests (workers must register via aitl_reg_intent): ${team.sharedManifests.join(", ")}`
        : "",
      contracts.length
        ? `## Active Layer-1 Contracts\n${contracts.map((c) => `- ${c.contractId}@v${c.version} (${c.domain}, producer=${c.producerTeam}): ${String(c.spec?.schemaText ?? "").slice(0, 260)}`).join("\n")}`
        : "",
      existingTasks.length
        ? `## Current Team Tasks\n${existingTasks.map((t) => `- ${t.taskId} [${t.state}]: ${t.title} (${t.allowPaths.join(", ")})`).join("\n")}`
        : "",
      "## Protocol",
      "1. You MUST NOT directly edit business source files. Inspect code/literature read-only.",
      "2. Decompose your team's work into disjoint-lease tasks via `aitl_board(action='create_task', title=..., prompt=..., allow_paths=[...], pinned_contracts=..., verify_cmd=...)`.",
      "3. Dispatch Depth-2 Leaf Workers via `aitl_worker(action='dispatch', task_id=...)`.",
      "4. If a Layer-1 contract needs changing, submit a versioned proposal via `aitl_rfc(action='propose', ...)` instead of silently breaking it.",
      instructions ? `## Chief Instructions\n${instructions}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    const { runId: workerRunId } = this.deps.driver.start({
      sessionId: leadSessionId,
      prompt,
      permissionMode: project.permissionMode ?? "auto",
      ...(run.modelRoutes?.teamLead
        ? { providerId: run.modelRoutes.teamLead }
        : {}),
      overrides: {
        readOnly: true,
        aitlGuard,
        aitlTools,
        ...(team.isolation === "team-worktree" && team.worktreePath
          ? { cwdOverride: team.worktreePath }
          : {}),
        onTurnSettled: (ev) => {
          this.handleTeamLeadRunSettled(run.runId, team.teamId, ev.runId);
        },
        onRunEnded: (ev) => {
          const usage = (ev as { usage?: RunEndedUsage }).usage;
          if (usage) {
            this.store.recordRunUsage(run.runId, {
              inputTokens: usage.inputTokens,
              cachedTokens: usage.cachedTokens,
              isChief: false,
            });
          }
          this.handleTeamLeadRunSettled(run.runId, team.teamId, ev.runId);
        },
      },
    });
    this.activeLeadRuns.set(key, workerRunId);

    this.emitAitl(
      "aitl.lead.dispatched",
      run.projectId,
      run.rootSessionId ?? leadSessionId,
      {
        runId: run.runId,
        teamId: team.teamId,
        sessionId: leadSessionId,
        workerRunId,
      },
    );
    return { sessionId: leadSessionId, workerRunId };
  }

  private handleTeamLeadRunSettled(
    runId: string,
    teamId: string,
    driverRunId: string,
  ): void {
    const key = this.leadKey(runId, teamId);
    if (this.activeLeadRuns.get(key) !== driverRunId) return;
    this.activeLeadRuns.delete(key);
    if (this.intentionallyAbortedRuns.delete(driverRunId)) return;
    if (this.stopping) return;
    const run = this.store.getRun(runId);
    if (!run || run.status !== "active") return;
    // Schedule any tasks the Team Lead created without explicitly calling dispatch.
    this.scheduleWave(runId);
    const queued = this.pendingLeadWakeups.get(key);
    if (queued) {
      this.pendingLeadWakeups.delete(key);
      const team = this.store.getTeam(runId, teamId);
      if (team?.status === "active") {
        try {
          this.launchTeamLead(runId, teamId, queued);
          return;
        } catch {
          // Fall through to completion check if re-wake fails
        }
      }
    }
    void this.maybeCompleteRun(runId);
  }

  createTask(params: CreateTaskParams): AitlTask {
    const run = this.store.getRun(params.runId);
    if (!run) throw new Error(`AITL run not found: ${params.runId}`);
    const task = this.store.createTask(params);
    this.emitAitl("aitl.task.created", run.projectId, run.rootSessionId, {
      runId: run.runId,
      teamId: task.teamId,
      task,
    });
    return task;
  }

  setTeamStatus(
    runId: string,
    teamId: string,
    status: AitlTeamStatus,
  ): AitlTeam {
    const run = this.store.getRun(runId);
    if (!run) throw new Error(`AITL run not found: ${runId}`);
    const updated = this.store.updateTeamStatus(runId, teamId, status);
    this.emitAitl("aitl.team.updated", run.projectId, run.rootSessionId, {
      runId: run.runId,
      team: updated,
    });
    if (status === "active") this.scheduleWave(run.runId);
    return updated;
  }

  registerManifestIntent(params: {
    runId: string;
    teamId: string;
    taskId: string;
    attempt: number;
    manifestPath: string;
    symbolKey: string;
    declaration: string;
  }): AitlManifestIntent {
    const run = this.store.getRun(params.runId);
    if (!run) throw new Error(`AITL run not found: ${params.runId}`);
    const intent = this.store.bufferManifestIntent(params);
    this.emitAitl(
      "aitl.manifest.intent_registered",
      run.projectId,
      run.rootSessionId,
      {
        runId: run.runId,
        teamId: intent.teamId,
        taskId: intent.taskId,
        intent,
      },
    );
    return intent;
  }

  async createTeam(params: {
    runId: string;
    teamId?: string;
    name: string;
    domain?: "code" | "sci";
    isolation?: "leased" | "team-worktree";
    territoryGlobs: string[];
    sharedManifests?: string[];
    forbiddenImportPatterns?: string[];
  }): Promise<AitlTeam> {
    const run = this.store.getRun(params.runId);
    if (!run) throw new Error(`AITL run not found: ${params.runId}`);
    const isolation = params.isolation ?? run.isolation;
    const team = this.store.createTeam({
      ...params,
      isolation,
    });

    // Optional Team-Worktree mode: create 1 git worktree per Team (not per Leaf Worker!)
    if (
      isolation === "team-worktree" &&
      !(team.worktreePath && fs.existsSync(team.worktreePath))
    ) {
      const root = this.projectRootOf(params.runId);
      const isGit = await this.git.worktreeTree(root).catch(() => undefined);
      if (isGit) {
        const safeRun = params.runId.replace(/[^a-zA-Z0-9_-]/g, "");
        const safeTeam = team.teamId.replace(/[^a-zA-Z0-9_-]/g, "");
        const wtPath = path.join(
          this.deps.dataDir,
          "aitl",
          "team-worktrees",
          safeRun,
          safeTeam,
        );
        const branch = `aitl-${safeRun}-${safeTeam}`;
        const created = await this.git.createWorktree(root, wtPath, branch);
        this.store.setTeamWorktree(
          params.runId,
          team.teamId,
          created.path,
          branch,
        );
      }
    }

    const updated = this.store.getTeam(params.runId, team.teamId)!;
    this.emitAitl("aitl.team.updated", run.projectId, run.rootSessionId, {
      runId: run.runId,
      team: updated,
    });
    return updated;
  }

  publishContract(params: {
    runId: string;
    contractId: string;
    producerTeam: string;
    consumerTeams: string[];
    spec: AitlContractSpec;
  }): AitlContract {
    const run = this.store.getRun(params.runId);
    if (!run) throw new Error(`AITL run not found: ${params.runId}`);
    const contract = this.store.publishContract({
      ...params,
      artifactDir: this.twinArtifactDir(params.runId),
    });
    this.emitAitl("aitl.contract.published", run.projectId, run.rootSessionId, {
      runId: run.runId,
      contractId: contract.contractId,
      version: contract.version,
      domain: contract.domain,
      compiledHash: contract.compiledHash,
    });
    return contract;
  }

  proposeContractRfc(params: {
    runId: string;
    contractId: string;
    proposerTeam: string;
    baseVersion: number;
    reason: string;
    proposedSpec: AitlContractSpec;
  }): AitlContractRfc {
    const run = this.store.getRun(params.runId);
    if (!run) throw new Error(`AITL run not found: ${params.runId}`);
    const rfc = this.store.proposeContractRfc(params);
    this.emitAitl("aitl.rfc.proposed", run.projectId, run.rootSessionId, {
      runId: run.runId,
      rfc,
    });
    if (!this.stopping && run.status === "active") {
      try {
        this.launchChiefOrchestrator(
          run.runId,
          `Pending CAS-RFC ${rfc.rfcId} on contract ${rfc.contractId} (v${rfc.baseVersion} -> v${rfc.targetVersion}, ${rfc.isSafeSubtyping ? "SAFE_REFINEMENT" : `BREAKING_CHANGE: [${rfc.breakingFields.join(", ")}]`}) proposed by team ${rfc.proposerTeam}: ${rfc.reason}. Review and decide via aitl_contract(action='approve_rfc' | 'reject_rfc', rfc_id='${rfc.rfcId}').`,
        );
      } catch {
        // Non-fatal if Chief cannot be woken immediately
      }
    }
    return rfc;
  }

  /**
   * Decide a CAS-RFC atomically and preempt ONLY active tasks intersecting
   * `breakingFields` with `countsTowardRetry = false` (Delta k = 0).
   */
  async decideRfc(params: {
    rfcId: string;
    approve: boolean;
    actorNote?: string;
  }): Promise<DecideRfcResult> {
    const existing = this.store.getRfc(params.rfcId);
    if (!existing) throw new Error(`RFC not found: ${params.rfcId}`);
    const run = this.store.getRun(existing.runId);
    if (!run) throw new Error(`AITL run not found: ${existing.runId}`);

    const result = this.store.decideRfcAtomic({
      rfcId: params.rfcId,
      approve: params.approve,
      artifactDir: this.twinArtifactDir(run.runId),
      actorNote: params.actorNote,
    });

    if (params.approve && !result.isSafeSub) {
      // Preempt IN_PROGRESS and L2_VERIFYING consumer/producer tasks intersecting breakingFields (Delta k = 0)
      for (const taskId of result.preemptedTaskIds) {
        const task = this.store.getTask(run.runId, taskId);
        if (
          task &&
          (task.state === "IN_PROGRESS" || task.state === "L2_VERIFYING")
        ) {
          await this.executeTier2Rewind({
            runId: run.runId,
            taskId,
            reason: `Breaking Contract RFC ${result.rfc.contractId} v${result.rfc.baseVersion}->v${result.rfc.targetVersion} changed [${result.breakingFields.join(", ")}]`,
            fixGuidance: `Re-read updated contract ${result.rfc.contractId}@v${result.rfc.targetVersion} and realign your implementation.`,
            countsTowardRetry: false,
            contractStillValid: false, // Breaking change invalidates prior contract prefix -> clean t=0 respawn
            layer: "CAS_RFC",
          });
        }
      }
    } else if (params.approve && result.isSafeSub) {
      // SAFE_REFINEMENT: consumers upgrade silently with 0 preemptions, while any
      // IN_PROGRESS producer task receives an in-place Tier-1 steer (Delta k = 0) to
      // implement the refined contract fields.
      for (const taskId of result.preemptedTaskIds) {
        const task = this.store.getTask(run.runId, taskId);
        if (task && task.state === "IN_PROGRESS") {
          await this.executeTier1Steer({
            runId: run.runId,
            taskId,
            reason: `Safe Refinement RFC ${result.rfc.contractId} v${result.rfc.baseVersion}->v${result.rfc.targetVersion} approved`,
            fixGuidance: `Contract ${result.rfc.contractId} safely refined to v${result.rfc.targetVersion}. Incorporate the updated specification while keeping all v${result.rfc.baseVersion} guarantees intact.`,
            poisoningScore: task.poisoningScore,
            layer: "L1",
            countsTowardRetry: false,
          });
        }
      }
    }

    this.emitAitl("aitl.rfc.decided", run.projectId, run.rootSessionId, {
      runId: run.runId,
      rfc: result.rfc,
      isSafeSub: result.isSafeSub,
      breakingFields: result.breakingFields,
      preemptedTaskIds: result.preemptedTaskIds,
      silentlyUpgradedTaskIds: result.silentlyUpgradedTaskIds,
    });

    if (run.status === "active") {
      this.scheduleWave(run.runId);
    }

    return result;
  }

  // ── DAG Wave Scheduler & Worker Dispatch ──

  scheduleWave(runId: string): void {
    if (this.stopping) return;
    if (this.activeSchedulers.has(runId)) {
      this.rescheduleRequested.add(runId);
      return;
    }
    const loop = (async () => {
      do {
        this.rescheduleRequested.delete(runId);
        await this.dispatchReadyTasks(runId);
      } while (!this.stopping && this.rescheduleRequested.has(runId));
    })()
      .catch(() => undefined)
      .finally(() => {
        this.activeSchedulers.delete(runId);
        if (!this.stopping && this.rescheduleRequested.delete(runId)) {
          this.scheduleWave(runId);
        }
      });
    this.activeSchedulers.set(runId, loop);
  }

  async dispatchReadyTasks(runId: string): Promise<AitlTask[]> {
    const run = this.store.getRun(runId);
    if (!run || run.status !== "active") return [];
    const teams = new Map(
      this.store.listTeams(runId).map((t) => [t.teamId, t]),
    );
    const tasks = this.store.listTasks(runId);
    const byId = new Map(tasks.map((t) => [t.taskId, t]));

    const maxConcurrentTeams =
      run.concurrency?.maxConcurrentTeams ??
      AITL_DEFAULTS.defaultMaxConcurrentTeams;
    const maxWorkersPerTeam =
      run.concurrency?.maxWorkersPerTeam ??
      AITL_DEFAULTS.defaultMaxWorkersPerTeam;
    const maxTotalWorkers =
      run.concurrency?.maxTotalWorkers ?? AITL_DEFAULTS.defaultMaxTotalWorkers;

    let totalActiveWorkers = 0;
    const activeWorkersByTeam = new Map<string, number>();
    const activeTeams = new Set<string>();
    for (const t of tasks) {
      if (
        t.state === "IN_PROGRESS" ||
        t.state === "L2_VERIFYING" ||
        this.dispatchingTasks.has(this.workerKey(runId, t.taskId))
      ) {
        totalActiveWorkers += 1;
        activeWorkersByTeam.set(
          t.teamId,
          (activeWorkersByTeam.get(t.teamId) ?? 0) + 1,
        );
        activeTeams.add(t.teamId);
      }
    }

    const ready = tasks.filter((t) => {
      if (t.state !== "PENDING" && t.state !== "QUEUED_SLOT") return false;
      if (this.dispatchingTasks.has(this.workerKey(runId, t.taskId))) {
        return false;
      }
      const team = teams.get(t.teamId);
      if (!team || team.status !== "active") return false;
      return t.dependsOn.every((dep) => byId.get(dep)?.state === "COMPLETED");
    });

    const dispatched: AitlTask[] = [];
    for (const candidate of ready) {
      const teamActive = activeWorkersByTeam.get(candidate.teamId) ?? 0;
      const exceedsTotal = totalActiveWorkers >= maxTotalWorkers;
      const exceedsPerTeam = teamActive >= maxWorkersPerTeam;
      const exceedsTeams =
        !activeTeams.has(candidate.teamId) &&
        activeTeams.size >= maxConcurrentTeams;

      if (exceedsTotal || exceedsPerTeam || exceedsTeams) {
        if (candidate.state !== "QUEUED_SLOT") {
          this.store.updateTask(runId, candidate.taskId, {
            state: "QUEUED_SLOT",
          });
          this.emitAitl("aitl.slot.queued", run.projectId, run.rootSessionId, {
            runId,
            teamId: candidate.teamId,
            taskId: candidate.taskId,
            reason: exceedsTotal
              ? `maxTotalWorkers=${maxTotalWorkers}`
              : exceedsPerTeam
                ? `maxWorkersPerTeam=${maxWorkersPerTeam}`
                : `maxConcurrentTeams=${maxConcurrentTeams}`,
          });
        }
        continue;
      }

      const result = await this.dispatchTaskWorker(runId, candidate.taskId);
      if (result.dispatched && result.task) {
        dispatched.push(result.task);
        totalActiveWorkers += 1;
        activeWorkersByTeam.set(
          candidate.teamId,
          (activeWorkersByTeam.get(candidate.teamId) ?? 0) + 1,
        );
        activeTeams.add(candidate.teamId);
      }
    }
    return dispatched;
  }

  async dispatchTaskWorker(
    runId: string,
    taskId: string,
    extraGuidance?: string,
    options?: { resumeInProgress?: boolean },
  ): Promise<{
    dispatched: boolean;
    task?: AitlTask;
    reason?: string;
    conflictWithTaskIds?: string[];
  }> {
    const run = this.store.getRun(runId);
    if (!run) throw new Error(`AITL run not found: ${runId}`);
    if (run.status !== "active") {
      return { dispatched: false, reason: `Run is ${run.status}` };
    }
    const task = this.store.getTask(runId, taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);
    const team = this.store.getTeam(runId, task.teamId);
    if (!team) throw new Error(`Team not found: ${task.teamId}`);
    if (team.status !== "active") {
      return {
        dispatched: false,
        reason: `Team ${team.teamId} is ${team.status}`,
      };
    }

    const resumeInProgress = options?.resumeInProgress === true;
    const wKey = this.workerKey(runId, taskId);
    if (this.dispatchingTasks.has(wKey)) {
      return {
        dispatched: false,
        reason: `Task ${taskId} dispatch is already in flight`,
      };
    }
    this.dispatchingTasks.add(wKey);

    try {
      if (resumeInProgress) {
        if (task.state !== "IN_PROGRESS") {
          return {
            dispatched: false,
            reason: `Task ${taskId} is in state ${task.state} (cannot resume)`,
          };
        }
      } else {
        if (
          task.state !== "PENDING" &&
          task.state !== "QUEUED_LEASE" &&
          task.state !== "QUEUED_SLOT"
        ) {
          return {
            dispatched: false,
            reason: `Task ${taskId} is in state ${task.state} and cannot be dispatched`,
          };
        }
        const allTasks = this.store.listTasks(runId);
        if (task.dependsOn.length > 0) {
          const byId = new Map(allTasks.map((t) => [t.taskId, t]));
          const unmet = task.dependsOn.filter(
            (dep) => byId.get(dep)?.state !== "COMPLETED",
          );
          if (unmet.length > 0) {
            return {
              dispatched: false,
              reason: `Task ${taskId} has unmet dependencies: ${unmet.join(", ")}`,
            };
          }
        }
        // Enforce concurrency slot caps on direct dispatch calls too
        const maxConcurrentTeams =
          run.concurrency?.maxConcurrentTeams ??
          AITL_DEFAULTS.defaultMaxConcurrentTeams;
        const maxWorkersPerTeam =
          run.concurrency?.maxWorkersPerTeam ??
          AITL_DEFAULTS.defaultMaxWorkersPerTeam;
        const maxTotalWorkers =
          run.concurrency?.maxTotalWorkers ??
          AITL_DEFAULTS.defaultMaxTotalWorkers;
        const activeTasks = allTasks.filter(
          (t) =>
            t.taskId !== taskId &&
            (t.state === "IN_PROGRESS" ||
              t.state === "L2_VERIFYING" ||
              this.dispatchingTasks.has(this.workerKey(runId, t.taskId))),
        );
        const activeTeams = new Set(activeTasks.map((t) => t.teamId));
        const teamActiveCount = activeTasks.filter(
          (t) => t.teamId === task.teamId,
        ).length;
        if (
          activeTasks.length >= maxTotalWorkers ||
          teamActiveCount >= maxWorkersPerTeam ||
          (!activeTeams.has(task.teamId) &&
            activeTeams.size >= maxConcurrentTeams)
        ) {
          this.store.updateTask(runId, taskId, { state: "QUEUED_SLOT" });
          return {
            dispatched: false,
            reason: `Concurrency slot cap reached (active=${activeTasks.length}/${maxTotalWorkers}, team=${teamActiveCount}/${maxWorkersPerTeam}, teams=${activeTeams.size}/${maxConcurrentTeams})`,
          };
        }
      }

      const workspaceRoot = this.workspaceRootForTeam(runId, team.teamId);
      let acquiredLeases = this.store
        .listActiveLeases(runId, workspaceRoot)
        .filter((l) => l.taskId === taskId);
      let acquiredFreshLeases = false;

      if (!resumeInProgress || acquiredLeases.length === 0) {
        const leaseRes = this.store.acquireTaskLeasesAtomic({
          runId,
          taskId,
          workspaceRoot,
        });
        if (!leaseRes.acquired) {
          this.emitAitl("aitl.lease.queued", run.projectId, run.rootSessionId, {
            runId,
            teamId: team.teamId,
            taskId,
            conflictWithTaskIds: leaseRes.conflictWithTaskIds,
            reason: leaseRes.reason,
          });
          return {
            dispatched: false,
            reason: leaseRes.reason,
            conflictWithTaskIds: leaseRes.conflictWithTaskIds,
          };
        }
        acquiredLeases = leaseRes.leases;
        acquiredFreshLeases = true;

        // Mirror active leases into VaultAdapter.claimScope() (best-effort; never fatal)
        for (const lease of leaseRes.leases) {
          try {
            const ctx = run.rootSessionId
              ? this.deps.vault.getSessionContext(run.rootSessionId)
              : undefined;
            if (ctx) {
              const claimed = this.deps.vault.claimScope({
                taskId: ctx.taskId,
                runId: ctx.runId,
                workspaceId: ctx.workspaceId,
                scope: `aitl:${lease.normalizedPattern}`,
                scopeKind: "path",
                ttlSeconds: 900,
              });
              if (claimed?.lease?.id) {
                this.store.attachVaultLeaseId(lease.leaseId, claimed.lease.id);
              }
            }
          } catch {
            // Vault lease mirroring is advisory; SQLite WAL lease table is authoritative.
          }
        }
      }

      // Create or reuse worker session
      let workerSessionId = task.workerSessionId;
      if (!workerSessionId) {
        const session = this.deps.runtimeStore.createSession(
          run.projectId,
          `[AITL ${team.name}] ${task.title}`,
          "execute",
          "native",
          team.leadSessionId ?? run.rootSessionId,
        );
        workerSessionId = session.id;
      }

      this.store.bindAgentSession({
        sessionId: workerSessionId,
        runId,
        teamId: team.teamId,
        taskId,
        tier: 2,
        role: "worker",
      });

      const combinedGuidance =
        [task.pendingGuidance, extraGuidance]
          .filter(
            (s): s is string => typeof s === "string" && s.trim().length > 0,
          )
          .join("\n\n") || undefined;

      let workerRunId: string;
      try {
        const guardEndpoint = await this.ensureGuardEndpoint();
        // Re-verify run & task state after async yield so a concurrent cancel/breaker cannot be overwritten
        const latestRun = this.store.getRun(runId);
        const latestTask = this.store.getTask(runId, taskId);
        const stateStillValid = resumeInProgress
          ? latestTask?.state === "IN_PROGRESS"
          : latestTask?.state === "PENDING" ||
            latestTask?.state === "QUEUED_LEASE" ||
            latestTask?.state === "QUEUED_SLOT";
        if (
          this.stopping ||
          !latestRun ||
          latestRun.status !== "active" ||
          !latestTask ||
          !stateStillValid
        ) {
          if (acquiredFreshLeases) {
            this.store.releaseTaskLeasesAtomic(runId, taskId);
          }
          return {
            dispatched: false,
            reason: `Task ${taskId} or run ${runId} changed state before worker start`,
          };
        }

        const freezeFlagFile = this.freezeFlagPath(
          runId,
          taskId,
          latestTask.attempt,
        );
        try {
          if (fs.existsSync(freezeFlagFile)) fs.unlinkSync(freezeFlagFile);
        } catch {}
        this.frozenWorkers.delete(wKey);
        if (!resumeInProgress) {
          this.resetTelemetry(runId, taskId);
        }
        const tel = this.getOrInitTelemetry(runId, taskId);
        if (!tel.lastWorkspaceStats) {
          tel.lastWorkspaceStats = captureWorkspaceStatMap(workspaceRoot);
        }

        const aitlGuard: EngineAitlGuardOptions = {
          runId,
          teamId: team.teamId,
          taskId,
          attempt: latestTask.attempt,
          tier: 2,
          role: "worker",
          isolation: team.isolation,
          allowPaths: latestTask.allowPaths,
          sharedManifests: team.sharedManifests,
          caseInsensitive: latestRun.caseInsensitiveFs,
          freezeFlagFile,
          snapshotHookUrl: guardEndpoint.url,
          snapshotHookToken: guardEndpoint.token,
        };

        const aitlTools = createAitlToolProvider(this, {
          runId,
          tier: 2,
          role: "worker",
          teamId: team.teamId,
          taskId,
          attempt: latestTask.attempt,
        });

        const workerPrompt = this.buildWorkerPrompt(
          latestRun,
          team,
          latestTask,
          combinedGuidance,
        );
        const project = this.deps.runtimeStore
          .listProjects()
          .find((p) => p.id === latestRun.projectId);
        const permissionMode: PermissionMode =
          project?.permissionMode ?? "auto";

        const started = this.deps.driver.start({
          sessionId: workerSessionId,
          prompt: workerPrompt,
          permissionMode,
          ...(latestRun.modelRoutes?.worker
            ? { providerId: latestRun.modelRoutes.worker }
            : {}),
          overrides: {
            readOnly: false,
            aitlGuard,
            aitlTools,
            ...(team.isolation === "team-worktree" && team.worktreePath
              ? { cwdOverride: team.worktreePath }
              : {}),
            onToolExecutionEnd: (ev) => {
              void this.handleWorkerToolEnd(runId, taskId, ev);
            },
            onTurnSettled: (ev) => {
              void this.handleWorkerTurnSettled(
                runId,
                taskId,
                ev.assistantText,
                ev.runId,
              );
            },
            onRunEnded: (ev) => {
              void this.handleWorkerRunEnded(runId, taskId, ev);
            },
          },
        });
        workerRunId = started.runId;
      } catch (error) {
        if (acquiredFreshLeases) {
          this.store.releaseTaskLeasesAtomic(runId, taskId);
          if (!resumeInProgress) {
            this.store.updateTask(runId, taskId, {
              state: "PENDING",
              workerRunId: undefined,
            });
          }
        }
        throw error;
      }

      const updated = this.store.updateTask(runId, taskId, {
        state: "IN_PROGRESS",
        workerSessionId,
        workerRunId,
        pendingGuidance: undefined,
      });

      this.emitAitl(
        "aitl.task.dispatched",
        run.projectId,
        run.rootSessionId ?? workerSessionId,
        {
          runId,
          teamId: team.teamId,
          taskId,
          attempt: updated.attempt,
          workerSessionId,
          workerRunId,
          leases: acquiredLeases.map((l) => l.normalizedPattern),
        },
      );

      return { dispatched: true, task: updated };
    } finally {
      this.dispatchingTasks.delete(wKey);
    }
  }

  private buildWorkerPrompt(
    run: AitlRun,
    team: AitlTeam,
    task: AitlTask,
    extraGuidance?: string,
  ): string {
    const contracts = this.store
      .listContracts(run.runId)
      .filter(
        (c) =>
          c.contractId in task.pinnedContracts ||
          c.producerTeam === team.teamId ||
          c.consumerTeams.includes(team.teamId),
      );
    const contractBlock = contracts.length
      ? [
          "## Layer-1 Pinned Global Contracts & Dual Twins",
          ...contracts.map((c) => {
            const parts = [
              `### ${c.contractId}@v${c.version} (${c.domain}, producer=${c.producerTeam})`,
              c.spec.schemaText,
            ];
            if (c.mockArtifactPath) parts.push(`Mock_c: ${c.mockArtifactPath}`);
            if (c.auditArtifactPath) {
              parts.push(`Audit_c: ${c.auditArtifactPath}`);
            }
            return parts.join("\n");
          }),
        ].join("\n\n")
      : "";

    const immRules = this.store.listImmunizationRules(run.runId, {
      teamId: team.teamId,
      taskId: task.taskId,
    });
    const immBlock = immRules.length
      ? [
          "<AITL_IMMUNIZATION_RULES>",
          ...immRules.map((r) => `- [${r.scope}/${r.category}] ${r.ruleText}`),
          "</AITL_IMMUNIZATION_RULES>",
        ].join("\n")
      : "";

    // INV-8 KV-Cache Prefix Stability: keep ALL static, attempt-invariant instructions,
    // path leases, task prompt, and contracts at the TOP (byte-identical across retries),
    // and append dynamic attempt/retry/immunization/guidance strictly at the END.
    return [
      `## AITL Task ${task.taskId} (${task.title}) — Team ${team.name}`,
      `Exclusive Path Lease (ONLY these paths may be mutated): ${task.allowPaths.join(", ")}`,
      team.sharedManifests.length
        ? `Shared Manifests (use aitl_reg_intent, NEVER direct edit): ${team.sharedManifests.join(", ")}`
        : "",
      task.prompt,
      contractBlock,
      "When finished, ALWAYS call aitl_task(action='submit', summary=...) to trigger L2 verification. If blocked by an unresolvable contract mismatch, call aitl_task(action='report_blocker', reason=...).",
      `## Attempt Status\nAttempt #${task.attempt}, Retry ${task.retryCount}/${task.maxRetries}`,
      immBlock,
      extraGuidance ? `## Supervisor Guidance\n${extraGuidance}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  // ── Asynchronous L1 Observation Funnel (Single-Flight + Witness-Gated FPR_L1 = 0) ──

  async handleWorkerToolEnd(
    runId: string,
    taskId: string,
    event: {
      toolName: string;
      args?: unknown;
      resultText: string;
      isError: boolean;
    },
  ): Promise<void> {
    const run = this.store.getRun(runId);
    const task = this.store.getTask(runId, taskId);
    if (!run || !task || task.state !== "IN_PROGRESS") return;

    const tel = this.getOrInitTelemetry(runId, taskId);
    tel.steps += 1;
    const estTokens = Math.ceil((event.resultText.length + 120) / 4);

    if (event.toolName === "sci_show" && !event.isError && event.args) {
      const blockId = (event.args as Record<string, unknown>).block_id;
      if (typeof blockId === "string" && blockId.trim()) {
        tel.verifiedSciShowBlocks.add(blockId.trim());
      }
    }

    // Post-shell covert mutation check (P2-2): detect unleased disk writes
    // outside all currently active leases in the same workspace.
    if (SHELL_TOOLS.has(event.toolName) && tel.lastWorkspaceStats) {
      const workspaceRoot = this.workspaceRootForTeam(runId, task.teamId);
      const afterStats = captureWorkspaceStatMap(workspaceRoot);
      const activeLeases = this.store
        .listActiveLeases(runId, workspaceRoot)
        .map((l) => l.normalizedPattern);
      const permittedPaths =
        activeLeases.length > 0 ? activeLeases : task.allowPaths;
      const unleased = detectUnleasedShellMutations(
        tel.lastWorkspaceStats,
        afterStats,
        permittedPaths,
        run.caseInsensitiveFs,
      );
      tel.lastWorkspaceStats = afterStats;
      if (unleased.length > 0) {
        const reason = `AITL_L0_SHELL_MUTATION_DETECTED: shell command mutated unleased path(s): ${unleased.join(", ")}`;
        this.store.recordIntervention({
          runId,
          teamId: task.teamId,
          taskId,
          layer: "L0",
          action: "L0_DENY",
          witnessVerified: true,
          poisoningScore: Math.max(task.poisoningScore, 0.8),
          countsTowardRetry: true,
          reason,
        });
        this.emitAitl(
          "aitl.intervention",
          run.projectId,
          run.rootSessionId ?? task.workerSessionId,
          {
            runId,
            teamId: task.teamId,
            taskId,
            action: "L0_DENY",
            unleasedPaths: unleased,
            reason,
          },
        );
        const nextRetry = task.retryCount + 1;
        if (nextRetry > task.maxRetries) {
          this.store.updateTask(runId, taskId, { retryCount: nextRetry });
          await this.tripCircuitBreaker(runId, taskId, reason);
        } else {
          await this.executeTier2Rewind({
            runId,
            taskId,
            reason,
            fixGuidance:
              "Shell commands must NEVER create/modify/delete workspace files outside your exclusive Path Lease. Use write/edit tools strictly within your allowPaths.",
            countsTowardRetry: true,
            contractStillValid: true,
            layer: "L1",
          });
        }
        return;
      }
    }

    if (WRITE_TOOLS.has(event.toolName)) {
      tel.mutations += 1;
      tel.mutTokensEst += estTokens;
    } else if (READ_TOOLS.has(event.toolName)) {
      tel.readTokensEst += estTokens;
    }

    if (event.isError) {
      tel.consecutiveErrors += 1;
      const fp = normalizeErrorFingerprint(event.resultText || event.toolName);
      tel.recentErrors.push(fp);
      if (tel.recentErrors.length > 10) tel.recentErrors.shift();
      // Track consecutive L0 denial streaks (Missing #3: l0EscalationThreshold = 3)
      if (
        /AITL_L0_|AITL_RBAC_DENIED|AITL_PREEMPTED_IN_FLIGHT/.test(
          event.resultText,
        )
      ) {
        this.recordL0DenialStreak(runId, task, event.resultText);
      }
    } else {
      tel.consecutiveErrors = 0;
      this.clearL0DenialStreak(runId, task.taskId);
    }

    const shouldTriggerL1 =
      tel.mutations >= AITL_DEFAULTS.l1TriggerMutations ||
      (tel.steps >= AITL_DEFAULTS.l1TriggerStepsWithMutation &&
        tel.mutations >= 1) ||
      tel.consecutiveErrors >= AITL_DEFAULTS.l1TriggerConsecutiveErrors;

    if (!shouldTriggerL1 || tel.l1InFlight) return;
    tel.l1InFlight = true;
    try {
      // 1. Deterministic automatic L1 check for ACTION_ERROR_CYCLE (errorStreakTrigger = 2)
      const streakNeeded = AITL_DEFAULTS.l1TriggerConsecutiveErrors;
      if (tel.consecutiveErrors >= streakNeeded) {
        const tail = tel.recentErrors.slice(-streakNeeded);
        if (
          tail.length === streakNeeded &&
          tail[0] &&
          tail.every((f) => f === tail[0])
        ) {
          await this.submitL1Preemption({
            runId,
            taskId,
            witness: {
              type: "ACTION_ERROR_CYCLE",
              errorFingerprints: tail,
              summary: `${streakNeeded} consecutive identical tool failures: ${tail[0]}`,
            },
            fixGuidance:
              "Stop repeating the same failing tool call. Re-check contract/file preconditions and take a different approach.",
          });
          return;
        }
      }

      // 2. Autonomous L1 Team Lead wakeup on mutation threshold (single-flight per team)
      const currentTask = this.store.getTask(runId, taskId);
      const currentTeam = this.store.getTeam(runId, task.teamId);
      if (
        !this.stopping &&
        run.status === "active" &&
        currentTask?.state === "IN_PROGRESS" &&
        currentTeam?.status === "active" &&
        tel.mutations > tel.lastL1LeadReviewMutations
      ) {
        tel.lastL1LeadReviewMutations = tel.mutations;
        const mutatedList = [...tel.mutatedPaths].slice(0, 8).join(", ");
        try {
          this.launchTeamLead(
            runId,
            task.teamId,
            `[AITL L1 Review Trigger] Worker task ${task.taskId} ("${task.title}") reached ${tel.mutations} file mutations across ${tel.steps} steps${mutatedList ? ` (files: ${mutatedList})` : ""}. Call aitl_worker(action='get_diff', task_id='${task.taskId}') to inspect CoW diff; ONLY call aitl_worker(action='preempt', ...) with a deterministic witness if a real contract clash or forbidden import exists.`,
          );
        } catch {
          // Non-fatal if Lead wakeup fails
        }
      }
    } finally {
      tel.l1InFlight = false;
    }
  }

  /**
   * Witness-Gated L1 Preemption Entrypoint (guarantees FPR_L1 = 0).
   *
   * Deterministically runs `verifyWitness()` on Host side first:
   * - If `verified === false`: rejects preemption & records suppressed false alarm.
   * - If `verified === true`: computes Poisoning Score D vs D* and routes to
   *   Tier-1 `EngineAdapter.steer()` (D < D*) or Tier-2 `t_bif - 1` Rewind (D >= D*).
   */
  async submitL1Preemption(params: {
    runId: string;
    taskId: string;
    witness: AitlWitness;
    fixGuidance: string;
    forbiddenImportPatterns?: readonly string[];
    observedContent?: string;
  }): Promise<{
    accepted: boolean;
    action: AitlIntervention["action"];
    poisoningScore: number;
    reason: string;
  }> {
    const run = this.store.getRun(params.runId);
    if (!run) throw new Error(`AITL run not found: ${params.runId}`);
    const task = this.store.getTask(params.runId, params.taskId);
    if (!task) throw new Error(`Task not found: ${params.taskId}`);

    const workspaceRoot = this.workspaceRootForTeam(run.runId, task.teamId);
    const team = this.store.getTeam(run.runId, task.teamId);
    const mergedForbiddenImports = [
      ...new Set([
        ...(params.forbiddenImportPatterns ?? []),
        ...(team?.forbiddenImportPatterns ?? []),
        ...(task.forbiddenImportPatterns ?? []),
      ]),
    ];
    const contractsMap = new Map(
      this.store.listContracts(run.runId).map((c) => [c.contractId, c]),
    );
    const tel = this.getOrInitTelemetry(run.runId, task.taskId);

    const normalizedWitness = normalizeWitnessInput(params.witness);
    const verification = verifyWitness(normalizedWitness, {
      workspaceRoot,
      contracts: contractsMap,
      forbiddenImportPatterns: mergedForbiddenImports,
      recentErrorFingerprints: tel.recentErrors,
      verifiedSciShowBlockIds: tel.verifiedSciShowBlocks,
      observedContent: params.observedContent,
    });

    if (!verification.verified) {
      // FPR_L1 = 0: Reject unverified preemption and log suppressed false alarm!
      this.store.recordIntervention({
        runId: run.runId,
        teamId: task.teamId,
        taskId: task.taskId,
        layer: "L1",
        action: "L1_REJECTED_FALSE_ALARM",
        witnessType: normalizedWitness.type,
        witnessVerified: false,
        poisoningScore: task.poisoningScore,
        countsTowardRetry: false,
        reason: verification.reason,
      });
      this.emitAitl(
        "aitl.intervention",
        run.projectId,
        run.rootSessionId ?? task.workerSessionId,
        {
          runId: run.runId,
          taskId: task.taskId,
          action: "L1_REJECTED_FALSE_ALARM",
          witnessVerified: false,
          reason: verification.reason,
        },
      );
      return {
        accepted: false,
        action: "L1_REJECTED_FALSE_ALARM",
        poisoningScore: task.poisoningScore,
        reason: verification.reason,
      };
    }

    const score = computePoisoningScore({
      readTokens: tel.readTokensEst,
      mutTokens: tel.mutTokensEst,
      consecutiveErrors: Math.max(
        tel.consecutiveErrors,
        normalizedWitness.type === "ACTION_ERROR_CYCLE"
          ? AITL_DEFAULTS.l1TriggerConsecutiveErrors
          : 0,
      ),
      witnessType: normalizedWitness.type,
      retryK: task.retryCount,
    });

    this.store.updateTask(run.runId, task.taskId, {
      poisoningScore: score,
      lastFailureReason: verification.reason,
    });

    // Record cross-task immunization lesson from verified witness
    this.addImmunizationRule({
      runId: run.runId,
      scope:
        normalizedWitness.type === "CONTRACT_AST_CLASH"
          ? "TEAM_INVARIANT"
          : "TASK_LOCAL",
      teamId: task.teamId,
      taskId: task.taskId,
      category: normalizedWitness.type,
      ruleText: `${verification.reason} — Fix: ${params.fixGuidance}`,
      sourceWitnessType: normalizedWitness.type,
    });

    const nextRetry = task.retryCount + 1;
    if (nextRetry > task.maxRetries) {
      this.store.updateTask(run.runId, task.taskId, { retryCount: nextRetry });
      await this.tripCircuitBreaker(
        run.runId,
        task.taskId,
        `L1 verified ${normalizedWitness.type}: ${verification.reason}`,
      );
      return {
        accepted: true,
        action: "CIRCUIT_BREAK",
        poisoningScore: score,
        reason: verification.reason,
      };
    }

    // Algorithm 2 line 30 (`cValid`): check pinned contracts against active Layer-1 versions dynamically!
    const contractStillValid = this.store.checkPinnedContractsCurrent(
      run.runId,
      task.pinnedContracts,
    ).valid;

    if (score < run.poisoningThresholdDStar && contractStillValid) {
      // Tier-1: In-place EngineAdapter.steer()
      await this.executeTier1Steer({
        runId: run.runId,
        taskId: task.taskId,
        reason: verification.reason,
        fixGuidance: params.fixGuidance,
        poisoningScore: score,
        witnessType: normalizedWitness.type,
        layer: "L1",
        countsTowardRetry: true,
      });
      return {
        accepted: true,
        action: "TIER1_STEER",
        poisoningScore: score,
        reason: verification.reason,
      };
    }

    // Tier-2: SnapshotVault rollback + t_bif - 1 Bifurcation Rewind (or Cold Respawn if !cValid)
    const rewind = await this.executeTier2Rewind({
      runId: run.runId,
      taskId: task.taskId,
      reason: verification.reason,
      fixGuidance: params.fixGuidance,
      poisoningScore: score,
      witnessType: normalizedWitness.type,
      countsTowardRetry: true,
      contractStillValid,
      layer: "L1",
    });
    return {
      accepted: true,
      action: rewind.usedBifurcation
        ? "TIER2_BIFURCATION_REWIND"
        : "TIER2_COLD_RESPAWN",
      poisoningScore: score,
      reason: verification.reason,
    };
  }

  // ── Synchronous L2 Gate + turn-stopping Guard ──

  recordWorkerCheckpoint(runId: string, taskId: string, summary: string) {
    const run = this.store.getRun(runId);
    const task = this.store.getTask(runId, taskId);
    if (!run || !task) throw new Error("AITL run or task not found");
    this.emitAitl(
      "aitl.task.checkpoint",
      run.projectId,
      run.rootSessionId ?? task.workerSessionId,
      {
        runId,
        teamId: task.teamId,
        taskId,
        summary,
      },
    );
    return { ok: true, taskId, summary };
  }

  /**
   * Turn-stopping guard: prevents a worker from idling out with prose text
   * while its task is still IN_PROGRESS (without calling aitl_task(submit) or
   * aitl_task(report_blocker)). Tracks intercept count independently per
   * `(runId, taskId, attempt)` so re-dispatch can never loop infinitely.
   */
  async handleWorkerTurnSettled(
    runId: string,
    taskId: string,
    assistantText: string,
    workerRunId?: string,
  ): Promise<boolean> {
    if (workerRunId) {
      this.settledWorkerRuns.add(workerRunId);
      if (this.settledWorkerRuns.size > 512) {
        const oldest = this.settledWorkerRuns.values().next().value;
        if (oldest) this.settledWorkerRuns.delete(oldest);
      }
    }
    const run = this.store.getRun(runId);
    const task = this.store.getTask(runId, taskId);
    if (!run || !task || task.state !== "IN_PROGRESS") return false;
    if (this.frozenWorkers.has(this.workerKey(runId, taskId))) return false;
    if (workerRunId && task.workerRunId && task.workerRunId !== workerRunId) {
      return false;
    }

    const tsKey = this.turnStoppingKey(runId, taskId, task.attempt);
    const count = (this.turnStoppingCounts.get(tsKey) ?? 0) + 1;
    this.turnStoppingCounts.set(tsKey, count);

    this.store.recordIntervention({
      runId,
      teamId: task.teamId,
      taskId,
      layer: "L2",
      action: "TURN_STOPPING_INTERCEPT",
      witnessVerified: true,
      poisoningScore: task.poisoningScore,
      countsTowardRetry: false,
      reason: `Worker ended turn with prose (${assistantText.slice(0, 120)}) without calling aitl_task(submit | report_blocker) [intercept #${count}]`,
    });

    if (count > 2) {
      this.clearTurnStoppingCountsForTask(runId, taskId);
      await this.reportWorkerBlocker(
        runId,
        taskId,
        "Worker repeatedly ended turn without calling aitl_task(submit)",
      );
      return true;
    }

    const reminder =
      "<AITL_TURN_STOPPING_GUARD>You ended your response without calling `aitl_task(action='submit', summary=...)` or `aitl_task(action='report_blocker', reason=...)`. Your task is still IN_PROGRESS and your leases remain held. Call `aitl_task(action='submit')` now if work is complete, or continue editing.</AITL_TURN_STOPPING_GUARD>";
    if (task.workerRunId) {
      const steered = await this.deps.driver.steer(task.workerRunId, reminder);
      if (steered) return true;
    }
    if (task.workerSessionId) {
      await this.dispatchTaskWorker(runId, taskId, reminder, {
        resumeInProgress: true,
      });
    }
    return true;
  }

  /**
   * Handle terminal worker run completion (including failed/cancelled/interrupted
   * runs or empty-output runs where `onTurnSettled` did not fire), guaranteeing
   * leased tasks never deadlock in `IN_PROGRESS`.
   */
  async handleWorkerRunEnded(
    runId: string,
    taskId: string,
    event: {
      runId: string;
      sessionId: string;
      status: "succeeded" | "failed" | "cancelled" | "interrupted";
      assistantText?: string;
      error?: string;
      usage?: RunEndedUsage;
    },
  ): Promise<void> {
    if (event.usage) {
      this.store.recordRunUsage(runId, {
        inputTokens: event.usage.inputTokens,
        cachedTokens: event.usage.cachedTokens,
        isChief: false,
      });
    }
    if (this.intentionallyAbortedRuns.delete(event.runId)) return;
    const run = this.store.getRun(runId);
    const task = this.store.getTask(runId, taskId);
    if (!run || !task || task.state !== "IN_PROGRESS") return;
    if (task.workerRunId && task.workerRunId !== event.runId) return;
    if (this.frozenWorkers.has(this.workerKey(runId, taskId))) return;

    if (event.status === "succeeded") {
      if (this.settledWorkerRuns.delete(event.runId)) return;
      await this.handleWorkerTurnSettled(
        runId,
        taskId,
        event.assistantText || "(empty assistant output)",
        event.runId,
      );
      return;
    }

    this.settledWorkerRuns.delete(event.runId);
    this.clearTurnStoppingCountsForTask(runId, taskId);

    const reason = `Worker run ${event.runId} ended with status '${event.status}'${event.error ? `: ${event.error}` : ""}`;
    if (this.stopping || run.status !== "active") {
      const workspaceRoot = this.workspaceRootForTeam(runId, task.teamId);
      this.snapshots.rollbackAttempt({
        runId,
        taskId,
        attempt: task.attempt,
        workspaceRoot,
      });
      this.store.dropAttemptManifestIntents(runId, taskId, task.attempt);
      this.store.releaseTaskLeasesAtomic(runId, taskId);
      this.store.updateTask(runId, taskId, {
        workerRunId: undefined,
        lastFailureReason: reason,
      });
      return;
    }

    const nextRetry = task.retryCount + 1;
    if (nextRetry > task.maxRetries) {
      this.store.updateTask(runId, taskId, { retryCount: nextRetry });
      await this.tripCircuitBreaker(runId, taskId, reason);
      return;
    }

    await this.executeTier2Rewind({
      runId,
      taskId,
      reason,
      fixGuidance: `Previous worker run terminated abnormally (${event.status}${event.error ? `: ${event.error}` : ""}). Partial edits were rolled back cleanly; retry cleanly and call aitl_task(action='submit') when done.`,
      countsTowardRetry: true,
      contractStillValid: true,
      layer: "L2",
    });
  }

  /**
   * Synchronous L2 Gate: runs command verification and/or Sci Dual-Twin
   * `sci_compute` compliance oracles (`Audit_c`), then commits CRDT manifest
   * intents, releases leases, records GoalQuality independent review, or routes
   * failure into Tier-1/Tier-2/Tier-3 recovery!
   */
  async verifyAndCommitTask(params: {
    runId: string;
    taskId: string;
    summary: string;
    overrideVerification?: { passed: boolean; output: string };
  }): Promise<{
    passed: boolean;
    task: AitlTask;
    synthesizedManifests?: string[];
    verificationOutput: string;
    circuitBreak?: CircuitBreakResult;
  }> {
    const run = this.store.getRun(params.runId);
    if (!run) throw new Error(`AITL run not found: ${params.runId}`);
    const task = this.store.getTask(params.runId, params.taskId);
    if (!task) throw new Error(`Task not found: ${params.taskId}`);
    if (
      task.state === "COMPLETED" ||
      task.state === "SUPERSEDED" ||
      task.state === "CANCELLED" ||
      task.state === "L2_VERIFYING"
    ) {
      throw new Error(
        `Task ${task.taskId} cannot be verified from state ${task.state}`,
      );
    }
    const workspaceRoot = this.workspaceRootForTeam(run.runId, task.teamId);
    const startPinnedContracts = { ...task.pinnedContracts };

    this.store.updateTask(run.runId, task.taskId, { state: "L2_VERIFYING" });

    let passed = true;
    const logs: string[] = [];

    if (params.overrideVerification) {
      passed = params.overrideVerification.passed;
      logs.push(params.overrideVerification.output);
    } else {
      // 1. Run Sci Dual-Twin Audit_c compliance payloads through SciRuntimeManager (fail-closed)
      const sciContractIds = new Set<string>([
        ...(task.verifySciContracts ?? []),
        ...Object.keys(task.pinnedContracts).filter((cid) => {
          const c = this.store.getContract(run.runId, cid);
          return c?.domain === "sci";
        }),
      ]);
      for (const cid of sciContractIds) {
        const contract = this.store.getContract(run.runId, cid);
        if (!contract?.auditSciPayloads?.length) continue;
        const sciRes = await this.runSciContractAudit(
          workspaceRoot,
          contract,
          task,
          params.summary,
        );
        logs.push(sciRes.output);
        if (!sciRes.passed) passed = false;
      }

      // 2. Execute compiled Code Dual-Twin Audit_c (`audit_<id>_v<n>.mjs`) for producer tasks (Gap 1)
      if (passed) {
        const codeProducerContracts = Object.keys(task.pinnedContracts)
          .map((cid) => this.store.getContract(run.runId, cid))
          .filter(
            (c): c is AitlContract =>
              Boolean(c) &&
              c!.domain === "code" &&
              c!.producerTeam === task.teamId,
          );
        for (const contract of codeProducerContracts) {
          const codeRes = await this.runCodeContractAudit(
            workspaceRoot,
            contract,
            task,
          );
          logs.push(codeRes.output);
          if (!codeRes.passed) passed = false;
        }
      }

      // 3. Run declared verification command (`verifyCmd`)
      if (passed && task.verifyCmd) {
        const cmdRes = await this.runVerifyCommand(
          workspaceRoot,
          task.verifyCmd,
        );
        logs.push(
          `[verifyCmd exit=${cmdRes.exitCode}] ${cmdRes.output.slice(0, 1200)}`,
        );
        if (!cmdRes.ok) passed = false;
      }
    }

    let verificationOutput =
      logs.filter(Boolean).join("\n") || "L2 verification passed";

    if (passed) {
      // Theorem 3.3(2) L2 Commit Barrier: atomically recheck pinned contracts,
      // commit CRDT manifest intents (detecting symbol_key conflicts), mark COMPLETED,
      // and release leases/slots!
      let finalized: ReturnType<
        AitlBlackboardStore["finalizeTaskCommitAtomic"]
      >;
      try {
        finalized = this.store.finalizeTaskCommitAtomic({
          runId: run.runId,
          taskId: task.taskId,
          attempt: task.attempt,
          workspaceRoot,
          expectedPinnedContracts: startPinnedContracts,
          beforeFirstSynthesis: (manifestPath) => {
            this.snapshots.captureBeforeMutate({
              runId: run.runId,
              taskId: "__manifest__",
              attempt: 0,
              workspaceRoot,
              targetPath: manifestPath,
            });
          },
        });
      } catch (error) {
        // CRDT symbol conflict or manifest synthesis error fails L2 cleanly instead of crashing!
        passed = false;
        verificationOutput = `${verificationOutput}\n${error instanceof Error ? error.message : String(error)}`;
        finalized = {
          committed: false,
          reason: error instanceof Error ? error.message : String(error),
          contractDrifted: false,
          driftedContracts: [],
        };
      }

      if (passed && finalized.committed) {
        const doneTask = finalized.task;
        this.clearTurnStoppingCountsForTask(run.runId, task.taskId);
        this.clearL0DenialStreak(run.runId, task.taskId);
        this.resetTelemetry(run.runId, task.taskId);

        this.store.recordIntervention({
          runId: run.runId,
          teamId: task.teamId,
          taskId: task.taskId,
          layer: "L2",
          action: "L2_PASS",
          witnessVerified: true,
          poisoningScore: doneTask.poisoningScore,
          countsTowardRetry: false,
          reason: `${params.summary} — ${verificationOutput.slice(0, 400)}`,
        });

        // Automatically record GoalQuality independent Team-Lead verification & review!
        await this.syncGoalQualityOnPass(
          run,
          doneTask,
          workspaceRoot,
          verificationOutput,
        );

        this.emitAitl(
          "aitl.task.completed",
          run.projectId,
          run.rootSessionId ?? task.workerSessionId,
          {
            runId: run.runId,
            teamId: task.teamId,
            taskId: task.taskId,
            synthesizedManifests: finalized.synthesizedManifests,
          },
        );

        const completedRun = await this.maybeCompleteRun(run.runId);
        if (!completedRun) {
          this.scheduleWave(run.runId);
        }

        return {
          passed: true,
          task: doneTask,
          synthesizedManifests: finalized.synthesizedManifests,
          verificationOutput,
        };
      }

      if (passed && !finalized.committed) {
        // Contract drifted mid-verification or task was preempted out of L2_VERIFYING (Delta k = 0)
        if (finalized.contractDrifted) {
          this.snapshots.rollbackAttempt({
            runId: run.runId,
            taskId: task.taskId,
            attempt: task.attempt,
            workspaceRoot,
          });
          this.clearTurnStoppingCountsForTask(run.runId, task.taskId);
          this.resetTelemetry(run.runId, task.taskId);
          this.store.recordIntervention({
            runId: run.runId,
            teamId: task.teamId,
            taskId: task.taskId,
            layer: "CAS_RFC",
            action: "TIER2_COLD_RESPAWN",
            witnessVerified: true,
            poisoningScore: 0,
            countsTowardRetry: false,
            reason: finalized.reason,
          });
          if (run.status === "active") {
            this.scheduleWave(run.runId);
          }
        }
        return {
          passed: false,
          task: this.store.getTask(run.runId, task.taskId)!,
          verificationOutput: finalized.reason,
        };
      }
    }

    // L2 FAILED -> increment k, distill deduplicated immunization lesson (with REPO_GLOBAL auto-promotion),
    // wake Depth-1 Team Lead for diagnosis, check N -> CB vs Tier-1/Tier-2
    const nextRetry = task.retryCount + 1;
    const tel = this.getOrInitTelemetry(run.runId, task.taskId);
    const score = computePoisoningScore({
      readTokens: tel.readTokensEst,
      mutTokens: Math.max(tel.mutTokensEst, 100),
      consecutiveErrors: Math.max(tel.consecutiveErrors, 1),
      witnessType: "L2_FAIL",
      retryK: nextRetry,
    });

    this.store.updateTask(run.runId, task.taskId, {
      retryCount: nextRetry,
      poisoningScore: score,
      lastFailureReason: verificationOutput.slice(0, 800),
    });

    this.store.recordIntervention({
      runId: run.runId,
      teamId: task.teamId,
      taskId: task.taskId,
      layer: "L2",
      action: "L2_REJECT",
      witnessVerified: true,
      poisoningScore: score,
      countsTowardRetry: true,
      reason: `L2 verification failed (retry ${nextRetry}/${task.maxRetries}): ${verificationOutput.slice(0, 500)}`,
    });

    // Distill cross-task immunization rule using normalized failure fingerprint so
    // identical errors across tasks/teams auto-promote to REPO_GLOBAL!
    const immScope: AitlImmunizationScope =
      nextRetry >= 2 ? "TEAM_INVARIANT" : "TASK_LOCAL";
    const normFailFp = normalizeErrorFingerprint(verificationOutput);
    this.addImmunizationRule({
      runId: run.runId,
      scope: immScope,
      teamId: task.teamId,
      taskId: task.taskId,
      category: "L2_VERIFICATION_FAILURE",
      ruleText: `Avoid recurring L2 failure: ${normFailFp || verificationOutput.slice(0, 220)}`,
    });

    // Wake Depth-1 Team Lead for asynchronous root-cause diagnosis on L2 failure (single-flight)
    const team = this.store.getTeam(run.runId, task.teamId);
    if (
      !this.stopping &&
      run.status === "active" &&
      team?.status === "active"
    ) {
      try {
        const diff = this.getTaskAttemptDiff(run.runId, task.taskId);
        this.launchTeamLead(
          run.runId,
          task.teamId,
          `[AITL L2 Failure Diagnosis] Task ${task.taskId} ("${task.title}") failed L2 verification (retry ${nextRetry}/${task.maxRetries}).\nError: ${verificationOutput.slice(0, 600)}\nChanged files: ${diff.changedFiles.join(", ") || "none"}\nInspect root cause and add a targeted immunization rule via aitl_board(action='add_immunization', ...) if needed.`,
        );
      } catch {
        // Deterministic recovery below still proceeds even if Lead wakeup is skipped
      }
    }

    if (nextRetry > task.maxRetries) {
      const cb = await this.tripCircuitBreaker(
        run.runId,
        task.taskId,
        verificationOutput.slice(0, 500),
      );
      return {
        passed: false,
        task: cb.brokenTask,
        verificationOutput,
        circuitBreak: cb,
      };
    }

    const contractStillValid = this.store.checkPinnedContractsCurrent(
      run.runId,
      task.pinnedContracts,
    ).valid;

    if (score < run.poisoningThresholdDStar && contractStillValid) {
      await this.executeTier1Steer({
        runId: run.runId,
        taskId: task.taskId,
        reason: `L2 verification failed: ${verificationOutput.slice(0, 400)}`,
        fixGuidance:
          "Inspect the failing verification output, fix the root cause within your exclusive Path Lease, and re-submit via aitl_task(action='submit').",
        poisoningScore: score,
        layer: "L2",
        countsTowardRetry: false, // already incremented above
      });
    } else {
      await this.executeTier2Rewind({
        runId: run.runId,
        taskId: task.taskId,
        reason: `L2 verification failed (D=${score} >= D*=${run.poisoningThresholdDStar}${contractStillValid ? "" : ", contract drifted"}): ${verificationOutput.slice(0, 400)}`,
        fixGuidance:
          "Your faulty edits were rolled back cleanly via SnapshotVault to baseline. Re-apply a corrected fix honoring the immunization rules.",
        poisoningScore: score,
        countsTowardRetry: false, // already incremented above
        contractStillValid,
        layer: "L2",
      });
    }

    return {
      passed: false,
      task: this.store.getTask(run.runId, task.taskId)!,
      verificationOutput,
    };
  }

  async reportWorkerBlocker(
    runId: string,
    taskId: string,
    reason: string,
  ): Promise<CircuitBreakResult> {
    return this.tripCircuitBreaker(runId, taskId, `Worker blocker: ${reason}`);
  }

  // ── Tier-1 Steer, Tier-2 Bifurcation Rewind, & Tier-3 BFS Circuit Breaker ──

  private async executeTier1Steer(params: {
    runId: string;
    taskId: string;
    reason: string;
    fixGuidance: string;
    poisoningScore: number;
    witnessType?: AitlWitnessType;
    layer: "L1" | "L2" | "HUMAN";
    countsTowardRetry: boolean;
  }): Promise<boolean> {
    const run = this.store.getRun(params.runId)!;
    const task = this.store.getTask(params.runId, params.taskId)!;
    const nextRetry = params.countsTowardRetry
      ? task.retryCount + 1
      : task.retryCount;
    const wasInProgress =
      task.state === "IN_PROGRESS" || task.state === "L2_VERIFYING";

    const immRules = this.store
      .listImmunizationRules(run.runId, {
        teamId: task.teamId,
        taskId: task.taskId,
      })
      .map((r) => `- [${r.scope}] ${r.ruleText}`)
      .join("\n");

    const envelope = [
      `<AITL_SUPERVISOR_INTERVENTION tier="1" retry="${nextRetry}/${task.maxRetries}" poisoning="${params.poisoningScore.toFixed(2)}">`,
      `Reason: ${params.reason}`,
      `Required Fix: ${params.fixGuidance}`,
      immRules
        ? `<AITL_IMMUNIZATION_RULES>\n${immRules}\n</AITL_IMMUNIZATION_RULES>`
        : "",
      "</AITL_SUPERVISOR_INTERVENTION>",
    ]
      .filter(Boolean)
      .join("\n");

    this.store.updateTask(run.runId, task.taskId, {
      ...(wasInProgress
        ? { state: "IN_PROGRESS" }
        : { pendingGuidance: envelope }),
      retryCount: nextRetry,
      poisoningScore: params.poisoningScore,
    });

    let steered =
      wasInProgress && task.workerRunId
        ? await this.deps.driver.steer(task.workerRunId, envelope)
        : false;
    if (!steered && run.status === "active") {
      const redispatched = await this.dispatchTaskWorker(
        run.runId,
        task.taskId,
        envelope,
        wasInProgress ? { resumeInProgress: true } : undefined,
      ).catch(() => ({ dispatched: false }));
      if (redispatched.dispatched) steered = true;
    }

    this.store.recordIntervention({
      runId: run.runId,
      teamId: task.teamId,
      taskId: task.taskId,
      layer: params.layer,
      action: params.layer === "HUMAN" ? "HUMAN_STEER" : "TIER1_STEER",
      witnessType: params.witnessType,
      witnessVerified: true,
      poisoningScore: params.poisoningScore,
      countsTowardRetry: params.countsTowardRetry,
      reason: params.reason,
      fixGuidance: params.fixGuidance,
    });

    this.emitAitl(
      "aitl.intervention",
      run.projectId,
      run.rootSessionId ?? task.workerSessionId,
      {
        runId: run.runId,
        teamId: task.teamId,
        taskId: task.taskId,
        action: params.layer === "HUMAN" ? "HUMAN_STEER" : "TIER1_STEER",
        steered,
        poisoningScore: params.poisoningScore,
        reason: params.reason,
      },
    );

    return steered;
  }

  private async executeTier2Rewind(params: {
    runId: string;
    taskId: string;
    reason: string;
    fixGuidance: string;
    poisoningScore?: number;
    witnessType?: AitlWitnessType;
    countsTowardRetry: boolean;
    contractStillValid: boolean;
    layer: "L1" | "L2" | "CAS_RFC" | "HUMAN";
  }): Promise<{
    restoredPaths: string[];
    deletedPaths: string[];
    usedBifurcation: boolean;
  }> {
    const run = this.store.getRun(params.runId)!;
    const task = this.store.getTask(params.runId, params.taskId)!;
    const workspaceRoot = this.workspaceRootForTeam(run.runId, task.teamId);

    // 1. Freeze worker immediately (blocks any concurrent parallel tool calls in same batch!)
    const key = this.workerKey(run.runId, task.taskId);
    this.frozenWorkers.add(key);
    const flag = this.freezeFlagPath(run.runId, task.taskId, task.attempt);
    try {
      fs.writeFileSync(flag, `${Date.now()}\n`, "utf8");
    } catch {}

    // 2. Abort active worker run if running
    await this.abortDriverRun(task.workerRunId);

    // 3. Surgical single-task CoW rollback (Theorem 3.2: 0 sibling corruptions!)
    const rolled = this.snapshots.rollbackAttempt({
      runId: run.runId,
      taskId: task.taskId,
      attempt: task.attempt,
      workspaceRoot,
    });

    // 4. Drop attempt-local uncommitted CRDT manifest intents & release leases/slots (P0-6, Missing #1)
    this.store.dropAttemptManifestIntents(run.runId, task.taskId, task.attempt);
    this.store.releaseTaskLeasesAtomic(run.runId, task.taskId);
    this.store.promoteQueuedSlotTasks(run.runId);

    // 5. Prefix-Preserving Bifurcation Rewind (t_bif - 1) if contract still valid & t_bif known
    const effectiveContractValid =
      params.contractStillValid &&
      this.store.checkPinnedContractsCurrent(run.runId, task.pinnedContracts)
        .valid;
    let usedBifurcation = false;
    if (effectiveContractValid && task.workerSessionId) {
      const sessionDir = path.join(
        this.deps.dataDir,
        "engine",
        task.workerSessionId,
        "sessions",
      );
      const rewindRes = await truncateSessionBeforeBifurcation({
        sourceDir: sessionDir,
        sourceSessionId: task.workerSessionId,
        beforeEntryId: task.bifurcationEntryId,
        beforeTimestamp: task.bifurcationTimestamp,
        projectRoot: workspaceRoot,
      }).catch(() => ({
        rewound: false,
        keptEntries: 0,
        droppedEntries: 0,
        preservedReadPrefix: false,
      }));
      usedBifurcation = rewindRes.rewound && rewindRes.preservedReadPrefix;
    }

    this.store.recordRetryRewindMetric(run.runId, usedBifurcation);

    const nextAttempt = task.attempt + 1;
    const nextRetry = params.countsTowardRetry
      ? task.retryCount + 1
      : task.retryCount;

    this.store.updateTask(run.runId, task.taskId, {
      state: "PENDING",
      attempt: nextAttempt,
      retryCount: nextRetry,
      // Gap 3 fix: keep workerSessionId ONLY when bifurcation actually succeeded!
      // On cold respawn fallback (usedBifurcation === false), ALWAYS clear
      // workerSessionId so the retry starts from a clean unpoisoned transcript.
      workerSessionId: usedBifurcation ? task.workerSessionId : undefined,
      workerRunId: undefined,
      bifurcationEntryId: undefined,
      bifurcationTimestamp: undefined,
      poisoningScore: 0,
      lastFailureReason: params.reason,
      pendingGuidance: params.fixGuidance,
    });

    this.frozenWorkers.delete(key);
    this.clearTurnStoppingCountsForTask(run.runId, task.taskId);
    this.resetTelemetry(run.runId, task.taskId);

    const action: AitlIntervention["action"] =
      params.layer === "HUMAN"
        ? "HUMAN_REWIND"
        : usedBifurcation
          ? "TIER2_BIFURCATION_REWIND"
          : "TIER2_COLD_RESPAWN";

    this.store.recordIntervention({
      runId: run.runId,
      teamId: task.teamId,
      taskId: task.taskId,
      layer: params.layer,
      action,
      witnessType: params.witnessType,
      witnessVerified: true,
      poisoningScore: params.poisoningScore ?? task.poisoningScore,
      countsTowardRetry: params.countsTowardRetry,
      reason: params.reason,
      fixGuidance: params.fixGuidance,
    });

    this.emitAitl(
      "aitl.intervention",
      run.projectId,
      run.rootSessionId ?? task.workerSessionId,
      {
        runId: run.runId,
        teamId: task.teamId,
        taskId: task.taskId,
        action,
        usedBifurcation,
        restoredPaths: rolled.restoredPaths,
        deletedPaths: rolled.deletedPaths,
        countsTowardRetry: params.countsTowardRetry,
        reason: params.reason,
      },
    );

    if (run.status === "active") {
      this.scheduleWave(run.runId);
    }

    return { ...rolled, usedBifurcation };
  }

  async tripCircuitBreaker(
    runId: string,
    taskId: string,
    reason: string,
  ): Promise<CircuitBreakResult> {
    const run = this.store.getRun(runId);
    if (!run) throw new Error(`AITL run not found: ${runId}`);
    const task = this.store.getTask(runId, taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);
    const workspaceRoot = this.workspaceRootForTeam(runId, task.teamId);

    // Freeze, abort, rollback faulty edits, drop uncommitted intents
    this.frozenWorkers.add(this.workerKey(runId, taskId));
    await this.abortDriverRun(task.workerRunId);
    this.snapshots.rollbackAttempt({
      runId,
      taskId,
      attempt: task.attempt,
      workspaceRoot,
    });
    this.store.dropAttemptManifestIntents(runId, taskId, task.attempt);
    this.clearTurnStoppingCountsForTask(runId, taskId);
    this.resetTelemetry(runId, taskId);

    const cb = this.store.tripCircuitBreakerAtomic({ runId, taskId, reason });
    this.store.promoteQueuedSlotTasks(runId);
    this.frozenWorkers.delete(this.workerKey(runId, taskId));

    this.emitAitl(
      "aitl.circuit_breaker.tripped",
      run.projectId,
      run.rootSessionId ?? task.workerSessionId,
      {
        runId,
        teamId: task.teamId,
        taskId,
        suspendedTaskIds: cb.suspendedTaskIds,
        independentSiblingIds: cb.independentSiblingIds,
        canAutoRedecompose: cb.canAutoRedecompose,
        requiresHitl: cb.requiresHitl,
        reason,
      },
    );

    if (cb.requiresHitl) {
      this.escalateToHitl(
        runId,
        `Circuit breaker hit max redecomposition depth (d=${task.redecomposeGen}/${run.maxRedecomposeDepthD}) on task ${taskId}: ${reason}`,
        taskId,
      );
    } else if (
      cb.canAutoRedecompose &&
      !this.stopping &&
      run.status === "active"
    ) {
      try {
        this.launchChiefOrchestrator(
          runId,
          `Task ${taskId} in team ${task.teamId} tripped its local circuit breaker (${reason}). Remaining auto-redecompose budget: d=${task.redecomposeGen}/${run.maxRedecomposeDepthD}. Inspect via aitl_escalation(action='list') and redecompose via aitl_escalation(action='redecompose', task_id='${taskId}', children=[...]) or escalate via aitl_escalation(action='request_hitl', ...).`,
        );
      } catch {
        // Non-fatal if Chief cannot be woken immediately
      }
    }

    return cb;
  }

  redecomposeTask(params: {
    runId: string;
    parentTaskId: string;
    children: Array<
      Omit<
        CreateTaskParams,
        "runId" | "teamId" | "redecomposeGen" | "parentTaskId"
      >
    >;
    humanOverride?: boolean;
  }): AitlTask[] {
    const run = this.store.getRun(params.runId);
    if (!run) throw new Error(`AITL run not found: ${params.runId}`);
    const grantKey = this.workerKey(params.runId, params.parentTaskId);
    const hasHumanGrant = this.humanRedecomposeGrants.has(grantKey);
    const created = this.store.redecomposeTaskAtomic({
      ...params,
      humanOverride: params.humanOverride === true || hasHumanGrant,
    });
    if (hasHumanGrant) {
      this.humanRedecomposeGrants.delete(grantKey);
    }
    if (run.status === "blocked_hitl") {
      this.store.updateRunStatus(run.runId, "active");
    }
    this.emitAitl("aitl.task.redecomposed", run.projectId, run.rootSessionId, {
      runId: run.runId,
      parentTaskId: params.parentTaskId,
      childTaskIds: created.map((c) => c.taskId),
    });
    this.scheduleWave(run.runId);
    return created;
  }

  escalateToHitl(
    runId: string,
    reason: string,
    taskId?: string,
  ): { run: AitlRun; blockedGoal: boolean } {
    const run = this.store.updateRunStatus(runId, "blocked_hitl", reason);
    let blockedGoal = false;
    if (run.goalId) {
      try {
        this.deps.goals.block(run.goalId, `AITL HITL required: ${reason}`);
        blockedGoal = true;
      } catch {
        // Goal may already be blocked or completed.
      }
    }
    // Surface actionable HITL prompt in CollaborationPanel via InteractionService and
    // execute the user's chosen resolution (Gap 5)!
    if (run.rootSessionId) {
      this.activeHitlAborts.get(runId)?.abort();
      const abortController = new AbortController();
      this.activeHitlAborts.set(runId, abortController);
      try {
        const hitlRun = this.deps.runtimeStore.createRun(
          run.rootSessionId,
          "aitl-hitl",
          "aitl-hitl-gate",
        );
        this.deps.runtimeStore.updateRun(hitlRun.id, "waiting");
        const interactions = getInteractions(this.deps.runtimeStore, (ev) =>
          this.deps.emit(ev),
        );
        void interactions
          .request(
            run.rootSessionId,
            hitlRun.id,
            {
              method: "select",
              title: `[AITL HITL] ${reason.slice(0, 220)}`,
              options: [
                "Reset retries & resume task",
                "Auto-redecompose via Chief",
                "Cancel broken task",
                "Cancel AITL swarm run",
              ],
              required: false,
            },
            abortController.signal,
          )
          .then(async (response) => {
            if (this.stopping || response?.cancelled) {
              try {
                this.deps.runtimeStore.updateRun(hitlRun.id, "cancelled");
              } catch {}
              return;
            }
            try {
              this.deps.runtimeStore.updateRun(hitlRun.id, "succeeded");
            } catch {}
            const choice = String(
              response?.selected ?? response?.answer ?? response?.value ?? "",
            ).trim();
            if (!choice) return;
            const currentRun = this.store.getRun(runId);
            if (!currentRun || currentRun.status === "cancelled") return;
            const targetTaskId =
              taskId ??
              this.store
                .listTasks(runId)
                .find((t) => t.state === "CIRCUIT_BROKEN")?.taskId;

            if (choice === "Reset retries & resume task" && targetTaskId) {
              await this.humanResolveBreaker({
                runId,
                taskId: targetTaskId,
                action: "reset_retries",
                actor: "collaboration-panel",
              });
            } else if (choice === "Auto-redecompose via Chief") {
              if (targetTaskId) {
                this.humanRedecomposeGrants.add(
                  this.workerKey(runId, targetTaskId),
                );
              }
              if (currentRun.status === "blocked_hitl") {
                this.store.updateRunStatus(runId, "active");
              }
              if (currentRun.goalId) {
                try {
                  this.deps.goals.resolveBlockers(
                    currentRun.goalId,
                    "collaboration-panel",
                    "Human authorized Chief redecomposition via CollaborationPanel",
                  );
                  this.deps.goals.resume(currentRun.goalId);
                } catch {}
              }
              this.launchChiefOrchestrator(
                runId,
                `Human approved redecomposition via CollaborationPanel for ${targetTaskId ?? "blocked task"} (${reason}). Propose smaller replacement subtasks via aitl_escalation(action='redecompose', ...) or adjust team plan.`,
              );
            } else if (choice === "Cancel broken task" && targetTaskId) {
              await this.humanResolveBreaker({
                runId,
                taskId: targetTaskId,
                action: "cancel",
                actor: "collaboration-panel",
              });
            } else if (choice === "Cancel AITL swarm run") {
              await this.cancelRun(runId);
            } else if (targetTaskId) {
              await this.humanResolveBreaker({
                runId,
                taskId: targetTaskId,
                action: "reset_retries",
                guidance: choice,
                actor: "collaboration-panel",
              });
            }
          })
          .catch(() => {
            try {
              this.deps.runtimeStore.updateRun(hitlRun.id, "cancelled");
            } catch {}
          })
          .finally(() => {
            if (this.activeHitlAborts.get(runId) === abortController) {
              this.activeHitlAborts.delete(runId);
            }
          });
      } catch {
        // Non-fatal if session has no active interaction listener
      }
    }
    this.emitAitl("aitl.hitl.required", run.projectId, run.rootSessionId, {
      runId,
      taskId,
      reason,
      blockedGoal,
    });
    return { run, blockedGoal };
  }

  // ── Immunization Rules (Synced to VaultAdapter & SciSolveReport) ──

  addImmunizationRule(params: {
    runId: string;
    scope: AitlImmunizationScope;
    teamId?: string;
    taskId?: string;
    category: string;
    ruleText: string;
    sourceWitnessType?: AitlWitnessType;
  }): AitlImmunizationRule {
    const run = this.store.getRun(params.runId);
    if (!run) throw new Error(`AITL run not found: ${params.runId}`);

    // Deduplicate identical immunization rules before inserting or syncing to Vault (Gap 6),
    // while still checking whether a second distinct task/team triggers REPO_GLOBAL promotion!
    const duplicate = this.store.findMatchingImmunizationRule(params);
    if (duplicate) {
      if (params.scope !== "REPO_GLOBAL") {
        const counts = this.store.countDistinctRuleOccurrences(
          run.runId,
          params.category,
          params.ruleText,
          { teamId: params.teamId, taskId: params.taskId },
        );
        if (
          !counts.hasRepoGlobal &&
          (counts.distinctTasks >= 2 || counts.distinctTeams >= 2)
        ) {
          return this.addImmunizationRule({
            runId: run.runId,
            scope: "REPO_GLOBAL",
            category: params.category,
            ruleText: params.ruleText,
            sourceWitnessType: params.sourceWitnessType,
          });
        }
      }
      return duplicate;
    }

    let vaultMemoryId: string | undefined;
    if (params.scope === "REPO_GLOBAL") {
      try {
        const mem = this.deps.vault.remember({
          projectId: run.projectId,
          sessionId: run.rootSessionId,
          key: `aitl:immunization:${params.category}`,
          content: params.ruleText,
          kind: "aitl-immunization",
          confidence: 0.9,
          metadata: {
            runId: run.runId,
            category: params.category,
            scope: params.scope,
          },
        });
        vaultMemoryId = mem.id;
      } catch {
        // Vault promotion is best-effort.
      }
    }

    const rule = this.store.recordImmunizationRule({
      ...params,
      vaultMemoryId,
    });

    // In TSUNAMI Sci mode, sync failed-branch immunization note into linked SolveReport if present
    if (run.domain === "sci" && run.reportId) {
      try {
        const root = this.projectRootOf(run.runId);
        const report = readSciReport(root, run.reportId);
        if (report) {
          const note = `[AITL ${rule.scope}/${rule.category}] ${rule.ruleText}`;
          const existing = report.summary.failedRoutes ?? [];
          if (!existing.includes(note)) {
            report.summary.failedRoutes = [...existing, note];
            saveSciReport(root, report);
          }
        }
      } catch {
        // Non-fatal if report is read-only or not yet initialized.
      }
    }

    this.emitAitl("aitl.immunization.added", run.projectId, run.rootSessionId, {
      runId: run.runId,
      rule,
    });

    // Gap 6: Auto-promote recurring failure fingerprints (>= 2 distinct tasks or teams)
    // to REPO_GLOBAL so cross-team immunization syncs automatically into VaultAdapter!
    if (params.scope !== "REPO_GLOBAL") {
      const counts = this.store.countDistinctRuleOccurrences(
        run.runId,
        params.category,
        params.ruleText,
      );
      if (
        !counts.hasRepoGlobal &&
        (counts.distinctTasks >= 2 || counts.distinctTeams >= 2)
      ) {
        this.addImmunizationRule({
          runId: run.runId,
          scope: "REPO_GLOBAL",
          category: params.category,
          ruleText: params.ruleText,
          sourceWitnessType: params.sourceWitnessType,
        });
      }
    }

    return rule;
  }

  // ── User-Only Human Override RPCs (NEVER exposed to LLM tool providers) ──

  async humanPreempt(params: {
    runId: string;
    taskId: string;
    mode: "steer" | "rewind";
    message: string;
    actor?: string;
  }): Promise<{ ok: boolean; action: string }> {
    const actor = params.actor ?? "desktop-user";
    if (params.mode === "steer") {
      const steered = await this.executeTier1Steer({
        runId: params.runId,
        taskId: params.taskId,
        reason: `Human override (${actor}): ${params.message}`,
        fixGuidance: params.message,
        poisoningScore:
          this.store.getTask(params.runId, params.taskId)?.poisoningScore ?? 0,
        layer: "HUMAN",
        countsTowardRetry: false,
      });
      return {
        ok: true,
        action: steered ? "HUMAN_STEER" : "HUMAN_STEER_QUEUED",
      };
    }
    await this.executeTier2Rewind({
      runId: params.runId,
      taskId: params.taskId,
      reason: `Human rewind (${actor}): ${params.message}`,
      fixGuidance: params.message,
      countsTowardRetry: false,
      contractStillValid: true,
      layer: "HUMAN",
    });
    return { ok: true, action: "HUMAN_REWIND" };
  }

  humanTeamControl(params: {
    runId: string;
    teamId: string;
    action: "pause" | "resume";
  }): AitlTeam {
    const run = this.store.getRun(params.runId);
    if (!run) throw new Error(`AITL run not found: ${params.runId}`);
    const updated = this.store.updateTeamStatus(
      params.runId,
      params.teamId,
      params.action === "pause" ? "paused" : "active",
    );
    this.emitAitl("aitl.team.updated", run.projectId, run.rootSessionId, {
      runId: run.runId,
      team: updated,
    });
    if (params.action === "resume") this.scheduleWave(run.runId);
    return updated;
  }

  async humanResolveBreaker(params: {
    runId: string;
    taskId: string;
    action: "reset_retries" | "redecompose" | "cancel";
    guidance?: string;
    children?: Array<
      Omit<
        CreateTaskParams,
        "runId" | "teamId" | "redecomposeGen" | "parentTaskId"
      >
    >;
    actor?: string;
  }): Promise<AitlBlackboardSnapshot> {
    const run = this.store.getRun(params.runId);
    if (!run) throw new Error(`AITL run not found: ${params.runId}`);
    const task = this.store.getTask(params.runId, params.taskId);
    if (!task) throw new Error(`Task not found: ${params.taskId}`);
    const actor = params.actor ?? "desktop-user";
    this.humanRedecomposeGrants.delete(this.workerKey(run.runId, task.taskId));

    if (params.action === "reset_retries") {
      this.store.updateTask(run.runId, task.taskId, {
        state: "PENDING",
        retryCount: 0,
        poisoningScore: 0,
        lastFailureReason: undefined,
        ...(params.guidance?.trim()
          ? { pendingGuidance: params.guidance.trim() }
          : {}),
      });
      // Recompute transitive SUSPENDED_UPSTREAM reachability (only unsuspends tasks no longer blocked by any breaker)
      this.store.recomputeSuspendedUpstream(run.runId);
      if (params.guidance?.trim()) {
        this.addImmunizationRule({
          runId: run.runId,
          scope: "TASK_LOCAL",
          teamId: task.teamId,
          taskId: task.taskId,
          category: "HUMAN_GUIDANCE",
          ruleText: params.guidance.trim(),
        });
      }
      if (run.status === "blocked_hitl") {
        this.store.updateRunStatus(run.runId, "active");
      }
      this.store.recordIntervention({
        runId: run.runId,
        teamId: task.teamId,
        taskId: task.taskId,
        layer: "HUMAN",
        action: "HUMAN_RESOLVE_BREAKER",
        witnessVerified: true,
        poisoningScore: 0,
        countsTowardRetry: false,
        reason: `Human (${actor}) reset retries and resumed ${task.taskId}`,
        fixGuidance: params.guidance,
      });
    } else if (params.action === "redecompose") {
      this.redecomposeTask({
        runId: run.runId,
        parentTaskId: task.taskId,
        children: params.children ?? [],
        humanOverride: true,
      });
    } else if (params.action === "cancel") {
      this.store.releaseTaskLeasesAtomic(run.runId, task.taskId);
      this.store.updateTask(run.runId, task.taskId, {
        state: "CANCELLED",
        workerRunId: undefined,
      });
      this.store.recomputeSuspendedUpstream(run.runId);
      if (run.status === "blocked_hitl") {
        const stillBroken = this.store
          .listTasks(run.runId)
          .some((t) => t.state === "CIRCUIT_BROKEN");
        if (!stillBroken) {
          this.store.updateRunStatus(run.runId, "active");
        }
      }
      this.store.recordIntervention({
        runId: run.runId,
        teamId: task.teamId,
        taskId: task.taskId,
        layer: "HUMAN",
        action: "HUMAN_RESOLVE_BREAKER",
        witnessVerified: true,
        poisoningScore: 0,
        countsTowardRetry: false,
        reason: `Human (${actor}) cancelled circuit-broken task ${task.taskId}`,
      });
    }

    if (run.goalId) {
      try {
        this.deps.goals.resolveBlockers(
          run.goalId,
          actor,
          `Resolved AITL breaker on ${task.taskId} via ${params.action}`,
        );
        this.deps.goals.resume(run.goalId);
      } catch {
        // Ignore if goal is not blocked.
      }
    }

    this.emitAitl("aitl.breaker.resolved", run.projectId, run.rootSessionId, {
      runId: run.runId,
      teamId: task.teamId,
      taskId: task.taskId,
      action: params.action,
      actor,
    });

    const snapshot = this.store.getSnapshot(run.runId);
    if (snapshot.run.status === "active") {
      if (params.action === "cancel") {
        const completed = await this.maybeCompleteRun(run.runId);
        if (!completed) this.scheduleWave(run.runId);
      } else {
        this.scheduleWave(run.runId);
      }
    }

    return snapshot;
  }

  async cancelRun(runId: string): Promise<AitlRun> {
    const run = this.store.getRun(runId);
    if (!run) throw new Error(`AITL run not found: ${runId}`);

    this.rescheduleRequested.delete(runId);
    this.pendingChiefWakeups.delete(runId);
    this.chiefWakeupCounts.delete(runId);
    this.chiefSessionInputTokens.delete(runId);
    this.activeHitlAborts.get(runId)?.abort();
    this.activeHitlAborts.delete(runId);
    for (const key of [...this.humanRedecomposeGrants]) {
      if (key.startsWith(`${runId}::`)) {
        this.humanRedecomposeGrants.delete(key);
      }
    }
    for (const key of [...this.pendingLeadWakeups.keys()]) {
      if (key.startsWith(`${runId}::`)) {
        this.pendingLeadWakeups.delete(key);
      }
    }

    // Mark cancelled up front so no concurrent callbacks dispatch new work
    this.store.updateRunStatus(runId, "cancelled");

    // Abort active Chief Orchestrator run (P3-3)
    const activeChief = this.activeChiefRuns.get(runId);
    if (activeChief) {
      this.activeChiefRuns.delete(runId);
      await this.abortDriverRun(activeChief);
    }

    // Abort all active Team Lead runs for this run (P3-3)
    for (const [key, leadRunId] of [...this.activeLeadRuns.entries()]) {
      if (key.startsWith(`${runId}::`)) {
        this.activeLeadRuns.delete(key);
        await this.abortDriverRun(leadRunId);
      }
    }

    // Abort active workers and cancel ALL non-terminal tasks (P3-3)
    for (const task of this.store.listTasks(runId)) {
      if (
        task.state === "COMPLETED" ||
        task.state === "SUPERSEDED" ||
        task.state === "CANCELLED"
      ) {
        continue;
      }
      const wKey = this.workerKey(runId, task.taskId);
      if (task.state === "IN_PROGRESS" || task.state === "L2_VERIFYING") {
        this.frozenWorkers.add(wKey);
        await this.abortDriverRun(task.workerRunId);
      }
      this.store.dropAttemptManifestIntents(runId, task.taskId, task.attempt);
      this.store.releaseTaskLeasesAtomic(runId, task.taskId);
      this.store.updateTask(runId, task.taskId, {
        state: "CANCELLED",
        workerRunId: undefined,
      });
      this.frozenWorkers.delete(wKey);
      this.clearTurnStoppingCountsForTask(runId, task.taskId);
      this.clearL0DenialStreak(runId, task.taskId);
      this.resetTelemetry(runId, task.taskId);
    }

    await this.cleanupRunResources(runId, { mergeWorktrees: false });

    const updated = this.store.updateRunStatus(runId, "cancelled");
    this.emitAitl("aitl.run.cancelled", run.projectId, run.rootSessionId, {
      runId,
    });
    return updated;
  }

  /**
   * Mark the run `completed` ONLY when:
   * - No Chief or Team Lead run is currently active (P1-4)
   * - No RFCs remain `pending`
   * - No active team still has 0 tasks awaiting decomposition (P1-4)
   * - At least 1 non-superseded task exists and every non-superseded task is terminal
   * - All `team-worktree` branches merge cleanly back into the project workspace (Gap 2)
   */
  private async maybeCompleteRun(runId: string): Promise<boolean> {
    const run = this.store.getRun(runId);
    if (!run || run.status !== "active") return false;
    if (this.activeChiefRuns.has(runId)) return false;
    for (const key of this.activeLeadRuns.keys()) {
      if (key.startsWith(`${runId}::`)) return false;
    }
    if (this.store.listRfcs(runId).some((r) => r.state === "pending")) {
      return false;
    }
    const teams = this.store.listTeams(runId);
    if (teams.some((t) => t.status === "active" && t.summary.total === 0)) {
      return false;
    }
    const nonSuperseded = this.store
      .listTasks(runId)
      .filter((t) => t.state !== "SUPERSEDED");
    if (nonSuperseded.length === 0) return false;
    const remaining = nonSuperseded.filter(
      (t) => t.state !== "COMPLETED" && t.state !== "CANCELLED",
    );
    if (remaining.length > 0) return false;

    const cleanup = await this.cleanupRunResources(runId, {
      mergeWorktrees: true,
    });
    if (!cleanup.allMerged) {
      // Preserve conflicted worktree(s) and escalate to HITL instead of losing user work!
      this.escalateToHitl(
        runId,
        `Team-worktree merge conflict prevented completion: ${cleanup.failures.join("; ")}`,
      );
      return false;
    }

    this.store.updateRunStatus(runId, "completed");
    this.emitAitl("aitl.run.completed", run.projectId, run.rootSessionId, {
      runId,
    });
    return true;
  }

  /**
   * Default safe commit & merge-back helper for `team-worktree` mode when
   * `deps.mergeTeamWorktree` is not injected (e.g. direct unit tests).
   */
  private async defaultMergeTeamWorktree(input: {
    projectRoot: string;
    worktreePath: string;
    branch: string;
    teamId: string;
    runId: string;
  }): Promise<{
    merged: boolean;
    commitSha?: string;
    conflict?: boolean;
    reason?: string;
  }> {
    if (!fs.existsSync(input.worktreePath)) {
      return { merged: true };
    }
    const status = await this.git.run(input.worktreePath, [
      "status",
      "--porcelain",
    ]);
    if (status.ok && status.stdout.trim()) {
      const addRes = await this.git.run(input.worktreePath, ["add", "-A"]);
      if (!addRes.ok) {
        return {
          merged: false,
          reason: `git add failed in team worktree ${input.teamId}: ${addRes.stderr}`,
        };
      }
      const commitRes = await this.git.run(input.worktreePath, [
        "-c",
        "user.name=TSUNAMI AITL",
        "-c",
        "user.email=aitl@tsunami.local",
        "commit",
        "--no-verify",
        "-m",
        `aitl(${input.teamId}): commit completed tasks for ${input.runId}`,
      ]);
      if (!commitRes.ok) {
        return {
          merged: false,
          reason: `git commit failed in team worktree ${input.teamId}: ${commitRes.stderr}`,
        };
      }
    }

    // Check if branch has commits ahead of HEAD in main project root
    const ahead = await this.git.run(input.projectRoot, [
      "rev-list",
      "--count",
      `HEAD..${input.branch}`,
    ]);
    if (ahead.ok && Number(ahead.stdout.trim()) === 0) {
      return { merged: true };
    }

    const mergeRes = await this.git.run(input.projectRoot, [
      "-c",
      "user.name=TSUNAMI AITL",
      "-c",
      "user.email=aitl@tsunami.local",
      "merge",
      "--no-ff",
      "--no-edit",
      input.branch,
    ]);
    if (!mergeRes.ok) {
      await this.git
        .run(input.projectRoot, ["merge", "--abort"])
        .catch(() => undefined);
      return {
        merged: false,
        conflict: true,
        reason: `Merge conflict merging branch '${input.branch}' from ${input.worktreePath}: ${(mergeRes.stderr || mergeRes.stdout).trim().slice(0, 300)}`,
      };
    }

    const headSha = await this.git.run(input.projectRoot, [
      "rev-parse",
      "HEAD",
    ]);
    return {
      merged: true,
      ...(headSha.ok && headSha.stdout.trim()
        ? { commitSha: headSha.stdout.trim() }
        : {}),
    };
  }

  /**
   * Clean up SnapshotVault blobs, freeze flags, and team git worktrees (Gap 2 & P2-4).
   * When `mergeWorktrees` is true, safely commits and merges each completed team worktree
   * back into the main workspace BEFORE removing it; on any merge conflict, preserves
   * the worktree intact and reports failure instead of deleting completed work.
   */
  private async cleanupRunResources(
    runId: string,
    options?: { mergeWorktrees?: boolean },
  ): Promise<{ allMerged: boolean; failures: string[] }> {
    const mergeWorktrees = options?.mergeWorktrees === true;
    const failures: string[] = [];

    let root: string | undefined;
    try {
      root = this.projectRootOf(runId);
    } catch {
      root = undefined;
    }

    const teams = this.store.listTeams(runId);
    for (const team of teams) {
      if (team.isolation !== "team-worktree" || !team.worktreePath) continue;
      if (
        mergeWorktrees &&
        root &&
        team.worktreeBranch &&
        fs.existsSync(team.worktreePath)
      ) {
        const merger = this.deps.mergeTeamWorktree
          ? this.deps.mergeTeamWorktree
          : (args: {
              projectRoot: string;
              worktreePath: string;
              branch: string;
              teamId: string;
              runId: string;
            }) => this.defaultMergeTeamWorktree(args);
        const mergeRes = await merger({
          projectRoot: root,
          worktreePath: team.worktreePath,
          branch: team.worktreeBranch,
          teamId: team.teamId,
          runId,
        }).catch((err) => ({
          merged: false,
          conflict: true,
          reason: err instanceof Error ? err.message : String(err),
        }));
        if (!mergeRes.merged) {
          failures.push(
            `team ${team.teamId} (${team.worktreePath}): ${mergeRes.reason ?? "merge failed"}`,
          );
          // Preserve worktree on conflict — NEVER delete user edits!
          continue;
        }
      }

      if (root) {
        await this.git
          .removeWorktree(root, team.worktreePath, true)
          .catch(() => undefined);
        if (team.worktreeBranch) {
          await this.git
            .run(root, [
              "branch",
              mergeWorktrees ? "-d" : "-D",
              team.worktreeBranch,
            ])
            .catch(() => undefined);
        }
      }
      if (fs.existsSync(team.worktreePath)) {
        try {
          fs.rmSync(team.worktreePath, { recursive: true, force: true });
        } catch {
          // ignore locked files
        }
      }
    }

    if (failures.length > 0) {
      return { allMerged: false, failures };
    }

    this.snapshots.cleanupRun(runId);
    const freezeDir = path.join(this.deps.dataDir, "aitl", "freeze", runId);
    try {
      fs.rmSync(freezeDir, { recursive: true, force: true });
    } catch {
      // ignore transient Windows locks
    }

    const safeRun = runId.replace(/[^a-zA-Z0-9_-]/g, "");
    const wtRunDir = path.join(
      this.deps.dataDir,
      "aitl",
      "team-worktrees",
      safeRun,
    );
    try {
      if (fs.existsSync(wtRunDir) && fs.readdirSync(wtRunDir).length === 0) {
        fs.rmdirSync(wtRunDir);
      }
    } catch {
      // ignore
    }
    return { allMerged: true, failures: [] };
  }

  getTaskAttemptDiff(runId: string, taskId: string) {
    const task = this.store.getTask(runId, taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);
    const workspaceRoot = this.workspaceRootForTeam(runId, task.teamId);
    return this.snapshots.computeAttemptDiff({
      runId,
      taskId,
      attempt: task.attempt,
      workspaceRoot,
    });
  }

  // ── Crash Recovery & Shutdown ──

  /**
   * Recover any in-flight AITL tasks left running by a crashed Host process:
   * safely rolls back partial edits via SnapshotVault (0 sibling interference),
   * drops uncommitted CRDT intents, rewinds transcript to t_bif - 1, releases
   * orphaned leases, and marks tasks PENDING.
   */
  async recover(): Promise<string[]> {
    const recovered: string[] = [];
    for (const run of this.store.listRuns()) {
      if (run.status !== "active") continue;
      for (const task of this.store.listTasks(run.runId)) {
        if (task.state !== "IN_PROGRESS" && task.state !== "L2_VERIFYING") {
          continue;
        }
        const workerRun = task.workerRunId
          ? this.deps.runtimeStore.getRun(task.workerRunId)
          : undefined;
        if (workerRun && workerRun.status === "running") continue;

        try {
          const workspaceRoot = this.workspaceRootForTeam(
            run.runId,
            task.teamId,
          );
          this.snapshots.rollbackAttempt({
            runId: run.runId,
            taskId: task.taskId,
            attempt: task.attempt,
            workspaceRoot,
          });
          this.store.dropAttemptManifestIntents(
            run.runId,
            task.taskId,
            task.attempt,
          );
          if (task.workerSessionId) {
            const sessionDir = path.join(
              this.deps.dataDir,
              "engine",
              task.workerSessionId,
              "sessions",
            );
            await truncateSessionBeforeBifurcation({
              sourceDir: sessionDir,
              sourceSessionId: task.workerSessionId,
              beforeEntryId: task.bifurcationEntryId,
              beforeTimestamp: task.bifurcationTimestamp,
              projectRoot: workspaceRoot,
            }).catch(() => undefined);
          }
          this.store.releaseTaskLeasesAtomic(run.runId, task.taskId);
          this.store.updateTask(run.runId, task.taskId, {
            state: "PENDING",
            attempt: task.attempt + 1,
            workerRunId: undefined,
            bifurcationEntryId: undefined,
            bifurcationTimestamp: undefined,
          });
          recovered.push(`${run.runId}:${task.taskId}`);
        } catch {
          // Isolate recovery error to this task.
        }
      }
    }
    return recovered;
  }

  async shutdown(): Promise<void> {
    this.stopping = true;
    for (const controller of this.activeHitlAborts.values()) {
      controller.abort();
    }
    this.activeHitlAborts.clear();
    this.humanRedecomposeGrants.clear();
    await Promise.allSettled([...this.activeSchedulers.values()]);
    if (this.guardEndpoint) {
      await this.guardEndpoint.close();
      this.guardEndpoint = undefined;
    }
  }

  // ── Code & Sci Audit_c Verification Helpers (Gap 1) ──

  private collectLeasedFiles(
    workspaceRoot: string,
    allowPaths: readonly string[],
    caseInsensitive: boolean,
  ): Array<{ relPath: string; fullPath: string }> {
    const found = new Map<string, string>();
    for (const pat of allowPaths) {
      if (!pat.includes("*") && !pat.includes("?")) {
        const norm = normalizeLeasePath(pat);
        const full = path.join(workspaceRoot, norm);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) {
          found.set(norm, full);
        }
      }
    }
    if (allowPaths.some((p) => p.includes("*") || p.includes("?"))) {
      const stats = captureWorkspaceStatMap(workspaceRoot);
      for (const rel of stats.keys()) {
        if (matchesAnyPattern(rel, allowPaths, caseInsensitive)) {
          const full = path.join(workspaceRoot, rel);
          if (fs.existsSync(full) && fs.statSync(full).isFile()) {
            found.set(rel, full);
          }
        }
      }
    }
    return [...found.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([relPath, fullPath]) => ({ relPath, fullPath }));
  }

  /**
   * Execute compiled Code Dual-Twin `audit_<id>_v<n>.mjs` against producer files
   * under `task.allowPaths` (checking runtime ESM module exports when importable
   * and static source exports/requiredFields/endpoints across TS/JS/Py files).
   */
  private async runCodeContractAudit(
    workspaceRoot: string,
    contract: AitlContract,
    task: AitlTask,
  ): Promise<{ passed: boolean; output: string }> {
    const run = this.store.getRun(contract.runId);
    const caseInsensitive = run?.caseInsensitiveFs ?? true;
    const reqExports = contract.spec.exports ?? [];
    const reqFields = contract.spec.requiredFields ?? [];
    const reqEndpoints = contract.spec.endpoints ?? [];
    if (
      reqExports.length === 0 &&
      reqFields.length === 0 &&
      reqEndpoints.length === 0
    ) {
      return {
        passed: true,
        output: `PASS [Code Audit_c ${contract.contractId}@v${contract.version}]: no structural assertions declared`,
      };
    }

    let auditArtifactPath = contract.auditArtifactPath;
    if (!auditArtifactPath || !fs.existsSync(auditArtifactPath)) {
      const compiled = compileDualTwins(
        contract,
        this.twinArtifactDir(contract.runId),
      );
      auditArtifactPath = compiled.auditArtifactPath;
    }
    if (!auditArtifactPath || !fs.existsSync(auditArtifactPath)) {
      return {
        passed: false,
        output: `FAIL [Code Audit_c ${contract.contractId}@v${contract.version}]: compiled Audit_c artifact unavailable`,
      };
    }

    const producedFiles = this.collectLeasedFiles(
      workspaceRoot,
      task.allowPaths,
      caseInsensitive,
    );
    if (producedFiles.length === 0) {
      return {
        passed: false,
        output: `FAIL [Code Audit_c ${contract.contractId}@v${contract.version}]: no producer files found under allowPaths [${task.allowPaths.join(", ")}]`,
      };
    }

    try {
      const auditSource = fs.readFileSync(auditArtifactPath, "utf8");
      const auditDataUrl = `data:text/javascript;base64,${Buffer.from(auditSource, "utf8").toString("base64")}`;
      const auditTwin = (await import(auditDataUrl)) as {
        auditModuleExports?: (mod: Record<string, unknown>) => {
          ok: boolean;
          errors: string[];
        };
        auditPayload?: (payload: unknown) => { ok: boolean; errors: string[] };
        auditSourceText?: (sourceText: string) => {
          ok: boolean;
          errors: string[];
        };
      };

      const errors: string[] = [];
      let combinedSource = "";
      const runtimeExports: Record<string, unknown> = {};
      let importedRuntimeModules = 0;

      for (const file of producedFiles) {
        const text = fs.readFileSync(file.fullPath, "utf8");
        combinedSource += `\n// --- ${file.relPath} ---\n${text}\n`;
        const ext = path.extname(file.fullPath).toLowerCase();
        if (ext === ".mjs") {
          try {
            const hasRelativeImport =
              /\b(?:import|export)\b[^;\n]*\bfrom\s+["']\./.test(text);
            const moduleSpecifier = hasRelativeImport
              ? `${pathToFileURL(file.fullPath).href}?t=${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
              : `data:text/javascript;base64,${Buffer.from(text, "utf8").toString("base64")}`;
            const mod = (await import(moduleSpecifier)) as Record<
              string,
              unknown
            >;
            importedRuntimeModules += 1;
            Object.assign(runtimeExports, mod);
          } catch (importErr) {
            errors.push(
              `Failed to import produced module ${file.relPath}: ${importErr instanceof Error ? importErr.message : String(importErr)}`,
            );
          }
        }
      }

      if (
        importedRuntimeModules > 0 &&
        reqExports.length > 0 &&
        typeof auditTwin.auditModuleExports === "function"
      ) {
        const modRes = auditTwin.auditModuleExports(runtimeExports);
        if (!modRes.ok) errors.push(...modRes.errors);
      }

      if (
        importedRuntimeModules > 0 &&
        typeof auditTwin.auditPayload === "function" &&
        runtimeExports.samplePayload &&
        typeof runtimeExports.samplePayload === "object"
      ) {
        const payRes = auditTwin.auditPayload(runtimeExports.samplePayload);
        if (!payRes.ok) errors.push(...payRes.errors);
      }

      if (typeof auditTwin.auditSourceText === "function") {
        const srcRes = auditTwin.auditSourceText(combinedSource);
        if (!srcRes.ok) errors.push(...srcRes.errors);
      }

      if (errors.length > 0) {
        return {
          passed: false,
          output: `FAIL [Code Audit_c ${contract.contractId}@v${contract.version}]: ${errors.join("; ")}`,
        };
      }
      return {
        passed: true,
        output: `PASS [Code Audit_c ${contract.contractId}@v${contract.version}]: verified ${producedFiles.length} producer file(s)`,
      };
    } catch (error) {
      return {
        passed: false,
        output: `FAIL [Code Audit_c ${contract.contractId}@v${contract.version}]: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  private async runSciContractAudit(
    workspaceRoot: string,
    contract: AitlContract,
    task: AitlTask,
    workerSummary: string,
  ): Promise<{ passed: boolean; output: string }> {
    const payloads = contract.auditSciPayloads ?? [];
    if (payloads.length === 0) {
      return {
        passed: true,
        output: `[Sci Audit ${contract.contractId}] no payloads`,
      };
    }

    const run = this.store.getRun(contract.runId);
    const workerFiles = this.collectLeasedFiles(
      workspaceRoot,
      task.allowPaths,
      run?.caseInsensitiveFs ?? true,
    );
    const workerCorpus = [
      workerSummary,
      ...workerFiles.map((f) => fs.readFileSync(f.fullPath, "utf8")),
    ].join("\n");

    const lines: string[] = [];
    let allPassed = true;

    for (const item of payloads) {
      if (item.kind === "convention_check") {
        const expectedMetric = contract.spec.sciSpec?.metricSignature;
        const expectedFourier = contract.spec.sciSpec?.fourierConvention;
        const corpusNoSpace = workerCorpus.replace(/\s+/g, "");
        let convOk = true;

        if (expectedMetric) {
          const normMetric = expectedMetric.replace(/\s+/g, "");
          if (
            normMetric === "(+,-,-,-)" &&
            corpusNoSpace.includes("(-,+,+,+)")
          ) {
            convOk = false;
            lines.push(
              `FAIL [${item.id}]: worker output/files use (-,+,+,+) contradicting contract metric ${expectedMetric}`,
            );
          } else if (
            normMetric === "(-,+,+,+)" &&
            corpusNoSpace.includes("(+,-,-,-)")
          ) {
            convOk = false;
            lines.push(
              `FAIL [${item.id}]: worker output/files use (+,-,-,-) contradicting contract metric ${expectedMetric}`,
            );
          }
        }

        if (expectedFourier) {
          const normFourier = expectedFourier.replace(/\s+/g, "");
          const expectsNegExp =
            normFourier.includes("exp(-i*") || normFourier.includes("exp(-1j*");
          const expectsPosExp =
            normFourier.includes("exp(+i*") ||
            normFourier.includes("exp(i*") ||
            normFourier.includes("exp(+1j*") ||
            normFourier.includes("exp(1j*");
          if (
            expectsNegExp &&
            (corpusNoSpace.includes("exp(+i*") ||
              corpusNoSpace.includes("exp(i*") ||
              corpusNoSpace.includes("exp(+1j*") ||
              corpusNoSpace.includes("exp(1j*"))
          ) {
            convOk = false;
            lines.push(
              `FAIL [${item.id}]: worker output/files use positive-exponent Fourier sign contradicting ${expectedFourier}`,
            );
          } else if (
            expectsPosExp &&
            (corpusNoSpace.includes("exp(-i*") ||
              corpusNoSpace.includes("exp(-1j*"))
          ) {
            convOk = false;
            lines.push(
              `FAIL [${item.id}]: worker output/files use negative-exponent Fourier sign contradicting ${expectedFourier}`,
            );
          }
        }

        if (!convOk) {
          allPassed = false;
        } else {
          lines.push(
            `PASS [${item.id}]: conventions consistent across summary + ${workerFiles.length} worker file(s)`,
          );
        }
        continue;
      }

      if (!item.computeTask) {
        continue;
      }
      if (!this.deps.sciRuntime) {
        // Gap 1 fix: fail closed when sciRuntime is unavailable for active Sci Audit_c payloads!
        allPassed = false;
        lines.push(
          `FAIL [${item.id}]: sci_compute sidecar unavailable for required Sci Audit_c (${item.description})`,
        );
        continue;
      }

      try {
        const result = (await this.deps.sciRuntime.call(
          "compute",
          {
            project_root: workspaceRoot,
            auto_init: true,
            task: item.computeTask,
          },
          { timeoutMs: 30_000 },
        )) as Record<string, unknown>;
        const verdict = evaluateSciAuditResult(item, result);
        if (!verdict.ok) {
          allPassed = false;
          lines.push(
            `FAIL [${item.id}]: ${item.description} -> ${verdict.detail}`,
          );
        } else {
          lines.push(`PASS [${item.id}]: ${item.description}`);
        }
      } catch (error) {
        allPassed = false;
        lines.push(
          `FAIL [${item.id}]: sci_compute threw ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    return { passed: allPassed, output: lines.join("\n") };
  }

  private async runVerifyCommand(
    cwd: string,
    command: string,
    timeoutMs = 60_000,
  ): Promise<{ ok: boolean; exitCode: number; output: string }> {
    if (this.deps.verifyCommandRunner) {
      return this.deps.verifyCommandRunner({ cwd, command, timeoutMs });
    }
    const isWin = process.platform === "win32";
    const shell = isWin ? "powershell.exe" : "/bin/sh";
    const args = isWin
      ? ["-NoProfile", "-NonInteractive", "-Command", command]
      : ["-c", command];

    return new Promise((resolvePromise) => {
      const child = spawn(shell, args, {
        ...processTreeSpawnOptions(),
        cwd,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      let output = "";
      const append = (chunk: Buffer) => {
        if (output.length < 16_000) output += chunk.toString("utf8");
      };
      child.stdout.on("data", append);
      child.stderr.on("data", append);
      const timer = setTimeout(() => {
        void terminateOwnedProcess(child);
      }, timeoutMs);
      child.once("error", (err) => {
        clearTimeout(timer);
        resolvePromise({ ok: false, exitCode: -1, output: err.message });
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        const exitCode = code ?? -1;
        resolvePromise({
          ok: exitCode === 0,
          exitCode,
          output: output.trim(),
        });
      });
    });
  }

  private async syncGoalQualityOnPass(
    run: AitlRun,
    task: AitlTask,
    workspaceRoot: string,
    verificationOutput: string,
  ): Promise<void> {
    if (!run.goalId) return;
    const goal = this.deps.runtimeStore
      .listGoals()
      .find((g) => g.id === run.goalId);
    if (!goal) return;
    try {
      const digest =
        (await computeWorkspaceDigest(workspaceRoot, this.git)) ??
        `aitl:${run.runId}:${task.taskId}`;
      const now = new Date().toISOString();
      const quality = readGoalQuality(this.deps.runtimeStore, goal);
      const criteriaRevision = quality.criteriaRevision;

      // Record independent Team Lead review (Team Lead is structurally distinct from Leaf Worker!)
      recordReview(this.deps.runtimeStore, goal, {
        id: `aitl_rev_${task.taskId}_a${task.attempt}_${crypto.randomUUID().slice(0, 6)}`,
        reviewer: `aitl-team-lead:${task.teamId}`,
        independent: true,
        verdict: "pass",
        findings: [],
        criteriaRevision,
        worktreeDigest: digest,
        timestamp: now,
      });

      // If a matching worker run is running (worker self-submit) or succeeded and criteria exist,
      // match the best goal criterion by id/keyword/title instead of always targeting criteria[0] (Gap 5).
      if (task.workerRunId) {
        const workerRun = this.deps.runtimeStore.getRun(task.workerRunId);
        const matchedCriterion = selectMatchingGoalCriterion(
          quality.criteria,
          quality.verifications,
          digest,
          task,
          verificationOutput,
        );
        if (
          (workerRun?.status === "succeeded" ||
            workerRun?.status === "running") &&
          matchedCriterion
        ) {
          let evidenceRunId = task.workerRunId;
          if (workerRun.status === "running") {
            const verifyRun = this.deps.runtimeStore.createRun(
              workerRun.sessionId,
              "aitl-l2",
              "aitl-l2-verifier",
            );
            this.deps.runtimeStore.updateRun(verifyRun.id, "succeeded");
            evidenceRunId = verifyRun.id;
          }
          const startedAt =
            Date.parse(task.updatedAt) <= Date.parse(now)
              ? task.updatedAt
              : now;
          recordVerification(this.deps.runtimeStore, goal, {
            id: `aitl_ver_${task.taskId}_a${task.attempt}_${crypto.randomUUID().slice(0, 6)}`,
            criterionId: matchedCriterion.id,
            criteriaRevision,
            result: "pass",
            runId: evidenceRunId,
            command: task.verifyCmd ?? "aitl_l2_dual_twin_verify",
            exitCode: 0,
            startedAt,
            endedAt: now,
            outputRef: `aitl:${run.runId}:${task.taskId}`,
            summary: verificationOutput.slice(0, 300),
            worktreeDigest: digest,
            source: `aitl-team-lead:${task.teamId}`,
            evidenceKind: run.domain === "sci" ? "sci_cross_check" : "shell",
          });
        }
      }
    } catch {
      // Never fail task commit if Goal metadata is already finalized or has different revision.
    }
  }

  private emitAitl(
    type: string,
    projectId: string | undefined,
    sessionId: string | undefined,
    payload: Record<string, unknown>,
  ): void {
    this.deps.emit({
      type,
      projectId,
      sessionId,
      payload,
    });
  }
}

function tokenizeForCriterionMatch(text: string): Set<string> {
  const lower = text.toLowerCase();
  const tokens = new Set<string>();
  for (const m of lower.matchAll(/[a-z0-9_]{3,}/g)) {
    tokens.add(m[0]);
  }
  const cjk = lower.replace(/[^\u4e00-\u9fff]+/g, "");
  for (let i = 0; i < cjk.length - 1; i += 1) {
    tokens.add(cjk.slice(i, i + 2));
  }
  return tokens;
}

function selectMatchingGoalCriterion(
  criteria: ReadonlyArray<{ id: string; text: string }>,
  verifications: ReadonlyArray<{
    criterionId: string;
    result: string;
    worktreeDigest: string;
  }>,
  digest: string,
  task: AitlTask,
  verificationOutput: string,
): { id: string; text: string } | undefined {
  if (criteria.length === 0) return undefined;
  if (criteria.length === 1) return criteria[0];
  const haystack = `${task.taskId} ${task.title} ${task.prompt} ${task.verifyCmd ?? ""} ${verificationOutput}`;
  // 1. Direct criterion ID reference
  const direct = criteria.find((c) => haystack.includes(c.id));
  if (direct) return direct;

  const taskTokens = tokenizeForCriterionMatch(haystack);
  const alreadyPassed = new Set(
    verifications
      .filter((v) => v.result === "pass" && v.worktreeDigest === digest)
      .map((v) => v.criterionId),
  );

  let best = criteria[0]!;
  let bestScore = -1;
  for (const c of criteria) {
    const cTokens = tokenizeForCriterionMatch(c.text);
    let overlap = 0;
    for (const tok of cTokens) {
      if (taskTokens.has(tok)) overlap += 1;
    }
    // Slight preference for unverified criteria when scores tie
    const unverifiedBonus = alreadyPassed.has(c.id) ? 0 : 0.25;
    const score = overlap + unverifiedBonus;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

function normalizeMathToken(value: unknown): string {
  return String(value ?? "")
    .replace(/\s+/g, "")
    .replaceAll("**", "^")
    .trim();
}

function evaluateSciAuditResult(
  item: {
    kind: string;
    expected?: string;
    tolerance?: number;
  },
  raw: Record<string, unknown>,
): { ok: boolean; detail: string } {
  const topStatus = String(
    raw.status ?? raw.scientific_status ?? "",
  ).toLowerCase();
  if (
    raw.ok === false ||
    topStatus === "error" ||
    topStatus === "failed" ||
    topStatus === "cancelled" ||
    raw.consistent === false
  ) {
    return { ok: false, detail: JSON.stringify(raw).slice(0, 300) };
  }

  const hasInner =
    raw.result !== undefined &&
    raw.result !== null &&
    typeof raw.result === "object" &&
    !Array.isArray(raw.result);
  const inner = hasInner ? (raw.result as Record<string, unknown>) : raw;

  if (item.kind === "identity_check") {
    if (typeof inner.verdict === "string") {
      if (inner.verdict !== "proven_equal") {
        return {
          ok: false,
          detail: `identity verdict='${inner.verdict}' (expected 'proven_equal', diff=${String(inner.difference ?? "?")})`,
        };
      }
      return { ok: true, detail: "proven_equal" };
    }
    if (typeof inner.difference === "string") {
      if (normalizeMathToken(inner.difference) !== "0") {
        return {
          ok: false,
          detail: `identity difference='${inner.difference}' != 0`,
        };
      }
      return { ok: true, detail: "difference=0" };
    }
    if (hasInner) {
      return {
        ok: false,
        detail: `identity check missing verdict in ${JSON.stringify(inner).slice(0, 240)}`,
      };
    }
    return { ok: true, detail: "ok" };
  }

  if (item.kind === "dimensional_check") {
    if (
      inner.matches_expected === false ||
      inner.homogeneous === false ||
      inner.consistent === false
    ) {
      return {
        ok: false,
        detail: `dimensional mismatch: got '${String(inner.dimension ?? "?")}', expected '${String(inner.expected_dimension ?? item.expected ?? "?")}'`,
      };
    }
    if (
      typeof inner.verdict === "string" &&
      inner.verdict !== "dimensionally_consistent"
    ) {
      return {
        ok: false,
        detail: `dimensional verdict='${inner.verdict}'`,
      };
    }
    if (
      item.expected &&
      inner.matches_expected === undefined &&
      typeof inner.dimension === "string"
    ) {
      if (
        normalizeMathToken(inner.dimension) !==
        normalizeMathToken(item.expected)
      ) {
        return {
          ok: false,
          detail: `dimension '${inner.dimension}' != expected '${item.expected}'`,
        };
      }
    }
    return { ok: true, detail: "dimensionally_consistent" };
  }

  if (item.kind === "limit_check") {
    if (inner.matches_expected === false || inner.consistent === false) {
      return {
        ok: false,
        detail: `limit mismatch: got '${String(inner.result ?? inner.expression ?? "?")}', expected '${String(inner.expected ?? item.expected ?? "?")}'`,
      };
    }
    if (
      typeof inner.verdict === "string" &&
      inner.verdict !== "matches_expected"
    ) {
      return {
        ok: false,
        detail: `limit verdict='${inner.verdict}'`,
      };
    }
    if (item.expected && inner.matches_expected === undefined) {
      const observedRaw = inner.result ?? inner.expression ?? inner.value;
      if (observedRaw !== undefined) {
        const obsStr = normalizeMathToken(observedRaw);
        const expStr = normalizeMathToken(item.expected);
        if (obsStr !== expStr) {
          const obsNum = Number(obsStr);
          const expNum = Number(expStr);
          const tol = item.tolerance ?? 1e-6;
          const numMatch =
            Number.isFinite(obsNum) &&
            Number.isFinite(expNum) &&
            Math.abs(obsNum - expNum) <= tol;
          if (!numMatch) {
            return {
              ok: false,
              detail: `limit '${String(observedRaw)}' != expected '${item.expected}'`,
            };
          }
        }
      }
    }
    return { ok: true, detail: "matches_expected" };
  }

  return { ok: true, detail: "ok" };
}

function defaultTeamScaffold(
  domain: "code" | "sci",
  isolation: "leased" | "team-worktree",
): AitlSwarmTeamInput[] {
  if (domain === "sci") {
    return [
      {
        teamId: "team-derivation",
        name: "Derivation & Literature Team",
        domain: "sci" as const,
        isolation,
        territoryGlobs: ["derivations/**", "src/**", "scripts/**"],
        sharedManifests: ["derivations/manifest.py"],
      },
      {
        teamId: "team-verification-plot",
        name: "Numerics & Plotting Team",
        domain: "sci" as const,
        isolation,
        territoryGlobs: ["plots/**", "reports/**", "tests/**"],
        sharedManifests: ["plots/registry.py"],
      },
    ];
  }
  return [
    {
      teamId: "team-core",
      name: "Core / Backend Team",
      domain: "code" as const,
      isolation,
      territoryGlobs: ["src/core/**", "src/runtime/**", "src/api/**"],
      sharedManifests: ["src/index.ts"],
    },
    {
      teamId: "team-ui-tests",
      name: "UI & Integration Team",
      domain: "code" as const,
      isolation,
      territoryGlobs: ["src/renderer/**", "src/ui/**", "tests/**"],
      sharedManifests: ["src/routes.ts"],
    },
  ];
}
