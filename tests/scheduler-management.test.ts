import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RuntimeStore } from "../src/runtime/store.js";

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
});
