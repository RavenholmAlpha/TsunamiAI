import type { Goal } from "../shared/contracts.js";
import type { RuntimeStore } from "./store.js";

export class GoalController {
  private readonly noProgressByGoal = new Map<string, number>();

  constructor(private readonly store: RuntimeStore) {
    // Rehydrate the no-progress guard from durable goal events so a Host
    // restart cannot silently reset the three-attempt stop condition.
    for (const event of store.listEvents(0, 100_000)) {
      if (event.type !== "goal.tick" && event.type !== "goal.evidence")
        continue;
      const goalId = event.payload.goalId;
      const count = event.payload.noProgressCount;
      if (typeof goalId === "string" && typeof count === "number")
        this.noProgressByGoal.set(goalId, Math.max(0, Math.floor(count)));
    }
  }

  start(goalId: string): Goal {
    const current = this.require(goalId);
    if (current.status === "active") return current;
    if (current.status !== "draft" && current.status !== "paused")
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
    if (current.status !== "paused")
      throw new Error(`Goal cannot resume from ${current.status}`);
    this.noProgressByGoal.set(goalId, 0);
    return this.store.updateGoal(goalId, { status: "active" });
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
    const current = this.require(goalId);
    if (current.status !== "active" && current.status !== "awaiting_approval")
      throw new Error(`Goal cannot accept evidence from ${current.status}`);
    const next = this.store.updateGoal(goalId, {
      evidence: [...new Set([...(current?.evidence ?? []), item])],
      progress: item,
    });
    this.noProgressByGoal.set(goalId, 0);
    this.store.emit({
      type: "goal.evidence",
      projectId: current.projectId,
      payload: { goalId, noProgressCount: 0, evidence: item },
    });
    return next;
  }
  complete(goalId: string, evidence: string[]): Goal {
    const current = this.require(goalId);
    if (current.status !== "active" && current.status !== "awaiting_approval")
      throw new Error(
        `Goal must be active to complete (currently ${current.status})`,
      );
    if (evidence.length === 0 && current.evidence.length === 0)
      throw new Error("Goal completion requires evidence");
    return this.store.updateGoal(goalId, {
      status: "completed",
      evidence: [...new Set([...current.evidence, ...evidence])],
    });
  }
  tick(goalId: string, progress: string, evidence: string[] = []): Goal {
    const current = this.require(goalId);
    if (current.status !== "active")
      throw new Error(
        `Goal tick requires an active goal (currently ${current.status})`,
      );
    const nextCount = current.continuationCount + 1;
    const nextEvidence = [...new Set([...current.evidence, ...evidence])];
    const madeProgress =
      nextEvidence.length > current.evidence.length ||
      progress !== current.progress;
    const noProgressCount = madeProgress
      ? 0
      : (this.noProgressByGoal.get(goalId) ?? 0) + 1;
    this.noProgressByGoal.set(goalId, noProgressCount);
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
    } else if (nextCount >= current.budget.steps) {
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
  }

  private require(goalId: string): Goal {
    const goal = this.store
      .listGoals()
      .find((candidate) => candidate.id === goalId);
    if (!goal) throw new Error("Goal not found");
    return goal;
  }
}
