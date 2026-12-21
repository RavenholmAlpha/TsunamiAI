import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { GoalController } from "../src/runtime/goal-controller.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { RuntimeStore } from "../src/runtime/store.js";

it.each(["failed", "cancelled"] as const)(
  "keeps cumulative usage when recovering a %s run",
  async (status) => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-recovery-usage-"),
    );
    const store = new RuntimeStore(root);
    try {
      const project = store.createProject({ rootPath: root });
      const session = store.createSession(project.id);
      const goal = store.createGoal(project.id, "Recovery usage", []);
      const controller = new GoalController(store);
      controller.start(goal.id);
      const run = store.createRun(session.id);
      controller.attachRun(goal.id, run.id);
      store.updateGoalRun(run.id, {
        tokens: 50,
        durationMs: 200,
        evidence: ["partial evidence"],
      });
      store.updateRun(run.id, status, { tokens: 7, durationMs: 12 });
      new GoalController(store).recoverRuns();
      expect(store.getGoalRun(run.id)).toMatchObject({
        status,
        tokens: 50,
        durationMs: 200,
        evidence: ["partial evidence"],
      });
      expect(
        store.listGoals().find((item) => item.id === goal.id)?.status,
      ).toBe("paused");
    } finally {
      store.close();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);

it.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1])(
  "ignores invalid recovered no-progress count %s",
  async (invalid) => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-goal-counter-validation-"),
    );
    const store = new RuntimeStore(root);
    try {
      const project = store.createProject({ rootPath: root });
      const goal = store.createGoal(project.id, "Counter integrity", []);
      const controller = new GoalController(store);
      const active = controller.start(goal.id);
      controller.tick(goal.id, active.progress);
      controller.tick(goal.id, active.progress);
      store.emit({
        type: "goal.evidence",
        payload: { goalId: goal.id, noProgressCount: invalid },
      });
      const recovered = new GoalController(store);
      const result = recovered.tick(goal.id, active.progress);
      expect(result.status).toBe("blocked");
      const lastTick = store
        .listEvents()
        .filter((event) => event.type === "goal.tick")
        .at(-1);
      expect(lastTick?.payload.noProgressCount).toBe(3);
    } finally {
      store.close();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);

it("normalizes evidence in ticks and run reports without inventing progress", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-goal-evidence-normalize-"),
  );
  const store = new RuntimeStore(root);
  try {
    const project = store.createProject({ rootPath: root });
    const controller = new GoalController(store);
    const goal = store.createGoal(project.id, "Whitespace progress", []);
    controller.start(goal.id);
    controller.evidence(goal.id, "proof");
    controller.tick(goal.id, "proof", [" "]);
    controller.tick(goal.id, "proof", [" proof "]);
    expect(controller.tick(goal.id, "proof", ["\t", "proof"]).status).toBe(
      "blocked",
    );
    const other = store.createGoal(project.id, "Run normalization", []);
    controller.start(other.id);
    const session = store.createSession(project.id);
    const run = store.createRun(session.id);
    controller.attachRun(other.id, run.id);
    const updated = controller.recordRunProgress(other.id, run.id, {
      progress: "verified",
      evidence: [" ", " proof A ", "proof A", "\n"],
    });
    expect(store.getGoalRun(run.id)?.evidence).toEqual(["proof A"]);
    expect(updated.evidence).toEqual(["proof A"]);
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("rejects blank evidence and requires meaningful text for completion", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-goal-evidence-blank-"),
  );
  const store = new RuntimeStore(root);
  try {
    const project = store.createProject({ rootPath: root });
    const goal = store.createGoal(project.id, "Nonblank evidence", []);
    const controller = new GoalController(store);
    const before = controller.start(goal.id);
    const eventsBefore = store.listEvents();
    for (const item of ["", " ", "\n\t"]) {
      expect(() => controller.evidence(goal.id, item)).toThrow(
        /must not be blank/,
      );
      expect(() => controller.complete(goal.id, [item])).toThrow(
        /requires evidence/,
      );
    }
    expect(store.listGoals().find((item) => item.id === goal.id)).toEqual(
      before,
    );
    expect(store.listEvents()).toEqual(eventsBefore);
    store.updateGoal(goal.id, { evidence: [" \n"] });
    expect(() => controller.complete(goal.id, [])).toThrow(/requires evidence/);
    controller.evidence(goal.id, "  verified output  ");
    expect(() =>
      controller.complete(goal.id, ["verified output", " "]),
    ).toThrow(/verification/);
    expect(store.listGoals().find((item) => item.id === goal.id)?.status).toBe(
      "active",
    );
    expect(
      store.listGoals().find((item) => item.id === goal.id)?.evidence,
    ).toContain("verified output");
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("does not reset no-progress counts for unchanged duplicate evidence", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-goal-duplicate-evidence-"),
  );
  const store = new RuntimeStore(root);
  try {
    const project = store.createProject({ rootPath: root });
    const controller = new GoalController(store);
    const goal = store.createGoal(project.id, "Duplicate evidence", []);
    controller.start(goal.id);
    controller.evidence(goal.id, "verified A");
    controller.tick(goal.id, "verified A");
    const before = controller.tick(goal.id, "verified A");
    const eventsBefore = store.listEvents();
    expect(controller.evidence(goal.id, "verified A")).toEqual(before);
    expect(store.listEvents()).toEqual(eventsBefore);
    expect(new GoalController(store).tick(goal.id, "verified A").status).toBe(
      "blocked",
    );

    const other = store.createGoal(project.id, "New evidence", []);
    controller.start(other.id);
    controller.evidence(other.id, "verified A");
    controller.tick(other.id, "verified A");
    controller.tick(other.id, "verified A");
    controller.evidence(other.id, "verified B");
    expect(new GoalController(store).tick(other.id, "verified B").status).toBe(
      "active",
    );
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("retains cumulative run evidence across partial reports and restart", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-goal-evidence-history-"),
  );
  const store = new RuntimeStore(root);
  try {
    const project = store.createProject({ rootPath: root });
    const session = store.createSession(project.id);
    const goal = store.createGoal(project.id, "Evidence history", []);
    const controller = new GoalController(store);
    controller.start(goal.id);
    const run = store.createRun(session.id);
    controller.attachRun(goal.id, run.id);
    controller.recordRunProgress(goal.id, run.id, {
      progress: "first",
      evidence: ["test A"],
    });
    controller.recordRunProgress(goal.id, run.id, {
      progress: "second",
      evidence: ["test B", "test A"],
      status: "succeeded",
    });
    const recovered = new GoalController(store);
    recovered.recordRunProgress(goal.id, run.id, {
      progress: "manual note",
      evidence: [],
    });
    const result = recovered.recordRunProgress(goal.id, run.id, {
      progress: "duplicate report",
      evidence: ["test B"],
    });
    expect(store.getGoalRun(run.id)).toMatchObject({
      status: "succeeded",
      evidence: ["test A", "test B"],
    });
    expect(result.evidence).toEqual(["test A", "test B"]);
    expect(result.continuationCount).toBe(1);
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("rejects invalid usage reports without mutating durable Goal state", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-goal-metric-values-"),
  );
  const store = new RuntimeStore(root);
  try {
    const project = store.createProject({ rootPath: root });
    const session = store.createSession(project.id);
    const goal = store.createGoal(project.id, "Metric validation", []);
    const controller = new GoalController(store);
    controller.start(goal.id);
    const run = store.createRun(session.id);
    controller.attachRun(goal.id, run.id);
    const before = store.getGoalRun(run.id);
    const goalBefore = store.listGoals();
    const eventsBefore = store.listEvents();
    for (const key of ["tokens", "durationMs"] as const) {
      for (const value of [
        NaN,
        Infinity,
        -Infinity,
        -1,
        Number.MAX_SAFE_INTEGER + 1,
      ]) {
        expect(() =>
          controller.recordRunProgress(goal.id, run.id, {
            progress: "invalid",
            [key]: value,
          }),
        ).toThrow(RangeError);
        expect(store.getGoalRun(run.id)).toEqual(before);
        expect(store.listGoals()).toEqual(goalBefore);
        expect(store.listEvents()).toEqual(eventsBefore);
      }
    }
    controller.recordRunProgress(goal.id, run.id, {
      progress: "valid",
      tokens: 2.9,
      durationMs: 3.8,
    });
    expect(store.getGoalRun(run.id)).toMatchObject({
      tokens: 2,
      durationMs: 3,
    });
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("retries interrupted failed-run recovery without losing the Goal pause", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-goal-recover-atomic-"),
  );
  const store = new RuntimeStore(root);
  try {
    const project = store.createProject({ rootPath: root });
    const session = store.createSession(project.id);
    const goal = store.createGoal(project.id, "Recover atomically", []);
    const controller = new GoalController(store);
    controller.start(goal.id);
    const run = store.createRun(session.id);
    controller.attachRun(goal.id, run.id);
    store.updateRun(run.id, "failed", { tokens: 7, durationMs: 12 });
    const before = store.getGoalRun(run.id);
    const update = vi.spyOn(store, "updateGoal").mockImplementationOnce(() => {
      throw new Error("fixture recovery pause failure");
    });
    try {
      expect(() => controller.recoverRuns()).toThrow(
        "fixture recovery pause failure",
      );
    } finally {
      update.mockRestore();
    }
    expect(store.getGoalRun(run.id)).toEqual(before);
    expect(store.listGoals().find((item) => item.id === goal.id)?.status).toBe(
      "active",
    );
    controller.recoverRuns();
    expect(store.getGoalRun(run.id)).toMatchObject({
      status: "failed",
      tokens: 7,
      durationMs: 12,
    });
    const recovered = store.listGoals().find((item) => item.id === goal.id);
    expect(recovered?.status).toBe("paused");
    expect(recovered?.blockers).toHaveLength(1);
    controller.recoverRuns();
    expect(store.listGoals().find((item) => item.id === goal.id)).toEqual(
      recovered,
    );
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it.each(["goal.run.progress", "goal.tick"])(
  "retries terminal progress atomically after %s failure",
  async (failureType) => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-goal-report-atomic-"),
    );
    const store = new RuntimeStore(root);
    try {
      const project = store.createProject({ rootPath: root });
      const session = store.createSession(project.id);
      const goal = store.createGoal(project.id, "Atomic report", []);
      const controller = new GoalController(store);
      controller.start(goal.id);
      const run = store.createRun(session.id);
      controller.attachRun(goal.id, run.id);
      const before = store.getGoalRun(run.id);
      const eventsBefore = store.listEvents();
      const report = {
        status: "succeeded" as const,
        progress: "Verified work",
        tokens: 5,
        durationMs: 10,
        evidence: ["fixture"],
      };
      const original = store.emit.bind(store);
      const emit = vi.spyOn(store, "emit").mockImplementation((input) => {
        if (input.type === failureType)
          throw new Error("fixture report failure");
        return original(input);
      });
      try {
        expect(() =>
          controller.recordRunProgress(goal.id, run.id, report),
        ).toThrow("fixture report failure");
      } finally {
        emit.mockRestore();
      }
      expect(store.getGoalRun(run.id)).toEqual(before);
      expect(store.listEvents()).toEqual(eventsBefore);
      expect(
        store.listGoals().find((item) => item.id === goal.id)
          ?.continuationCount,
      ).toBe(0);
      expect(
        controller.recordRunProgress(goal.id, run.id, report).continuationCount,
      ).toBe(1);
      const recovered = new GoalController(store);
      expect(
        recovered.recordRunProgress(goal.id, run.id, report).continuationCount,
      ).toBe(1);
      expect(store.getGoalRun(run.id)).toMatchObject({
        status: "succeeded",
        tokens: 5,
        durationMs: 10,
      });
      expect(
        store.listEvents().filter((event) => event.type === "goal.tick"),
      ).toHaveLength(1);
    } finally {
      store.close();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);

it("rolls back run attachment when its event fails and permits retry", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-goal-attach-atomic-"),
  );
  const store = new RuntimeStore(root);
  try {
    const project = store.createProject({ rootPath: root });
    const session = store.createSession(project.id);
    const goal = store.createGoal(project.id, "Atomic attachment", []);
    store.db
      .prepare("UPDATE goals SET budget_json=? WHERE id=?")
      .run(JSON.stringify({ ...goal.budget, concurrency: 1 }), goal.id);
    const controller = new GoalController(store);
    controller.start(goal.id);
    const run = store.createRun(session.id);
    const original = store.emit.bind(store);
    const emit = vi.spyOn(store, "emit").mockImplementation((input) => {
      if (input.type === "goal.run.attached")
        throw new Error("fixture attach failure");
      return original(input);
    });
    try {
      expect(() => controller.attachRun(goal.id, run.id)).toThrow(
        "fixture attach failure",
      );
    } finally {
      emit.mockRestore();
    }
    expect(store.getGoalRun(run.id)).toBeUndefined();
    expect(store.listGoalRuns(goal.id)).toEqual([]);
    expect(
      store.listEvents().some((event) => event.type === "goal.run.attached"),
    ).toBe(false);
    expect(controller.attachRun(goal.id, run.id).status).toBe("active");
    expect(store.listGoalRuns(goal.id)).toHaveLength(1);
    const second = store.createRun(session.id);
    expect(() => controller.attachRun(goal.id, second.id)).toThrow(
      /concurrency budget/,
    );
    expect(
      store.listEvents().filter((event) => event.type === "goal.run.attached"),
    ).toHaveLength(1);
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("rolls back failed ticks without consuming continuation or no-progress counts", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-goal-tick-atomic-"),
  );
  const store = new RuntimeStore(root);
  try {
    const project = store.createProject({ rootPath: root });
    const goal = store.createGoal(project.id, "Atomic tick", []);
    const controller = new GoalController(store);
    const active = controller.start(goal.id);
    controller.tick(goal.id, active.progress);
    const before = store.listGoals().find((item) => item.id === goal.id);
    const eventsBefore = store.listEvents();
    const original = store.emit.bind(store);
    const emit = vi.spyOn(store, "emit").mockImplementation((input) => {
      if (input.type === "goal.tick") throw new Error("fixture tick failure");
      return original(input);
    });
    try {
      expect(() => controller.tick(goal.id, active.progress)).toThrow(
        "fixture tick failure",
      );
    } finally {
      emit.mockRestore();
    }
    expect(store.listGoals().find((item) => item.id === goal.id)).toEqual(
      before,
    );
    expect(store.listEvents()).toEqual(eventsBefore);
    const retried = controller.tick(goal.id, active.progress);
    expect(retried.status).toBe("active");
    expect(retried.continuationCount).toBe(2);
    const recovered = new GoalController(store);
    expect(recovered.tick(goal.id, active.progress).status).toBe("blocked");
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("rolls back evidence and preserves the guard if its durable event fails", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-goal-evidence-atomic-"),
  );
  const store = new RuntimeStore(root);
  try {
    const project = store.createProject({ rootPath: root });
    const goal = store.createGoal(project.id, "Atomic evidence", []);
    const controller = new GoalController(store);
    const active = controller.start(goal.id);
    controller.tick(goal.id, active.progress);
    controller.tick(goal.id, active.progress);
    const before = store.listGoals().find((item) => item.id === goal.id);
    const original = store.emit.bind(store);
    const emit = vi.spyOn(store, "emit").mockImplementation((input) => {
      if (input.type === "goal.evidence")
        throw new Error("fixture evidence failure");
      return original(input);
    });
    try {
      expect(() => controller.evidence(goal.id, "not committed")).toThrow(
        "fixture evidence failure",
      );
    } finally {
      emit.mockRestore();
    }
    expect(store.listGoals().find((item) => item.id === goal.id)).toEqual(
      before,
    );
    expect(
      store.listEvents().some((event) => event.type === "goal.evidence"),
    ).toBe(false);
    expect(controller.tick(goal.id, active.progress).status).toBe("blocked");
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("persists resume no-progress resets across controller restart", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-goal-resume-reset-"),
  );
  const store = new RuntimeStore(root);
  try {
    const project = store.createProject({ rootPath: root });
    const goal = store.createGoal(project.id, "Resume guard", []);
    const controller = new GoalController(store);
    const active = controller.start(goal.id);
    controller.tick(goal.id, active.progress);
    controller.tick(goal.id, active.progress);
    controller.pause(goal.id);
    controller.resume(goal.id);
    const recovered = new GoalController(store);
    expect(recovered.tick(goal.id, active.progress).status).toBe("active");
    expect(recovered.tick(goal.id, active.progress).status).toBe("active");
    expect(recovered.tick(goal.id, active.progress).status).toBe("blocked");
    expect(
      store.listEvents().filter((event) => event.type === "goal.resumed"),
    ).toHaveLength(1);
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("rolls back resume if recording its no-progress reset fails", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-goal-resume-atomic-"),
  );
  const store = new RuntimeStore(root);
  try {
    const project = store.createProject({ rootPath: root });
    const goal = store.createGoal(project.id, "Atomic resume", []);
    const controller = new GoalController(store);
    controller.start(goal.id);
    controller.pause(goal.id);
    const original = store.emit.bind(store);
    const emit = vi.spyOn(store, "emit").mockImplementation((input) => {
      if (input.type === "goal.resumed")
        throw new Error("fixture reset write failure");
      return original(input);
    });
    try {
      expect(() => controller.resume(goal.id)).toThrow(
        "fixture reset write failure",
      );
    } finally {
      emit.mockRestore();
    }
    expect(store.listGoals().find((item) => item.id === goal.id)?.status).toBe(
      "paused",
    );
    expect(
      store.listEvents().some((event) => event.type === "goal.resumed"),
    ).toBe(false);
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("recovers the latest no-progress count across bounded event pages", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-goal-pages-"));
  const store = new RuntimeStore(root);
  try {
    const project = store.createProject({ rootPath: root });
    const goal = store.createGoal(project.id, "Paged recovery", []);
    const active = new GoalController(store).start(goal.id);
    store.db.transaction(() => {
      store.emit({
        type: "goal.tick",
        payload: { goalId: goal.id, noProgressCount: 0 },
      });
      for (let i = 0; i < 1005; i++)
        store.emit({ type: "fixture.unrelated", payload: { i } });
      store.emit({
        type: "goal.tick",
        payload: { goalId: goal.id, noProgressCount: 2 },
      });
    })();
    const list = vi.spyOn(store, "listEvents");
    try {
      const recovered = new GoalController(store);
      expect(list).toHaveBeenCalledTimes(2);
      expect(list).toHaveBeenNthCalledWith(1, 0, 1000);
      expect(list).toHaveBeenNthCalledWith(2, 1000, 1000);
      const result = recovered.tick(goal.id, active.progress);
      expect(result.status).toBe("blocked");
      expect(result.blockers).toContain(
        "No new evidence after three continuations",
      );
    } finally {
      list.mockRestore();
    }
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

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
  // Every run starts with this event; without one its history counts as lost.
  store.emit({
    projectId: project.id,
    sessionId: session.id,
    runId: run.id,
    type: "run.queued",
    payload: {},
  });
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
    // Nothing of the run is replayed; the conversation only says that it broke off.
    expect(
      host.store.listMessages(session.id).map((message) => message.text),
    ).toEqual(["（后台服务意外结束，这次任务没有完成。可以重新发送。）"]);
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
