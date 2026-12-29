import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  AITL_DEFAULTS,
  type AitlBlackboardSnapshot,
  type AitlContract,
  type AitlContractRfc,
  type AitlContractSpec,
  type AitlImmunizationRule,
  type AitlImmunizationScope,
  type AitlIntervention,
  type AitlRun,
  type AitlStartSwarmInput,
  type AitlSwarmTeamInput,
  type AitlTask,
  type AitlTeam,
  type AitlWitness,
  type AitlWitnessType,
  shouldUseAitlSwarm,
} from "../../shared/aitl-contracts.js";
import type { PermissionMode, RunEvent } from "../../shared/contracts.js";
import type { RunOverrides } from "../agent-engine.js";
import type { EngineAitlGuardOptions } from "../engine-adapter.js";
import { GitService } from "../git.js";
import type { GoalController } from "../goal-controller.js";
import { recordReview, recordVerification } from "../goal-quality.js";
import { getInteractions } from "../interactions.js";
import { canonicalPath } from "../paths.js";
import { terminateOwnedProcess } from "../process-lifecycle.js";
import { processTreeSpawnOptions } from "../process-tree.js";
import { readSciReport, saveSciReport } from "../sci/sci-report-store.js";
import type { SciRuntimeManager } from "../sci/sci-runtime.js";
import { truncateSessionBeforeBifurcation } from "../session-fork.js";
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
import {
  detectCaseInsensitiveFs,
  isSharedManifestPath,
  matchesAnyPattern,
  normalizeLeasePath,
} from "./path-lease.js";
import { AitlSnapshotVault } from "./snapshot-vault.js";
import {
  computePoisoningScore,
  normalizeErrorFingerprint,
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
  /** Optional explicit case-sensitivity override (tests cross-platform NTFS/APFS behavior). */
  caseInsensitiveOverride?: boolean;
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
  turnStoppingCount: number;
  /** Paths observed written during this attempt (used for deterministic L1 checks). */
  mutatedPaths: Set<string>;
}

interface GuardEndpoint {
  url: string;
  token: string;
  close: () => Promise<void>;
}

const WRITE_TOOLS = new Set(["write", "edit", "write_file"]);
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
  private readonly frozenWorkers = new Set<string>();
  private readonly activeSchedulers = new Map<string, Promise<void>>();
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
        turnStoppingCount: 0,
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
        res
          .writeHead(403)
          .end(
            `AITL_L0_MANIFEST_REDIRECT: ${normRel} is a shared manifest; use aitl_reg_intent.`,
          );
        return;
      }
      if (!matchesAnyPattern(normRel, task.allowPaths, run.caseInsensitiveFs)) {
        res
          .writeHead(403)
          .end(
            `AITL_L0_LEASE_DENIED: ${normRel} is outside exclusive Path Lease.`,
          );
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
      if (!task.bifurcationTimestamp) {
        let entryId: string | undefined;
        if (task.workerRunId && this.deps.driver.getEntries) {
          const entries = await this.deps.driver
            .getEntries(task.workerRunId)
            .catch(() => []);
          const last = entries.at(-1);
          if (last && typeof last.id === "string") entryId = last.id;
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
   * Launch Depth-0 Chief Orchestrator on the active LLM provider to inspect the
   * project (read-only), publish Layer-1 Global Contracts, organize teams, and
   * dispatch Depth-1 Team Leads.
   */
  launchChiefOrchestrator(
    runId: string,
    extraInstructions?: string,
  ): { sessionId: string; workerRunId: string } {
    const run = this.store.getRun(runId);
    if (!run) throw new Error(`AITL run not found: ${runId}`);
    const project = this.deps.runtimeStore
      .listProjects()
      .find((p) => p.id === run.projectId);
    if (!project) throw new Error(`Project not found: ${run.projectId}`);

    const chiefSession = this.deps.runtimeStore.createSession(
      run.projectId,
      `[AITL Chief] ${run.objective.slice(0, 48)}`,
      "execute",
      "native",
      run.rootSessionId,
    );
    this.store.bindAgentSession({
      sessionId: chiefSession.id,
      runId: run.runId,
      tier: 0,
      role: "chief",
    });

    const teams = this.store.listTeams(run.runId);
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
      extraInstructions
        ? `## Additional Instructions\n${extraInstructions}`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    const { runId: workerRunId } = this.deps.driver.start({
      sessionId: chiefSession.id,
      prompt,
      permissionMode: project.permissionMode ?? "auto",
      overrides: {
        readOnly: true,
        aitlGuard,
        aitlTools,
      },
    });

    this.emitAitl("aitl.chief.dispatched", run.projectId, chiefSession.id, {
      runId: run.runId,
      sessionId: chiefSession.id,
      workerRunId,
    });
    return { sessionId: chiefSession.id, workerRunId };
  }

  /**
   * Launch or cold-resume a Depth-1 Team Lead Supervisor to decompose team
   * subtasks within team territory, dispatch Depth-2 Leaf Workers, verify L2
   * submissions, and propose CAS-RFCs if needed.
   */
  launchTeamLead(
    runId: string,
    teamId: string,
    instructions?: string,
  ): { sessionId: string; workerRunId: string } {
    const run = this.store.getRun(runId);
    if (!run) throw new Error(`AITL run not found: ${runId}`);
    const team = this.store.getTeam(runId, teamId);
    if (!team) throw new Error(`AITL team not found: ${teamId}`);
    const project = this.deps.runtimeStore
      .listProjects()
      .find((p) => p.id === run.projectId);
    if (!project) throw new Error(`Project not found: ${run.projectId}`);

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
      overrides: {
        readOnly: true,
        aitlGuard,
        aitlTools,
        ...(team.isolation === "team-worktree" && team.worktreePath
          ? { cwdOverride: team.worktreePath }
          : {}),
      },
    });

    this.emitAitl("aitl.lead.dispatched", run.projectId, leadSessionId, {
      runId: run.runId,
      teamId: team.teamId,
      sessionId: leadSessionId,
      workerRunId,
    });
    return { sessionId: leadSessionId, workerRunId };
  }

  async createTeam(params: {
    runId: string;
    teamId?: string;
    name: string;
    domain?: "code" | "sci";
    isolation?: "leased" | "team-worktree";
    territoryGlobs: string[];
    sharedManifests?: string[];
  }): Promise<AitlTeam> {
    const run = this.store.getRun(params.runId);
    if (!run) throw new Error(`AITL run not found: ${params.runId}`);
    const isolation = params.isolation ?? run.isolation;
    const team = this.store.createTeam({
      ...params,
      isolation,
    });

    // Optional Team-Worktree mode: create 1 git worktree per Team (not per Leaf Worker!)
    if (isolation === "team-worktree") {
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
      // Preempt any currently IN_PROGRESS consumer tasks whose usesFields intersect breakingFields (Delta k = 0)
      for (const taskId of result.preemptedTaskIds) {
        const task = this.store.getTask(run.runId, taskId);
        if (task && task.state === "IN_PROGRESS") {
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
    }

    this.emitAitl("aitl.rfc.decided", run.projectId, run.rootSessionId, {
      runId: run.runId,
      rfc: result.rfc,
      isSafeSub: result.isSafeSub,
      breakingFields: result.breakingFields,
      preemptedTaskIds: result.preemptedTaskIds,
      silentlyUpgradedTaskIds: result.silentlyUpgradedTaskIds,
    });

    return result;
  }

  // ── DAG Wave Scheduler & Worker Dispatch ──

  scheduleWave(runId: string): void {
    if (this.stopping) return;
    if (this.activeSchedulers.has(runId)) return;
    const task = this.dispatchReadyTasks(runId)
      .then(() => undefined)
      .finally(() => {
        this.activeSchedulers.delete(runId);
      });
    this.activeSchedulers.set(runId, task);
  }

  async dispatchReadyTasks(runId: string): Promise<AitlTask[]> {
    const run = this.store.getRun(runId);
    if (!run || run.status !== "active") return [];
    const teams = new Map(
      this.store.listTeams(runId).map((t) => [t.teamId, t]),
    );
    const tasks = this.store.listTasks(runId);
    const byId = new Map(tasks.map((t) => [t.taskId, t]));

    const ready = tasks.filter((t) => {
      if (t.state !== "PENDING") return false;
      const team = teams.get(t.teamId);
      if (!team || team.status !== "active") return false;
      return t.dependsOn.every((dep) => byId.get(dep)?.state === "COMPLETED");
    });

    const dispatched: AitlTask[] = [];
    for (const candidate of ready) {
      const result = await this.dispatchTaskWorker(runId, candidate.taskId);
      if (result.dispatched && result.task) dispatched.push(result.task);
    }
    return dispatched;
  }

  async dispatchTaskWorker(
    runId: string,
    taskId: string,
    extraGuidance?: string,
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

    const workspaceRoot = this.workspaceRootForTeam(runId, team.teamId);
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

    const guardEndpoint = await this.ensureGuardEndpoint();
    const freezeFlagFile = this.freezeFlagPath(runId, taskId, task.attempt);
    try {
      if (fs.existsSync(freezeFlagFile)) fs.unlinkSync(freezeFlagFile);
    } catch {}
    this.frozenWorkers.delete(this.workerKey(runId, taskId));
    this.resetTelemetry(runId, taskId);

    const aitlGuard: EngineAitlGuardOptions = {
      runId,
      teamId: team.teamId,
      taskId,
      attempt: task.attempt,
      tier: 2,
      role: "worker",
      isolation: team.isolation,
      allowPaths: task.allowPaths,
      sharedManifests: team.sharedManifests,
      caseInsensitive: run.caseInsensitiveFs,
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
      attempt: task.attempt,
    });

    const workerPrompt = this.buildWorkerPrompt(run, team, task, extraGuidance);
    const project = this.deps.runtimeStore
      .listProjects()
      .find((p) => p.id === run.projectId);
    const permissionMode: PermissionMode = project?.permissionMode ?? "auto";

    const { runId: workerRunId } = this.deps.driver.start({
      sessionId: workerSessionId,
      prompt: workerPrompt,
      permissionMode,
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
          void this.handleWorkerTurnSettled(runId, taskId, ev.assistantText);
        },
      },
    });

    const updated = this.store.updateTask(runId, taskId, {
      state: "IN_PROGRESS",
      workerSessionId,
      workerRunId,
    });

    this.emitAitl("aitl.task.dispatched", run.projectId, workerSessionId, {
      runId,
      teamId: team.teamId,
      taskId,
      attempt: updated.attempt,
      workerRunId,
      leases: leaseRes.leases.map((l) => l.normalizedPattern),
    });

    return { dispatched: true, task: updated };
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

    return [
      `## AITL Task ${task.taskId} (${task.title}) — Team ${team.name} (Attempt #${task.attempt}, Retry ${task.retryCount}/${task.maxRetries})`,
      `Exclusive Path Lease (ONLY these paths may be mutated): ${task.allowPaths.join(", ")}`,
      team.sharedManifests.length
        ? `Shared Manifests (use aitl_reg_intent, NEVER direct edit): ${team.sharedManifests.join(", ")}`
        : "",
      task.prompt,
      contractBlock,
      immBlock,
      extraGuidance ? `## Supervisor Guidance\n${extraGuidance}` : "",
      "When finished, ALWAYS call aitl_task(action='submit', summary=...) to trigger L2 verification. If blocked by an unresolvable contract mismatch, call aitl_task(action='report_blocker', reason=...).",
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
    const task = this.store.getTask(runId, taskId);
    if (!task || task.state !== "IN_PROGRESS") return;

    const tel = this.getOrInitTelemetry(runId, taskId);
    tel.steps += 1;
    const estTokens = Math.ceil((event.resultText.length + 120) / 4);

    if (event.toolName === "sci_show" && !event.isError && event.args) {
      const blockId = (event.args as Record<string, unknown>).block_id;
      if (typeof blockId === "string" && blockId.trim()) {
        tel.verifiedSciShowBlocks.add(blockId.trim());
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
    } else {
      tel.consecutiveErrors = 0;
    }

    const shouldTriggerL1 =
      tel.mutations >= AITL_DEFAULTS.l1TriggerMutations ||
      (tel.steps >= AITL_DEFAULTS.l1TriggerStepsWithMutation &&
        tel.mutations >= 1) ||
      tel.consecutiveErrors >= AITL_DEFAULTS.l1TriggerConsecutiveErrors;

    if (!shouldTriggerL1 || tel.l1InFlight) return;
    tel.l1InFlight = true;
    try {
      // Deterministic automatic L1 check for ACTION_ERROR_CYCLE
      if (tel.consecutiveErrors >= AITL_DEFAULTS.l1TriggerConsecutiveErrors) {
        const tail = tel.recentErrors.slice(-3);
        if (tail.length === 3 && tail[0] === tail[1] && tail[1] === tail[2]) {
          await this.submitL1Preemption({
            runId,
            taskId,
            witness: {
              type: "ACTION_ERROR_CYCLE",
              errorFingerprints: tail,
              summary: `3 consecutive identical tool failures: ${tail[0]}`,
            },
            fixGuidance:
              "Stop repeating the same failing tool call. Re-check contract/file preconditions and take a different approach.",
          });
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
    const contractsMap = new Map(
      this.store.listContracts(run.runId).map((c) => [c.contractId, c]),
    );
    const tel = this.getOrInitTelemetry(run.runId, task.taskId);

    const verification = verifyWitness(params.witness, {
      workspaceRoot,
      contracts: contractsMap,
      forbiddenImportPatterns: params.forbiddenImportPatterns,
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
        witnessType: params.witness.type,
        witnessVerified: false,
        poisoningScore: task.poisoningScore,
        countsTowardRetry: false,
        reason: verification.reason,
      });
      this.emitAitl("aitl.intervention", run.projectId, task.workerSessionId, {
        runId: run.runId,
        taskId: task.taskId,
        action: "L1_REJECTED_FALSE_ALARM",
        witnessVerified: false,
        reason: verification.reason,
      });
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
        params.witness.type === "ACTION_ERROR_CYCLE" ? 3 : 0,
      ),
      witnessType: params.witness.type,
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
        params.witness.type === "CONTRACT_AST_CLASH"
          ? "TEAM_INVARIANT"
          : "TASK_LOCAL",
      teamId: task.teamId,
      taskId: task.taskId,
      category: params.witness.type,
      ruleText: `${verification.reason} — Fix: ${params.fixGuidance}`,
      sourceWitnessType: params.witness.type,
    });

    const nextRetry = task.retryCount + 1;
    if (nextRetry > task.maxRetries) {
      this.store.updateTask(run.runId, task.taskId, { retryCount: nextRetry });
      await this.tripCircuitBreaker(
        run.runId,
        task.taskId,
        `L1 verified ${params.witness.type}: ${verification.reason}`,
      );
      return {
        accepted: true,
        action: "CIRCUIT_BREAK",
        poisoningScore: score,
        reason: verification.reason,
      };
    }

    if (score < run.poisoningThresholdDStar) {
      // Tier-1: In-place EngineAdapter.steer()
      await this.executeTier1Steer({
        runId: run.runId,
        taskId: task.taskId,
        reason: verification.reason,
        fixGuidance: params.fixGuidance,
        poisoningScore: score,
        witnessType: params.witness.type,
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

    // Tier-2: SnapshotVault rollback + t_bif - 1 Bifurcation Rewind
    const rewind = await this.executeTier2Rewind({
      runId: run.runId,
      taskId: task.taskId,
      reason: verification.reason,
      fixGuidance: params.fixGuidance,
      poisoningScore: score,
      witnessType: params.witness.type,
      countsTowardRetry: true,
      contractStillValid: true,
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
    this.emitAitl("aitl.task.checkpoint", run.projectId, task.workerSessionId, {
      runId,
      teamId: task.teamId,
      taskId,
      summary,
    });
    return { ok: true, taskId, summary };
  }

  /**
   * Turn-stopping guard: prevents a worker from idling out with prose text
   * while its task is still IN_PROGRESS (without calling aitl_task(submit) or
   * aitl_task(report_blocker)).
   */
  async handleWorkerTurnSettled(
    runId: string,
    taskId: string,
    assistantText: string,
  ): Promise<boolean> {
    const run = this.store.getRun(runId);
    const task = this.store.getTask(runId, taskId);
    if (!run || !task || task.state !== "IN_PROGRESS") return false;
    if (this.frozenWorkers.has(this.workerKey(runId, taskId))) return false;

    const tel = this.getOrInitTelemetry(runId, taskId);
    tel.turnStoppingCount += 1;

    this.store.recordIntervention({
      runId,
      teamId: task.teamId,
      taskId,
      layer: "L2",
      action: "TURN_STOPPING_INTERCEPT",
      witnessVerified: true,
      poisoningScore: task.poisoningScore,
      countsTowardRetry: false,
      reason: `Worker ended turn with prose (${assistantText.slice(0, 120)}) without calling aitl_task(submit | report_blocker) [intercept #${tel.turnStoppingCount}]`,
    });

    if (tel.turnStoppingCount > 2) {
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
      await this.dispatchTaskWorker(runId, taskId, reminder);
    }
    return true;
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
    const workspaceRoot = this.workspaceRootForTeam(run.runId, task.teamId);

    this.store.updateTask(run.runId, task.taskId, { state: "L2_VERIFYING" });

    let passed = true;
    const logs: string[] = [];

    if (params.overrideVerification) {
      passed = params.overrideVerification.passed;
      logs.push(params.overrideVerification.output);
    } else {
      // 1. Run Sci Dual-Twin Audit_c compliance payloads through SciRuntimeManager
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
          params.summary,
        );
        logs.push(sciRes.output);
        if (!sciRes.passed) passed = false;
      }

      // 2. Run declared verification command (`verifyCmd`)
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

    const verificationOutput =
      logs.filter(Boolean).join("\n") || "L2 verification passed";

    if (passed) {
      // Commit CRDT buffered manifest intents lexicographically (join-semilattice)
      const committed = this.store.commitManifestIntentsAtomic({
        runId: run.runId,
        taskId: task.taskId,
        attempt: task.attempt,
        workspaceRoot,
      });

      const now = new Date().toISOString();
      const doneTask = this.store.updateTask(run.runId, task.taskId, {
        state: "COMPLETED",
        lastVerifiedAt: now,
        lastFailureReason: undefined,
      });
      this.store.releaseTaskLeasesAtomic(run.runId, task.taskId);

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
        task.workerSessionId,
        {
          runId: run.runId,
          teamId: task.teamId,
          taskId: task.taskId,
          synthesizedManifests: committed.synthesizedPaths,
        },
      );

      // Check if all non-superseded tasks in the run completed
      const remaining = this.store
        .listTasks(run.runId)
        .filter(
          (t) =>
            t.state !== "SUPERSEDED" &&
            t.state !== "COMPLETED" &&
            t.state !== "CANCELLED",
        );
      if (remaining.length === 0) {
        this.store.updateRunStatus(run.runId, "completed");
        this.emitAitl("aitl.run.completed", run.projectId, run.rootSessionId, {
          runId: run.runId,
        });
      } else {
        this.scheduleWave(run.runId);
      }

      return {
        passed: true,
        task: doneTask,
        synthesizedManifests: committed.synthesizedPaths,
        verificationOutput,
      };
    }

    // L2 FAILED -> increment k, distill immunization lesson, check N -> CB vs Tier-1/Tier-2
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

    // Distill cross-task immunization rule (promote repeated failures to TEAM_INVARIANT / REPO_GLOBAL)
    const immScope: AitlImmunizationScope =
      nextRetry >= 2 ? "TEAM_INVARIANT" : "TASK_LOCAL";
    this.addImmunizationRule({
      runId: run.runId,
      scope: immScope,
      teamId: task.teamId,
      taskId: task.taskId,
      category: "L2_VERIFICATION_FAILURE",
      ruleText: `Avoid L2 failure on ${task.title}: ${verificationOutput.slice(0, 320)}`,
    });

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

    if (score < run.poisoningThresholdDStar) {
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
        reason: `L2 verification failed (D=${score} >= D*=${run.poisoningThresholdDStar}): ${verificationOutput.slice(0, 400)}`,
        fixGuidance:
          "Your faulty edits were rolled back cleanly via SnapshotVault to baseline. Re-apply a corrected fix honoring the immunization rules.",
        poisoningScore: score,
        countsTowardRetry: false, // already incremented above
        contractStillValid: true,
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

    this.store.updateTask(run.runId, task.taskId, {
      state: "IN_PROGRESS",
      retryCount: nextRetry,
      poisoningScore: params.poisoningScore,
    });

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

    const steered = task.workerRunId
      ? await this.deps.driver.steer(task.workerRunId, envelope)
      : false;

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

    this.emitAitl("aitl.intervention", run.projectId, task.workerSessionId, {
      runId: run.runId,
      teamId: task.teamId,
      taskId: task.taskId,
      action: params.layer === "HUMAN" ? "HUMAN_STEER" : "TIER1_STEER",
      steered,
      poisoningScore: params.poisoningScore,
      reason: params.reason,
    });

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
    if (task.workerRunId) {
      await this.deps.driver.abort(task.workerRunId).catch(() => undefined);
    }

    // 3. Surgical single-task CoW rollback (Theorem 3.2: 0 sibling corruptions!)
    const rolled = this.snapshots.rollbackAttempt({
      runId: run.runId,
      taskId: task.taskId,
      attempt: task.attempt,
      workspaceRoot,
    });

    // 4. Drop attempt-local uncommitted CRDT manifest intents
    this.store.dropAttemptManifestIntents(run.runId, task.taskId, task.attempt);

    // 5. Prefix-Preserving Bifurcation Rewind (t_bif - 1) if contract still valid & t_bif known
    let usedBifurcation = false;
    if (params.contractStillValid && task.workerSessionId) {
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

    const nextAttempt = task.attempt + 1;
    const nextRetry = params.countsTowardRetry
      ? task.retryCount + 1
      : task.retryCount;

    this.store.updateTask(run.runId, task.taskId, {
      state: "PENDING",
      attempt: nextAttempt,
      retryCount: nextRetry,
      // Keep workerSessionId when preserving prefix; clear on cold respawn (invalidated contract)
      workerSessionId: params.contractStillValid
        ? task.workerSessionId
        : undefined,
      workerRunId: undefined,
      bifurcationEntryId: undefined,
      bifurcationTimestamp: undefined,
      poisoningScore: 0,
      lastFailureReason: params.reason,
    });

    this.frozenWorkers.delete(key);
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

    this.emitAitl("aitl.intervention", run.projectId, task.workerSessionId, {
      runId: run.runId,
      teamId: task.teamId,
      taskId: task.taskId,
      action,
      usedBifurcation,
      restoredPaths: rolled.restoredPaths,
      deletedPaths: rolled.deletedPaths,
      countsTowardRetry: params.countsTowardRetry,
      reason: params.reason,
    });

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
    if (task.workerRunId) {
      await this.deps.driver.abort(task.workerRunId).catch(() => undefined);
    }
    this.snapshots.rollbackAttempt({
      runId,
      taskId,
      attempt: task.attempt,
      workspaceRoot,
    });
    this.store.dropAttemptManifestIntents(runId, taskId, task.attempt);

    const cb = this.store.tripCircuitBreakerAtomic({ runId, taskId, reason });
    this.frozenWorkers.delete(this.workerKey(runId, taskId));

    this.emitAitl(
      "aitl.circuit_breaker.tripped",
      run.projectId,
      task.workerSessionId,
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
    const created = this.store.redecomposeTaskAtomic(params);
    if (run.status === "blocked_hitl") {
      this.store.updateRunStatus(run.runId, "active");
    }
    this.emitAitl("aitl.task.redecomposed", run.projectId, run.rootSessionId, {
      runId: run.runId,
      parentTaskId: params.parentTaskId,
      childTaskIds: created.map((c) => c.taskId),
    });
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
    // Surface actionable HITL prompt in CollaborationPanel via InteractionService when root session exists
    if (run.rootSessionId) {
      const latestRunId =
        this.deps.runtimeStore
          .listRuns()
          .filter((r) => r.sessionId === run.rootSessionId)
          .at(-1)?.id ?? run.runId;
      try {
        void getInteractions(this.deps.runtimeStore)
          .request(
            run.rootSessionId,
            latestRunId,
            {
              method: "select",
              title: `[AITL HITL] ${reason.slice(0, 220)}`,
              options: [
                "Reset retries & resume task",
                "Redecompose broken task in Swarm panel",
                "Cancel AITL swarm run",
              ],
              required: false,
            },
            new AbortController().signal,
          )
          .catch(() => undefined);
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

    if (params.action === "reset_retries") {
      this.store.updateTask(run.runId, task.taskId, {
        state: "PENDING",
        retryCount: 0,
        poisoningScore: 0,
        lastFailureReason: undefined,
      });
      // Unsuspend downstream tasks that were SUSPENDED_UPSTREAM
      for (const other of this.store.listTasks(run.runId)) {
        if (other.state === "SUSPENDED_UPSTREAM") {
          this.store.updateTask(run.runId, other.taskId, { state: "PENDING" });
        }
      }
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
      this.store.updateTask(run.runId, task.taskId, { state: "CANCELLED" });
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
      } catch {
        // Ignore if goal is not blocked.
      }
    }

    return this.store.getSnapshot(run.runId);
  }

  async cancelRun(runId: string): Promise<AitlRun> {
    const run = this.store.getRun(runId);
    if (!run) throw new Error(`AITL run not found: ${runId}`);
    for (const task of this.store.listTasks(runId)) {
      if (task.state === "IN_PROGRESS" || task.state === "L2_VERIFYING") {
        this.frozenWorkers.add(this.workerKey(runId, task.taskId));
        if (task.workerRunId) {
          await this.deps.driver.abort(task.workerRunId).catch(() => undefined);
        }
        this.store.releaseTaskLeasesAtomic(runId, task.taskId);
        this.store.updateTask(runId, task.taskId, { state: "CANCELLED" });
      }
    }
    const updated = this.store.updateRunStatus(runId, "cancelled");
    this.emitAitl("aitl.run.cancelled", run.projectId, run.rootSessionId, {
      runId,
    });
    return updated;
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
    await Promise.allSettled([...this.activeSchedulers.values()]);
    if (this.guardEndpoint) {
      await this.guardEndpoint.close();
      this.guardEndpoint = undefined;
    }
  }

  // ── Sci Audit_c & Verification Helpers ──

  private async runSciContractAudit(
    workspaceRoot: string,
    contract: AitlContract,
    workerSummary: string,
  ): Promise<{ passed: boolean; output: string }> {
    const payloads = contract.auditSciPayloads ?? [];
    if (payloads.length === 0) {
      return {
        passed: true,
        output: `[Sci Audit ${contract.contractId}] no payloads`,
      };
    }

    const lines: string[] = [];
    let allPassed = true;

    for (const item of payloads) {
      if (item.kind === "convention_check") {
        const expectedMetric = contract.spec.sciSpec?.metricSignature;
        if (
          expectedMetric &&
          workerSummary.includes("(-,+,+,+)") &&
          expectedMetric.replace(/\s+/g, "") === "(+,-,-,-)"
        ) {
          allPassed = false;
          lines.push(
            `FAIL [${item.id}]: worker summary uses (-,+,+,+) contradicting contract metric ${expectedMetric}`,
          );
        } else if (
          expectedMetric &&
          workerSummary.includes("(+,-,-,-)") &&
          expectedMetric.replace(/\s+/g, "") === "(-,+,+,+)"
        ) {
          allPassed = false;
          lines.push(
            `FAIL [${item.id}]: worker summary uses (+,-,-,-) contradicting contract metric ${expectedMetric}`,
          );
        } else {
          lines.push(`PASS [${item.id}]: conventions consistent`);
        }
        continue;
      }

      if (!item.computeTask || !this.deps.sciRuntime) {
        lines.push(
          `SKIP [${item.id}]: sci_compute sidecar not attached (${item.description})`,
        );
        continue;
      }

      try {
        const result = (await this.deps.sciRuntime.call(
          "compute",
          {
            project_root: workspaceRoot,
            task: item.computeTask,
          },
          { timeoutMs: 30_000 },
        )) as Record<string, unknown>;
        const status = String(result.status ?? result.scientific_status ?? "");
        const ok =
          result.ok !== false &&
          status !== "error" &&
          status !== "failed" &&
          result.consistent !== false;
        if (!ok) {
          allPassed = false;
          lines.push(
            `FAIL [${item.id}]: ${item.description} -> ${JSON.stringify(result).slice(0, 300)}`,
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
      const quality = this.deps.runtimeStore.getDocument<{
        criteriaRevision?: string;
        criteria?: Array<{ id: string; text: string }>;
      }>("goal-quality", goal.id);
      const criteriaRevision =
        quality?.criteriaRevision ??
        crypto
          .createHash("sha256")
          .update(JSON.stringify(goal.acceptanceCriteria))
          .digest("hex");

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

      // If a matching worker run succeeded and criteria exist, record verifiable criterion evidence
      if (task.workerRunId) {
        const workerRun = this.deps.runtimeStore.getRun(task.workerRunId);
        const firstCriterion = quality?.criteria?.[0]?.id;
        if (workerRun?.status === "succeeded" && firstCriterion) {
          recordVerification(this.deps.runtimeStore, goal, {
            id: `aitl_ver_${task.taskId}_a${task.attempt}_${crypto.randomUUID().slice(0, 6)}`,
            criterionId: firstCriterion,
            criteriaRevision,
            result: "pass",
            runId: task.workerRunId,
            command: task.verifyCmd ?? "aitl_l2_dual_twin_verify",
            exitCode: 0,
            startedAt: task.updatedAt,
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
