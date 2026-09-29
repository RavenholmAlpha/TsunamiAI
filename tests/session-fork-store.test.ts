import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { RuntimeStore } from "../src/runtime/store.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await fs.rm(dir, { recursive: true, force: true });
});

describe("session transcript copy for forks", () => {
  it("copies messages before the chosen user turn and leaves the source intact", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-forkdb-"));
    dirs.push(root);
    const store = new RuntimeStore(path.join(root, "data"));
    try {
      const project = store.createProject({ rootPath: root });
      const source = store.createSession(project.id, "Source");
      store.addMessage(source.id, "user", "first");
      store.addMessage(source.id, "assistant", "answer one");
      store.addMessage(source.id, "tool", "output", "bash", "succeeded");
      store.addMessage(source.id, "user", "second");
      store.addMessage(source.id, "assistant", "answer two");

      const fork = store.createSession(
        project.id,
        "Fork",
        "execute",
        undefined,
        source.id,
      );
      expect(store.copyMessages(source.id, fork.id, 1)).toBe(3);
      const forked = store.listMessages(fork.id);
      expect(forked.map((m) => m.text)).toEqual([
        "first",
        "answer one",
        "output",
      ]);
      expect(forked[2]).toMatchObject({
        toolName: "bash",
        toolState: "succeeded",
      });
      expect(store.getSession(fork.id)?.parentSessionId).toBe(source.id);
      expect(store.listMessages(source.id)).toHaveLength(5);

      const full = store.createSession(project.id, "Full");
      expect(
        store.copyMessages(source.id, full.id, Number.MAX_SAFE_INTEGER),
      ).toBe(5);
    } finally {
      store.close();
    }
  });
});
