import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { GoalController } from "../src/runtime/goal-controller.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { RuntimeStore } from "../src/runtime/store.js";

it("reconciles interrupted Goal runs on Host restart without replaying their work", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-goal-recovery-"),
  );
  const dataDir = path.join(root, "data");
  const store = new RuntimeStore(dataDir);
  const project = store.createProject({ rootPath: root });
  const session = store.createSession(project.id);
  const goal = store.createGoal(project.id, "Recover safely", []);
  store.db
    .prepare("UPDATE goals SET budget_json=? WHERE id=?")
    .run(JSON.stringify({ ...goal.budget, concurrency: 1 }), goal.id);
  const controller = new GoalController(store);
  controller.start(goal.id);
  const run = store.createRun(session.id);
  controller.attachRun(goal.id, run.id);
  store.updateGoalRun(run.id, {
    tokens: 45,
    durationMs: 200,
    evidence: ["partial"],
  });
  store.close();
  const host = new RuntimeHost(dataDir, 3_600_000);
  const client = new HostClient(dataDir);
  try {
    await host.start();
    expect(host.store.getRun(run.id)?.status).toBe("interrupted");
    expect(host.store.getGoalRun(run.id)).toMatchObject({
      status: "failed",
      tokens: 45,
      durationMs: 200,
      evidence: ["partial"],
    });
    expect(host.store.listMessages(session.id)).toEqual([]);
    const recovered = host.store
      .listGoals()
      .find((item) => item.id === goal.id);
    if (recovered?.status === "paused")
      await client.request("resumeGoal", { goalId: goal.id });
    await expect(
      client.request("attachGoalRun", {
        goalId: goal.id,
        runId: "new-human-run",
      }),
    ).resolves.toMatchObject({ status: "active" });
  } finally {
    client.close();
    await host.stop();
    const resolved = path.resolve(root);
    if (!resolved.startsWith(path.resolve(os.tmpdir()) + path.sep))
      throw new Error("Unsafe fixture cleanup path");
    await fs.rm(resolved, { recursive: true, force: true, maxRetries: 5 });
  }
});
