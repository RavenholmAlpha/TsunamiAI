import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PluginManager } from "../src/runtime/plugins.js";
import { RuntimeStore } from "../src/runtime/store.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("scheduler and plugin lifecycle", () => {
  it("claims due schedules once and applies missed policies", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-schedule-"));
    roots.push(root);
    const store = new RuntimeStore(root);
    try {
      const project = store.createProject({ rootPath: root, name: "Schedule" });
      const skip = store.createSchedule({
        projectId: project.id,
        name: "skip",
        intervalMs: 1_000,
        template: "skip fixture",
        missedPolicy: "skip",
      });
      const catchUp = store.createSchedule({
        projectId: project.id,
        name: "catch-up",
        intervalMs: 1_000,
        template: "catch-up fixture",
        missedPolicy: "catch-up-once",
      });
      const now = new Date();
      const past = new Date(now.getTime() - 5_000);
      store.db
        .prepare("UPDATE schedules SET next_run_at = ? WHERE id IN (?, ?)")
        .run(past.toISOString(), skip.id, catchUp.id);
      const due = store.dueSchedules(now);
      assert.equal(due.length, 2);
      assert.equal(
        store.claimScheduleRun(skip.id, past.toISOString(), now),
        false,
      );
      assert.equal(
        store.claimScheduleRun(skip.id, past.toISOString(), now),
        false,
      );
      assert.equal(
        store.claimScheduleRun(catchUp.id, past.toISOString(), now),
        true,
      );
      assert.equal(
        store.claimScheduleRun(catchUp.id, past.toISOString(), now),
        false,
      );
      const listed = store.listSchedules();
      assert.ok(listed.find((item) => item.id === skip.id)?.nextRunAt);
      assert.ok(listed.find((item) => item.id === catchUp.id)?.nextRunAt);
    } finally {
      store.close();
    }
  });

  it("installs, invokes, disables, and uninstalls a local plugin", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-plugin-"));
    roots.push(root);
    const source = path.join(root, "source");
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(
      path.join(source, "plugin.json"),
      JSON.stringify({
        id: "fixture-report",
        name: "Fixture Report",
        version: "1.0.0",
        entry: "index.mjs",
      }),
      "utf8",
    );
    await fs.writeFile(
      path.join(source, "index.mjs"),
      "export async function run(context) { return { ok: true, input: context.input }; }\n",
      "utf8",
    );
    const store = new RuntimeStore(path.join(root, "data"));
    const manager = new PluginManager(store, path.join(root, "data"));
    try {
      const manifest = await manager.installLocal(source);
      expect(manifest.id).toBe("fixture-report");
      await expect(
        manager.invoke("fixture-report", { input: "selected" }),
      ).resolves.toEqual({ ok: true, input: "selected" });
      manager.toggle("fixture-report", false);
      await expect(
        manager.invoke("fixture-report", { input: "blocked" }),
      ).rejects.toThrow(/not installed or enabled/);
      manager.toggle("fixture-report", true);
      await manager.uninstall("fixture-report");
      expect(manager.list()).toHaveLength(0);
      await expect(
        fs.access(path.join(root, "data", "plugins", "fixture-report")),
      ).rejects.toThrow();
    } finally {
      store.close();
    }
  });
});
