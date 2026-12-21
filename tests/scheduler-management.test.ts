import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { RuntimeStore } from "../src/runtime/store.js";
import type { AppSnapshot } from "../src/shared/contracts.js";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("durable scheduler management", () => {
  it("creates, edits, disables, and deletes a cron schedule", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-schedule-management-"),
    );
    roots.push(root);
    const store = new RuntimeStore(root);
    const project = store.createProject({ rootPath: root, name: "Scheduler" });

    const created = store.createSchedule({
      projectId: project.id,
      name: "weekday check",
      expression: "30 9 * * 1-5",
      timezone: "America/New_York",
      template: "run checks",
      missedPolicy: "catch-up-once",
    });
    expect(created.expression).toBe("30 9 * * 1-5");
    expect(created.timezone).toBe("America/New_York");

    const updated = store.updateSchedule(created.id, {
      name: "weekday checks",
      expression: "0 10 * * 1-5",
      enabled: false,
    });
    expect(updated.name).toBe("weekday checks");
    expect(updated.expression).toBe("0 10 * * 1-5");
    expect(updated.enabled).toBe(false);
    expect(store.setScheduleEnabled(created.id, true).enabled).toBe(true);
    expect(store.deleteSchedule(created.id)).toBe(true);
    expect(store.listSchedules()).toHaveLength(0);
    store.close();
  });

  it("keeps the limits and the permission that an edit does not name", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "ts-"));
    roots.push(root);
    const host = new RuntimeHost(path.join(root, "data"));
    const client = new HostClient(host.dataDir);
    try {
      await host.start();
      for (const id of ["first", "second"])
        await client.request("saveProvider", {
          id,
          name: id,
          protocol: "openai-chat",
          baseUrl: "http://127.0.0.1:9/v1",
          modelId: "fixture",
          apiKey: "synthetic",
        });
      const project = host.store.createProject({
        rootPath: root,
        permissionMode: "yolo",
      });
      const limits = {
        steps: 7,
        tokens: 50_000,
        timeMs: 60_000,
        concurrency: 1,
      };
      const { id: scheduleId } = (await client.request("createSchedule", {
        projectId: project.id,
        name: "nightly",
        intervalMs: 3_600_000,
        template: "go",
        providerId: "first",
        permissionMode: "ask",
        limits,
      })) as { id: string };
      const edit = async (change: Record<string, unknown>) =>
        (
          (await client.request("updateSchedule", {
            scheduleId,
            ...change,
          })) as { executionConfig: Record<string, unknown> }
        ).executionConfig;

      expect(await edit({ providerId: "second" })).toMatchObject({
        providerId: "second",
        permissionMode: "ask",
        limits,
      });
      expect(
        await edit({ providerId: "second", permissionMode: "auto" }),
      ).toMatchObject({ permissionMode: "auto", limits });
      const fewer = { ...limits, steps: 3 };
      expect(await edit({ providerId: "second", limits: fewer })).toMatchObject(
        {
          providerId: "second",
          permissionMode: "auto",
          limits: fewer,
        },
      );
      expect(
        await edit({ providerId: "second", limits: { tokens: 9_000 } }),
      ).toMatchObject({ limits: { ...fewer, tokens: 9_000 } });
      // What is no set of limits is refused as before, and changes nothing.
      await expect(edit({ limits: 5 })).rejects.toThrow("INVALID_BUDGET");
      expect(host.store.listSchedules()[0]?.executionConfig).toMatchObject({
        limits: { ...fewer, tokens: 9_000 },
      });
    } finally {
      client.close();
      await host.stop();
    }
  });

  it("keeps the reason why a task did not run, and nothing else of that run", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "ts-"));
    roots.push(root);
    const host = new RuntimeHost(path.join(root, "data"), 50);
    const client = new HostClient(host.dataDir);
    try {
      await host.start();
      const useModel = (modelId: string) =>
        client.request("saveProvider", {
          id: "fixture",
          name: "fixture",
          protocol: "openai-chat",
          baseUrl: "http://127.0.0.1:9/v1",
          modelId,
          contextWindow: 32_000,
          apiKey: "synthetic",
        });
      await useModel("first");
      const folder = path.join(root, "推导 项目");
      await fs.mkdir(folder);
      const { id: projectId } = (await client.request("createProject", {
        rootPath: folder,
      })) as { id: string };
      const { id: scheduleId } = (await client.request("createSchedule", {
        projectId,
        name: "weekly",
        intervalMs: 7 * 24 * 3_600_000,
        template: "推导",
        missedPolicy: "catch-up-once",
      })) as { id: string };
      const run = () => client.request("runSchedule", { scheduleId });
      const state = async () => {
        const { sessions, schedules } = (await client.request(
          "snapshot",
        )) as AppSnapshot;
        return {
          sessions: sessions.length,
          goals: host.store.listGoals().length,
          lastFailure: schedules[0]?.lastFailure,
        };
      };
      const notRun = (reason: string) => ({
        sessions: 0,
        goals: 0,
        lastFailure: {
          at: expect.any(String),
          error: expect.stringContaining(reason),
        },
      });

      const gone = `找不到项目文件夹：${folder}`;
      await fs.rename(folder, `${folder} 2`);
      expect(await run()).toEqual({
        status: "failed",
        scheduleId,
        error: expect.stringContaining(gone),
      });
      const byButton = await state();
      expect(byButton).toEqual(notRun(gone));
      /** Now the clock of the Host starts the task. */
      const makeDue = () =>
        host.store.db
          .prepare("UPDATE schedules SET next_run_at = ?")
          .run(new Date().toISOString());
      makeDue();
      await expect
        .poll(async () => (await state()).lastFailure?.at)
        .not.toBe(byButton.lastFailure?.at);
      expect(await state()).toEqual(notRun(gone));

      await fs.rename(`${folder} 2`, folder);
      const allow = (tokens: number) =>
        client.request("updateSchedule", { scheduleId, limits: { tokens } });
      await allow(20_000);
      expect(await run()).toMatchObject({ status: "failed" });
      expect(await state()).toEqual(notRun("GOAL_BUDGET_EXCEEDED"));

      await allow(100_000);
      expect(await run()).toMatchObject({ status: "started" });
      expect(await state()).toEqual({ sessions: 1, goals: 1 });

      await useModel("second");
      makeDue();
      await expect
        .poll(async () => (await state()).lastFailure?.error)
        .toContain("NEEDS_CONFIGURATION");
    } finally {
      client.close();
      await host.stop();
    }
  });
});
