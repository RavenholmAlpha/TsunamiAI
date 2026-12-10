import { describe, expect, it } from "vitest";
import {
  GoalController,
  type GoalRunProgress,
} from "../src/runtime/goal-controller.js";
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
  readonly db = {
    transaction: <T>(operation: () => T) => ({ immediate: operation }),
  };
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

  it("does not lower cumulative usage when older reports arrive later", () => {
    const store = new FakeGoalStore();
    const controller = new GoalController(store as never);
    controller.start("goal_1");
    controller.attachRun("goal_1", "run_1");
    controller.recordRunProgress("goal_1", "run_1", {
      progress: "first",
      tokens: 50,
      durationMs: 100,
    });
    controller.recordRunProgress("goal_1", "run_1", {
      progress: "older tokens",
      tokens: 10,
      durationMs: 120,
    });
    expect(store.getGoalRun("run_1")).toMatchObject({
      tokens: 50,
      durationMs: 120,
    });
    controller.recordRunProgress("goal_1", "run_1", {
      progress: "older time",
      tokens: 60,
      durationMs: 5,
    });
    expect(store.getGoalRun("run_1")).toMatchObject({
      tokens: 60,
      durationMs: 120,
    });
  });

  it("does not restore exhausted budget through a stale paused-run report", () => {
    const store = new FakeGoalStore();
    const controller = new GoalController(store as never);
    controller.start("goal_1");
    controller.attachRun("goal_1", "run_1");
    controller.pause("goal_1");
    controller.recordRunProgress("goal_1", "run_1", {
      progress: "late usage",
      tokens: 101,
      durationMs: 100,
      status: "succeeded",
    });
    controller.recordRunProgress("goal_1", "run_1", {
      progress: "stale usage",
      tokens: 1,
      durationMs: 1,
    });
    expect(store.getGoalRun("run_1")).toMatchObject({
      status: "succeeded",
      tokens: 101,
      durationMs: 100,
    });
    expect(controller.resume("goal_1").status).toBe("budget_exceeded");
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

  it.each<Goal["status"]>([
    "paused",
    "cancelled",
    "completed",
    "failed",
    "blocked",
    "awaiting_approval",
    "budget_exceeded",
    "draft",
  ])("records terminal metrics without continuing a %s goal", (status) => {
    const store = new FakeGoalStore();
    const controller = new GoalController(store as never);
    controller.start("goal_1");
    controller.attachRun("goal_1", "run_1");
    store.updateGoal("goal_1", { status, blockers: ["existing blocker"] });

    const goal = controller.recordRunProgress("goal_1", "run_1", {
      progress: "late final result",
      evidence: ["verified output"],
      tokens: 150,
      durationMs: 1_500,
      status: "succeeded",
    });

    expect(store.getGoalRun("run_1")).toMatchObject({
      status: "succeeded",
      tokens: 150,
      durationMs: 1_500,
      progress: "late final result",
      evidence: ["verified output"],
    });
    expect(goal.status).toBe(status);
    expect(goal.continuationCount).toBe(0);
    expect(goal.blockers).toEqual(["existing blocker"]);
    expect(store.events.filter((event) => event.type === "goal.tick")).toEqual(
      [],
    );
    expect(
      store.events.filter((event) => event.type === "goal.run.progress"),
    ).toHaveLength(1);
  });

  it("does not tick twice when a terminal callback is repeated", () => {
    const store = new FakeGoalStore();
    const controller = new GoalController(store as never);
    controller.start("goal_1");
    controller.attachRun("goal_1", "run_1");
    const final: GoalRunProgress = {
      progress: "tests passed",
      evidence: ["verified output"],
      tokens: 20,
      durationMs: 100,
      status: "succeeded",
    };

    controller.recordRunProgress("goal_1", "run_1", final);
    const goal = controller.recordRunProgress("goal_1", "run_1", final);

    expect(goal.status).toBe("active");
    expect(goal.continuationCount).toBe(1);
    expect(
      store.events.filter((event) => event.type === "goal.tick"),
    ).toHaveLength(1);
  });

  it("preserves terminal status and metrics when only a manual note is supplied", () => {
    const store = new FakeGoalStore();
    const controller = new GoalController(store as never);
    controller.start("goal_1");
    controller.attachRun("goal_1", "run_1");
    controller.recordRunProgress("goal_1", "run_1", {
      progress: "tests passed",
      evidence: ["verified output"],
      tokens: 20,
      durationMs: 100,
      status: "succeeded",
    });

    const goal = controller.recordRunProgress("goal_1", "run_1", {
      progress: "reviewed manually",
      evidence: undefined,
      tokens: undefined,
      durationMs: undefined,
      status: undefined,
    });

    expect(store.getGoalRun("run_1")).toMatchObject({
      status: "succeeded",
      tokens: 20,
      durationMs: 100,
      evidence: ["verified output"],
      progress: "reviewed manually",
    });
    expect(goal.progress).toBe("reviewed manually");
    expect(goal.evidence).toEqual(["verified output"]);
    expect(goal.status).toBe("active");
    expect(goal.continuationCount).toBe(1);
  });

  it("preserves active run metrics when a manual note omits optional fields", () => {
    const store = new FakeGoalStore();
    const controller = new GoalController(store as never);
    controller.start("goal_1");
    controller.attachRun("goal_1", "run_1");
    store.updateGoalRun("run_1", {
      tokens: 25,
      durationMs: 200,
      evidence: ["partial result"],
    });

    controller.recordRunProgress("goal_1", "run_1", {
      progress: "manual note",
    });

    expect(store.getGoalRun("run_1")).toMatchObject({
      status: "active",
      tokens: 25,
      durationMs: 200,
      evidence: ["partial result"],
      progress: "manual note",
    });
  });

  it("does not reopen a terminal run or consume its concurrency slot", () => {
    const store = new FakeGoalStore();
    const controller = new GoalController(store as never);
    controller.start("goal_1");
    controller.attachRun("goal_1", "run_1");
    controller.recordRunProgress("goal_1", "run_1", {
      progress: "tests passed",
      evidence: ["verified output"],
      tokens: 20,
      durationMs: 100,
      status: "succeeded",
    });

    const goal = controller.recordRunProgress("goal_1", "run_1", {
      progress: "late running notification",
      status: "active",
    });

    expect(store.getGoalRun("run_1")?.status).toBe("succeeded");
    expect(goal.continuationCount).toBe(1);
    expect(controller.attachRun("goal_1", "run_2").status).toBe("active");
  });

  it("rejects reports for a run not attached to this goal", () => {
    const store = new FakeGoalStore();
    const controller = new GoalController(store as never);
    controller.start("goal_1");

    expect(() =>
      controller.recordRunProgress("goal_1", "missing", {
        progress: "manual note",
      }),
    ).toThrow(/not attached/i);
    expect(store.listGoalRuns("goal_1")).toEqual([]);
  });

  it("does not consume continuation steps for a manual note on an active run", () => {
    const store = new FakeGoalStore();
    const controller = new GoalController(store as never);
    controller.start("goal_1");
    controller.attachRun("goal_1", "run_1");
    const goal = controller.recordRunProgress("goal_1", "run_1", {
      progress: "Human explanation",
    });
    expect(goal.continuationCount).toBe(0);
    expect(store.events.filter((event) => event.type === "goal.tick")).toEqual(
      [],
    );
  });

  it("checks late terminal usage before resuming a paused goal", () => {
    const store = new FakeGoalStore();
    const controller = new GoalController(store as never);
    controller.start("goal_1");
    controller.attachRun("goal_1", "run_1");
    controller.pause("goal_1");
    controller.recordRunProgress("goal_1", "run_1", {
      progress: "Late result exceeded the token budget",
      tokens: 101,
      durationMs: 1,
      status: "succeeded",
    });
    expect(controller.resume("goal_1").status).toBe("budget_exceeded");
  });

  it("does not reset the continuation budget when starting a paused goal", () => {
    const store = new FakeGoalStore();
    const controller = new GoalController(store as never);
    controller.start("goal_1");
    controller.tick("goal_1", "First continuation", ["first output"]);
    controller.pause("goal_1");
    expect(controller.start("goal_1").continuationCount).toBe(1);
  });

  it("counts paused terminal runs once toward the step budget without ticking", () => {
    const store = new FakeGoalStore();
    const controller = new GoalController(store as never);
    controller.start("goal_1");
    for (const id of ["run-1", "run-2"]) {
      controller.attachRun("goal_1", id);
      controller.pause("goal_1");
      controller.recordRunProgress("goal_1", id, {
        progress: id,
        status: "succeeded",
        tokens: 1,
        durationMs: 1,
      });
      controller.recordRunProgress("goal_1", id, {
        progress: id,
        status: "succeeded",
        tokens: 1,
        durationMs: 1,
      });
      const resumed = controller.resume("goal_1");
      expect(resumed.status).toBe(
        id === "run-2" ? "budget_exceeded" : "active",
      );
    }
    expect(store.events.filter((event) => event.type === "goal.tick")).toEqual(
      [],
    );
    expect(() => controller.attachRun("goal_1", "over-budget")).toThrow();
  });

  it("reserves a step for each in-flight run when concurrency allows parallel work", () => {
    const store = new FakeGoalStore();
    store.listGoals()[0]!.budget.concurrency = 2;
    const controller = new GoalController(store as never);
    controller.start("goal_1");
    controller.attachRun("goal_1", "finished");
    controller.recordRunProgress("goal_1", "finished", {
      progress: "One step",
      status: "succeeded",
      tokens: 1,
      durationMs: 1,
    });
    controller.attachRun("goal_1", "reserved");
    expect(() => controller.attachRun("goal_1", "over-reserved")).toThrow(
      /budget|reserved/i,
    );
  });
});
