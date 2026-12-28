/**
 * Shared 3-Tier AITL (Agent-in-the-Loop) contracts for TSUNAMI Sci.
 *
 * Covers both general multi-team software engineering contracts and TSUNAMI Sci
 * scientific derivation contracts (metric signatures, dimensional homogeneity,
 * Fourier conventions, variable domains, and asymptotic limit oracles).
 */

export const AITL_DEFAULTS = {
  /** Maximum task-level retries N before tripping the local BFS DAG circuit breaker. */
  maxRetriesN: 3,
  /** Hard redecomposition generation ceiling D_max (at most 1 automatic redecomposition). */
  maxRedecomposeDepthD: 1,
  /** Poisoning divergence threshold D*: D < D* -> Tier-1 Steer; D >= D* -> Tier-2 Bifurcation Rewind. */
  poisoningThresholdDStar: 0.42,
  /** Scale crossover M*: activate AITL for Goal mode when teams >= 2 or coupled subtasks >= 5. */
  scaleCrossoverMinTeams: 2,
  scaleCrossoverMinTasks: 5,
  /** Asynchronous L1 trigger thresholds. */
  l1TriggerMutations: 3,
  l1TriggerStepsWithMutation: 6,
  l1TriggerConsecutiveErrors: 3,
} as const;

export type AitlTier = 0 | 1 | 2;
export type AitlRoleName = "chief" | "team_lead" | "worker";
export type AitlDomain = "code" | "sci";
export type AitlIsolationMode = "leased" | "team-worktree";

export type AitlRunStatus =
  | "active"
  | "paused"
  | "completed"
  | "blocked_hitl"
  | "cancelled"
  | "failed";

export type AitlTeamStatus = "active" | "paused" | "completed" | "degraded";

export type AitlTaskState =
  | "PENDING"
  | "QUEUED_SLOT"
  | "QUEUED_LEASE"
  | "IN_PROGRESS"
  | "L2_VERIFYING"
  | "COMPLETED"
  | "CIRCUIT_BROKEN"
  | "SUSPENDED_UPSTREAM"
  | "SUPERSEDED"
  | "CANCELLED";

export type AitlWitnessType =
  | "CONTRACT_AST_CLASH"
  | "LAYER_IMPORT_VIOLATION"
  | "ACTION_ERROR_CYCLE";

export type AitlInterventionLayer =
  | "L0"
  | "L1"
  | "L2"
  | "CAS_RFC"
  | "CB"
  | "HUMAN";

export type AitlImmunizationScope =
  | "TASK_LOCAL"
  | "TEAM_INVARIANT"
  | "REPO_GLOBAL";

export interface AitlEndpointSpec {
  method: string;
  path: string;
  requestFields?: string[];
  responseFields?: string[];
}

export interface AitlSciSymbolSpec {
  /** Dimensional formula, e.g. "M*L^2/T^2", "1" (dimensionless), "L/T". */
  dimension: string;
  /** Physical unit label, e.g. "J", "m/s", "rad", "hbar=c=1". */
  unit?: string;
  /** Domain constraint, e.g. "real, > 0", "[-1, 1]", "complex". */
  domain?: string;
  description?: string;
}

export interface AitlSciLimitAssertion {
  /** SymPy-compatible expression referencing contract symbols. */
  expression: string;
  variable: string;
  /** Limit point, e.g. "0", "oo", "-oo", "1". */
  point: string;
  /** Expected limiting expression or value. */
  expected: string;
  tolerance?: number;
}

export interface AitlSciIdentityAssertion {
  lhs: string;
  rhs: string;
  domain?: string;
}

/**
 * TSUNAMI Sci scientific derivation contract schema.
 * Compiled into a sci_compute-backed Audit_c oracle and dimensionally valid Mock_c surrogate.
 */
export interface AitlSciContractSpec {
  /** Physical/mathematical symbols with dimensions, units, and domains. */
  symbols: Record<string, AitlSciSymbolSpec>;
  /** Metric signature convention, e.g. "(+,-,-,-)", "(-,+,+,+)", "euclidean". */
  metricSignature?: string;
  /** Fourier transform normalization convention, e.g. "exp(-i*k*x)/(2*pi)". */
  fourierConvention?: string;
  /** Variable domain constraints. */
  variableDomains?: Record<string, string>;
  /** Dimensional homogeneity expression checks: LHS expression vs target dimension. */
  dimensionalEquations?: Array<{
    name: string;
    expression: string;
    expectedDimension: string;
  }>;
  /** Asymptotic/boundary limit checks. */
  asymptoticLimits?: AitlSciLimitAssertion[];
  /** Symbolic equivalence identities. */
  identities?: AitlSciIdentityAssertion[];
  /** Optional explicit surrogate expression for downstream plotting/report teams (Mock_c). */
  surrogateExpression?: string;
  /** Verbatim literature block_ids verified via sci_show. */
  referenceAnchors?: string[];
}

export interface AitlSciAuditPayload {
  id: string;
  kind:
    | "dimensional_check"
    | "limit_check"
    | "identity_check"
    | "convention_check";
  description: string;
  /** Ready-to-dispatch payload for SciRuntimeManager.call("compute", { task }). */
  computeTask?: Record<string, unknown>;
  expected?: string;
  tolerance?: number;
}

export interface AitlContractSpec {
  domain: AitlDomain;
  schemaText: string;
  /** Software contract fields. */
  requiredFields?: string[];
  optionalFields?: string[];
  fieldTypes?: Record<string, string>;
  exports?: string[];
  endpoints?: AitlEndpointSpec[];
  /** Scientific derivation contract fields (when domain === "sci"). */
  sciSpec?: AitlSciContractSpec;
}

export interface AitlContract {
  contractId: string;
  runId: string;
  version: number;
  domain: AitlDomain;
  producerTeam: string;
  consumerTeams: string[];
  status: "draft" | "active" | "superseded";
  spec: AitlContractSpec;
  compiledHash: string;
  mockArtifactPath?: string;
  auditArtifactPath?: string;
  mockCode?: string;
  auditCode?: string;
  auditSciPayloads?: AitlSciAuditPayload[];
  createdAt: string;
  updatedAt: string;
}

export interface AitlContractRfc {
  rfcId: string;
  runId: string;
  contractId: string;
  proposerTeam: string;
  baseVersion: number;
  targetVersion: number;
  reason: string;
  proposedSpec: AitlContractSpec;
  isSafeSubtyping: boolean;
  breakingFields: string[];
  state: "pending" | "approved" | "rejected" | "cas_conflict";
  preemptedTaskIds: string[];
  createdAt: string;
  decidedAt?: string;
}

/** O(1) per-team progress homomorphism p_g in N^4 sent to Chief Orchestrator. */
export interface AitlTeamProgressSummary {
  total: number;
  completed: number;
  inProgress: number;
  circuitBroken: number;
}

export interface AitlTeam {
  teamId: string;
  runId: string;
  name: string;
  domain: AitlDomain;
  isolation: AitlIsolationMode;
  territoryGlobs: string[];
  sharedManifests: string[];
  worktreePath?: string;
  worktreeBranch?: string;
  status: AitlTeamStatus;
  leadSessionId?: string;
  summary: AitlTeamProgressSummary;
  createdAt: string;
  updatedAt: string;
}

export interface AitlTask {
  taskId: string;
  runId: string;
  teamId: string;
  title: string;
  prompt: string;
  state: AitlTaskState;
  allowPaths: string[];
  dependsOn: string[];
  pinnedContracts: Record<string, number>;
  usesFields: Record<string, string[]>;
  verifyCmd?: string;
  verifySciContracts?: string[];
  retryCount: number;
  maxRetries: number;
  redecomposeGen: number;
  parentTaskId?: string;
  attempt: number;
  workerSessionId?: string;
  workerRunId?: string;
  bifurcationEntryId?: string;
  bifurcationTimestamp?: string;
  poisoningScore: number;
  lastFailureReason?: string;
  lastVerifiedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AitlPathLease {
  leaseId: string;
  runId: string;
  teamId: string;
  taskId: string;
  pattern: string;
  normalizedPattern: string;
  workspaceRoot: string;
  vaultLeaseId?: string;
  acquiredAt: string;
}

export interface AitlManifestIntent {
  intentId: string;
  runId: string;
  teamId: string;
  taskId: string;
  attempt: number;
  manifestPath: string;
  symbolKey: string;
  declaration: string;
  status: "buffered" | "committed" | "dropped";
  createdAt: string;
}

export interface AitlImmunizationRule {
  ruleId: string;
  runId: string;
  scope: AitlImmunizationScope;
  teamId?: string;
  taskId?: string;
  category: string;
  ruleText: string;
  sourceWitnessType?: AitlWitnessType;
  vaultMemoryId?: string;
  createdAt: string;
}

export interface AitlWitness {
  type: AitlWitnessType;
  targetPath?: string;
  contractId?: string;
  symbolOrField?: string;
  expected?: string;
  observed?: string;
  forbiddenImport?: string;
  unverifiedCitationId?: string;
  errorFingerprints?: string[];
  summary: string;
}

export interface AitlIntervention {
  id: string;
  runId: string;
  teamId?: string;
  taskId?: string;
  layer: AitlInterventionLayer;
  action:
    | "L0_DENY"
    | "L1_REJECTED_FALSE_ALARM"
    | "TIER1_STEER"
    | "TIER2_BIFURCATION_REWIND"
    | "TIER2_COLD_RESPAWN"
    | "L2_PASS"
    | "L2_REJECT"
    | "CAS_RFC_SAFE_UPGRADE"
    | "CAS_RFC_BREAKING_CASCADE"
    | "CIRCUIT_BREAK"
    | "REDECOMPOSE"
    | "HITL_ESCALATION"
    | "TURN_STOPPING_INTERCEPT"
    | "HUMAN_STEER"
    | "HUMAN_REWIND"
    | "HUMAN_RESOLVE_BREAKER";
  witnessType?: AitlWitnessType;
  witnessVerified: boolean;
  poisoningScore: number;
  countsTowardRetry: boolean;
  reason: string;
  fixGuidance?: string;
  createdAt: string;
}

export interface AitlRun {
  runId: string;
  projectId: string;
  rootSessionId?: string;
  goalId?: string;
  reportId?: string;
  objective: string;
  domain: AitlDomain;
  isolation: AitlIsolationMode;
  status: AitlRunStatus;
  maxRetriesN: number;
  maxRedecomposeDepthD: number;
  poisoningThresholdDStar: number;
  caseInsensitiveFs: boolean;
  hitlReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AitlRunMetrics {
  totalTasks: number;
  completedTasks: number;
  inProgressTasks: number;
  circuitBrokenTasks: number;
  activeLeases: number;
  tier1Steers: number;
  tier2Rewinds: number;
  tier2ColdRespawns: number;
  l1VerifiedWitnesses: number;
  l1SuppressedFalseAlarms: number;
  safeRefinementUpgrades: number;
  breakingCascadePreemptions: number;
  circuitBreaksTripped: number;
  hitlEscalations: number;
  /** Estimated Chief context token footprint (O(|G| + |C|)). */
  chiefSummaryTokensEst: number;
}

export interface AitlBlackboardSnapshot {
  run: AitlRun;
  contracts: AitlContract[];
  rfcs: AitlContractRfc[];
  teams: AitlTeam[];
  tasks: AitlTask[];
  leases: AitlPathLease[];
  manifestIntents: AitlManifestIntent[];
  immunizationRules: AitlImmunizationRule[];
  interventions: AitlIntervention[];
  metrics: AitlRunMetrics;
}

export interface AitlSwarmTeamInput {
  teamId?: string;
  name: string;
  domain?: AitlDomain;
  isolation?: AitlIsolationMode;
  territoryGlobs: string[];
  sharedManifests?: string[];
  tasks?: AitlSwarmTaskInput[];
}

export interface AitlSwarmTaskInput {
  taskId?: string;
  title: string;
  prompt: string;
  allowPaths: string[];
  dependsOn?: string[];
  pinnedContracts?: Record<string, number>;
  usesFields?: Record<string, string[]>;
  verifyCmd?: string;
  verifySciContracts?: string[];
  maxRetries?: number;
}

export interface AitlSwarmContractInput {
  contractId: string;
  domain?: AitlDomain;
  producerTeam: string;
  consumerTeams: string[];
  spec: AitlContractSpec;
}

export interface AitlStartSwarmInput {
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
  contracts?: AitlSwarmContractInput[];
  teams?: AitlSwarmTeamInput[];
  /** When true, dispatches Chief/Team-Lead/Worker execution immediately; false creates blackboard ready for interactive control or unit inspection. */
  autoExecute?: boolean;
}

/**
 * Scale-crossover M* decision rule:
 * Ordinary single-turn Plan / Execute / single-question Solve remain on the
 * lightweight single-Agent path. 3-Tier AITL activates only when explicitly
 * requested (/swarm) or when a Goal decomposes across >= 2 teams or >= 5
 * coupled subtasks.
 */
export function shouldUseAitlSwarm(input: {
  explicitSwarm?: boolean;
  mode?: "plan" | "execute" | "solve" | "goal";
  teamCount?: number;
  coupledSubtaskCount?: number;
}): boolean {
  if (input.explicitSwarm) return true;
  if (input.mode && input.mode !== "goal") return false;
  if ((input.teamCount ?? 0) >= AITL_DEFAULTS.scaleCrossoverMinTeams)
    return true;
  if ((input.coupledSubtaskCount ?? 0) >= AITL_DEFAULTS.scaleCrossoverMinTasks)
    return true;
  return false;
}
