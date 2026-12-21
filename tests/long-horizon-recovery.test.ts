import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MultiAgentCoordinator } from "../src/runtime/multi-agent.js";
import { RuntimeStore } from "../src/runtime/store.js";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-resume-"));
  roots.push(root);
  const store = new RuntimeStore(root);
  const project = store.createProject({ rootPath: root, name: "Fixture" });
  return { root, store, project };
}

describe("run resume", () => {
  it("persists the launch config and reopens interrupted runs once", async () => {
    const { store, project } = await fixture();
    const session = store.createSession(project.id, "Resume");
    const run = store.createRun(session.id, "fixture", "fixture");
    // Every run starts with this event; without one its history counts as lost.
    store.emit({
      projectId: project.id,
      sessionId: session.id,
      runId: run.id,
      type: "run.queued",
      payload: {},
    });
    store.setRunConfig(run.id, { mode: "execute", permissionMode: "auto" });
    store.updateRun(run.id, "running");
    expect(store.recoverStaleRunsDetailed()).toEqual([
      { runId: run.id, status: "interrupted" },
    ]);
    expect(store.getRunConfig(run.id)).toEqual({
      mode: "execute",
      permissionMode: "auto",
    });
    expect(store.reopenRun(run.id)).toBe(true);
    expect(store.getRun(run.id)?.status).toBe("queued");
    expect(store.getRun(run.id)?.endedAt).toBeUndefined();
    // A second resume must not race the first.
    expect(store.reopenRun(run.id)).toBe(false);
    store.close();
  });

  it("refuses to reopen an unknown run unless the user allowed it", async () => {
    const { store, project } = await fixture();
    const session = store.createSession(project.id, "Unknown");
    const run = store.createRun(session.id, "fixture", "fixture");
    store.updateRun(run.id, "running");
    store.emit({
      projectId: project.id,
      sessionId: session.id,
      runId: run.id,
      type: "tool.running",
      payload: { tool: "run_command" },
    });
    store.recoverStaleRunsDetailed();
    expect(store.getRun(run.id)?.status).toBe("unknown");
    expect(store.reopenRun(run.id)).toBe(false);
    expect(store.reopenRun(run.id, true)).toBe(true);
    store.close();
  });

  it("never reopens a finished run", async () => {
    const { store, project } = await fixture();
    const session = store.createSession(project.id, "Done");
    const run = store.createRun(session.id, "fixture", "fixture");
    store.updateRun(run.id, "succeeded");
    expect(store.reopenRun(run.id, true)).toBe(false);
    store.close();
  });
});

describe("multi-agent groups", () => {
  it("lists only running groups with their task states", async () => {
    const { store, project } = await fixture();
    const tasks = [{ id: "a", title: "A", prompt: "do a" }];
    store.saveAgentGroup({
      id: "multi_1",
      projectId: project.id,
      permissionMode: "auto",
      depth: 0,
      status: "running",
      tasks,
    });
    store.saveAgentGroupTask("multi_1", "a", "succeeded", {
      taskId: "a",
      runId: "run_x",
      status: "succeeded",
    });
    store.saveAgentGroup({
      id: "multi_2",
      projectId: project.id,
      permissionMode: "auto",
      depth: 0,
      status: "running",
      tasks,
    });
    store.setAgentGroupStatus("multi_2", "finished");
    const groups = store.listUnfinishedAgentGroups();
    expect(groups.map((group) => group.id)).toEqual(["multi_1"]);
    expect(groups[0]?.tasks).toEqual(tasks);
    expect(groups[0]?.taskStates).toEqual([
      {
        taskId: "a",
        status: "succeeded",
        result: { taskId: "a", runId: "run_x", status: "succeeded" },
      },
    ]);
    store.close();
  });

  it("rejects batches beyond the nesting limit", async () => {
    const { root, store, project } = await fixture();
    const top = store.createSession(project.id, "Top");
    const child = store.createSession(
      project.id,
      "Child",
      "execute",
      undefined,
      top.id,
    );
    const grandchild = store.createSession(
      project.id,
      "Grandchild",
      "execute",
      undefined,
      child.id,
    );
    const stub = {} as never;
    const coordinator = new MultiAgentCoordinator(
      store,
      stub,
      stub,
      stub,
      root,
      () => undefined,
      { maxDepth: 2 },
    );
    const tasks = [{ id: "a", title: "A", prompt: "do a" }];
    expect(() =>
      coordinator.start(project.id, tasks, "auto", grandchild.id),
    ).toThrow(/nesting limit/);
    store.close();
  });
});
