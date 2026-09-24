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

describe("VaultAdapter memory", () => {
  it("keeps structured local memory when embedded Vault is unavailable", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-memory-"));
    roots.push(root);
    const adapter = new VaultAdapter(path.join(root, "data"));
    adapters.push(adapter);

    const vaultStatus = adapter.initialize();
    expect(typeof vaultStatus.available).toBe("boolean");
    const remembered = adapter.remember({
      projectId: "proj_fixture",
      key: "build.command",
      content: "npm test",
      confidence: 0.78,
      confirmationStatus: "verified",
      metadata: { origin: "fixture" },
    });
    expect(["local", "vault"]).toContain(remembered.source);
    expect(remembered.confidenceStatus).toBe("medium");
    expect(remembered.confirmationStatus).toBe("verified");

    expect(
      adapter.recall({ projectId: "proj_fixture", key: "build.command" }),
    ).toEqual([remembered]);
    expect(
      adapter.search({ projectId: "proj_fixture", query: "npm" }),
    ).toHaveLength(1);

    const updated = adapter.update(remembered.id, {
      content: "npm run typecheck",
      confidence: 0.96,
      metadata: { origin: "fixture", verified: true },
    });
    expect(updated.version).toBe(2);
    expect(updated.confidenceStatus).toBe("high");
    expect(adapter.search({ query: "typecheck" })).toHaveLength(1);
    expect(
      adapter.search({ query: "typecheck", includeForgotten: true }),
    ).toHaveLength(1);

    const artifact = adapter.attachArtifact(updated.id, {
      kind: "test_report",
      title: "Typecheck",
      content: "passed",
      mimeType: "text/plain",
    });
    expect(artifact.memoryId).toBe(updated.id);
    expect(artifact.sizeBytes).toBe(6);
    expect(
      adapter.snapshot({ projectId: "proj_fixture" }).entries[0]?.artifactIds,
    ).toContain(artifact.id);

    expect(adapter.forget(updated.id).status).toBe("forgotten");
    expect(
      adapter.recall({ projectId: "proj_fixture", key: "build.command" }),
    ).toEqual([]);
    expect(adapter.snapshot({ projectId: "proj_fixture" }).entries).toEqual([]);

    adapter.close();
    const reopened = new VaultAdapter(path.join(root, "data"));
    adapters.push(reopened);
    expect(
      reopened.recall({
        projectId: "proj_fixture",
        key: "build.command",
        includeForgotten: true,
      })[0]?.status,
    ).toBe("forgotten");
  });

  it("finds a development Vault dist under the workspace root", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-vault-dist-"),
    );
    roots.push(root);
    const dataDir = path.join(root, "data");
    const entry = path.join(root, "vault", "dist", "src", "core", "index.js");
    await fs.mkdir(path.dirname(entry), { recursive: true });
    await fs.writeFile(entry, "module.exports = { services: {} };\n", "utf8");

    const adapter = new VaultAdapter(dataDir, { workspaceRoot: root });
    adapters.push(adapter);
    const result = adapter.initialize();
    expect(result.available).toBe(true);
    expect(
      result.message.includes(
        path.join("vault", "dist", "src", "core", "index.js"),
      ) || result.message.includes("vault-bundle.cjs"),
    ).toBe(true);
  });

  it("mirrors memory commits to an embedded Vault when the dist is available", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-vault-mirror-"),
    );
    roots.push(root);
    const dataDir = path.join(root, "data");
    const entry = path.join(root, "vault", "dist", "src", "core", "index.js");
    await fs.mkdir(path.dirname(entry), { recursive: true });
    await fs.writeFile(
      entry,
      `let commits = 0;
const make = (prefix) => ({ id: prefix + (++commits) });
module.exports = { services: {
  task: { createTask: () => make('task_') },
  workspace: { createWorkspace: () => make('ws_') },
  run: { registerRun: () => make('run_') },
  snapshot: { getSnapshot: () => ({ snapshot_version: commits }) },
  commit: { appendCommit: () => ({ commit: make('commit_'), created: true }) }
} };\n`,
      "utf8",
    );

    const adapter = new VaultAdapter(dataDir, { workspaceRoot: root });
    adapters.push(adapter);
    expect(adapter.initialize().available).toBe(true);
    const entryResult = adapter.remember({
      projectId: "proj_fixture",
      key: "verified.test",
      content: "npm test passed",
      confidence: 1,
    });
    expect(entryResult.source).toBe("vault");
    expect(entryResult.externalId).toMatch(/^(commit_|c_)/);
    const artifact = adapter.attachArtifact(entryResult.id, {
      kind: "evidence",
      content: "verified",
    });
    expect(artifact.source).toBe("vault");
  });

  it("finds the packaged Vault dist under Electron resources", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-vault-resources-"),
    );
    roots.push(root);
    const entry = path.join(
      root,
      "upstream",
      "vault",
      "dist",
      "src",
      "core",
      "index.js",
    );
    await fs.mkdir(path.dirname(entry), { recursive: true });
    await fs.writeFile(entry, "module.exports = { services: {} };\n", "utf8");
    const previous = (process as NodeJS.Process & { resourcesPath?: string })
      .resourcesPath;
    Object.defineProperty(process, "resourcesPath", {
      value: root,
      configurable: true,
    });
    try {
      const adapter = new VaultAdapter(path.join(root, "data"));
      adapters.push(adapter);
      expect(adapter.initialize().available).toBe(true);
    } finally {
      if (previous === undefined)
        delete (process as { resourcesPath?: string }).resourcesPath;
      else
        Object.defineProperty(process, "resourcesPath", {
          value: previous,
          configurable: true,
        });
    }
  });
});
