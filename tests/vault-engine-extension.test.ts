import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EngineAdapter } from "../src/runtime/engine-adapter.js";
import {
  DEFAULT_VAULT_TOOLS_CONFIG,
  mutatingVaultTools,
} from "../src/runtime/vault-tools.js";

const roots: string[] = [];
const servers: http.Server[] = [];
const adapters: EngineAdapter[] = [];

afterEach(async () => {
  for (const adapter of adapters.splice(0)) await adapter.dispose();
  for (const server of servers.splice(0))
    await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const dir of roots.splice(0))
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** Minimal provider that answers every prompt with a single stop event. */
async function startProvider(): Promise<string> {
  const server = http.createServer((request, response) => {
    if (!request.url?.endsWith("/chat/completions")) {
      response.writeHead(404);
      response.end();
      return;
    }
    request.resume();
    request.on("end", () => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "ack" }, finish_reason: "stop" }] })}\n\n`,
      );
      response.write("data: [DONE]\n\n");
      response.end();
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address !== "object")
    throw new Error("fixture provider did not bind");
  return `http://127.0.0.1:${address.port}/v1`;
}

async function runAdapter(vaultTools: unknown): Promise<string> {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-vault-engine-"),
  );
  roots.push(root);
  const projectRoot = path.join(root, "project");
  const agentDir = path.join(root, "agent");
  await fs.mkdir(projectRoot, { recursive: true });
  const baseUrl = await startProvider();
  const adapter = new EngineAdapter({
    projectRoot,
    engineRoot: process.env.TSUNAMI_ENGINE_ROOT ?? path.resolve("engine"),
    agentDir,
    model: {
      protocol: "openai-chat",
      baseUrl,
      modelId: "fixture",
      apiKey: "fixture",
    },
    persistSession: false,
    approveProject: true,
    ...(vaultTools ? { vaultTools: vaultTools as never } : {}),
  });
  adapters.push(adapter);
  expect(adapter.status.available, adapter.status.reason).toBe(true);
  const result = await adapter.run({ message: "ping", timeoutMs: 60_000 });
  expect(result.accepted, result.error).toBe(true);
  return agentDir;
}

const context = {
  taskId: "t_1",
  runId: "r_1",
  workspaceId: "w_1",
  snapshotVersion: 3,
};

describe("Engine adapter Vault tool wiring", () => {
  it("writes the generated Vault extension into the agent dir Engine loads", async () => {
    const agentDir = await runAdapter({
      bundlePath: path.resolve("dist-electron/vault-bundle.cjs"),
      context,
      config: DEFAULT_VAULT_TOOLS_CONFIG,
      agentId: "tsunami-main",
    });
    const file = path.join(agentDir, "tsunami-vault-tools.mjs");
    await expect(fs.access(file)).resolves.toBeUndefined();
    const source = await fs.readFile(file, "utf8");
    // The agent can only call what the extension actually registers.
    for (const name of [
      "vault_snapshot",
      "vault_search",
      "vault_commit",
      "vault_claim_scope",
      "vault_release_scope",
      "vault_list_leases",
    ])
      expect(source).toContain(name);
    expect(source).toContain("t_1");
    expect(source).toContain("r_1");
  }, 120_000);

  it("writes no Vault extension when every tool is disabled", async () => {
    const agentDir = await runAdapter({
      bundlePath: path.resolve("dist-electron/vault-bundle.cjs"),
      context,
      config: { ...DEFAULT_VAULT_TOOLS_CONFIG, enabled: false },
      agentId: "tsunami-main",
    });
    await expect(
      fs.access(path.join(agentDir, "tsunami-vault-tools.mjs")),
    ).rejects.toThrow();
  }, 120_000);

  it("writes no Vault extension when the host passes no context", async () => {
    const agentDir = await runAdapter(undefined);
    await expect(
      fs.access(path.join(agentDir, "tsunami-vault-tools.mjs")),
    ).rejects.toThrow();
  }, 120_000);
  it("emits the mutating Vault tools into the permission extension", async () => {
    const config = { ...DEFAULT_VAULT_TOOLS_CONFIG, approveMutations: true };
    const agentDir = await runAdapter({
      bundlePath: path.resolve("dist-electron/vault-bundle.cjs"),
      context,
      config,
      agentId: "tsunami-main",
    });
    const permissions = await fs.readFile(
      path.join(agentDir, "tsunami-permissions.mjs"),
      "utf8",
    );
    const expected = mutatingVaultTools(config);
    expect(expected.length, "policy lists mutating tools").toBeGreaterThan(0);
    // Gating only works if these names reach the hook Engine actually runs.
    for (const name of expected) expect(permissions).toContain(name);
    // Read-only tools must not be gated, or every run would stall on approval.
    expect(permissions).not.toContain("vault_snapshot");
    expect(permissions).not.toContain("vault_list_leases");
  }, 120_000);

  it("gates nothing when approveMutations is turned off", async () => {
    const config = { ...DEFAULT_VAULT_TOOLS_CONFIG, approveMutations: false };
    const agentDir = await runAdapter({
      bundlePath: path.resolve("dist-electron/vault-bundle.cjs"),
      context,
      config,
      agentId: "tsunami-main",
    });
    expect(mutatingVaultTools(config)).toEqual([]);
    const permissions = await fs.readFile(
      path.join(agentDir, "tsunami-permissions.mjs"),
      "utf8",
    );
    expect(permissions).toContain("const VAULT_MUTATIONS = []");
    // The tools stay callable; only the approval gate is lifted.
    const source = await fs.readFile(
      path.join(agentDir, "tsunami-vault-tools.mjs"),
      "utf8",
    );
    expect(source).toContain("vault_commit");
  }, 120_000);

  it("registers only the tools left enabled in the config", async () => {
    const agentDir = await runAdapter({
      bundlePath: path.resolve("dist-electron/vault-bundle.cjs"),
      context,
      config: {
        ...DEFAULT_VAULT_TOOLS_CONFIG,
        tools: {
          ...DEFAULT_VAULT_TOOLS_CONFIG.tools,
          vault_commit: false,
          vault_claim_scope: false,
          vault_release_scope: false,
        },
      },
      agentId: "tsunami-main",
    });
    const source = await fs.readFile(
      path.join(agentDir, "tsunami-vault-tools.mjs"),
      "utf8",
    );
    expect(source).toContain("vault_snapshot");
    expect(source).toContain("vault_search");
    expect(source).toContain("vault_list_leases");
    // A disabled tool must not be registered at all.
    expect(source).not.toContain('name: "vault_commit"');
  }, 120_000);
});
