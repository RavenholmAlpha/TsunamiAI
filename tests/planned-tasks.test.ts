import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RuntimeStore } from "../src/runtime/store.js";
import type { AppSnapshot } from "../src/shared/contracts.js";
import { hostWithModel } from "./host-with-model.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** A Host whose scheduler looks often, and a task in its project. */
async function planned(
  task: Record<string, unknown> = {},
  schedulerMs?: number,
) {
  const at = await hostWithModel(cleanups, schedulerMs);
  const { id } = (await at.client.request("createSchedule", {
    projectId: at.projectId,
    name: "Task",
    template: "Say done",
    expression: "every 1h",
    providerId: "fixture",
    limits: { tokens: 100_000 },
    ...task,
  })) as { id: string };
  const find = () => at.host.store.listSchedules().find((s) => s.id === id)!;
  const setNext = (time: string) =>
    at.host.store.db
      .prepare("UPDATE schedules SET next_run_at = ? WHERE id = ?")
      .run(time, id);
  const started = () =>
    at.events.filter(({ type }) => type === "schedule.started").length;
  const runNow = () =>
    at.client.request("runSchedule", { scheduleId: id }) as Promise<{
      status: string;
      runId: string;
    }>;
  return { ...at, id, find, setNext, started, runNow };
}

describe("a planned task", () => {
  it("runs when its time comes", async () => {
    const { started, find } = await planned({ expression: "every 2s" }, 700);
    await vi.waitFor(() => expect(started()).toBeGreaterThan(1), 20_000);
    expect(find().lastFailure).toBeUndefined();
  });

  it("runs once after a pause that several of its times fell into", async () => {
    const { started, setNext, find } = await planned(
      { missedPolicy: "catch-up-once" },
      300,
    );
    setNext(ago(7 * HOUR));
    await vi.waitFor(() => expect(started()).toBe(1), 20_000);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(started()).toBe(1);
    expect(Date.parse(find().nextRunAt!)).toBeGreaterThan(Date.now());
  });

  it("is not made up for if it is to skip a missed time, and says so", async () => {
    const { started, setNext, find } = await planned({}, 300);
    const missed = ago(3 * HOUR);
    setNext(missed);
    await vi.waitFor(
      () => expect(find().lastFailure?.error).toBe(`SCHEDULE_MISSED ${missed}`),
      20_000,
    );
    expect(started()).toBe(0);
    expect(Date.parse(find().nextRunAt!)).toBeGreaterThan(Date.now());
  });

  it("stays switched off if it is saved so, and has missed nothing when it is switched on", async () => {
    const { client, id, started, setNext, find } = await planned(
      { enabled: false },
      300,
    );
    expect(find().enabled).toBe(false);
    setNext(ago(3 * HOUR));
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(started()).toBe(0);
    await client.request("toggleSchedule", { scheduleId: id, enabled: true });
    expect(find().enabled).toBe(true);
    expect(Date.parse(find().nextRunAt!)).toBeGreaterThan(Date.now());
    expect(find().lastFailure).toBeUndefined();
  });

  it("keeps its next time if it is run by hand before", async () => {
    const { runNow, find } = await planned({
      expression: "0 9 * * 1",
      timezone: "Asia/Shanghai",
    });
    const before = find().nextRunAt;
    expect(await runNow()).toMatchObject({ status: "started" });
    expect(find().nextRunAt).toBe(before);
  });

  it("is not started again by its time if it is run by hand when it is due", async () => {
    const { runNow, setNext, find } = await planned();
    setNext(ago(3 * HOUR));
    expect(await runNow()).toMatchObject({ status: "started" });
    expect(Date.parse(find().nextRunAt!)).toBeGreaterThan(Date.now());
  });

  it("does not take the place of the goal of the user", async () => {
    const { client, host, projectId, runNow, ended } = await planned();
    const goal = (await client.request("createGoal", {
      projectId,
      objective: "Derive the spectrum",
    })) as { id: string };
    const { runId: first } = await runNow();
    await vi.waitFor(() => expect(ended(first)).toBe(true), 40_000);
    const { id: sessionId } = (await client.request("createSession", {
      projectId,
    })) as { id: string };
    const { runId } = (await client.request("sendMessage", {
      sessionId,
      projectId,
      prompt: "Go on with the goal",
      mode: "goal",
      permissionMode: "yolo",
      providerId: "fixture",
    })) as { runId: string };
    expect(host.store.getRunConfig(runId)?.goalId).toBe(goal.id);
    const { goals } = (await client.request("snapshot")) as AppSnapshot;
    expect(goals.map(({ objective }) => objective)).toEqual([
      "Derive the spectrum",
    ]);
  });
});

it("a task of a version that never ran one at its time is switched off once", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ts-planned-"));
  cleanups.push(() => fs.rm(root, { recursive: true, force: true }));
  let store = new RuntimeStore(root);
  const reopen = () => {
    store.close();
    store = new RuntimeStore(root);
    return store.listSchedules()[0]!;
  };
  cleanups.push(async () => store.close());
  const { id: projectId } = store.createProject({ rootPath: root });
  const { id } = store.createSchedule({
    projectId,
    name: "Task",
    template: "Say done",
  });
  expect(reopen().enabled).toBe(true);
  // As the data folder of such a version is.
  store.db.prepare("DELETE FROM runtime_documents").run();
  expect(reopen()).toMatchObject({
    enabled: false,
    lastFailure: { error: "SCHEDULE_SWITCHED_OFF_BY_UPDATE" },
  });
  store.setScheduleEnabled(id, true);
  const again = reopen();
  expect(again.enabled).toBe(true);
  expect(again.lastFailure).toBeUndefined();
});
