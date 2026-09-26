import { describe, expect, it } from "vitest";
import { GoalController } from "../src/runtime/goal-controller.js";
import type { Goal } from "../src/shared/contracts.js";

type GoalRun = {
  goalId: string;
  runId: string;
  status: "active" | "succeeded" | "failed" | "cancelled";
  tokens: number;
  durationMs: number;
  progress: string;
  evidence: string[];
};

class FakeGoalStore {
  private readonly goals = new Map<string, Goal>();
  private readonly runs = new Map<string, GoalRun>();
  readonly events: Array<{ type: string; payload: Record<string, unknown> }> =
    [];

  constructor() {
    this.goals.set("goal_1", {
      id: "goal_1",
      projectId: "project_1",
      objective: "Ship the feature",
      acceptanceCriteria: ["verified output"],
      status: "draft",
      budget: { steps: 2, tokens: 100, timeMs: 1_000, concurrency: 1 },
      progress: "",
      evidence: [],
      blockers: [],
      continuationCount: 0,
      updatedAt: new Date(0).toISOString(),
    });
  }

  listEvents() {
    return this.events.map((event) => ({
      eventId: `event_${event.type}`,
      sequence: 1,
      timestamp: new Date(0).toISOString(),
      schemaVersion: 1 as const,
      type: event.type,
      payload: event.payload,
    }));
  }

  listGoals() {
    return [...this.goals.values()];
  }

  updateGoal(
    id: string,
    patch: Partial<
      Pick<
        Goal,
        "status" | "progress" | "evidence" | "blockers" | "continuationCount"
      >
    >,
  ) {
    const goal = this.goals.get(id);
    if (!goal) throw new Error("Goal not found");
    const next = { ...goal, ...patch, updatedAt: new Date().toISOString() };
    this.goals.set(id, next);
    return next;
  }

  emit(event: { type: string; payload: Record<string, unknown> }) {
    this.events.push(event);
  }

  attachGoalRun(goalId: string, runId: string): GoalRun {
    if (!this.goals.has(goalId)) throw new Error("Goal not found");
    if (this.runs.has(runId)) throw new Error("Goal run already attached");
    const run: GoalRun = {
      goalId,
      runId,
      status: "active",
      tokens: 0,
      durationMs: 0,
      progress: "",
      evidence: [],
    };
    this.runs.set(runId, run);
    return run;
  }

  getGoalRun(runId: string) {
    return this.runs.get(runId);
  }

  listGoalRuns(goalId: string) {
    return [...this.runs.values()].filter((run) => run.goalId === goalId);
  }

  updateGoalRun(runId: string, patch: Partial<GoalRun>) {
    const run = this.runs.get(runId);
    if (!run) throw new Error("Goal run not found");
    const next = { ...run, ...patch };
    this.runs.set(runId, next);
    return next;
  }
}

describe("Goal runtime binding", () => {
  it("attaches a run and records progress against durable run metrics", () => {
    const store = new FakeGoalStore();
    const controller = new GoalController(store as never);
    controller.start("goal_1");

    const attached = controller.attachRun("goal_1", "run_1");
    expect(attached.runId).toBe("run_1");

    const goal = controller.recordRunProgress("goal_1", "run_1", {
      progress: "tests passed",
      evidence: ["verified output"],
      tokens: 20,
      durationMs: 100,
      status: "succeeded",
    });
    expect(goal.status).toBe("active");
    expect(store.getGoalRun("run_1")?.tokens).toBe(20);
    expect(goal.evidence).toContain("verified output");
  });

  it("blocks a goal when an attached run exceeds token budget", () => {
    const store = new FakeGoalStore();
    const controller = new GoalController(store as never);
    controller.start("goal_1");
    controller.attachRun("goal_1", "run_1");

    const goal = controller.recordRunProgress("goal_1", "run_1", {
      progress: "provider exhausted",
      evidence: [],
      tokens: 101,
      durationMs: 1,
      status: "failed",
    });
    expect(goal.status).toBe("budget_exceeded");
    expect(goal.blockers.join(" ")).toMatch(/token/i);
  });
});
