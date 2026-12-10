import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GoalController } from "../src/runtime/goal-controller.js";
import { RuntimeStore } from "../src/runtime/store.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

async function fixture(): Promise<{
  root: string;
  store: RuntimeStore;
  controller: GoalController;
  goalId: string;
}> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-goal-"));
  roots.push(root);
  const store = new RuntimeStore(root);
  const project = store.createProject({ rootPath: root, name: "Fixture" });
  const goal = store.createGoal(project.id, "Build fixture", [
    "verified output",
  ]);
  return {
    root,
    store,
    controller: new GoalController(store),
    goalId: goal.id,
  };
}

describe("GoalController lifecycle", () => {
  it("persists pause/resume and blocks after three evidence-free continuations", async () => {
    const { root, store, controller, goalId } = await fixture();
    expect(controller.start(goalId).status).toBe("active");
    expect(controller.pause(goalId).status).toBe("paused");
    expect(() => controller.tick(goalId, "should not run")).toThrow(/active/i);
    expect(controller.resume(goalId).status).toBe("active");
    expect(controller.tick(goalId, "first narration").status).toBe("active");
    store.close();

    const reopened = new RuntimeStore(root);
    const recovered = new GoalController(reopened);
    expect(recovered.tick(goalId, "first narration").status).toBe("active");
    expect(recovered.tick(goalId, "first narration").status).toBe("active");
    const blocked = recovered.tick(goalId, "first narration");
    expect(blocked.status).toBe("blocked");
    expect(blocked.blockers).toContain(
      "No new evidence after three continuations",
    );
    expect(blocked.continuationCount).toBe(4);
    reopened.close();
  });

  it("does not conflate budget exhaustion with completion", async () => {
    const { store, controller, goalId } = await fixture();
    store.db.prepare("UPDATE goals SET budget_json = ? WHERE id = ?").run(
      JSON.stringify({
        steps: 2,
        tokens: 100,
        timeMs: 60_000,
        concurrency: 1,
      }),
      goalId,
    );
    controller.start(goalId);
    expect(controller.tick(goalId, "first step", ["first result"]).status).toBe(
      "active",
    );
    const exhausted = controller.tick(goalId, "second step", ["second result"]);
    expect(exhausted.status).toBe("budget_exceeded");
    expect(exhausted.evidence).toEqual(["first result", "second result"]);
    expect(() => controller.complete(goalId, ["verified output"])).toThrow(
      /active/i,
    );
    store.close();
  });

  it("requires evidence and an active goal for completion", async () => {
    const { store, controller, goalId } = await fixture();
    expect(() => controller.complete(goalId, [])).toThrow(/active/i);
    controller.start(goalId);
    expect(() => controller.complete(goalId, [])).toThrow(/evidence/i);
    controller.evidence(goalId, "verified output: npm test passed");
    expect(() => controller.complete(goalId, [])).toThrow(/verification/i);
    expect(
      controller.acceptUnverified(
        goalId,
        "fixture-human",
        "Accept without machine verification",
      ).status,
    ).toBe("completed");
    expect(store.listGoals()[0]?.quality?.completionKind).toBe(
      "accepted_unverified",
    );
    expect(() => controller.resume(goalId)).toThrow(/completed/i);
    store.close();
  });

  it.each(["paused", "cancelled"] as const)(
    "persists a late terminal report for a %s goal and frees concurrency",
    async (status) => {
      const { root, store, controller, goalId } = await fixture();
      try {
        controller.start(goalId);
        controller.attachRun(goalId, "run_late");
        if (status === "paused") controller.pause(goalId);
        else controller.cancel(goalId);
        controller.recordRunProgress(goalId, "run_late", {
          progress: "late final result",
          tokens: 37,
          durationMs: 123,
          evidence: ["verified output"],
          status: "succeeded",
        });
      } finally {
        store.close();
      }

      const reopened = new RuntimeStore(root);
      try {
        const recovered = new GoalController(reopened);
        const run = reopened.getGoalRun("run_late");
        expect(run).toMatchObject({
          status: "succeeded",
          tokens: 37,
          durationMs: 123,
          evidence: ["verified output"],
        });
        expect(run?.endedAt).toBeTruthy();
        expect(
          reopened.listGoals().find((goal) => goal.id === goalId),
        ).toMatchObject({ status, continuationCount: 0 });
        expect(
          reopened
            .listEvents(0, 100_000)
            .filter((event) => event.type === "goal.tick"),
        ).toHaveLength(0);
        if (status === "paused") {
          recovered.resume(goalId);
          expect(recovered.attachRun(goalId, "run_next").status).toBe("active");
        } else {
          expect(() => recovered.attachRun(goalId, "run_next")).toThrow(
            /active/i,
          );
        }
      } finally {
        reopened.close();
      }
    },
  );

  it("deduplicates terminal ticks across restarts and retains endedAt on manual edits", async () => {
    const { root, store, controller, goalId } = await fixture();
    const final = {
      progress: "tests passed",
      tokens: 37,
      durationMs: 123,
      evidence: ["verified output"],
      status: "succeeded" as const,
    };
    let endedAt: string | undefined;
    try {
      controller.start(goalId);
      controller.attachRun(goalId, "run_complete");
      controller.recordRunProgress(goalId, "run_complete", final);
      endedAt = store.getGoalRun("run_complete")?.endedAt;
    } finally {
      store.close();
    }

    const reopened = new RuntimeStore(root);
    try {
      const recovered = new GoalController(reopened);
      recovered.recordRunProgress(goalId, "run_complete", final);
      const goal = recovered.recordRunProgress(goalId, "run_complete", {
        progress: "reviewed manually",
      });
      expect(goal).toMatchObject({ status: "active", continuationCount: 1 });
      expect(reopened.getGoalRun("run_complete")).toMatchObject({
        status: "succeeded",
        progress: "reviewed manually",
        tokens: 37,
        durationMs: 123,
        evidence: ["verified output"],
        endedAt,
      });
      expect(
        reopened
          .listEvents(0, 100_000)
          .filter((event) => event.type === "goal.tick"),
      ).toHaveLength(1);
    } finally {
      reopened.close();
    }
  });
});
