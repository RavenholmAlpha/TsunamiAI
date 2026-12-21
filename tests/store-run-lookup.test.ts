import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RuntimeStore } from "../src/runtime/store.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe("RuntimeStore run lookups", () => {
  it("finds an active run older than the newest 100 runs", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-runs-"));
    const store = new RuntimeStore(path.join(dir, "data"));
    cleanups.push(async () => {
      store.close();
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
    });
    const project = store.createProject({ rootPath: dir });
    const busy = store.createSession(project.id, "busy");
    const other = store.createSession(project.id, "other");

    const old = store.createRun(busy.id);
    store.updateRun(old.id, "running");
    await new Promise((resolve) => setTimeout(resolve, 5));
    for (let index = 0; index < 120; index += 1) {
      const run = store.createRun(other.id);
      store.updateRun(run.id, "succeeded");
    }

    // The capped list no longer contains the old run...
    expect(store.listRuns().some((run) => run.id === old.id)).toBe(false);
    // ...but the indexed lookups still see it.
    expect(store.getRun(old.id)?.status).toBe("running");
    expect(store.hasActiveSessionRun(busy.id)).toBe(true);
    expect(store.hasActiveSessionRun(other.id)).toBe(false);
    expect(store.latestSessionRun(busy.id)?.id).toBe(old.id);
    expect(store.getRun("run_missing")).toBeUndefined();
  });
});

describe("RuntimeStore projects", () => {
  it("says in the language of the interface that a path is no folder", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-projects-"));
    const store = new RuntimeStore(path.join(dir, "data"));
    cleanups.push(async () => {
      store.close();
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
    });
    const file = path.join(dir, "论文.pdf");
    await fs.writeFile(file, "");
    expect(() => store.createProject({ rootPath: file })).toThrow(
      `这个路径不是文件夹，不能作为项目打开：${file}`,
    );
    store.setSetting("language", "en-US");
    expect(() => store.createProject({ rootPath: file })).toThrow(
      `Project path is not a directory: ${file}`,
    );
  });
});
