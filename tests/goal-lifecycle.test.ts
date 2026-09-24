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
    expect(controller.complete(goalId, []).status).toBe("completed");
    expect(() => controller.resume(goalId)).toThrow(/completed/i);
    store.close();
  });
});
