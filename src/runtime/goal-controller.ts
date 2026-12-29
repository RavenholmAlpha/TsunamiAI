import {
  AITL_DEFAULTS,
  type AitlDomain,
  shouldUseAitlSwarm,
} from "../shared/aitl-contracts.js";
import type { AgentMode, Goal, GoalRunSummary } from "../shared/contracts.js";
import { missingVerification, readGoalQuality } from "./goal-quality.js";
import type { RuntimeStore } from "./store.js";

export interface GoalSwarmEvaluationOptions {
  mode?: AgentMode;
  prompt?: string;
  explicitSwarm?: boolean;
  teamCount?: number;
  coupledSubtaskCount?: number;
  domain?: AitlDomain;
  hasSciKb?: boolean;
}

export interface GoalSwarmEvaluation {
  useSwarm: boolean;
  teamCount: number;
  coupledSubtaskCount: number;
  explicitSwarm: boolean;
  domain: AitlDomain;
  reason: string;
}

const GENERIC_BRACKET_TAGS = new Set([
  "x",
  "todo",
  "done",
  "pass",
  "fail",
  "wip",
  "p0",
  "p1",
  "p2",
  "p3",
  "note",
  "ok",
  "yes",
  "no",
]);

const TEAM_TAG_RE =
  /^\s*(?:[-*•]|\d+[.)])?\s*(?:\[\s*([^\]]{1,40})\s*\]|(?:team|workstream|track|squad|stream)\s+([a-z0-9_-]{1,32})\s*[:：-]|团队\s*([a-z0-9_\u4e00-\u9fa5-]{1,24})\s*[:：-])/i;

function inferDistinctTeamCount(
  goal: Pick<Goal, "objective" | "acceptanceCriteria">,
  prompt?: string,
): number {
  const tags = new Set<string>();
  const candidates: string[] = [
    ...goal.acceptanceCriteria,
    ...goal.objective.split(/\r?\n/),
    ...(prompt ? prompt.split(/\r?\n/) : []),
  ];
  for (const line of candidates) {
    const match = TEAM_TAG_RE.exec(line);
    const raw = (match?.[1] ?? match?.[2] ?? match?.[3] ?? "")
      .trim()
      .toLowerCase();
    if (!raw || GENERIC_BRACKET_TAGS.has(raw)) continue;
    tags.add(raw);
  }
  return tags.size >= 2 ? tags.size : 1;
}

/**
 * Evaluate the AITL M* scale-crossover decision rule for a Goal.
 * Ordinary single-turn modes and simple Goals (1 team and < 5 coupled criteria)
 * remain on the lightweight single-agent path.
 */
export function evaluateGoalSwarmCrossover(
  goal: Pick<Goal, "objective" | "acceptanceCriteria" | "sciBudget">,
  options: GoalSwarmEvaluationOptions = {},
  qualityCriteriaCount = 0,
): GoalSwarmEvaluation {
  const mode = options.mode ?? "goal";
  const explicitSwarm = options.explicitSwarm === true;
  const criterionCount = Math.max(
    goal.acceptanceCriteria.filter((item) => item.trim().length > 0).length,
    qualityCriteriaCount,
  );
  const coupledSubtaskCount =
    typeof options.coupledSubtaskCount === "number" &&
    Number.isSafeInteger(options.coupledSubtaskCount) &&
    options.coupledSubtaskCount >= 0
      ? options.coupledSubtaskCount
      : criterionCount;
  const teamCount =
    typeof options.teamCount === "number" &&
    Number.isSafeInteger(options.teamCount) &&
    options.teamCount >= 0
      ? options.teamCount
      : inferDistinctTeamCount(goal, options.prompt);
  const domain: AitlDomain =
    options.domain ?? (goal.sciBudget || options.hasSciKb ? "sci" : "code");
  const useSwarm = shouldUseAitlSwarm({
    explicitSwarm,
    mode,
    teamCount,
    coupledSubtaskCount,
  });
  const reason = !useSwarm
    ? mode !== "goal"
      ? `non_goal_mode:${mode}`
      : `below_crossover_M*(teams=${teamCount},subtasks=${coupledSubtaskCount})`
    : explicitSwarm
      ? "explicit_swarm"
      : teamCount >= AITL_DEFAULTS.scaleCrossoverMinTeams
        ? `team_count_crossover(${teamCount}>=${AITL_DEFAULTS.scaleCrossoverMinTeams})`
        : `coupled_subtasks_crossover(${coupledSubtaskCount}>=${AITL_DEFAULTS.scaleCrossoverMinTasks})`;
  return {
    useSwarm,
    teamCount,
    coupledSubtaskCount,
    explicitSwarm,
    domain,
    reason,
  };
}

export interface GoalRunProgress {
  progress: string;
  evidence?: string[];
  tokens?: number;
  durationMs?: number;
  status?: GoalRunSummary["status"];
}

function normalizeEvidence(items: readonly string[]): string[] {
  return [...new Set(items.map((item) => item.trim()).filter(Boolean))];
}

export class GoalController {
  private readonly noProgressByGoal = new Map<string, number>();

  constructor(private readonly store: RuntimeStore) {
    // Rehydrate the no-progress guard from durable goal events so a Host
    // restart cannot silently reset the three-attempt stop condition.
    let afterSequence = 0;
    while (true) {
      const events = store.listEvents(afterSequence, 1000);
      for (const event of events) {
        if (
          event.type !== "goal.tick" &&
          event.type !== "goal.evidence" &&
          event.type !== "goal.resumed"
        )
          continue;
        const goalId = event.payload.goalId;
        const count = event.payload.noProgressCount;
        if (
          typeof goalId === "string" &&
          typeof count === "number" &&
          Number.isSafeInteger(count) &&
          count >= 0
        )
          this.noProgressByGoal.set(goalId, count);
      }
      if (events.length < 1000) break;
      afterSequence = events[events.length - 1]!.sequence;
    }
  }

  start(goalId: string): Goal {
    const current = this.require(goalId);
    if (current.status === "active") return current;
    if (current.status === "paused") return this.resume(goalId);
    if (current.status !== "draft")
      throw new Error(`Goal cannot start from ${current.status}`);
    this.noProgressByGoal.set(goalId, 0);
    return this.store.updateGoal(goalId, {
      status: "active",
      continuationCount: 0,
    });
  }
  pause(goalId: string): Goal {
    const current = this.require(goalId);
    if (current.status === "paused") return current;
    if (current.status !== "active" && current.status !== "awaiting_approval")
      throw new Error(`Goal cannot pause from ${current.status}`);
    return this.store.updateGoal(goalId, { status: "paused" });
  }
  resume(goalId: string): Goal {
    const current = this.require(goalId);
    if (current.status === "active") return current;
    if (current.status !== "paused" && current.status !== "budget_exceeded")
      throw new Error(`Goal cannot resume from ${current.status}`);
    const runs = this.store.listGoalRuns(goalId);
    const ledger = this.store.getDocument?.<
      import("./goal-budget.js").GoalBudgetLedger
    >("goal-budget", goalId);
    const tokens = ledger
      ? ledger.chargedTokens + ledger.reservedTokens
      : runs.reduce((total, run) => total + run.tokens, 0);
    const budgetLedger = this.store.getDocument?.<
      import("./goal-budget.js").GoalBudgetLedger
    >("goal-budget", goalId);
    const durationMs =
      budgetLedger?.activeMs ??
      runs.reduce((total, run) => total + run.durationMs, 0);
    const exhausted =
      Math.max(
        current.continuationCount,
        runs.filter((run) => run.status !== "active").length,
      ) >= current.budget.steps
        ? "Goal continuation budget exceeded"
        : tokens >= current.budget.tokens
          ? "Goal token budget exceeded"
          : durationMs >= current.budget.timeMs
            ? "Goal time budget exceeded"
            : undefined;
    if (exhausted)
      return this.store.updateGoal(goalId, {
        status: "budget_exceeded",
        blockers: [...new Set([...current.blockers, exhausted])],
      });
    const resumed = this.store.db
      .transaction(() => {
        const next = this.store.updateGoal(goalId, {
          status: "active",
          ...(current.status === "budget_exceeded"
            ? {
                blockers: current.blockers.filter(
                  (item) =>
                    ![
                      "Goal shared budget exceeded",
                      "Goal token budget exceeded",
                      "Goal time budget exceeded",
                      "Goal continuation budget exceeded",
                    ].includes(item),
                ),
              }
            : {}),
        });
        this.store.emit({
          type: "goal.resumed",
          projectId: current.projectId,
          payload: { goalId, noProgressCount: 0 },
        });
        return next;
      })
      .immediate();
    this.noProgressByGoal.set(goalId, 0);
    return resumed;
  }
  cancel(goalId: string): Goal {
    const current = this.require(goalId);
    if (current.status === "cancelled") return current;
    if (current.status === "completed")
      throw new Error("Completed goal cannot be cancelled");
    return this.store.updateGoal(goalId, { status: "cancelled" });
  }
  block(goalId: string, reason: string): Goal {
    const current = this.require(goalId);
    if (current.status === "completed" || current.status === "cancelled")
      throw new Error(`Goal cannot block from ${current.status}`);
    return this.store.updateGoal(goalId, {
      status: "blocked",
      blockers: [...new Set([...current.blockers, reason])],
    });
  }
  evidence(goalId: string, item: string): Goal {
    item = item.trim();
    if (!item) throw new Error("Goal evidence must not be blank");
    const current = this.require(goalId);
    if (current.status !== "active" && current.status !== "awaiting_approval")
      throw new Error(`Goal cannot accept evidence from ${current.status}`);
    if (current.evidence.includes(item) && current.progress === item)
      return current;
    const next = this.store.db
      .transaction(() => {
        const updated = this.store.updateGoal(goalId, {
          evidence: normalizeEvidence([...current.evidence, item]),
          progress: item,
        });
        this.store.emit({
          type: "goal.evidence",
          projectId: current.projectId,
          payload: { goalId, noProgressCount: 0, evidence: item },
        });
        return updated;
      })
      .immediate();
    this.noProgressByGoal.set(goalId, 0);
    return next;
  }
  complete(goalId: string, evidence: string[], currentDigest?: string): Goal {
    const current = this.require(goalId);
    if (current.status !== "active" && current.status !== "awaiting_approval")
      throw new Error(
        `Goal must be active to complete (currently ${current.status})`,
      );
    const quality = readGoalQuality(this.store, current);
    const digest = currentDigest ?? "";
    const latestReview = quality.reviews
      .filter(
        (r) =>
          r.criteriaRevision === quality.criteriaRevision &&
          r.worktreeDigest === digest,
      )
      .at(-1);
    if (
      !digest ||
      !quality.criteria.length ||
      missingVerification(quality, digest).length ||
      !latestReview?.independent ||
      latestReview.verdict !== "pass" ||
      latestReview.findings.length ||
      current.blockers.length ||
      this.store.listGoalRuns(goalId).some((r) => r.status === "active") ||
      this.store.listActiveRuns(current.projectId).length ||
      this.store
        .listPendingApprovals()
        .some((a) => a.projectId === current.projectId)
    )
      throw new Error(
        "Goal completion requires evidence: current per-criterion verification records and independent passing review, without active work or blockers",
      );
    quality.completionKind = "verified";
    const accepted = normalizeEvidence([
      ...current.evidence,
      ...evidence,
      ...quality.verifications
        .filter((r) => r.result === "pass")
        .map((r) => r.outputRef),
    ]);
    if (accepted.length === 0)
      throw new Error("Goal completion requires evidence");
    return this.store.db
      .transaction(() => {
        this.store.saveDocument("goal-quality", goalId, quality);
        return this.store.updateGoal(goalId, {
          status: "completed",
          evidence: accepted,
        });
      })
      .immediate();
  }
  resolveBlockers(goalId: string, actor: string, reason: string): Goal {
    const current = this.require(goalId);
    if (current.status !== "blocked" || !actor.trim() || !reason.trim())
      throw new Error(
        "Resolving blockers requires a blocked goal, actor and reason",
      );
    return this.store.db
      .transaction(() => {
        this.store.emit({
          type: "goal.blockers_resolved",
          projectId: current.projectId,
          payload: { goalId, actor, reason, blockers: current.blockers },
        });
        return this.store.updateGoal(goalId, {
          status: "paused",
          blockers: [],
        });
      })
      .immediate();
  }
  acceptUnverified(goalId: string, actor: string, reason: string): Goal {
    const current = this.require(goalId);
    if (
      !["active", "awaiting_approval"].includes(current.status) ||
      !actor.trim() ||
      !reason.trim()
    )
      throw new Error(
        "Manual acceptance requires active goal, actor and reason",
      );
    if (
      this.store.listGoalRuns(goalId).some((r) => r.status === "active") ||
      this.store.listActiveRuns(current.projectId).length ||
      this.store
        .listPendingApprovals()
        .some((a) => a.projectId === current.projectId)
    )
      throw new Error("Stop active work before accepting goal");
    const quality = readGoalQuality(this.store, current);
    quality.completionKind = "accepted_unverified";
    quality.acceptanceDecision = {
      actor,
      reason,
      timestamp: new Date().toISOString(),
      missingCriteria: missingVerification(
        quality,
        quality.verifications.at(-1)?.worktreeDigest ?? "",
      ),
    };
    return this.store.db
      .transaction(() => {
        this.store.saveDocument("goal-quality", goalId, quality);
        this.store.emit({
          type: "goal.accepted_unverified",
          projectId: current.projectId,
          payload: { goalId, ...quality.acceptanceDecision },
        });
        return this.store.updateGoal(goalId, { status: "completed" });
      })
      .immediate();
  }
  tick(goalId: string, progress: string, evidence: string[] = []): Goal {
    const current = this.require(goalId);
    if (current.status !== "active")
      throw new Error(
        `Goal tick requires an active goal (currently ${current.status})`,
      );
    const nextCount = current.continuationCount + 1;
    const previousEvidence = normalizeEvidence(current.evidence);
    const nextEvidence = normalizeEvidence([...previousEvidence, ...evidence]);
    const madeProgress =
      nextEvidence.length > previousEvidence.length ||
      progress !== current.progress;
    const noProgressCount = madeProgress
      ? 0
      : (this.noProgressByGoal.get(goalId) ?? 0) + 1;
    const committed = this.store.db
      .transaction(() => {
        let next: Goal;
        if (noProgressCount >= 3) {
          next = this.store.updateGoal(goalId, {
            status: "blocked",
            blockers: [
              ...new Set([
                ...current.blockers,
                "No new evidence after three continuations",
              ]),
            ],
            progress,
            continuationCount: nextCount,
          });
        } else if (
          Math.max(nextCount, this.consumedSteps(current)) >=
          current.budget.steps
        ) {
          next = this.store.updateGoal(goalId, {
            status: "budget_exceeded",
            progress,
            continuationCount: nextCount,
            evidence: nextEvidence,
          });
        } else {
          next = this.store.updateGoal(goalId, {
            progress,
            evidence: nextEvidence,
            continuationCount: nextCount,
          });
        }
        this.store.emit({
          type: "goal.tick",
          projectId: current.projectId,
          payload: {
            goalId,
            noProgressCount,
            progress,
            continuationCount: nextCount,
          },
        });
        return next;
      })
      .immediate();
    this.noProgressByGoal.set(goalId, noProgressCount);
    return committed;
  }

  attachRun(goalId: string, runId: string): GoalRunSummary {
    const goal = this.require(goalId);
    if (goal.status !== "active")
      throw new Error(
        `Goal must be active to attach a run (currently ${goal.status})`,
      );
    if (this.consumedSteps(goal) >= goal.budget.steps) {
      this.store.updateGoal(goalId, { status: "budget_exceeded" });
      throw new Error("Goal continuation budget exceeded");
    }
    const activeRuns = this.store
      .listGoalRuns(goalId)
      .filter((run) => run.status === "active");
    if (this.consumedSteps(goal) + activeRuns.length >= goal.budget.steps)
      throw new Error("Goal continuation budget is reserved by in-flight runs");
    if (activeRuns.length >= goal.budget.concurrency)
      throw new Error("Goal concurrency budget exceeded");
    return this.store.db
      .transaction(() => {
        const run = this.store.attachGoalRun(goalId, runId);
        this.store.emit({
          type: "goal.run.attached",
          projectId: goal.projectId,
          payload: { goalId, runId },
        });
        return run;
      })
      .immediate();
  }

  recordRunProgress(
    goalId: string,
    runId: string,
    progress: GoalRunProgress,
  ): Goal {
    for (const [name, value] of [
      ["tokens", progress.tokens],
      ["durationMs", progress.durationMs],
    ] as const) {
      if (
        value !== undefined &&
        (typeof value !== "number" ||
          !Number.isFinite(value) ||
          value < 0 ||
          value > Number.MAX_SAFE_INTEGER)
      )
        throw new RangeError(
          `Goal run ${name} must be a finite non-negative safe-range number`,
        );
    }
    const previousCount = this.noProgressByGoal.get(goalId);
    try {
      return this.store.db
        .transaction(() => {
          const goal = this.require(goalId);
          const attached = this.store.getGoalRun(runId);
          if (!attached || attached.goalId !== goalId)
            throw new Error("Goal run is not attached to this goal");
          const run = this.store.updateGoalRun(runId, {
            // A late report or manual note must not reopen a completed run.
            status:
              attached.status === "active"
                ? (progress.status ?? attached.status)
                : attached.status,
            tokens:
              progress.tokens === undefined
                ? attached.tokens
                : Math.max(attached.tokens, 0, Math.floor(progress.tokens)),
            durationMs:
              progress.durationMs === undefined
                ? attached.durationMs
                : Math.max(
                    attached.durationMs,
                    0,
                    Math.floor(progress.durationMs),
                  ),
            progress: progress.progress,
            evidence: normalizeEvidence([
              ...attached.evidence,
              ...(progress.evidence ?? []),
            ]),
          });
          this.store.emit({
            type: "goal.run.progress",
            projectId: goal.projectId,
            payload: {
              goalId,
              runId,
              tokens: run.tokens,
              durationMs: run.durationMs,
              status: run.status,
            },
          });
          const evidence = normalizeEvidence([
            ...goal.evidence,
            ...run.evidence,
          ]);
          if (goal.status !== "active")
            return this.store.updateGoal(goalId, {
              progress: run.progress,
              evidence,
            });
          const allRuns = this.store.listGoalRuns(goalId);
          const ledger = this.store.getDocument?.<
            import("./goal-budget.js").GoalBudgetLedger
          >("goal-budget", goalId);
          const totalTokens = ledger
            ? ledger.chargedTokens + ledger.reservedTokens
            : allRuns.reduce((sum, item) => sum + item.tokens, 0);
          const totalDuration = ledger
            ? ledger.activeMs
            : allRuns.reduce((sum, item) => sum + item.durationMs, 0);
          if (
            totalTokens > goal.budget.tokens ||
            totalDuration > goal.budget.timeMs
          ) {
            return this.store.updateGoal(goalId, {
              status: "budget_exceeded",
              progress: progress.progress,
              evidence,
              blockers: [
                ...new Set([
                  ...goal.blockers,
                  totalTokens > goal.budget.tokens
                    ? "Goal token budget exceeded"
                    : "Goal time budget exceeded",
                ]),
              ],
            });
          }
          // Durable run status deduplicates terminal callbacks even after a restart.
          if (attached.status !== "active" || run.status === "active")
            return this.store.updateGoal(goalId, {
              progress: run.progress,
              evidence,
            });
          return this.tick(goalId, run.progress, run.evidence);
        })
        .immediate();
    } catch (error) {
      if (previousCount === undefined) this.noProgressByGoal.delete(goalId);
      else this.noProgressByGoal.set(goalId, previousCount);
      throw error;
    }
  }

  recoverRuns(): void {
    for (const goal of this.store.listGoals()) {
      for (const attached of this.store.listGoalRuns(goal.id)) {
        if (attached.status !== "active") continue;
        const runtime = this.store.getRun(attached.runId);
        if (
          !runtime ||
          ["queued", "running", "waiting"].includes(runtime.status)
        )
          continue;
        const succeeded = runtime.status === "succeeded";
        const progress =
          attached.progress ||
          `Recovered ${runtime.status} run; review the session before continuing.`;
        if (succeeded) {
          this.recordRunProgress(goal.id, attached.runId, {
            status: "succeeded",
            progress,
            tokens: runtime.tokens,
            durationMs: runtime.durationMs,
          });
        } else {
          this.store.db
            .transaction(() => {
              this.store.updateGoalRun(attached.runId, {
                status: runtime.status === "cancelled" ? "cancelled" : "failed",
                progress,
                ...(runtime.tokens !== undefined
                  ? { tokens: Math.max(attached.tokens, runtime.tokens) }
                  : {}),
                ...(runtime.durationMs !== undefined
                  ? {
                      durationMs: Math.max(
                        attached.durationMs,
                        runtime.durationMs,
                      ),
                    }
                  : {}),
              });
              const current = this.require(goal.id);
              this.store.updateGoal(goal.id, {
                ...(["active", "awaiting_approval"].includes(current.status)
                  ? { status: "paused" as const }
                  : {}),
                blockers: [...new Set([...current.blockers, progress])],
              });
            })
            .immediate();
        }
      }
    }
  }

  evaluateSwarmCrossover(
    goalId: string,
    options: GoalSwarmEvaluationOptions = {},
  ): GoalSwarmEvaluation {
    const goal = this.require(goalId);
    const quality = readGoalQuality(this.store, goal);
    return evaluateGoalSwarmCrossover(goal, options, quality.criteria.length);
  }

  private require(goalId: string): Goal {
    const goal = this.store
      .listGoals()
      .find((candidate) => candidate.id === goalId);
    if (!goal) throw new Error("Goal not found");
    return goal;
  }

  private consumedSteps(goal: Goal): number {
    // Terminal rows are durable and unique by run ID, including paused finishes.
    return Math.max(
      goal.continuationCount,
      this.store.listGoalRuns(goal.id).filter((run) => run.status !== "active")
        .length,
    );
  }
}
