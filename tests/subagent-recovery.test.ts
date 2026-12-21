import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  type SubagentResult,
  SubagentService,
} from "../src/runtime/subagent-service.js";
import { fakeRuns, setup } from "./subagent-fixture.js";

type Env = Awaited<ReturnType<typeof setup>>;

function service(env: Env) {
  return new SubagentService({
    store: env.store,
    dataDir: env.dataDir,
    coordinator: env.coordinator,
    runs: { start: () => ({ runId: "" }), abort: async () => {} },
    emit: () => {},
    limits: { pollIntervalMs: 5 },
  });
}

/** What a crashed Host leaves behind: a persisted running background agent. */
function seedCrashed(env: Env, runStatus: "interrupted" | "unknown") {
  const session = env.store.createSession(
    env.parent.id,
    "child",
    "execute",
    undefined,
    env.parentSession.id,
  );
  const run = env.store.createRun(session.id);
  env.store.updateRun(run.id, runStatus);
  const record = {
    id: "agent_crashed",
    parentSessionId: env.parentSession.id,
    role: "explore",
    description: "a",
    sessionId: session.id,
    runId: run.id,
    projectId: env.parent.id,
    status: "running",
    permissionMode: "auto",
    readOnly: true,
    background: true,
  };
  env.store.saveSubagent(record);
  return record;
}

async function settled(svc: SubagentService, id: string) {
  for (let i = 0; i < 200 && svc.get(id)?.status === "running"; i += 1)
    await new Promise((resolve) => setTimeout(resolve, 5));
}

describe("SubagentService.recover", () => {
  it("counts recovered workers against the parent concurrency cap until completion", async () => {
    const env = await setup();
    const record = seedCrashed(env, "interrupted");
    let starts = 0;
    const runs = fakeRuns(env.store);
    const svc = new SubagentService({
      store: env.store,
      dataDir: env.dataDir,
      coordinator: env.coordinator,
      runs: {
        ...runs,
        start: (...args) => {
          starts++;
          return runs.start(...args);
        },
      },
      emit: () => undefined,
      limits: { maxConcurrent: 1, pollIntervalMs: 5, timeoutMs: 5000 },
    });
    svc.recover((id) => {
      env.store.updateRun(id, "running");
    });
    const pending = svc.spawn(
      { sessionId: env.parentSession.id, permissionMode: "auto" },
      { description: "queued", prompt: "fixture", subagent_type: "explore" },
    );
    try {
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(starts).toBe(0);
    } finally {
      env.store.updateRun(record.runId, "succeeded");
      await pending;
    }
    expect((await pending).status).toBe("succeeded");
    expect(starts).toBe(1);
  });

  it.each(["missing", "resume-error"] as const)(
    "fails %s recovery without waiting for the run timeout",
    async (failure) => {
      const env = await setup();
      const record = seedCrashed(env, "interrupted");
      if (failure === "missing") {
        record.runId = "missing-run";
        env.store.saveSubagent(record);
      }
      const svc = service(env);
      svc.recover(() => {
        throw new Error("fixture resume failure");
      });
      const [result] = await svc.wait(env.parentSession.id, [record.id], 1000);
      expect(result?.status).toBe("failed");
      expect(result?.error).toMatch(
        failure === "missing" ? /record is missing/ : /fixture resume failure/,
      );
    },
  );

  it("rehydrates completed workers for result review and merge without replay or duplicate notifications", async () => {
    const env = await setup();
    const original = new SubagentService({
      store: env.store,
      dataDir: env.dataDir,
      coordinator: env.coordinator,
      runs: fakeRuns(env.store, "persisted answer", async (cwd) => {
        await fs.writeFile(
          path.join(cwd, "recovered.txt"),
          "recovered change\n",
        );
      }),
      emit: () => undefined,
      limits: { pollIntervalMs: 5 },
    });
    const result = (await original.spawn(
      { sessionId: env.parentSession.id, permissionMode: "auto" },
      {
        description: "persistent worker",
        prompt: "fixture",
        subagent_type: "general-purpose",
      },
    )) as SubagentResult;
    const events: string[] = [];
    const restored = new SubagentService({
      store: env.store,
      dataDir: env.dataDir,
      coordinator: env.coordinator,
      runs: {
        start: () => {
          throw new Error("must not restart completed work");
        },
        abort: async () => undefined,
      },
      emit: (event) => events.push(event.type),
    });
    const resumed: string[] = [];
    expect(restored.recover((id) => resumed.push(id))).toEqual([]);
    expect(restored.recover((id) => resumed.push(id))).toEqual([]);
    expect(resumed).toEqual([]);
    expect(restored.list(env.parentSession.id)).toHaveLength(1);
    const [answer] = await restored.wait(env.parentSession.id, [result.id]);
    expect(answer?.answer).toBe("persisted answer");
    expect(answer?.changedFiles).toContain("recovered.txt");
    expect(
      (await restored.reviewDiff(env.parentSession.id, result.id)).diff,
    ).toContain("recovered change");
    expect(restored.drainNotifications(env.parentSession.id)).toEqual([]);
    expect(events).toEqual([]);
    await expect(
      restored.reviewDiff("other-parent", result.id),
    ).rejects.toThrow(/not found/);
    expect(
      await restored.merge(env.parentSession.id, result.id, async () => true),
    ).toMatchObject({ merged: true });
    expect(
      await fs.readFile(path.join(env.repo, "recovered.txt"), "utf8"),
    ).toBe("recovered change\n");
    const archived = await restored.reviewDiff(env.parentSession.id, result.id);
    expect(archived.diff).toContain("recovered change");
    expect(restored.get(result.id)?.worktreePath).toBeUndefined();
    expect(restored.get(result.id)?.archivedReviewRevision).toBeDefined();
    await fs.writeFile(
      path.join(env.repo, "recovered.txt"),
      "later parent edit\n",
    );
    const afterCleanupRestart = service(env);
    afterCleanupRestart.recover(() => {
      throw new Error("must not rerun");
    });
    const historical = await afterCleanupRestart.reviewDiff(
      env.parentSession.id,
      result.id,
    );
    expect(historical.diff).toBe(archived.diff);
    expect(historical.currentTree).toBe(archived.currentTree);
    const [historicalResult] = await afterCleanupRestart.wait(
      env.parentSession.id,
      [result.id],
    );
    expect(historicalResult?.changedFiles).toContain("recovered.txt");
    expect(historicalResult?.diffSummary).not.toContain("later parent edit");
  }, 30_000);

  it("restores records, resumes interrupted runs and still notifies the parent", async () => {
    const env = await setup();
    const record = seedCrashed(env, "interrupted");
    const svc = service(env);
    const resumed: string[] = [];
    expect(
      svc.recover((runId) => {
        resumed.push(runId);
        env.store.addMessage(record.sessionId, "assistant", "resumed");
        env.store.updateRun(runId, "succeeded");
      }),
    ).toEqual([record.id]);
    expect(resumed).toEqual([record.runId]);
    await settled(svc, record.id);
    const notes = svc.drainNotifications(env.parentSession.id);
    expect(notes.join("\n")).toContain("resumed");
    const [result] = (await svc.wait(env.parentSession.id, [
      record.id,
    ])) as SubagentResult[];
    expect(result).toMatchObject({ answer: "resumed", status: "succeeded" });
  });

  it("tells the parent of a worker that had ended before the Host was gone, once", async () => {
    const env = await setup();
    const deps = {
      store: env.store,
      dataDir: env.dataDir,
      coordinator: env.coordinator,
      runs: fakeRuns(env.store, "The phase is stationary at t = 0."),
      emit: () => {},
      limits: { pollIntervalMs: 5 },
    };
    const parent = env.parentSession.id;
    const before = new SubagentService(deps);
    const { id } = await before.spawn(
      { sessionId: parent, permissionMode: "auto" },
      {
        description: "phase",
        prompt: "x",
        subagent_type: "explore",
        run_in_background: true,
      },
    );
    await vi.waitFor(() =>
      expect(before.get(id)?.note).toContain("The phase is stationary"),
    );
    const nextHost = () => {
      const service = new SubagentService(deps);
      service.recover(() => {});
      return service.drainNotifications(parent);
    };
    expect(nextHost()).toEqual([
      expect.stringContaining("The phase is stationary at t = 0."),
    ]);
    expect(nextHost()).toEqual([]);
  });

  it("marks runs stuck mid-tool as failed without resuming", async () => {
    const env = await setup();
    const record = seedCrashed(env, "unknown");
    const svc = service(env);
    const resumed: string[] = [];
    svc.recover((runId) => resumed.push(runId));
    expect(resumed).toEqual([]);
    await settled(svc, record.id);
    expect(svc.get(record.id)?.status).toBe("failed");
    expect(svc.drainNotifications(env.parentSession.id).join("\n")).toMatch(
      /outcome is uncertain/,
    );
    expect(env.store.listSubagents({ status: "running" })).toEqual([]);
    const nextHost = service(env);
    expect(
      nextHost.recover(() => {
        throw new Error("failed work must not resume");
      }),
    ).toEqual([]);
    const [restored] = await nextHost.wait(env.parentSession.id, [record.id]);
    expect(restored?.status).toBe("failed");
    expect(restored?.error).toMatch(/outcome is uncertain/);
    expect(nextHost.drainNotifications(env.parentSession.id)).toEqual([]);
  });
});
