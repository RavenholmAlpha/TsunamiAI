import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { captureRunBaseline, collectRunChanges } from "../src/runtime/git.js";
import { RuntimeStore } from "../src/runtime/store.js";

const run = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("per-run file changes", () => {
  it("counts edits, staged additions, deletions and untracked lines from the initial worktree", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-run-changes-"),
    );
    roots.push(root);
    await run("git", ["init", root]);
    await fs.writeFile(path.join(root, "edited.ts"), "one\nold\n");
    await fs.writeFile(path.join(root, "deleted.ts"), "remove\n");
    await run("git", ["-C", root, "add", "."]);
    await run("git", [
      "-C",
      root,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "initial",
    ]);

    const baseline = await captureRunBaseline(root);
    await fs.writeFile(path.join(root, "edited.ts"), "one\ntwo\nthree\n");
    await fs.rm(path.join(root, "deleted.ts"));
    await fs.writeFile(path.join(root, "staged.ts"), "staged\n");
    await run("git", ["-C", root, "add", "staged.ts"]);
    await fs.writeFile(path.join(root, "new.ts"), "a\nb\n");

    expect(await collectRunChanges(root, baseline)).toEqual([
      { path: "deleted.ts", status: "deleted", added: 0, removed: 1 },
      { path: "edited.ts", status: "modified", added: 2, removed: 1 },
      { path: "new.ts", status: "untracked", added: 2, removed: 0 },
      { path: "staged.ts", status: "added", added: 1, removed: 0 },
    ]);
  });

  it("persists an empty and nonempty summary against the user turn", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-run-store-"));
    roots.push(root);
    const store = new RuntimeStore(path.join(root, "data"));
    try {
      const project = store.createProject({ rootPath: root });
      const session = store.createSession(project.id);
      const message = store.addMessage(session.id, "user", "edit the file");
      const run = store.createRun(session.id, undefined, undefined, message.id);
      expect(store.getRun(run.id)?.changes).toBeUndefined();
      store.recordRunChanges(run.id, [
        { path: "a.ts", status: "modified", added: 3, removed: 1 },
      ]);
      expect(store.getRun(run.id)).toMatchObject({
        userMessageId: message.id,
        changes: [{ path: "a.ts", status: "modified", added: 3, removed: 1 }],
      });
      store.recordRunChanges(run.id, []);
      expect(store.getRun(run.id)?.changes).toEqual([]);
    } finally {
      store.close();
    }
  });
});
