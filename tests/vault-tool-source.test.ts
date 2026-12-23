import fs from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { buildVaultToolExtension } from "../src/runtime/vault-tool-source.js";
import {
  DEFAULT_VAULT_TOOLS_CONFIG,
  parseVaultToolsConfig,
  VAULT_TOOL_NAMES,
} from "../src/runtime/vault-tools.js";

const roots: string[] = [];

afterEach(async () => {
  for (const dir of roots.splice(0))
    await fs.rm(dir, { recursive: true, force: true });
});

interface Registered {
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  execute: (id: string, params: unknown) => Promise<unknown>;
}

/**
 * Load the generated source the way Engine does: as a real ESM module. This is the
 * only way a syntax error in generated code fails a test instead of failing
 * silently inside Engine at run time.
 */
async function loadExtension(source: string): Promise<Registered[]> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-vault-ext-"));
  roots.push(dir);
  const file = path.join(dir, "ext.mjs");
  await fs.writeFile(file, source, "utf8");
  const mod = (await import(pathToFileURL(file).href)) as {
    default: (engine: { registerTool: (tool: Registered) => void }) => void;
  };
  const registered: Registered[] = [];
  mod.default({ registerTool: (tool) => registered.push(tool) });
  return registered;
}

const baseOptions = {
  bundlePath: "C:/nonexistent/vault-bundle.cjs",
  context: {
    taskId: "t_1",
    runId: "r_1",
    workspaceId: "w_1",
    snapshotVersion: 3,
  },
  agentId: "tsunami-agent",
  env: { VAULT_DB_PATH: "C:/tmp/vault.db", PATH: "should-be-dropped" },
};

describe("generated Vault tool extension", () => {
  it("produces a loadable ESM module that registers every enabled tool", async () => {
    const source = buildVaultToolExtension({
      ...baseOptions,
      config: DEFAULT_VAULT_TOOLS_CONFIG,
    });
    const registered = await loadExtension(source);
    expect(registered.map((tool) => tool.name).sort()).toEqual(
      [...VAULT_TOOL_NAMES].sort(),
    );
    for (const tool of registered) {
      expect(typeof tool.execute).toBe("function");
      expect(tool.description.length).toBeGreaterThan(20);
      expect(tool.parameters.type).toBe("object");
    }
  });

  it("registers only the configured subset", async () => {
    const source = buildVaultToolExtension({
      ...baseOptions,
      config: parseVaultToolsConfig({
        tools: { vault_commit: false, vault_release_scope: false },
      }),
    });
    const names = (await loadExtension(source)).map((tool) => tool.name);
    expect(names).not.toContain("vault_commit");
    expect(names).not.toContain("vault_release_scope");
    expect(names).toContain("vault_snapshot");
    expect(names).toContain("vault_claim_scope");
  });

  it("emits nothing when Vault tooling is disabled", () => {
    expect(
      buildVaultToolExtension({
        ...baseOptions,
        config: { ...DEFAULT_VAULT_TOOLS_CONFIG, enabled: false },
      }),
    ).toBe("");
  });

  it("embeds the run context, limits and only VAULT_* environment", () => {
    const source = buildVaultToolExtension({
      ...baseOptions,
      config: parseVaultToolsConfig({
        defaultTtlSeconds: 1200,
        maxSearchResults: 7,
      }),
    });
    expect(source).toContain('"taskId":"t_1"');
    expect(source).toContain('"runId":"r_1"');
    expect(source).toContain("const TTL = 1200;");
    expect(source).toContain("const MAXR = 7;");
    expect(source).toContain("VAULT_DB_PATH");
    // Unrelated host environment must not leak into the child extension.
    expect(source).not.toContain("should-be-dropped");
  });

  it("reports a Vault failure as a failed tool call", async () => {
    // bundlePath does not exist, so the first service call fails. The Engine
    // takes a call for failed only if it throws, and gives the model the text.
    const source = buildVaultToolExtension({
      ...baseOptions,
      config: DEFAULT_VAULT_TOOLS_CONFIG,
    });
    const registered = await loadExtension(source);
    const snapshot = registered.find((t) => t.name === "vault_snapshot");
    expect(snapshot).toBeDefined();
    await expect(snapshot?.execute("call_1", {})).rejects.toThrow(
      /^Vault tool failed: .*vault-bundle/s,
    );
  });

  it("calls the real Vault service methods from generated tools", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-vault-fake-"));
    roots.push(dir);
    const bundle = path.join(dir, "vault-bundle.cjs");
    await fs.writeFile(
      bundle,
      `const calls = [];
module.exports = {
  services: {
    snapshot: { getSnapshot(input) { calls.push(["snapshot", input]); return { snapshot_version: 4, task_id: input.task_id }; } },
    search: { fullTextSearch(taskId, query, options) { calls.push(["search", taskId, query, options]); return [{ type: "commit", id: "c1", title_or_summary: "prior" }]; } },
    commit: { appendCommit(input) { calls.push(["commit", input]); return { created: true, commit: { id: "c2" } }; } },
    scope: {
      claimScope(input) { calls.push(["claim", input]); return { lease: { id: "l1", expires_at: "later" }, conflicts: [] }; },
      releaseScope(id) { calls.push(["release", id]); },
      listActiveLeases(taskId) { calls.push(["leases", taskId]); return []; },
    },
  },
  calls,
};`,
      "utf8",
    );
    const source = buildVaultToolExtension({
      ...baseOptions,
      bundlePath: bundle,
      config: DEFAULT_VAULT_TOOLS_CONFIG,
    });
    const registered = await loadExtension(source);
    const call = async (name: string, params: Record<string, unknown>) => {
      const tool = registered.find((entry) => entry.name === name);
      expect(tool, name).toBeDefined();
      return tool!.execute("call-real", params);
    };
    await call("vault_snapshot", {});
    await call("vault_search", { query: "prior" });
    await call("vault_claim_scope", { scope: "src/a.ts" });
    await call("vault_commit", { summary: "done", scopes: ["src/a.ts"] });
    await call("vault_release_scope", { lease_id: "l1" });
    await call("vault_list_leases", {});
    const observed = createRequire(import.meta.url)(bundle) as {
      calls: unknown[][];
    };
    const names = observed.calls.map((entry) => entry[0]);
    expect(names).toEqual([
      "snapshot",
      "search",
      "claim",
      "commit",
      "release",
      "leases",
    ]);
    expect(
      observed.calls.find((entry) => entry[0] === "claim")?.[1],
    ).toMatchObject({
      task_id: "t_1",
      run_id: "r_1",
      scope: "src/a.ts",
      ttl_seconds: 900,
    });
    expect(
      observed.calls.find((entry) => entry[0] === "commit")?.[1],
    ).toMatchObject({
      task_id: "t_1",
      run_id: "r_1",
      agent_id: "tsunami-agent",
      summary: "done",
    });
  });

  it("commits although others have committed since the run began", async () => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-vault-stale-"),
    );
    roots.push(dir);
    const bundle = path.join(dir, "vault-bundle.cjs");
    await fs.writeFile(
      bundle,
      `let current = 5;
const tried = [];
module.exports = {
  services: {
    snapshot: { getSnapshot() { return { snapshot_version: current }; } },
    commit: {
      appendCommit(input) {
        tried.push(input.observed_snapshot_version);
        if (input.summary === "refused") throw new Error("scope is locked");
        if (input.observed_snapshot_version !== current)
          throw Object.assign(new Error("Snapshot " + input.observed_snapshot_version + " is stale (current: " + current + ")"), { code: "STALE_SNAPSHOT" });
        current += 1;
        return { created: true, commit: { id: "c" + current } };
      },
    },
  },
  tried,
};`,
      "utf8",
    );
    const registered = await loadExtension(
      buildVaultToolExtension({
        ...baseOptions,
        bundlePath: bundle,
        config: DEFAULT_VAULT_TOOLS_CONFIG,
      }),
    );
    const commit = async (summary: string) => {
      const tool = registered.find((tool) => tool.name === "vault_commit");
      const answer = await tool!.execute("call", { summary });
      return (answer as { content: Array<{ text: string }> }).content[0]?.text;
    };
    expect(await commit("first")).toBe(
      "Recorded Vault commit c6. Others have committed since this run read Vault; vault_snapshot shows it.",
    );
    expect(await commit("second")).toBe("Recorded Vault commit c7");
    // Any other refusal reaches the model, without a second attempt.
    await expect(commit("refused")).rejects.toThrow("scope is locked");
    const { tried } = createRequire(import.meta.url)(bundle) as {
      tried: number[];
    };
    expect(tried).toEqual([3, 5, 6, 7]);
  });

  it("validates required arguments before touching Vault", async () => {
    const source = buildVaultToolExtension({
      ...baseOptions,
      config: DEFAULT_VAULT_TOOLS_CONFIG,
    });
    const registered = await loadExtension(source);
    const commit = registered.find((t) => t.name === "vault_commit");
    await expect(commit?.execute("call_2", { summary: "  " })).rejects.toThrow(
      "Vault tool failed: summary is required",
    );
  });
});
