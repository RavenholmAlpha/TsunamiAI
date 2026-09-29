import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { RuntimeStore } from "../src/runtime/store.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await fs.rm(dir, { recursive: true, force: true });
});

describe("RuntimeStore.deleteSession", () => {
  it("removes the transcript and unlinks forks", async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-del-"));
    dirs.push(dataDir);
    const store = new RuntimeStore(dataDir);
    try {
      const project = store.createProject({ rootPath: dataDir });
      const parent = store.createSession(project.id, "Parent");
      const child = store.createSession(
        project.id,
        "Child",
        "execute",
        undefined,
        parent.id,
      );
      store.addMessage(parent.id, "user", "hello");
      store.deleteSession(parent.id);
      expect(store.getSession(parent.id)).toBeUndefined();
      expect(store.listMessages(parent.id)).toHaveLength(0);
      expect(store.getSession(child.id)?.parentSessionId ?? null).toBeNull();
      expect(() => store.deleteSession("missing")).toThrow();
    } finally {
      store.close();
    }
  });
});
