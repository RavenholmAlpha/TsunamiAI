import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import {
  AITL_DEFAULTS,
  type AitlBlackboardSnapshot,
  type AitlConcurrencyConfig,
  type AitlContract,
  type AitlContractRfc,
  type AitlContractSpec,
  type AitlDomain,
  type AitlImmunizationRule,
  type AitlImmunizationScope,
  type AitlIntervention,
  type AitlIsolationMode,
  type AitlManifestIntent,
  type AitlModelRoutes,
  type AitlPathLease,
  type AitlRoleName,
  type AitlRun,
  type AitlRunMetrics,
  type AitlRunStatus,
  type AitlTask,
  type AitlTaskState,
  type AitlTeam,
  type AitlTeamProgressSummary,
  type AitlTeamStatus,
  type AitlTier,
  type AitlWitnessType,
} from "../../shared/aitl-contracts.js";
import {
  classifyContractSubtyping,
  compileDualTwins,
  normalizeContractSpec,
} from "./contracts-compiler.js";
import {
  canonicalizeWorkspacePath,
  isPatternContainedInTerritory,
  isSharedManifestPath,
  normalizeLeasePath,
  patternsOverlap,
} from "./path-lease.js";

/**
 * Dual-Layer SQLite WAL Blackboard Store (Layer-1 Global Contracts + Layer-2
 * Team Execution & Leases + CRDT Manifest Semilattice + Immunization + Audit).
 *
 * Every state-mutating invariant uses `db.transaction(...).immediate()` to
 * guarantee linearizable CAS-RFC, lease disjointness, DAG acyclicity, BFS local
 * circuit breaking, and the hard `redecompose_gen < D_max` gate.
 */

type SqlDatabase = InstanceType<typeof Database>;

export interface CreateRunParams {
  runId?: string;
  projectId: string;
  rootSessionId?: string;
  goalId?: string;
  reportId?: string;
  objective: string;
  domain?: AitlDomain;
  isolation?: AitlIsolationMode;
  maxRetriesN?: number;
  maxRedecomposeDepthD?: number;
  poisoningThresholdDStar?: number;
  caseInsensitiveFs: boolean;
  modelRoutes?: AitlModelRoutes;
  concurrency?: AitlConcurrencyConfig;
}

export interface UpsertContractParams {
  runId: string;
  contractId: string;
  version?: number;
  producerTeam: string;
  consumerTeams: string[];
  spec: AitlContractSpec;
  artifactDir?: string;
}

export interface CreateTeamParams {
  runId: string;
  teamId?: string;
  name: string;
  domain?: AitlDomain;
  isolation?: AitlIsolationMode;
  territoryGlobs: string[];
  sharedManifests?: string[];
  forbiddenImportPatterns?: string[];
  worktreePath?: string;
  worktreeBranch?: string;
  leadSessionId?: string;
}

export interface CreateTaskParams {
  runId: string;
  teamId: string;
  taskId?: string;
  title: string;
  prompt: string;
  allowPaths: string[];
  dependsOn?: string[];
  forbiddenImportPatterns?: string[];
  pinnedContracts?: Record<string, number>;
  usesFields?: Record<string, string[]>;
  verifyCmd?: string;
  verifySciContracts?: string[];
  maxRetries?: number;
  redecomposeGen?: number;
  parentTaskId?: string;
}

export interface DecideRfcResult {
  rfc: AitlContractRfc;
  contract?: AitlContract;
  isSafeSub: boolean;
  breakingFields: string[];
  /** Consumer/producer tasks whose active or completed work requires realignment (Delta k = 0). */
  preemptedTaskIds: string[];
  /** Consumer tasks upgraded silently without preemption (SafeRefinement). */
  silentlyUpgradedTaskIds: string[];
}

export interface LeaseAcquireResult {
  acquired: boolean;
  leases: AitlPathLease[];
  conflictWithTaskIds: string[];
  reason?: string;
}

export interface CircuitBreakResult {
  brokenTask: AitlTask;
  suspendedTaskIds: string[];
  independentSiblingIds: string[];
  canAutoRedecompose: boolean;
  requiresHitl: boolean;
}

export class AitlBlackboardStore {
  constructor(private readonly db: SqlDatabase) {
    this.ensureSchemaMigrations();
  }

  private ensureSchemaMigrations(): void {
    const runCols = this.db
      .prepare("PRAGMA table_info(aitl_runs)")
      .all() as Array<{ name?: string }>;
    const ensureRunCol = (name: string, ddl: string) => {
      if (runCols.length > 0 && !runCols.some((c) => c.name === name)) {
        this.db.exec(`ALTER TABLE aitl_runs ADD COLUMN ${ddl}`);
      }
    };
    ensureRunCol("chief_session_id", "chief_session_id TEXT");
    ensureRunCol("model_routes_json", "model_routes_json TEXT");
    ensureRunCol("concurrency_json", "concurrency_json TEXT");
    ensureRunCol(
      "chief_peak_prompt_tokens",
      "chief_peak_prompt_tokens INTEGER NOT NULL DEFAULT 0",
    );
    ensureRunCol(
      "total_input_tokens",
      "total_input_tokens INTEGER NOT NULL DEFAULT 0",
    );
    ensureRunCol(
      "total_cached_tokens",
      "total_cached_tokens INTEGER NOT NULL DEFAULT 0",
    );
    ensureRunCol(
      "retry_rewind_attempts",
      "retry_rewind_attempts INTEGER NOT NULL DEFAULT 0",
    );
    ensureRunCol(
      "retry_bifurcation_hits",
      "retry_bifurcation_hits INTEGER NOT NULL DEFAULT 0",
    );

    const teamCols = this.db
      .prepare("PRAGMA table_info(aitl_teams)")
      .all() as Array<{ name?: string }>;
    if (
      teamCols.length > 0 &&
      !teamCols.some((c) => c.name === "forbidden_import_patterns_json")
    ) {
      this.db.exec(
        "ALTER TABLE aitl_teams ADD COLUMN forbidden_import_patterns_json TEXT",
      );
    }

    const taskCols = this.db
      .prepare("PRAGMA table_info(aitl_team_tasks)")
      .all() as Array<{ name?: string }>;
    if (
      taskCols.length > 0 &&
      !taskCols.some((c) => c.name === "pending_guidance")
    ) {
      this.db.exec(
        "ALTER TABLE aitl_team_tasks ADD COLUMN pending_guidance TEXT",
      );
    }
    if (
      taskCols.length > 0 &&
      !taskCols.some((c) => c.name === "forbidden_import_patterns_json")
    ) {
      this.db.exec(
        "ALTER TABLE aitl_team_tasks ADD COLUMN forbidden_import_patterns_json TEXT",
      );
    }
  }

  createRun(params: CreateRunParams): AitlRun {
    const runId = params.runId ?? `aitl_${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const modelRoutes = normalizeModelRoutes(params.modelRoutes);
    const concurrency = normalizeConcurrencyConfig(params.concurrency);
    const run: AitlRun = {
      runId,
      projectId: params.projectId,
      ...(params.rootSessionId ? { rootSessionId: params.rootSessionId } : {}),
      ...(params.goalId ? { goalId: params.goalId } : {}),
      ...(params.reportId ? { reportId: params.reportId } : {}),
      objective: params.objective.trim(),
      domain: params.domain ?? "code",
      isolation: params.isolation ?? "leased",
      status: "active",
      maxRetriesN: Math.max(
        1,
        Math.floor(params.maxRetriesN ?? AITL_DEFAULTS.maxRetriesN),
      ),
      maxRedecomposeDepthD: Math.max(
        0,
        Math.floor(
          params.maxRedecomposeDepthD ?? AITL_DEFAULTS.maxRedecomposeDepthD,
        ),
      ),
      poisoningThresholdDStar:
        params.poisoningThresholdDStar ?? AITL_DEFAULTS.poisoningThresholdDStar,
      caseInsensitiveFs: params.caseInsensitiveFs,
      ...(modelRoutes ? { modelRoutes } : {}),
      ...(concurrency ? { concurrency } : {}),
      chiefPeakPromptTokens: 0,
      totalInputTokens: 0,
      totalCachedTokens: 0,
      retryRewindAttempts: 0,
      retryBifurcationHits: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.db
      .prepare(
        `INSERT INTO aitl_runs (
          run_id, project_id, root_session_id, goal_id, report_id, objective,
          domain, isolation, status, max_retries_n, max_redecompose_d,
          poisoning_threshold, case_insensitive_fs, model_routes_json,
          concurrency_json, hitl_reason, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        run.runId,
        run.projectId,
        run.rootSessionId ?? null,
        run.goalId ?? null,
        run.reportId ?? null,
        run.objective,
        run.domain,
        run.isolation,
        run.status,
        run.maxRetriesN,
        run.maxRedecomposeDepthD,
        run.poisoningThresholdDStar,
        run.caseInsensitiveFs ? 1 : 0,
        modelRoutes ? JSON.stringify(modelRoutes) : null,
        concurrency ? JSON.stringify(concurrency) : null,
        null,
        run.createdAt,
        run.updatedAt,
      );
    return run;
  }

  getRun(runId: string): AitlRun | undefined {
    const row = this.db
      .prepare("SELECT * FROM aitl_runs WHERE run_id = ?")
      .get(runId) as Record<string, unknown> | undefined;
    return row ? mapRunRow(row) : undefined;
  }

  listRuns(projectId?: string): AitlRun[] {
    const rows = (
      projectId
        ? this.db
            .prepare(
              "SELECT * FROM aitl_runs WHERE project_id = ? ORDER BY updated_at DESC",
            )
            .all(projectId)
        : this.db
            .prepare("SELECT * FROM aitl_runs ORDER BY updated_at DESC")
            .all()
    ) as Array<Record<string, unknown>>;
    return rows.map(mapRunRow);
  }

  updateRunStatus(
    runId: string,
    status: AitlRunStatus,
    hitlReason?: string,
  ): AitlRun {
    const now = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE aitl_runs SET status = ?, hitl_reason = ?, updated_at = ? WHERE run_id = ?",
      )
      .run(status, hitlReason ?? null, now, runId);
    const updated = this.getRun(runId);
    if (!updated) throw new Error(`AITL run not found: ${runId}`);
    return updated;
  }

  setRunChiefSession(runId: string, sessionId: string | undefined): void {
    this.db
      .prepare(
        "UPDATE aitl_runs SET chief_session_id = ?, updated_at = ? WHERE run_id = ?",
      )
      .run(sessionId ?? null, new Date().toISOString(), runId);
  }

  /** Record measured API token usage for KV-cache & Chief peak prompt telemetry. */
  recordRunUsage(
    runId: string,
    params: {
      inputTokens?: number;
      cachedTokens?: number;
      isChief?: boolean;
    },
  ): void {
    const inputDelta =
      typeof params.inputTokens === "number" &&
      Number.isFinite(params.inputTokens) &&
      params.inputTokens > 0
        ? Math.round(params.inputTokens)
        : 0;
    const cachedDelta =
      typeof params.cachedTokens === "number" &&
      Number.isFinite(params.cachedTokens) &&
      params.cachedTokens > 0
        ? Math.min(
            Math.round(params.cachedTokens),
            inputDelta || Math.round(params.cachedTokens),
          )
        : 0;
    const chiefPrompt = params.isChief ? inputDelta : 0;
    if (inputDelta === 0 && cachedDelta === 0) return;
    this.db
      .prepare(
        `UPDATE aitl_runs
         SET total_input_tokens = COALESCE(total_input_tokens, 0) + ?,
             total_cached_tokens = COALESCE(total_cached_tokens, 0) + ?,
             chief_peak_prompt_tokens = MAX(COALESCE(chief_peak_prompt_tokens, 0), ?),
             updated_at = ?
         WHERE run_id = ?`,
      )
      .run(
        inputDelta,
        cachedDelta,
        chiefPrompt,
        new Date().toISOString(),
        runId,
      );
  }

  /** Record retry-boundary bifurcation prefix reuse telemetry. */
  recordRetryRewindMetric(runId: string, usedBifurcation: boolean): void {
    this.db
      .prepare(
        `UPDATE aitl_runs
         SET retry_rewind_attempts = COALESCE(retry_rewind_attempts, 0) + 1,
             retry_bifurcation_hits = COALESCE(retry_bifurcation_hits, 0) + ?,
             updated_at = ?
         WHERE run_id = ?`,
      )
      .run(usedBifurcation ? 1 : 0, new Date().toISOString(), runId);
  }

  bindAgentSession(params: {
    sessionId: string;
    runId: string;
    teamId?: string;
    taskId?: string;
    tier: AitlTier;
    role: AitlRoleName;
  }): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO aitl_agent_bindings (session_id, run_id, team_id, task_id, tier, role, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           run_id = excluded.run_id,
           team_id = excluded.team_id,
           task_id = excluded.task_id,
           tier = excluded.tier,
           role = excluded.role,
           updated_at = excluded.updated_at`,
      )
      .run(
        params.sessionId,
        params.runId,
        params.teamId ?? null,
        params.taskId ?? null,
        params.tier,
        params.role,
        now,
      );
  }

  getAgentBinding(sessionId: string):
    | {
        sessionId: string;
        runId: string;
        teamId?: string;
        taskId?: string;
        tier: AitlTier;
        role: AitlRoleName;
      }
    | undefined {
    const row = this.db
      .prepare("SELECT * FROM aitl_agent_bindings WHERE session_id = ?")
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      sessionId: String(row.session_id),
      runId: String(row.run_id),
      ...(row.team_id ? { teamId: String(row.team_id) } : {}),
      ...(row.task_id ? { taskId: String(row.task_id) } : {}),
      tier: Number(row.tier) as AitlTier,
      role: String(row.role) as AitlRoleName,
    };
  }

  // ── Layer-1: Global Contracts & Dual Twins ──

  publishContract(params: UpsertContractParams): AitlContract {
    const run = this.requireRun(params.runId);
    const existing = this.getContract(params.runId, params.contractId);
    const version = params.version ?? (existing ? existing.version + 1 : 1);
    const normalizedSpec = normalizeContractSpec(params.spec, run.domain);
    const domain = normalizedSpec.domain ?? run.domain;
    const compiled = compileDualTwins(
      {
        runId: params.runId,
        contractId: params.contractId,
        version,
        domain,
        spec: normalizedSpec,
      },
      params.artifactDir,
    );
    const now = new Date().toISOString();
    const contract: AitlContract = {
      contractId: params.contractId,
      runId: params.runId,
      version,
      domain,
      producerTeam: params.producerTeam,
      consumerTeams: [...new Set(params.consumerTeams)],
      status: "active",
      spec: normalizedSpec,
      compiledHash: compiled.compiledHash,
      ...(compiled.mockArtifactPath
        ? { mockArtifactPath: compiled.mockArtifactPath }
        : {}),
      ...(compiled.auditArtifactPath
        ? { auditArtifactPath: compiled.auditArtifactPath }
        : {}),
      mockCode: compiled.mockCode,
      auditCode: compiled.auditCode,
      auditSciPayloads: compiled.auditSciPayloads,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    this.db
      .prepare(
        `INSERT INTO aitl_global_contracts (
          run_id, contract_id, version, domain, producer_team, consumer_teams_json,
          status, spec_json, compiled_hash, mock_artifact_path, audit_artifact_path,
          mock_code, audit_code, audit_sci_payloads_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id, contract_id) DO UPDATE SET
          version = excluded.version,
          domain = excluded.domain,
          producer_team = excluded.producer_team,
          consumer_teams_json = excluded.consumer_teams_json,
          status = excluded.status,
          spec_json = excluded.spec_json,
          compiled_hash = excluded.compiled_hash,
          mock_artifact_path = excluded.mock_artifact_path,
          audit_artifact_path = excluded.audit_artifact_path,
          mock_code = excluded.mock_code,
          audit_code = excluded.audit_code,
          audit_sci_payloads_json = excluded.audit_sci_payloads_json,
          updated_at = excluded.updated_at`,
      )
      .run(
        contract.runId,
        contract.contractId,
        contract.version,
        contract.domain,
        contract.producerTeam,
        JSON.stringify(contract.consumerTeams),
        contract.status,
        JSON.stringify(contract.spec),
        contract.compiledHash,
        contract.mockArtifactPath ?? null,
        contract.auditArtifactPath ?? null,
        contract.mockCode ?? null,
        contract.auditCode ?? null,
        JSON.stringify(contract.auditSciPayloads ?? []),
        contract.createdAt,
        contract.updatedAt,
      );
    return contract;
  }

  getContract(runId: string, contractId: string): AitlContract | undefined {
    const row = this.db
      .prepare(
        "SELECT * FROM aitl_global_contracts WHERE run_id = ? AND contract_id = ?",
      )
      .get(runId, contractId) as Record<string, unknown> | undefined;
    return row ? mapContractRow(row) : undefined;
  }

  listContracts(runId: string): AitlContract[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM aitl_global_contracts WHERE run_id = ? ORDER BY contract_id ASC",
      )
      .all(runId) as Array<Record<string, unknown>>;
    return rows.map(mapContractRow);
  }

  // ── Subtyping-Guided CAS-RFC (Algorithm 1) ──

  proposeContractRfc(params: {
    runId: string;
    contractId: string;
    proposerTeam: string;
    baseVersion: number;
    reason: string;
    proposedSpec: AitlContractSpec;
  }): AitlContractRfc {
    const current = this.getContract(params.runId, params.contractId);
    if (!current) {
      throw new Error(`Contract not found: ${params.contractId}`);
    }
    const normalizedProposed = normalizeContractSpec(
      params.proposedSpec,
      current.domain,
    );
    const classification = classifyContractSubtyping(
      current.spec,
      normalizedProposed,
    );
    const rfcId = `rfc_${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const rfc: AitlContractRfc = {
      rfcId,
      runId: params.runId,
      contractId: params.contractId,
      proposerTeam: params.proposerTeam,
      baseVersion: params.baseVersion,
      targetVersion: params.baseVersion + 1,
      reason: params.reason.trim(),
      proposedSpec: normalizedProposed,
      isSafeSubtyping: classification.isSafeSub,
      breakingFields: classification.breakingFields,
      state: "pending",
      preemptedTaskIds: [],
      createdAt: now,
    };
    this.db
      .prepare(
        `INSERT INTO aitl_contract_rfcs (
          rfc_id, run_id, contract_id, proposer_team, base_version, target_version,
          reason, proposed_spec_json, is_safe_subtyping, breaking_fields_json,
          state, preempted_task_ids_json, created_at, decided_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rfc.rfcId,
        rfc.runId,
        rfc.contractId,
        rfc.proposerTeam,
        rfc.baseVersion,
        rfc.targetVersion,
        rfc.reason,
        JSON.stringify(rfc.proposedSpec),
        rfc.isSafeSubtyping ? 1 : 0,
        JSON.stringify(rfc.breakingFields),
        rfc.state,
        JSON.stringify(rfc.preemptedTaskIds),
        rfc.createdAt,
        null,
      );
    return rfc;
  }

  getRfc(rfcId: string): AitlContractRfc | undefined {
    const row = this.db
      .prepare("SELECT * FROM aitl_contract_rfcs WHERE rfc_id = ?")
      .get(rfcId) as Record<string, unknown> | undefined;
    return row ? mapRfcRow(row) : undefined;
  }

  listRfcs(runId: string): AitlContractRfc[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM aitl_contract_rfcs WHERE run_id = ? ORDER BY created_at DESC",
      )
      .all(runId) as Array<Record<string, unknown>>;
    return rows.map(mapRfcRow);
  }

  /**
   * Atomically decide a CAS-RFC using SQLite IMMEDIATE transaction:
   * - CAS version guard: fails with `cas_conflict` if contract version != rfc.baseVersion.
   * - Subtyping check:
   *   - SAFE_REFINEMENT: silently upgrades all pinned consumers with ZERO preemptions.
   *   - BREAKING_CHANGE: preempts ONLY tasks whose `usesFields[contractId]` intersects
   *     `breakingFields` (plus producer tasks if needed), recording `countsTowardRetry = false` (Delta k = 0).
   */
  decideRfcAtomic(params: {
    rfcId: string;
    approve: boolean;
    artifactDir?: string;
    actorNote?: string;
  }): DecideRfcResult {
    type TxOutcome =
      | { kind: "ok"; result: DecideRfcResult }
      | { kind: "cas_conflict"; message: string };

    const outcome = this.db
      .transaction((): TxOutcome => {
        const rfc = this.getRfc(params.rfcId);
        if (!rfc) throw new Error(`RFC not found: ${params.rfcId}`);
        if (rfc.state !== "pending") {
          throw new Error(`RFC ${rfc.rfcId} is already ${rfc.state}`);
        }
        const now = new Date().toISOString();
        if (!params.approve) {
          this.db
            .prepare(
              "UPDATE aitl_contract_rfcs SET state = 'rejected', decided_at = ? WHERE rfc_id = ?",
            )
            .run(now, rfc.rfcId);
          return {
            kind: "ok",
            result: {
              rfc: { ...rfc, state: "rejected" as const, decidedAt: now },
              isSafeSub: rfc.isSafeSubtyping,
              breakingFields: rfc.breakingFields,
              preemptedTaskIds: [],
              silentlyUpgradedTaskIds: [],
            },
          };
        }

        const current = this.getContract(rfc.runId, rfc.contractId);
        if (!current) {
          throw new Error(`Contract not found: ${rfc.contractId}`);
        }
        // Strict Compare-And-Swap version check!
        // Return sentinel instead of throwing inside transaction so the
        // `cas_conflict` state transition commits cleanly before we throw.
        if (current.version !== rfc.baseVersion) {
          this.db
            .prepare(
              "UPDATE aitl_contract_rfcs SET state = 'cas_conflict', decided_at = ? WHERE rfc_id = ?",
            )
            .run(now, rfc.rfcId);
          return {
            kind: "cas_conflict",
            message: `CAS_VERSION_CONFLICT: Contract ${rfc.contractId} is at v${current.version}, expected base v${rfc.baseVersion}`,
          };
        }

        const classification = classifyContractSubtyping(
          current.spec,
          rfc.proposedSpec,
        );
        const nextVersion = current.version + 1;
        const compiled = compileDualTwins(
          {
            runId: rfc.runId,
            contractId: rfc.contractId,
            version: nextVersion,
            domain: rfc.proposedSpec.domain ?? current.domain,
            spec: rfc.proposedSpec,
          },
          params.artifactDir,
        );

        const casRes = this.db
          .prepare(
            `UPDATE aitl_global_contracts
             SET version = ?, spec_json = ?, compiled_hash = ?,
                 mock_artifact_path = ?, audit_artifact_path = ?,
                 mock_code = ?, audit_code = ?, audit_sci_payloads_json = ?,
                 updated_at = ?
             WHERE run_id = ? AND contract_id = ? AND version = ?`,
          )
          .run(
            nextVersion,
            JSON.stringify(rfc.proposedSpec),
            compiled.compiledHash,
            compiled.mockArtifactPath ?? null,
            compiled.auditArtifactPath ?? null,
            compiled.mockCode,
            compiled.auditCode,
            JSON.stringify(compiled.auditSciPayloads),
            now,
            rfc.runId,
            rfc.contractId,
            rfc.baseVersion,
          );
        if (casRes.changes !== 1) {
          this.db
            .prepare(
              "UPDATE aitl_contract_rfcs SET state = 'cas_conflict', decided_at = ? WHERE rfc_id = ?",
            )
            .run(now, rfc.rfcId);
          return {
            kind: "cas_conflict",
            message: `CAS_VERSION_CONFLICT: concurrent contract update on ${rfc.contractId}`,
          };
        }

        const tasks = this.listTasks(rfc.runId);
        const preemptedTaskIds: string[] = [];
        const silentlyUpgradedTaskIds: string[] = [];
        const breakingSet = new Set(classification.breakingFields);

        for (const task of tasks) {
          if (
            task.state === "SUPERSEDED" ||
            task.state === "CANCELLED" ||
            !(rfc.contractId in task.pinnedContracts)
          ) {
            continue;
          }
          const isProducer = task.teamId === current.producerTeam;
          const rawUses = task.usesFields[rfc.contractId];
          const uses = Array.isArray(rawUses)
            ? rawUses.filter((f): f is string => typeof f === "string")
            : typeof rawUses === "string"
              ? [rawUses]
              : [];
          const intersectsBreaking =
            !classification.isSafeSub &&
            (uses.length === 0
              ? !isProducer
              : uses.some((field) => breakingSet.has(field)));

          const nextPins = {
            ...task.pinnedContracts,
            [rfc.contractId]: nextVersion,
          };

          if (isProducer || intersectsBreaking) {
            // Re-pin & schedule realignment without incrementing retryCount (Delta k = 0)!
            const nextState: AitlTaskState =
              task.state === "COMPLETED" ? "PENDING" : task.state;
            this.db
              .prepare(
                `UPDATE aitl_team_tasks
                 SET pinned_contracts_json = ?, state = ?, updated_at = ?
                 WHERE run_id = ? AND task_id = ?`,
              )
              .run(
                JSON.stringify(nextPins),
                nextState,
                now,
                rfc.runId,
                task.taskId,
              );
            if (
              !isProducer ||
              task.state === "IN_PROGRESS" ||
              task.state === "L2_VERIFYING" ||
              task.state === "COMPLETED"
            ) {
              preemptedTaskIds.push(task.taskId);
            }
          } else {
            // SAFE_REFINEMENT or disjoint field slice -> zero-preemption silent pin upgrade!
            this.db
              .prepare(
                `UPDATE aitl_team_tasks
                 SET pinned_contracts_json = ?, updated_at = ?
                 WHERE run_id = ? AND task_id = ?`,
              )
              .run(JSON.stringify(nextPins), now, rfc.runId, task.taskId);
            silentlyUpgradedTaskIds.push(task.taskId);
          }
        }

        this.db
          .prepare(
            `UPDATE aitl_contract_rfcs
             SET state = 'approved', target_version = ?, is_safe_subtyping = ?,
                 breaking_fields_json = ?, preempted_task_ids_json = ?, decided_at = ?
             WHERE rfc_id = ?`,
          )
          .run(
            nextVersion,
            classification.isSafeSub ? 1 : 0,
            JSON.stringify(classification.breakingFields),
            JSON.stringify(preemptedTaskIds),
            now,
            rfc.rfcId,
          );

        this.recordIntervention({
          runId: rfc.runId,
          teamId: rfc.proposerTeam,
          layer: "CAS_RFC",
          action: classification.isSafeSub
            ? "CAS_RFC_SAFE_UPGRADE"
            : "CAS_RFC_BREAKING_CASCADE",
          witnessVerified: true,
          poisoningScore: 0,
          countsTowardRetry: false,
          reason: `${rfc.contractId} v${current.version}->v${nextVersion}: ${classification.summary}${params.actorNote ? ` (${params.actorNote})` : ""}`,
        });

        const updatedContract = this.getContract(rfc.runId, rfc.contractId)!;
        const updatedRfc = this.getRfc(rfc.rfcId)!;
        return {
          kind: "ok",
          result: {
            rfc: updatedRfc,
            contract: updatedContract,
            isSafeSub: classification.isSafeSub,
            breakingFields: classification.breakingFields,
            preemptedTaskIds,
            silentlyUpgradedTaskIds,
          },
        };
      })
      .immediate();

    if (outcome.kind === "cas_conflict") {
      throw new Error(outcome.message);
    }
    return outcome.result;
  }

  // ── Layer-2: Teams, Tasks, DAG & O(1) Homomorphic Summary ──

  createTeam(params: CreateTeamParams): AitlTeam {
    const run = this.requireRun(params.runId);
    const teamId = params.teamId ?? `team_${crypto.randomUUID().slice(0, 8)}`;
    const existing = this.getTeam(params.runId, teamId);
    const now = new Date().toISOString();
    const territoryGlobs =
      params.territoryGlobs.length > 0
        ? params.territoryGlobs.map(normalizeLeasePath)
        : (existing?.territoryGlobs ?? []);
    const sharedManifests =
      params.sharedManifests !== undefined
        ? params.sharedManifests.map(normalizeLeasePath)
        : (existing?.sharedManifests ?? []);
    const forbiddenImportPatterns =
      params.forbiddenImportPatterns !== undefined
        ? normalizeStringList(params.forbiddenImportPatterns)
        : (existing?.forbiddenImportPatterns ?? []);
    const isolation = params.isolation ?? existing?.isolation ?? run.isolation;
    const domain = params.domain ?? existing?.domain ?? run.domain;

    this.db
      .prepare(
        `INSERT INTO aitl_teams (
          run_id, team_id, name, domain, isolation, territory_globs_json,
          shared_manifests_json, forbidden_import_patterns_json, worktree_path, worktree_branch, status,
          lead_session_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)
        ON CONFLICT(run_id, team_id) DO UPDATE SET
          name = excluded.name,
          domain = excluded.domain,
          isolation = excluded.isolation,
          territory_globs_json = excluded.territory_globs_json,
          shared_manifests_json = excluded.shared_manifests_json,
          forbidden_import_patterns_json = excluded.forbidden_import_patterns_json,
          worktree_path = COALESCE(excluded.worktree_path, aitl_teams.worktree_path),
          worktree_branch = COALESCE(excluded.worktree_branch, aitl_teams.worktree_branch),
          lead_session_id = COALESCE(excluded.lead_session_id, aitl_teams.lead_session_id),
          updated_at = excluded.updated_at`,
      )
      .run(
        params.runId,
        teamId,
        params.name.trim(),
        domain,
        isolation,
        JSON.stringify(territoryGlobs),
        JSON.stringify(sharedManifests),
        JSON.stringify(forbiddenImportPatterns),
        params.worktreePath ?? null,
        params.worktreeBranch ?? null,
        params.leadSessionId ?? null,
        now,
        now,
      );
    return this.getTeam(params.runId, teamId)!;
  }

  getTeam(runId: string, teamId: string): AitlTeam | undefined {
    const row = this.db
      .prepare("SELECT * FROM aitl_teams WHERE run_id = ? AND team_id = ?")
      .get(runId, teamId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return mapTeamRow(row, this.getTeamProgressSummary(runId, teamId));
  }

  listTeams(runId: string): AitlTeam[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM aitl_teams WHERE run_id = ? ORDER BY created_at ASC",
      )
      .all(runId) as Array<Record<string, unknown>>;
    return rows.map((row) =>
      mapTeamRow(row, this.getTeamProgressSummary(runId, String(row.team_id))),
    );
  }

  updateTeamStatus(
    runId: string,
    teamId: string,
    status: AitlTeamStatus,
  ): AitlTeam {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        "UPDATE aitl_teams SET status = ?, updated_at = ? WHERE run_id = ? AND team_id = ?",
      )
      .run(status, now, runId, teamId);
    if (res.changes !== 1) throw new Error(`AITL team not found: ${teamId}`);
    return this.getTeam(runId, teamId)!;
  }

  setTeamWorktree(
    runId: string,
    teamId: string,
    worktreePath: string,
    worktreeBranch: string,
  ): void {
    this.db
      .prepare(
        "UPDATE aitl_teams SET worktree_path = ?, worktree_branch = ?, updated_at = ? WHERE run_id = ? AND team_id = ?",
      )
      .run(
        worktreePath,
        worktreeBranch,
        new Date().toISOString(),
        runId,
        teamId,
      );
  }

  setTeamLeadSession(runId: string, teamId: string, sessionId: string): void {
    this.db
      .prepare(
        "UPDATE aitl_teams SET lead_session_id = ?, updated_at = ? WHERE run_id = ? AND team_id = ?",
      )
      .run(sessionId, new Date().toISOString(), runId, teamId);
  }

  /** O(1) homomorphic progress projection p_g in N^4 for Chief Orchestrator. */
  getTeamProgressSummary(
    runId: string,
    teamId: string,
  ): AitlTeamProgressSummary {
    const row = this.db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN state = 'COMPLETED' THEN 1 ELSE 0 END) AS completed,
          SUM(CASE WHEN state IN ('IN_PROGRESS', 'L2_VERIFYING') THEN 1 ELSE 0 END) AS in_progress,
          SUM(CASE WHEN state = 'CIRCUIT_BROKEN' THEN 1 ELSE 0 END) AS circuit_broken
         FROM aitl_team_tasks
         WHERE run_id = ? AND team_id = ? AND state != 'SUPERSEDED'`,
      )
      .get(runId, teamId) as Record<string, number | null> | undefined;
    return {
      total: Number(row?.total ?? 0),
      completed: Number(row?.completed ?? 0),
      inProgress: Number(row?.in_progress ?? 0),
      circuitBroken: Number(row?.circuit_broken ?? 0),
    };
  }

  createTask(params: CreateTaskParams): AitlTask {
    return this.db
      .transaction(() => {
        const run = this.requireRun(params.runId);
        const team = this.getTeam(params.runId, params.teamId);
        if (!team) throw new Error(`Team not found: ${params.teamId}`);

        const allowPaths = params.allowPaths.map(normalizeLeasePath);
        if (allowPaths.length === 0) {
          throw new Error("Task must declare at least one allowPath");
        }
        for (const p of allowPaths) {
          if (
            isSharedManifestPath(p, team.sharedManifests, run.caseInsensitiveFs)
          ) {
            throw new Error(
              `Task allowPath '${p}' collides with shared manifest P_man; use aitl_reg_intent instead`,
            );
          }
          if (
            !isPatternContainedInTerritory(
              p,
              team.territoryGlobs,
              run.caseInsensitiveFs,
            )
          ) {
            throw new Error(
              `Task allowPath '${p}' escapes team '${team.teamId}' territory (${team.territoryGlobs.join(", ")})`,
            );
          }
        }

        const taskId =
          params.taskId ?? `task_${crypto.randomUUID().slice(0, 8)}`;
        const now = new Date().toISOString();
        const dependsOn = [...new Set(params.dependsOn ?? [])];
        const pinnedContracts = normalizePinnedContracts(
          params.pinnedContracts,
        );
        const usesFields = normalizeUsesFields(params.usesFields);
        const forbiddenImportPatterns = normalizeStringList(
          params.forbiddenImportPatterns,
        );

        this.db
          .prepare(
            `INSERT INTO aitl_team_tasks (
              run_id, task_id, team_id, title, prompt, state,
              allow_paths_json, depends_on_json, forbidden_import_patterns_json,
              pinned_contracts_json, uses_fields_json,
              verify_cmd, verify_sci_contracts_json, retry_count, max_retries,
              redecompose_gen, parent_task_id, attempt, poisoning_score,
              created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 1, 0, ?, ?)`,
          )
          .run(
            params.runId,
            taskId,
            params.teamId,
            params.title.trim(),
            params.prompt.trim(),
            JSON.stringify(allowPaths),
            JSON.stringify(dependsOn),
            JSON.stringify(forbiddenImportPatterns),
            JSON.stringify(pinnedContracts),
            JSON.stringify(usesFields),
            params.verifyCmd ?? null,
            JSON.stringify(params.verifySciContracts ?? []),
            params.maxRetries ?? run.maxRetriesN,
            params.redecomposeGen ?? 0,
            params.parentTaskId ?? null,
            now,
            now,
          );

        // Enforce strict DAG acyclicity immediately inside transaction!
        this.assertDagAcyclic(params.runId);
        return this.getTask(params.runId, taskId)!;
      })
      .immediate();
  }

  getTask(runId: string, taskId: string): AitlTask | undefined {
    const row = this.db
      .prepare("SELECT * FROM aitl_team_tasks WHERE run_id = ? AND task_id = ?")
      .get(runId, taskId) as Record<string, unknown> | undefined;
    return row ? mapTaskRow(row) : undefined;
  }

  listTasks(runId: string, teamId?: string): AitlTask[] {
    const rows = (
      teamId
        ? this.db
            .prepare(
              "SELECT * FROM aitl_team_tasks WHERE run_id = ? AND team_id = ? ORDER BY created_at ASC",
            )
            .all(runId, teamId)
        : this.db
            .prepare(
              "SELECT * FROM aitl_team_tasks WHERE run_id = ? ORDER BY created_at ASC",
            )
            .all(runId)
    ) as Array<Record<string, unknown>>;
    return rows.map(mapTaskRow);
  }

  updateTask(
    runId: string,
    taskId: string,
    patch: Partial<
      Pick<
        AitlTask,
        | "state"
        | "retryCount"
        | "attempt"
        | "workerSessionId"
        | "workerRunId"
        | "bifurcationEntryId"
        | "bifurcationTimestamp"
        | "poisoningScore"
        | "lastFailureReason"
        | "pendingGuidance"
        | "lastVerifiedAt"
      >
    >,
  ): AitlTask {
    const existing = this.getTask(runId, taskId);
    if (!existing) throw new Error(`Task not found: ${taskId}`);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE aitl_team_tasks SET
          state = ?,
          retry_count = ?,
          attempt = ?,
          worker_session_id = ?,
          worker_run_id = ?,
          bifurcation_entry_id = ?,
          bifurcation_timestamp = ?,
          poisoning_score = ?,
          last_failure_reason = ?,
          pending_guidance = ?,
          last_verified_at = ?,
          updated_at = ?
         WHERE run_id = ? AND task_id = ?`,
      )
      .run(
        patch.state ?? existing.state,
        patch.retryCount ?? existing.retryCount,
        patch.attempt ?? existing.attempt,
        "workerSessionId" in patch
          ? (patch.workerSessionId ?? null)
          : (existing.workerSessionId ?? null),
        "workerRunId" in patch
          ? (patch.workerRunId ?? null)
          : (existing.workerRunId ?? null),
        "bifurcationEntryId" in patch
          ? (patch.bifurcationEntryId ?? null)
          : (existing.bifurcationEntryId ?? null),
        "bifurcationTimestamp" in patch
          ? (patch.bifurcationTimestamp ?? null)
          : (existing.bifurcationTimestamp ?? null),
        patch.poisoningScore ?? existing.poisoningScore,
        "lastFailureReason" in patch
          ? (patch.lastFailureReason ?? null)
          : (existing.lastFailureReason ?? null),
        "pendingGuidance" in patch
          ? (patch.pendingGuidance ?? null)
          : (existing.pendingGuidance ?? null),
        "lastVerifiedAt" in patch
          ? (patch.lastVerifiedAt ?? null)
          : (existing.lastVerifiedAt ?? null),
        now,
        runId,
        taskId,
      );
    return this.getTask(runId, taskId)!;
  }

  /** Validate that task dependency graph within `runId` is strictly acyclic. */
  assertDagAcyclic(runId: string): void {
    const tasks = this.listTasks(runId).filter((t) => t.state !== "SUPERSEDED");
    const byId = new Map(tasks.map((t) => [t.taskId, t]));
    const color = new Map<string, 0 | 1 | 2>();
    const dfs = (id: string, stack: string[]): void => {
      color.set(id, 1);
      const task = byId.get(id);
      for (const dep of task?.dependsOn ?? []) {
        if (!byId.has(dep)) continue;
        const c = color.get(dep) ?? 0;
        if (c === 1) {
          throw new Error(
            `DAG_CYCLE_DETECTED: ${[...stack, id, dep].join(" -> ")}`,
          );
        }
        if (c === 0) dfs(dep, [...stack, id]);
      }
      color.set(id, 2);
    };
    for (const task of tasks) {
      if ((color.get(task.taskId) ?? 0) === 0) dfs(task.taskId, []);
    }
  }

  // ── Exclusive Path Leases (Monotonic Disjointness Lambda(tau_i) cap Lambda(tau_j) = empty) ──

  acquireTaskLeasesAtomic(params: {
    runId: string;
    taskId: string;
    workspaceRoot: string;
  }): LeaseAcquireResult {
    return this.db
      .transaction(() => {
        const run = this.requireRun(params.runId);
        const task = this.getTask(params.runId, params.taskId);
        if (!task) throw new Error(`Task not found: ${params.taskId}`);
        const team = this.getTeam(params.runId, task.teamId);
        if (!team) throw new Error(`Team not found: ${task.teamId}`);

        const existingLeases = this.listActiveLeases(
          params.runId,
          params.workspaceRoot,
        ).filter((lease) => lease.taskId !== task.taskId);

        const conflicts = new Set<string>();
        for (const pat of task.allowPaths) {
          const norm = normalizeLeasePath(pat);
          if (
            isSharedManifestPath(
              norm,
              team.sharedManifests,
              run.caseInsensitiveFs,
            )
          ) {
            return {
              acquired: false,
              leases: [],
              conflictWithTaskIds: [],
              reason: `Pattern '${norm}' targets shared manifest P_man`,
            };
          }
          for (const active of existingLeases) {
            if (
              patternsOverlap(
                norm,
                active.normalizedPattern,
                run.caseInsensitiveFs,
              )
            ) {
              conflicts.add(active.taskId);
            }
          }
        }

        if (conflicts.size > 0) {
          this.updateTask(params.runId, params.taskId, {
            state: "QUEUED_LEASE",
          });
          return {
            acquired: false,
            leases: [],
            conflictWithTaskIds: [...conflicts].sort(),
            reason: `Lease overlaps with active task(s): ${[...conflicts].join(", ")}`,
          };
        }

        // Clear any stale leases for this task and acquire fresh ones atomically.
        this.db
          .prepare(
            "DELETE FROM aitl_path_leases WHERE run_id = ? AND task_id = ?",
          )
          .run(params.runId, params.taskId);

        const now = new Date().toISOString();
        const acquiredLeases: AitlPathLease[] = [];
        for (const pat of task.allowPaths) {
          const normalized = normalizeLeasePath(pat);
          const lease: AitlPathLease = {
            leaseId: `lease_${crypto.randomUUID().slice(0, 10)}`,
            runId: params.runId,
            teamId: task.teamId,
            taskId: task.taskId,
            pattern: pat,
            normalizedPattern: normalized,
            workspaceRoot: params.workspaceRoot,
            acquiredAt: now,
          };
          this.db
            .prepare(
              `INSERT INTO aitl_path_leases (
                lease_id, run_id, team_id, task_id, pattern, normalized_pattern,
                workspace_root, vault_lease_id, acquired_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              lease.leaseId,
              lease.runId,
              lease.teamId,
              lease.taskId,
              lease.pattern,
              lease.normalizedPattern,
              lease.workspaceRoot,
              null,
              lease.acquiredAt,
            );
          acquiredLeases.push(lease);
        }

        return {
          acquired: true,
          leases: acquiredLeases,
          conflictWithTaskIds: [],
        };
      })
      .immediate();
  }

  attachVaultLeaseId(leaseId: string, vaultLeaseId: string): void {
    this.db
      .prepare(
        "UPDATE aitl_path_leases SET vault_lease_id = ? WHERE lease_id = ?",
      )
      .run(vaultLeaseId, leaseId);
  }

  releaseTaskLeasesAtomic(runId: string, taskId: string): string[] {
    return this.db
      .transaction(() => {
        this.db
          .prepare(
            "DELETE FROM aitl_path_leases WHERE run_id = ? AND task_id = ?",
          )
          .run(runId, taskId);
        // Promote eligible QUEUED_LEASE tasks back to PENDING for immediate wave scheduling.
        const queued = this.db
          .prepare(
            "SELECT task_id FROM aitl_team_tasks WHERE run_id = ? AND state = 'QUEUED_LEASE'",
          )
          .all(runId) as Array<{ task_id: string }>;
        const promoted: string[] = [];
        const now = new Date().toISOString();
        for (const row of queued) {
          this.db
            .prepare(
              "UPDATE aitl_team_tasks SET state = 'PENDING', updated_at = ? WHERE run_id = ? AND task_id = ?",
            )
            .run(now, runId, row.task_id);
          promoted.push(row.task_id);
        }
        return promoted;
      })
      .immediate();
  }

  /** Promote all `QUEUED_SLOT` tasks back to `PENDING` once concurrency capacity frees up. */
  promoteQueuedSlotTasks(runId: string): string[] {
    return this.db
      .transaction(() => {
        const queued = this.db
          .prepare(
            "SELECT task_id FROM aitl_team_tasks WHERE run_id = ? AND state = 'QUEUED_SLOT'",
          )
          .all(runId) as Array<{ task_id: string }>;
        const promoted: string[] = [];
        const now = new Date().toISOString();
        for (const row of queued) {
          this.db
            .prepare(
              "UPDATE aitl_team_tasks SET state = 'PENDING', updated_at = ? WHERE run_id = ? AND task_id = ?",
            )
            .run(now, runId, row.task_id);
          promoted.push(row.task_id);
        }
        return promoted;
      })
      .immediate();
  }

  /**
   * Check whether a task's pinned contract versions still match the active
   * Layer-1 Global Contract Blackboard (Algorithm 2 line 30 `cValid` / Theorem 3.3(2)).
   */
  checkPinnedContractsCurrent(
    runId: string,
    pinnedContracts: Record<string, number>,
  ): {
    valid: boolean;
    drifted: Array<{ contractId: string; pinned: number; current: number }>;
  } {
    const drifted: Array<{
      contractId: string;
      pinned: number;
      current: number;
    }> = [];
    for (const [contractId, pinned] of Object.entries(pinnedContracts)) {
      const active = this.getContract(runId, contractId);
      if (!active) continue;
      if (active.version !== pinned) {
        drifted.push({ contractId, pinned, current: active.version });
      }
    }
    return { valid: drifted.length === 0, drifted };
  }

  /**
   * Linearizable L2 Commit Barrier (Theorem 3.3(2)):
   * Atomically re-verifies inside a SQLite IMMEDIATE transaction that:
   * 1. The task is still in `L2_VERIFYING`.
   * 2. No pinned contract advanced between verification start (`expectedPinnedContracts`)
   *    and commit time (neither on `aitl_global_contracts` nor on `task.pinnedContracts`).
   * If drifted, rolls back the commit attempt and re-queues to `PENDING` with Delta k = 0.
   * Otherwise commits CRDT manifest intents, marks `COMPLETED`, and releases leases/slots.
   */
  finalizeTaskCommitAtomic(params: {
    runId: string;
    taskId: string;
    attempt: number;
    workspaceRoot: string;
    expectedPinnedContracts: Record<string, number>;
    beforeFirstSynthesis?: (manifestPath: string) => void;
  }):
    | {
        committed: true;
        task: AitlTask;
        synthesizedManifests: string[];
      }
    | {
        committed: false;
        reason: string;
        contractDrifted: boolean;
        driftedContracts: Array<{
          contractId: string;
          pinned: number;
          current: number;
        }>;
      } {
    return this.db
      .transaction(() => {
        const task = this.getTask(params.runId, params.taskId);
        if (!task) throw new Error(`Task not found: ${params.taskId}`);
        if (task.state !== "L2_VERIFYING") {
          return {
            committed: false as const,
            reason: `Task ${task.taskId} left L2_VERIFYING (now ${task.state}) before commit barrier`,
            contractDrifted: false,
            driftedContracts: [],
          };
        }

        // Check both global contract version AND task.pinnedContracts against pre-verification snapshot
        const checkGlobal = this.checkPinnedContractsCurrent(
          params.runId,
          params.expectedPinnedContracts,
        );
        const drifted = [...checkGlobal.drifted];
        for (const [cid, expectedVer] of Object.entries(
          params.expectedPinnedContracts,
        )) {
          const currentPin = task.pinnedContracts[cid];
          if (
            currentPin !== undefined &&
            currentPin !== expectedVer &&
            !drifted.some((d) => d.contractId === cid)
          ) {
            drifted.push({
              contractId: cid,
              pinned: expectedVer,
              current: currentPin,
            });
          }
        }

        if (drifted.length > 0) {
          const summary = drifted
            .map((d) => `${d.contractId} v${d.pinned}->v${d.current}`)
            .join(", ");
          this.dropAttemptManifestIntents(
            params.runId,
            params.taskId,
            params.attempt,
          );
          this.releaseTaskLeasesAtomic(params.runId, params.taskId);
          this.promoteQueuedSlotTasks(params.runId);
          this.updateTask(params.runId, params.taskId, {
            state: "PENDING",
            attempt: task.attempt + 1,
            workerSessionId: undefined,
            workerRunId: undefined,
            bifurcationEntryId: undefined,
            bifurcationTimestamp: undefined,
            poisoningScore: 0,
            lastFailureReason: `L2 commit barrier rejected due to mid-verification contract drift (${summary})`,
            pendingGuidance: `Pinned contract(s) drifted during L2 verification (${summary}). Re-read the latest Layer-1 contract version and re-verify (Delta k = 0).`,
          });
          return {
            committed: false as const,
            reason: `L2 commit barrier rejected: pinned contract drift (${summary})`,
            contractDrifted: true,
            driftedContracts: drifted,
          };
        }

        const committedManifests = this.commitManifestIntentsAtomic({
          runId: params.runId,
          taskId: params.taskId,
          attempt: params.attempt,
          workspaceRoot: params.workspaceRoot,
          beforeFirstSynthesis: params.beforeFirstSynthesis,
        });

        const now = new Date().toISOString();
        const doneTask = this.updateTask(params.runId, params.taskId, {
          state: "COMPLETED",
          lastVerifiedAt: now,
          lastFailureReason: undefined,
          pendingGuidance: undefined,
        });
        this.releaseTaskLeasesAtomic(params.runId, params.taskId);
        this.promoteQueuedSlotTasks(params.runId);

        return {
          committed: true as const,
          task: doneTask,
          synthesizedManifests: committedManifests.synthesizedPaths,
        };
      })
      .immediate();
  }

  listActiveLeases(runId: string, workspaceRoot?: string): AitlPathLease[] {
    const rows = (
      workspaceRoot
        ? this.db
            .prepare(
              "SELECT * FROM aitl_path_leases WHERE run_id = ? AND workspace_root = ? ORDER BY acquired_at ASC",
            )
            .all(runId, workspaceRoot)
        : this.db
            .prepare(
              "SELECT * FROM aitl_path_leases WHERE run_id = ? ORDER BY acquired_at ASC",
            )
            .all(runId)
    ) as Array<Record<string, unknown>>;
    return rows.map(mapLeaseRow);
  }

  // ── CRDT Manifest Join-Semilattice (aitl_reg_intent) ──

  bufferManifestIntent(params: {
    runId: string;
    teamId: string;
    taskId: string;
    attempt: number;
    manifestPath: string;
    symbolKey: string;
    declaration: string;
  }): AitlManifestIntent {
    const run = this.requireRun(params.runId);
    const team = this.getTeam(params.runId, params.teamId);
    if (!team) throw new Error(`Team not found: ${params.teamId}`);
    const normManifest = normalizeLeasePath(params.manifestPath);
    if (
      !isSharedManifestPath(
        normManifest,
        team.sharedManifests,
        run.caseInsensitiveFs,
      )
    ) {
      throw new Error(
        `Manifest '${normManifest}' is not declared in team '${team.teamId}' sharedManifests (${team.sharedManifests.join(", ")})`,
      );
    }
    const symbolKey = params.symbolKey.trim();
    const declaration = params.declaration.trim();
    if (!symbolKey || !declaration) {
      throw new Error(
        "Manifest intent requires non-empty symbolKey and declaration",
      );
    }

    const now = new Date().toISOString();
    // Idempotent replace within the same (runId, taskId, attempt, manifestPath, symbolKey)
    this.db
      .prepare(
        `DELETE FROM aitl_manifest_intents
         WHERE run_id = ? AND task_id = ? AND attempt = ? AND manifest_path = ? AND symbol_key = ? AND status = 'buffered'`,
      )
      .run(
        params.runId,
        params.taskId,
        params.attempt,
        normManifest,
        symbolKey,
      );

    const intent: AitlManifestIntent = {
      intentId: `int_${crypto.randomUUID().slice(0, 10)}`,
      runId: params.runId,
      teamId: params.teamId,
      taskId: params.taskId,
      attempt: params.attempt,
      manifestPath: normManifest,
      symbolKey,
      declaration,
      status: "buffered",
      createdAt: now,
    };
    this.db
      .prepare(
        `INSERT INTO aitl_manifest_intents (
          intent_id, run_id, team_id, task_id, attempt, manifest_path,
          symbol_key, declaration, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'buffered', ?)`,
      )
      .run(
        intent.intentId,
        intent.runId,
        intent.teamId,
        intent.taskId,
        intent.attempt,
        intent.manifestPath,
        intent.symbolKey,
        intent.declaration,
        intent.createdAt,
      );
    return intent;
  }

  /**
   * Commit all buffered intents for `(taskId, attempt)` into the CRDT join-semilattice
   * and deterministically synthesize each touched shared manifest sorted lexicographically
   * by `symbolKey` (commutativity, associativity, idempotence guaranteed!).
   *
   * Preserves all pre-existing file content outside the managed fence
   * (`// <AITL_CRDT_BEGIN> ... // <AITL_CRDT_END>` or `# <AITL_CRDT_BEGIN> ... # <AITL_CRDT_END>`
   * for Python/hash-comment files) and invokes `beforeFirstSynthesis` so callers can
   * snapshot the original manifest into CoW SnapshotVault before first mutation.
   */
  commitManifestIntentsAtomic(params: {
    runId: string;
    taskId: string;
    attempt: number;
    workspaceRoot: string;
    manifestHeaders?: Record<string, string>;
    beforeFirstSynthesis?: (manifestPath: string) => void;
  }): { synthesizedPaths: string[]; committedCount: number } {
    return this.db
      .transaction(() => {
        const buffered = this.db
          .prepare(
            `SELECT * FROM aitl_manifest_intents
             WHERE run_id = ? AND task_id = ? AND attempt = ? AND status = 'buffered'`,
          )
          .all(params.runId, params.taskId, params.attempt) as Array<
          Record<string, unknown>
        >;
        if (buffered.length === 0) {
          return { synthesizedPaths: [], committedCount: 0 };
        }

        const touchedManifests = new Set<string>();
        for (const row of buffered) {
          touchedManifests.add(String(row.manifest_path));
        }

        // CRDT Invariant 1(3): identical declarations under the same symbol_key
        // remain idempotent, while conflicting declarations reject cleanly with
        // AITL_CRDT_SYMBOL_CONFLICT instead of silent last-write-wins.
        for (const manifestPath of [...touchedManifests].sort()) {
          const existingCommitted = this.db
            .prepare(
              `SELECT symbol_key, declaration, task_id
               FROM aitl_manifest_intents
               WHERE run_id = ? AND manifest_path = ? AND status = 'committed'`,
            )
            .all(params.runId, manifestPath) as Array<{
            symbol_key: string;
            declaration: string;
            task_id: string;
          }>;
          const byKey = new Map<
            string,
            { declaration: string; taskId: string }
          >();
          for (const row of existingCommitted) {
            byKey.set(row.symbol_key, {
              declaration: row.declaration.trim(),
              taskId: row.task_id,
            });
          }
          for (const row of buffered) {
            if (String(row.manifest_path) !== manifestPath) continue;
            const symKey = String(row.symbol_key);
            const nextDecl = String(row.declaration).trim();
            const prev = byKey.get(symKey);
            if (prev && prev.declaration !== nextDecl) {
              throw new Error(
                `AITL_CRDT_SYMBOL_CONFLICT: Conflicting declarations for symbol_key '${symKey}' in manifest '${manifestPath}' (existing from ${prev.taskId}: ${JSON.stringify(prev.declaration)} vs ${params.taskId}: ${JSON.stringify(nextDecl)})`,
              );
            }
            byKey.set(symKey, { declaration: nextDecl, taskId: params.taskId });
          }
        }

        this.db
          .prepare(
            `UPDATE aitl_manifest_intents
             SET status = 'committed'
             WHERE run_id = ? AND task_id = ? AND attempt = ? AND status = 'buffered'`,
          )
          .run(params.runId, params.taskId, params.attempt);

        const synthesizedPaths: string[] = [];
        for (const manifestPath of [...touchedManifests].sort()) {
          const committedRows = this.db
            .prepare(
              `SELECT symbol_key, declaration
               FROM aitl_manifest_intents
               WHERE run_id = ? AND manifest_path = ? AND status = 'committed'
               ORDER BY created_at ASC`,
            )
            .all(params.runId, manifestPath) as Array<{
            symbol_key: string;
            declaration: string;
          }>;

          // Join-semilattice deduplication by symbol_key, then lexicographical sort!
          const map = new Map<string, string>();
          for (const row of committedRows) {
            map.set(row.symbol_key, row.declaration);
          }
          const sortedKeys = [...map.keys()].sort((a, b) =>
            a < b ? -1 : a > b ? 1 : 0,
          );
          const header = params.manifestHeaders?.[manifestPath] ?? "";
          const body = sortedKeys.map((key) => map.get(key)!).join("\n");
          const commentPrefix = manifestCommentPrefix(manifestPath);
          const beginMarker = `${commentPrefix} <AITL_CRDT_BEGIN>`;
          const endMarker = `${commentPrefix} <AITL_CRDT_END>`;
          const fencedBlock = [
            beginMarker,
            ...(header.trim() ? [header.trimEnd()] : []),
            ...(body ? [body] : []),
            endMarker,
          ].join("\n");

          const { canonicalTarget } = canonicalizeWorkspacePath(
            params.workspaceRoot,
            manifestPath,
          );
          params.beforeFirstSynthesis?.(manifestPath);

          let content: string;
          if (fs.existsSync(canonicalTarget)) {
            const existingText = fs.readFileSync(canonicalTarget, "utf8");
            const beginIdx = existingText.indexOf(beginMarker);
            const endIdx =
              beginIdx >= 0
                ? existingText.indexOf(endMarker, beginIdx + beginMarker.length)
                : -1;
            if (beginIdx >= 0 && endIdx > beginIdx) {
              content =
                existingText.slice(0, beginIdx) +
                fencedBlock +
                existingText.slice(endIdx + endMarker.length);
            } else if (existingText.length === 0) {
              content = `${fencedBlock}\n`;
            } else {
              const sep = existingText.endsWith("\n") ? "\n" : "\n\n";
              content = `${existingText}${sep}${fencedBlock}\n`;
            }
          } else {
            content = `${fencedBlock}\n`;
          }

          fs.mkdirSync(path.dirname(canonicalTarget), { recursive: true });
          const tmp = `${canonicalTarget}.aitl-man-${crypto.randomBytes(4).toString("hex")}.tmp`;
          fs.writeFileSync(tmp, content, "utf8");
          fs.renameSync(tmp, canonicalTarget);
          synthesizedPaths.push(manifestPath);
        }

        return {
          synthesizedPaths,
          committedCount: buffered.length,
        };
      })
      .immediate();
  }

  dropAttemptManifestIntents(
    runId: string,
    taskId: string,
    attempt: number,
  ): number {
    const res = this.db
      .prepare(
        `UPDATE aitl_manifest_intents
         SET status = 'dropped'
         WHERE run_id = ? AND task_id = ? AND attempt = ? AND status = 'buffered'`,
      )
      .run(runId, taskId, attempt);
    return res.changes;
  }

  listManifestIntents(runId: string): AitlManifestIntent[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM aitl_manifest_intents WHERE run_id = ? ORDER BY manifest_path ASC, symbol_key ASC",
      )
      .all(runId) as Array<Record<string, unknown>>;
    return rows.map(mapManifestIntentRow);
  }

  // ── Cross-Task Immunization & Interventions Ledger ──

  findMatchingImmunizationRule(params: {
    runId: string;
    scope: AitlImmunizationScope;
    teamId?: string;
    taskId?: string;
    category: string;
    ruleText: string;
  }): AitlImmunizationRule | undefined {
    const normCat = params.category.trim().toLowerCase();
    const normRule = normalizeRuleKey(params.ruleText);
    const existing = this.listImmunizationRules(params.runId);
    return existing.find((rule) => {
      if (rule.category.trim().toLowerCase() !== normCat) return false;
      if (normalizeRuleKey(rule.ruleText) !== normRule) return false;
      if (rule.scope === "REPO_GLOBAL") return true;
      if (
        rule.scope === "TEAM_INVARIANT" &&
        params.scope !== "REPO_GLOBAL" &&
        rule.teamId === params.teamId
      ) {
        return true;
      }
      return (
        rule.scope === params.scope &&
        (rule.teamId ?? undefined) === (params.teamId ?? undefined) &&
        (rule.taskId ?? undefined) === (params.taskId ?? undefined)
      );
    });
  }

  /**
   * Count distinct tasks and teams that have already recorded an immunization rule
   * matching `(category, ruleText)` so recurring failures (>= 2 tasks or teams)
   * can be automatically promoted to `REPO_GLOBAL`.
   */
  countDistinctRuleOccurrences(
    runId: string,
    category: string,
    ruleText: string,
    extra?: { teamId?: string; taskId?: string },
  ): { distinctTasks: number; distinctTeams: number; hasRepoGlobal: boolean } {
    const normCat = category.trim().toLowerCase();
    const normRule = normalizeRuleKey(ruleText);
    const tasks = new Set<string>();
    const teams = new Set<string>();
    let hasRepoGlobal = false;
    for (const rule of this.listImmunizationRules(runId)) {
      if (rule.category.trim().toLowerCase() !== normCat) continue;
      if (normalizeRuleKey(rule.ruleText) !== normRule) continue;
      if (rule.scope === "REPO_GLOBAL") hasRepoGlobal = true;
      if (rule.taskId) tasks.add(rule.taskId);
      if (rule.teamId) teams.add(rule.teamId);
    }
    if (extra?.taskId) tasks.add(extra.taskId);
    if (extra?.teamId) teams.add(extra.teamId);
    return {
      distinctTasks: tasks.size,
      distinctTeams: teams.size,
      hasRepoGlobal,
    };
  }

  recordImmunizationRule(params: {
    runId: string;
    scope: AitlImmunizationScope;
    teamId?: string;
    taskId?: string;
    category: string;
    ruleText: string;
    sourceWitnessType?: AitlWitnessType;
    vaultMemoryId?: string;
  }): AitlImmunizationRule {
    const existing = this.findMatchingImmunizationRule(params);
    if (existing) {
      return existing;
    }
    const rule: AitlImmunizationRule = {
      ruleId: `imm_${crypto.randomUUID().slice(0, 10)}`,
      runId: params.runId,
      scope: params.scope,
      ...(params.teamId ? { teamId: params.teamId } : {}),
      ...(params.taskId ? { taskId: params.taskId } : {}),
      category: params.category.trim(),
      ruleText: params.ruleText.trim(),
      ...(params.sourceWitnessType
        ? { sourceWitnessType: params.sourceWitnessType }
        : {}),
      ...(params.vaultMemoryId ? { vaultMemoryId: params.vaultMemoryId } : {}),
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO aitl_immunization_rules (
          rule_id, run_id, scope, team_id, task_id, category, rule_text,
          source_witness_type, vault_memory_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rule.ruleId,
        rule.runId,
        rule.scope,
        rule.teamId ?? null,
        rule.taskId ?? null,
        rule.category,
        rule.ruleText,
        rule.sourceWitnessType ?? null,
        rule.vaultMemoryId ?? null,
        rule.createdAt,
      );
    return rule;
  }

  listImmunizationRules(
    runId: string,
    filter?: { teamId?: string; taskId?: string },
  ): AitlImmunizationRule[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM aitl_immunization_rules WHERE run_id = ? ORDER BY created_at ASC",
      )
      .all(runId) as Array<Record<string, unknown>>;
    const all = rows.map(mapImmunizationRow);
    if (!filter) return all;
    return all.filter((rule) => {
      if (rule.scope === "REPO_GLOBAL") return true;
      if (rule.scope === "TEAM_INVARIANT") {
        return !filter.teamId || rule.teamId === filter.teamId;
      }
      return Boolean(filter.taskId && rule.taskId === filter.taskId);
    });
  }

  recordIntervention(
    params: Omit<AitlIntervention, "id" | "createdAt">,
  ): AitlIntervention {
    const record: AitlIntervention = {
      ...params,
      id: `intv_${crypto.randomUUID().slice(0, 10)}`,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO aitl_interventions (
          id, run_id, team_id, task_id, layer, action, witness_type,
          witness_verified, poisoning_score, counts_toward_retry, reason,
          fix_guidance, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.runId,
        record.teamId ?? null,
        record.taskId ?? null,
        record.layer,
        record.action,
        record.witnessType ?? null,
        record.witnessVerified ? 1 : 0,
        record.poisoningScore,
        record.countsTowardRetry ? 1 : 0,
        record.reason,
        record.fixGuidance ?? null,
        record.createdAt,
      );
    return record;
  }

  listInterventions(runId: string, limit = 200): AitlIntervention[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM aitl_interventions WHERE run_id = ? ORDER BY created_at DESC LIMIT ?",
      )
      .all(runId, limit) as Array<Record<string, unknown>>;
    return rows.map(mapInterventionRow);
  }

  // ── Tier-3 BFS Local Circuit Breaker & Hard D_max = 1 Redecomposition Gate ──

  /**
   * Trip Tier-3 local circuit breaker on `taskId`:
   * 1. Marks `taskId` as `CIRCUIT_BROKEN` and releases its leases.
   * 2. BFS traverses downstream dependent tasks in `runId` and marks ONLY
   *    reachable non-terminal dependents `SUSPENDED_UPSTREAM`.
   * 3. Independent sibling tasks remain completely unaffected!
   */
  tripCircuitBreakerAtomic(params: {
    runId: string;
    taskId: string;
    reason: string;
  }): CircuitBreakResult {
    return this.db
      .transaction(() => {
        const run = this.requireRun(params.runId);
        const target = this.getTask(params.runId, params.taskId);
        if (!target) throw new Error(`Task not found: ${params.taskId}`);

        const now = new Date().toISOString();
        this.db
          .prepare(
            `UPDATE aitl_team_tasks
             SET state = 'CIRCUIT_BROKEN', last_failure_reason = ?, updated_at = ?
             WHERE run_id = ? AND task_id = ?`,
          )
          .run(params.reason, now, params.runId, params.taskId);

        this.releaseTaskLeasesAtomic(params.runId, params.taskId);

        // BFS downstream dependency closure
        const allTasks = this.listTasks(params.runId).filter(
          (t) => t.state !== "SUPERSEDED" && t.state !== "CANCELLED",
        );
        const dependents = new Map<string, string[]>();
        for (const t of allTasks) {
          for (const dep of t.dependsOn) {
            const list = dependents.get(dep) ?? [];
            list.push(t.taskId);
            dependents.set(dep, list);
          }
        }

        const visited = new Set<string>([params.taskId]);
        const queue: string[] = [params.taskId];
        const suspendedTaskIds: string[] = [];

        while (queue.length > 0) {
          const cur = queue.shift()!;
          for (const nextId of dependents.get(cur) ?? []) {
            if (visited.has(nextId)) continue;
            visited.add(nextId);
            queue.push(nextId);
            const nextTask = allTasks.find((t) => t.taskId === nextId);
            if (
              nextTask &&
              nextTask.state !== "COMPLETED" &&
              nextTask.state !== "CIRCUIT_BROKEN"
            ) {
              this.db
                .prepare(
                  "UPDATE aitl_team_tasks SET state = 'SUSPENDED_UPSTREAM', updated_at = ? WHERE run_id = ? AND task_id = ?",
                )
                .run(now, params.runId, nextId);
              suspendedTaskIds.push(nextId);
            }
          }
        }

        const independentSiblingIds = allTasks
          .filter((t) => !visited.has(t.taskId))
          .map((t) => t.taskId);

        const canAutoRedecompose =
          target.redecomposeGen < run.maxRedecomposeDepthD;
        const requiresHitl = !canAutoRedecompose;

        this.recordIntervention({
          runId: params.runId,
          teamId: target.teamId,
          taskId: target.taskId,
          layer: "CB",
          action: "CIRCUIT_BREAK",
          witnessVerified: true,
          poisoningScore: target.poisoningScore,
          countsTowardRetry: false,
          reason: `Circuit breaker tripped on ${target.taskId} (k=${target.retryCount}/${target.maxRetries}, d=${target.redecomposeGen}/${run.maxRedecomposeDepthD}): ${params.reason}`,
        });

        if (requiresHitl) {
          this.updateRunStatus(
            params.runId,
            "blocked_hitl",
            `Task ${target.taskId} exhausted retries at max redecomposition depth d=${target.redecomposeGen}/${run.maxRedecomposeDepthD}: ${params.reason}`,
          );
          this.recordIntervention({
            runId: params.runId,
            teamId: target.teamId,
            taskId: target.taskId,
            layer: "CB",
            action: "HITL_ESCALATION",
            witnessVerified: true,
            poisoningScore: target.poisoningScore,
            countsTowardRetry: false,
            reason: `Hard gate d=${target.redecomposeGen} >= D_max=${run.maxRedecomposeDepthD}: escalated to human-in-the-loop`,
          });
        }

        return {
          brokenTask: this.getTask(params.runId, params.taskId)!,
          suspendedTaskIds: suspendedTaskIds.sort(),
          independentSiblingIds: independentSiblingIds.sort(),
          canAutoRedecompose,
          requiresHitl,
        };
      })
      .immediate();
  }

  /**
   * Redecompose a `CIRCUIT_BROKEN` task into finer child tasks.
   *
   * HARD GATE: refuses with `AITL_DECOMPOSITION_DEPTH_EXCEEDED` whenever
   * `parent.redecomposeGen >= run.maxRedecomposeDepthD` (default D_max = 1)
   * unless `humanOverride === true` (strictly user-only RPC).
   */
  redecomposeTaskAtomic(params: {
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
    return this.db
      .transaction(() => {
        const run = this.requireRun(params.runId);
        const parent = this.getTask(params.runId, params.parentTaskId);
        if (!parent) throw new Error(`Task not found: ${params.parentTaskId}`);
        if (parent.state !== "CIRCUIT_BROKEN") {
          throw new Error(
            `Only CIRCUIT_BROKEN tasks can be redecomposed (currently ${parent.state})`,
          );
        }
        if (
          !params.humanOverride &&
          parent.redecomposeGen >= run.maxRedecomposeDepthD
        ) {
          throw new Error(
            `AITL_DECOMPOSITION_DEPTH_EXCEEDED: task ${parent.taskId} already at redecompose_gen=${parent.redecomposeGen} (D_max=${run.maxRedecomposeDepthD}); human intervention required`,
          );
        }
        if (params.children.length === 0) {
          throw new Error("Redecomposition requires at least one child task");
        }

        const now = new Date().toISOString();
        this.db
          .prepare(
            "UPDATE aitl_team_tasks SET state = 'SUPERSEDED', updated_at = ? WHERE run_id = ? AND task_id = ?",
          )
          .run(now, params.runId, parent.taskId);

        const nextGen = parent.redecomposeGen + 1;
        const created: AitlTask[] = [];
        for (const child of params.children) {
          const item = this.createTask({
            ...child,
            runId: params.runId,
            teamId: parent.teamId,
            redecomposeGen: nextGen,
            parentTaskId: parent.taskId,
          });
          created.push(item);
        }

        // Rewire tasks that depended on parent to depend on the new leaf children,
        // then recompute transitive SUSPENDED_UPSTREAM reachability (recovers A -> B -> C chains!).
        const childIds = created.map((c) => c.taskId);
        const allTasks = this.listTasks(params.runId);
        for (const t of allTasks) {
          if (t.dependsOn.includes(parent.taskId)) {
            const nextDeps = [
              ...new Set([
                ...t.dependsOn.filter((d) => d !== parent.taskId),
                ...childIds,
              ]),
            ];
            this.db
              .prepare(
                "UPDATE aitl_team_tasks SET depends_on_json = ?, updated_at = ? WHERE run_id = ? AND task_id = ?",
              )
              .run(JSON.stringify(nextDeps), now, params.runId, t.taskId);
          }
        }
        this.recomputeSuspendedUpstream(params.runId);
        this.assertDagAcyclic(params.runId);

        this.recordIntervention({
          runId: params.runId,
          teamId: parent.teamId,
          taskId: parent.taskId,
          layer: params.humanOverride ? "HUMAN" : "CB",
          action: "REDECOMPOSE",
          witnessVerified: true,
          poisoningScore: 0,
          countsTowardRetry: false,
          reason: `Redecomposed ${parent.taskId} (gen ${parent.redecomposeGen}->${nextGen}) into [${childIds.join(", ")}]`,
        });

        return created;
      })
      .immediate();
  }

  /**
   * Recompute transitive reachability from all remaining `CIRCUIT_BROKEN` / `CANCELLED`
   * upstream tasks and restore any `SUSPENDED_UPSTREAM` task that is no longer blocked
   * (fixes transitive `A -> B -> C` recovery after redecomposition or breaker reset).
   */
  recomputeSuspendedUpstream(runId: string): string[] {
    const allTasks = this.listTasks(runId).filter(
      (t) => t.state !== "SUPERSEDED",
    );
    const dependents = new Map<string, string[]>();
    for (const t of allTasks) {
      for (const dep of t.dependsOn) {
        const list = dependents.get(dep) ?? [];
        list.push(t.taskId);
        dependents.set(dep, list);
      }
    }
    const blocked = new Set<string>();
    const queue: string[] = [];
    for (const t of allTasks) {
      if (t.state === "CIRCUIT_BROKEN" || t.state === "CANCELLED") {
        blocked.add(t.taskId);
        queue.push(t.taskId);
      }
    }
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const nextId of dependents.get(cur) ?? []) {
        if (blocked.has(nextId)) continue;
        blocked.add(nextId);
        queue.push(nextId);
      }
    }
    const now = new Date().toISOString();
    const unsuspended: string[] = [];
    for (const t of allTasks) {
      if (t.state === "SUSPENDED_UPSTREAM" && !blocked.has(t.taskId)) {
        this.db
          .prepare(
            "UPDATE aitl_team_tasks SET state = 'PENDING', updated_at = ? WHERE run_id = ? AND task_id = ?",
          )
          .run(now, runId, t.taskId);
        unsuspended.push(t.taskId);
      }
    }
    return unsuspended.sort();
  }

  /** Complete snapshot for UI, diagnostics, and Chief summary generation. */
  getSnapshot(runId: string): AitlBlackboardSnapshot {
    const run = this.requireRun(runId);
    const contracts = this.listContracts(runId);
    const rfcs = this.listRfcs(runId);
    const teams = this.listTeams(runId);
    const tasks = this.listTasks(runId);
    const leases = this.listActiveLeases(runId);
    const manifestIntents = this.listManifestIntents(runId);
    const immunizationRules = this.listImmunizationRules(runId);
    const interventions = this.listInterventions(runId, 200);

    const activeTasks = tasks.filter((t) => t.state !== "SUPERSEDED");
    const metrics: AitlRunMetrics = {
      totalTasks: activeTasks.length,
      completedTasks: activeTasks.filter((t) => t.state === "COMPLETED").length,
      inProgressTasks: activeTasks.filter(
        (t) => t.state === "IN_PROGRESS" || t.state === "L2_VERIFYING",
      ).length,
      circuitBrokenTasks: activeTasks.filter(
        (t) => t.state === "CIRCUIT_BROKEN",
      ).length,
      activeLeases: leases.length,
      tier1Steers: interventions.filter((i) => i.action === "TIER1_STEER")
        .length,
      tier2Rewinds: interventions.filter(
        (i) => i.action === "TIER2_BIFURCATION_REWIND",
      ).length,
      tier2ColdRespawns: interventions.filter(
        (i) => i.action === "TIER2_COLD_RESPAWN",
      ).length,
      l1VerifiedWitnesses: interventions.filter(
        (i) => i.layer === "L1" && i.witnessVerified,
      ).length,
      l1SuppressedFalseAlarms: interventions.filter(
        (i) => i.action === "L1_REJECTED_FALSE_ALARM",
      ).length,
      safeRefinementUpgrades: interventions.filter(
        (i) => i.action === "CAS_RFC_SAFE_UPGRADE",
      ).length,
      breakingCascadePreemptions: interventions.filter(
        (i) => i.action === "CAS_RFC_BREAKING_CASCADE",
      ).length,
      circuitBreaksTripped: interventions.filter(
        (i) => i.action === "CIRCUIT_BREAK",
      ).length,
      hitlEscalations: interventions.filter(
        (i) => i.action === "HITL_ESCALATION",
      ).length,
      chiefSummaryTokensEst: estimateChiefContextTokens(
        contracts,
        teams,
        rfcs.filter((r) => r.state === "pending"),
        immunizationRules.filter((r) => r.scope === "REPO_GLOBAL"),
      ),
      chiefPeakPromptTokens: run.chiefPeakPromptTokens ?? 0,
      totalInputTokens: run.totalInputTokens ?? 0,
      totalCachedTokens: run.totalCachedTokens ?? 0,
      kvCacheHitRate:
        (run.totalInputTokens ?? 0) > 0
          ? Number(
              Math.min(
                1,
                (run.totalCachedTokens ?? 0) / (run.totalInputTokens ?? 1),
              ).toFixed(4),
            )
          : 0,
      retryPrefixReuseRate:
        (run.retryRewindAttempts ?? 0) > 0
          ? Number(
              Math.min(
                1,
                (run.retryBifurcationHits ?? 0) /
                  (run.retryRewindAttempts ?? 1),
              ).toFixed(4),
            )
          : 0,
      queuedSlotTasks: activeTasks.filter((t) => t.state === "QUEUED_SLOT")
        .length,
      l0Escalations: interventions.filter((i) => i.action === "L0_ESCALATION")
        .length,
    };

    return {
      run,
      contracts,
      rfcs,
      teams,
      tasks,
      leases,
      manifestIntents,
      immunizationRules,
      interventions,
      metrics,
    };
  }

  /** Build the compact O(|G| + |C|) context view fed to Depth-0 Chief Orchestrator. */
  buildChiefDigest(runId: string): Record<string, unknown> {
    const snap = this.getSnapshot(runId);
    return {
      runId: snap.run.runId,
      objective: snap.run.objective,
      status: snap.run.status,
      domain: snap.run.domain,
      isolation: snap.run.isolation,
      contracts: snap.contracts.map((c) => ({
        contractId: c.contractId,
        version: c.version,
        domain: c.domain,
        producerTeam: c.producerTeam,
        consumerTeams: c.consumerTeams,
        compiledHash: c.compiledHash.slice(0, 12),
      })),
      pendingRfcs: snap.rfcs
        .filter((r) => r.state === "pending")
        .map((r) => ({
          rfcId: r.rfcId,
          contractId: r.contractId,
          baseVersion: r.baseVersion,
          isSafeSubtyping: r.isSafeSubtyping,
          breakingFields: r.breakingFields,
          reason: r.reason,
        })),
      // Strictly O(1) progress homomorphism p_g in N^4 per team (never raw worker logs!)
      teamSummaries: snap.teams.map((team) => ({
        teamId: team.teamId,
        name: team.name,
        status: team.status,
        summary: team.summary,
      })),
      circuitBrokenTasks: snap.tasks
        .filter((t) => t.state === "CIRCUIT_BROKEN")
        .map((t) => ({
          taskId: t.taskId,
          teamId: t.teamId,
          retryCount: t.retryCount,
          redecomposeGen: t.redecomposeGen,
          lastFailureReason: t.lastFailureReason,
        })),
      globalImmunizationRules: snap.immunizationRules
        .filter((r) => r.scope === "REPO_GLOBAL")
        .map((r) => ({ category: r.category, ruleText: r.ruleText })),
    };
  }

  private requireRun(runId: string): AitlRun {
    const run = this.getRun(runId);
    if (!run) throw new Error(`AITL run not found: ${runId}`);
    return run;
  }
}

function estimateChiefContextTokens(
  contracts: AitlContract[],
  teams: AitlTeam[],
  pendingRfcs: AitlContractRfc[],
  globalRules: AitlImmunizationRule[],
): number {
  const compact = JSON.stringify({
    contracts: contracts.map((c) => ({
      id: c.contractId,
      v: c.version,
      s: String(c.spec?.schemaText ?? "").slice(0, 400),
    })),
    teams: teams.map((t) => ({ id: t.teamId, p: t.summary })),
    rfcs: pendingRfcs.map((r) => ({
      id: r.rfcId,
      b: r.breakingFields,
      r: String(r.reason ?? "").slice(0, 200),
    })),
    rules: globalRules.map((g) => String(g.ruleText ?? "").slice(0, 200)),
  });
  return Math.ceil(compact.length / 4);
}

function manifestCommentPrefix(manifestPath: string): string {
  const ext = path.extname(manifestPath).toLowerCase();
  if (
    ext === ".py" ||
    ext === ".sh" ||
    ext === ".rb" ||
    ext === ".yaml" ||
    ext === ".yml" ||
    ext === ".toml" ||
    ext === ".r"
  ) {
    return "#";
  }
  return "//";
}

function normalizePinnedContracts(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const cid = key.trim();
    const num = Number(val);
    if (cid && Number.isSafeInteger(num) && num >= 1) {
      out[cid] = num;
    }
  }
  return out;
}

function normalizeUsesFields(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const cid = key.trim();
    if (!cid) continue;
    if (Array.isArray(val)) {
      out[cid] = val
        .map((item) => (typeof item === "string" ? item.trim() : ""))
        .filter(Boolean);
    } else if (typeof val === "string" && val.trim()) {
      out[cid] = [val.trim()];
    } else {
      out[cid] = [];
    }
  }
  return out;
}

function normalizeRuleKey(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

function normalizeStringList(raw: unknown): string[] {
  if (typeof raw === "string" && raw.trim()) return [raw.trim()];
  if (!Array.isArray(raw)) return [];
  return [
    ...new Set(
      raw
        .map((v) => (typeof v === "string" ? v.trim() : ""))
        .filter((v) => v.length > 0),
    ),
  ];
}

function normalizeModelRoutes(raw: unknown): AitlModelRoutes | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const chief =
    typeof rec.chief === "string" && rec.chief.trim()
      ? rec.chief.trim()
      : undefined;
  const teamLead =
    typeof rec.teamLead === "string" && rec.teamLead.trim()
      ? rec.teamLead.trim()
      : undefined;
  const worker =
    typeof rec.worker === "string" && rec.worker.trim()
      ? rec.worker.trim()
      : undefined;
  if (!chief && !teamLead && !worker) return undefined;
  return {
    ...(chief ? { chief } : {}),
    ...(teamLead ? { teamLead } : {}),
    ...(worker ? { worker } : {}),
  };
}

function normalizeConcurrencyConfig(
  raw: unknown,
): AitlConcurrencyConfig | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const posInt = (val: unknown): number | undefined => {
    const n = Number(val);
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : undefined;
  };
  const maxConcurrentTeams = posInt(rec.maxConcurrentTeams);
  const maxWorkersPerTeam = posInt(rec.maxWorkersPerTeam);
  const maxTotalWorkers = posInt(rec.maxTotalWorkers);
  if (
    maxConcurrentTeams === undefined &&
    maxWorkersPerTeam === undefined &&
    maxTotalWorkers === undefined
  ) {
    return undefined;
  }
  return {
    ...(maxConcurrentTeams !== undefined ? { maxConcurrentTeams } : {}),
    ...(maxWorkersPerTeam !== undefined ? { maxWorkersPerTeam } : {}),
    ...(maxTotalWorkers !== undefined ? { maxTotalWorkers } : {}),
  };
}

function mapRunRow(row: Record<string, unknown>): AitlRun {
  const modelRoutes = row.model_routes_json
    ? normalizeModelRoutes(JSON.parse(String(row.model_routes_json)))
    : undefined;
  const concurrency = row.concurrency_json
    ? normalizeConcurrencyConfig(JSON.parse(String(row.concurrency_json)))
    : undefined;
  return {
    runId: String(row.run_id),
    projectId: String(row.project_id),
    ...(row.root_session_id
      ? { rootSessionId: String(row.root_session_id) }
      : {}),
    ...(row.chief_session_id
      ? { chiefSessionId: String(row.chief_session_id) }
      : {}),
    ...(row.goal_id ? { goalId: String(row.goal_id) } : {}),
    ...(row.report_id ? { reportId: String(row.report_id) } : {}),
    objective: String(row.objective),
    domain: String(row.domain) as AitlDomain,
    isolation: String(row.isolation) as AitlIsolationMode,
    status: String(row.status) as AitlRunStatus,
    maxRetriesN: Number(row.max_retries_n),
    maxRedecomposeDepthD: Number(row.max_redecompose_d),
    poisoningThresholdDStar: Number(row.poisoning_threshold),
    caseInsensitiveFs: Number(row.case_insensitive_fs) === 1,
    ...(modelRoutes ? { modelRoutes } : {}),
    ...(concurrency ? { concurrency } : {}),
    chiefPeakPromptTokens: Number(row.chief_peak_prompt_tokens ?? 0),
    totalInputTokens: Number(row.total_input_tokens ?? 0),
    totalCachedTokens: Number(row.total_cached_tokens ?? 0),
    retryRewindAttempts: Number(row.retry_rewind_attempts ?? 0),
    retryBifurcationHits: Number(row.retry_bifurcation_hits ?? 0),
    ...(row.hitl_reason ? { hitlReason: String(row.hitl_reason) } : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapContractRow(row: Record<string, unknown>): AitlContract {
  const domain = String(row.domain) as AitlDomain;
  const rawSpec = JSON.parse(String(row.spec_json)) as AitlContractSpec;
  return {
    contractId: String(row.contract_id),
    runId: String(row.run_id),
    version: Number(row.version),
    domain,
    producerTeam: String(row.producer_team),
    consumerTeams: JSON.parse(String(row.consumer_teams_json)) as string[],
    status: String(row.status) as AitlContract["status"],
    spec: normalizeContractSpec(rawSpec, domain),
    compiledHash: String(row.compiled_hash),
    ...(row.mock_artifact_path
      ? { mockArtifactPath: String(row.mock_artifact_path) }
      : {}),
    ...(row.audit_artifact_path
      ? { auditArtifactPath: String(row.audit_artifact_path) }
      : {}),
    ...(row.mock_code ? { mockCode: String(row.mock_code) } : {}),
    ...(row.audit_code ? { auditCode: String(row.audit_code) } : {}),
    ...(row.audit_sci_payloads_json
      ? {
          auditSciPayloads: JSON.parse(String(row.audit_sci_payloads_json)),
        }
      : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapRfcRow(row: Record<string, unknown>): AitlContractRfc {
  return {
    rfcId: String(row.rfc_id),
    runId: String(row.run_id),
    contractId: String(row.contract_id),
    proposerTeam: String(row.proposer_team),
    baseVersion: Number(row.base_version),
    targetVersion: Number(row.target_version),
    reason: String(row.reason),
    proposedSpec: JSON.parse(
      String(row.proposed_spec_json),
    ) as AitlContractSpec,
    isSafeSubtyping: Number(row.is_safe_subtyping) === 1,
    breakingFields: JSON.parse(String(row.breaking_fields_json)) as string[],
    state: String(row.state) as AitlContractRfc["state"],
    preemptedTaskIds: JSON.parse(
      String(row.preempted_task_ids_json),
    ) as string[],
    createdAt: String(row.created_at),
    ...(row.decided_at ? { decidedAt: String(row.decided_at) } : {}),
  };
}

function mapTeamRow(
  row: Record<string, unknown>,
  summary: AitlTeamProgressSummary,
): AitlTeam {
  const forbiddenImportPatterns = row.forbidden_import_patterns_json
    ? (JSON.parse(String(row.forbidden_import_patterns_json)) as string[])
    : [];
  return {
    teamId: String(row.team_id),
    runId: String(row.run_id),
    name: String(row.name),
    domain: String(row.domain) as AitlDomain,
    isolation: String(row.isolation) as AitlIsolationMode,
    territoryGlobs: JSON.parse(String(row.territory_globs_json)) as string[],
    sharedManifests: JSON.parse(String(row.shared_manifests_json)) as string[],
    ...(forbiddenImportPatterns.length > 0 ? { forbiddenImportPatterns } : {}),
    ...(row.worktree_path ? { worktreePath: String(row.worktree_path) } : {}),
    ...(row.worktree_branch
      ? { worktreeBranch: String(row.worktree_branch) }
      : {}),
    status: String(row.status) as AitlTeamStatus,
    ...(row.lead_session_id
      ? { leadSessionId: String(row.lead_session_id) }
      : {}),
    summary,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapTaskRow(row: Record<string, unknown>): AitlTask {
  const forbiddenImportPatterns = row.forbidden_import_patterns_json
    ? (JSON.parse(String(row.forbidden_import_patterns_json)) as string[])
    : [];
  return {
    taskId: String(row.task_id),
    runId: String(row.run_id),
    teamId: String(row.team_id),
    title: String(row.title),
    prompt: String(row.prompt),
    state: String(row.state) as AitlTaskState,
    allowPaths: JSON.parse(String(row.allow_paths_json)) as string[],
    dependsOn: JSON.parse(String(row.depends_on_json)) as string[],
    ...(forbiddenImportPatterns.length > 0 ? { forbiddenImportPatterns } : {}),
    pinnedContracts: JSON.parse(String(row.pinned_contracts_json)) as Record<
      string,
      number
    >,
    usesFields: JSON.parse(String(row.uses_fields_json)) as Record<
      string,
      string[]
    >,
    ...(row.verify_cmd ? { verifyCmd: String(row.verify_cmd) } : {}),
    verifySciContracts: JSON.parse(
      String(row.verify_sci_contracts_json ?? "[]"),
    ) as string[],
    retryCount: Number(row.retry_count),
    maxRetries: Number(row.max_retries),
    redecomposeGen: Number(row.redecompose_gen),
    ...(row.parent_task_id ? { parentTaskId: String(row.parent_task_id) } : {}),
    attempt: Number(row.attempt),
    ...(row.worker_session_id
      ? { workerSessionId: String(row.worker_session_id) }
      : {}),
    ...(row.worker_run_id ? { workerRunId: String(row.worker_run_id) } : {}),
    ...(row.bifurcation_entry_id
      ? { bifurcationEntryId: String(row.bifurcation_entry_id) }
      : {}),
    ...(row.bifurcation_timestamp
      ? { bifurcationTimestamp: String(row.bifurcation_timestamp) }
      : {}),
    poisoningScore: Number(row.poisoning_score ?? 0),
    ...(row.last_failure_reason
      ? { lastFailureReason: String(row.last_failure_reason) }
      : {}),
    ...(row.pending_guidance
      ? { pendingGuidance: String(row.pending_guidance) }
      : {}),
    ...(row.last_verified_at
      ? { lastVerifiedAt: String(row.last_verified_at) }
      : {}),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapLeaseRow(row: Record<string, unknown>): AitlPathLease {
  return {
    leaseId: String(row.lease_id),
    runId: String(row.run_id),
    teamId: String(row.team_id),
    taskId: String(row.task_id),
    pattern: String(row.pattern),
    normalizedPattern: String(row.normalized_pattern),
    workspaceRoot: String(row.workspace_root),
    ...(row.vault_lease_id ? { vaultLeaseId: String(row.vault_lease_id) } : {}),
    acquiredAt: String(row.acquired_at),
  };
}

function mapManifestIntentRow(
  row: Record<string, unknown>,
): AitlManifestIntent {
  return {
    intentId: String(row.intent_id),
    runId: String(row.run_id),
    teamId: String(row.team_id),
    taskId: String(row.task_id),
    attempt: Number(row.attempt),
    manifestPath: String(row.manifest_path),
    symbolKey: String(row.symbol_key),
    declaration: String(row.declaration),
    status: String(row.status) as AitlManifestIntent["status"],
    createdAt: String(row.created_at),
  };
}

function mapImmunizationRow(
  row: Record<string, unknown>,
): AitlImmunizationRule {
  return {
    ruleId: String(row.rule_id),
    runId: String(row.run_id),
    scope: String(row.scope) as AitlImmunizationScope,
    ...(row.team_id ? { teamId: String(row.team_id) } : {}),
    ...(row.task_id ? { taskId: String(row.task_id) } : {}),
    category: String(row.category),
    ruleText: String(row.rule_text),
    ...(row.source_witness_type
      ? {
          sourceWitnessType: String(row.source_witness_type) as AitlWitnessType,
        }
      : {}),
    ...(row.vault_memory_id
      ? { vaultMemoryId: String(row.vault_memory_id) }
      : {}),
    createdAt: String(row.created_at),
  };
}

function mapInterventionRow(row: Record<string, unknown>): AitlIntervention {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    ...(row.team_id ? { teamId: String(row.team_id) } : {}),
    ...(row.task_id ? { taskId: String(row.task_id) } : {}),
    layer: String(row.layer) as AitlIntervention["layer"],
    action: String(row.action) as AitlIntervention["action"],
    ...(row.witness_type
      ? { witnessType: String(row.witness_type) as AitlWitnessType }
      : {}),
    witnessVerified: Number(row.witness_verified) === 1,
    poisoningScore: Number(row.poisoning_score ?? 0),
    countsTowardRetry: Number(row.counts_toward_retry) === 1,
    reason: String(row.reason),
    ...(row.fix_guidance ? { fixGuidance: String(row.fix_guidance) } : {}),
    createdAt: String(row.created_at),
  };
}
