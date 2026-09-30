import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { VaultAdapter } from "../src/runtime/vault-adapter.js";

const roots: string[] = [];
const adapters: VaultAdapter[] = [];
afterEach(async () => {
  for (const adapter of adapters.splice(0)) adapter.close();
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

// A Vault whose version is the commit count and which rejects stale writes,
// like the real CommitService.
const FAKE_VAULT = `let commits = 0; let n = 0;
const make = (p) => ({ id: p + (++n) });
module.exports = { services: {
  task: { createTask: () => make('task_'), listTasks: () => [] },
  workspace: { createWorkspace: () => make('ws_'), listWorkspaces: () => [] },
  run: { registerRun: () => make('run_'), endRun: () => ({}) },
  snapshot: { getSnapshot: () => ({ snapshot_version: commits }) },
  commit: { appendCommit: (p) => {
    if (p.observed_snapshot_version !== undefined && p.observed_snapshot_version < commits) {
      const e = new Error('Snapshot version ' + p.observed_snapshot_version + ' is stale (current: ' + commits + ')');
      e.code = 'STALE_SNAPSHOT';
      throw e;
    }
    commits += 1;
    globalThis.__vaultCommits = commits;
    return { commit: make('commit_'), created: true };
  } }
} };
`;

async function adapter() {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-vault-result-"),
  );
  roots.push(root);
  const entry = path.join(root, "vault", "dist", "src", "core", "index.js");
  await fs.mkdir(path.dirname(entry), { recursive: true });
  await fs.writeFile(entry, FAKE_VAULT, "utf8");
  const vault = new VaultAdapter(path.join(root, "data"), {
    workspaceRoot: root,
  });
  adapters.push(vault);
  expect(vault.initialize().available).toBe(true);
  return { vault, root };
}

describe("VaultAdapter.appendResult", () => {
  it("never throws and retries a stale snapshot once", async () => {
    const { vault, root } = await adapter();
    expect(vault.startSession("s1", "p1", root, "one")).toBeTruthy();
    expect(vault.startSession("s2", "p1", root, "two")).toBeTruthy();
    const start = vault.getSessionContext("s2")?.snapshotVersion ?? -1;
    // s1 commits first, making s2's observed version stale.
    expect(() => vault.appendResult("s1", "first")).not.toThrow();
    expect(vault.getSessionContext("s1")?.snapshotVersion).toBe(start + 1);
    expect(() => vault.appendResult("s2", "second")).not.toThrow();
    // s2 refreshed to the live version (start + 1), committed, then advanced.
    expect(vault.getSessionContext("s2")?.snapshotVersion).toBe(start + 2);
  });
});
