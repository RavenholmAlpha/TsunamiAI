import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";

it("preserves completed run metrics when the UI only records a progress note", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-goal-note-"));
  const host = new RuntimeHost(path.join(root, "data"), 3_600_000);
  const client = new HostClient(host.dataDir);
  try {
    await host.start();
    const project = (await client.request("createProject", {
      rootPath: root,
    })) as { id: string };
    const session = (await client.request("createSession", {
      projectId: project.id,
    })) as { id: string };
    const goal = (await client.request("createGoal", {
      projectId: project.id,
      objective: "Verify notes",
      acceptanceCriteria: ["verified"],
    })) as { id: string };
    await client.request("startGoal", { goalId: goal.id });
    const run = host.store.createRun(session.id);
    await client.request("attachGoalRun", { goalId: goal.id, runId: run.id });
    await client.request("recordGoalRunProgress", {
      goalId: goal.id,
      runId: run.id,
      progress: "Verified output",
      status: "succeeded",
      tokens: 100,
      durationMs: 200,
      evidence: ["verified"],
    });
    await client.request("recordGoalRunProgress", {
      goalId: goal.id,
      runId: run.id,
      progress: "Manual explanation",
    });
    expect(host.store.getGoalRun(run.id)).toMatchObject({
      status: "succeeded",
      tokens: 100,
      durationMs: 200,
      evidence: ["verified"],
      progress: "Manual explanation",
    });
  } finally {
    client.close();
    await host.stop();
    const resolved = path.resolve(root);
    if (!resolved.startsWith(path.resolve(os.tmpdir()) + path.sep))
      throw new Error("Unsafe fixture cleanup path");
    await fs.rm(resolved, { recursive: true, force: true, maxRetries: 5 });
  }
});
