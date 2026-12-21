import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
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
      store.addMessage(source.id, "tool", "output", "bash", "succeeded", "c1");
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
        toolCallId: "c1",
      });
      expect(forked[1]).not.toHaveProperty("toolCallId");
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

  it("keeps the messages of a database from before tool calls had an id", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-forkdb-"));
    dirs.push(root);
    const dataDir = path.join(root, "data");
    const before = new RuntimeStore(dataDir);
    const project = before.createProject({ rootPath: root });
    const session = before.createSession(project.id, "Old");
    before.addMessage(session.id, "tool", "old output", "bash", "succeeded");
    before.close();
    const old = new Database(path.join(dataDir, "tsunami.db"));
    old.exec("ALTER TABLE messages DROP COLUMN tool_call_id");
    old.close();

    const store = new RuntimeStore(dataDir);
    try {
      store.addMessage(
        session.id,
        "tool",
        "new output",
        "bash",
        "failed",
        "c2",
      );
      expect(
        store.listMessages(session.id).map((m) => [m.text, m.toolCallId]),
      ).toEqual([
        ["old output", undefined],
        ["new output", "c2"],
      ]);
    } finally {
      store.close();
    }
  });
});
