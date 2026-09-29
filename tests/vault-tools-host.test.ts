import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import {
  DEFAULT_VAULT_TOOLS_CONFIG,
  parseVaultToolsConfig,
  serializeVaultToolsConfig,
} from "../src/runtime/vault-tools.js";
import type { AppSnapshot } from "../src/shared/contracts.js";

const roots: string[] = [];
const hosts: RuntimeHost[] = [];
const clients: HostClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const host of hosts.splice(0)) await host.stop();
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

async function hostClient(): Promise<HostClient> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-vault-cfg-"));
  roots.push(root);
  const dataDir = path.join(root, "data");
  const host = new RuntimeHost(dataDir, 3_600_000);
  hosts.push(host);
  await host.start();
  const client = new HostClient(dataDir);
  clients.push(client);
  await client.connect();
  return client;
}

async function settings(client: HostClient) {
  return ((await client.request("snapshot")) as AppSnapshot).settings;
}

describe("Vault agent tool configuration over the host RPC", () => {
  it("defaults to the built-in config when nothing is persisted", async () => {
    const client = await hostClient();
    const current = await settings(client);
    expect(current.vaultTools).toBeUndefined();
    // An absent setting must still yield a usable, tools-enabled config.
    expect(parseVaultToolsConfig(current.vaultTools)).toEqual(
      DEFAULT_VAULT_TOOLS_CONFIG,
    );
  });

  it("persists a partial config and reads it back through the snapshot", async () => {
    const client = await hostClient();
    const desired = {
      ...DEFAULT_VAULT_TOOLS_CONFIG,
      promptGuidance: false,
      approveMutations: false,
      tools: { ...DEFAULT_VAULT_TOOLS_CONFIG.tools, vault_commit: false },
    };
    await client.request("setSetting", {
      key: "vaultTools",
      value: serializeVaultToolsConfig(desired),
    });
    const stored = (await settings(client)).vaultTools;
    expect(stored, "vaultTools survived the snapshot").toBeDefined();
    const parsed = parseVaultToolsConfig(stored);
    expect(parsed.promptGuidance).toBe(false);
    expect(parsed.approveMutations).toBe(false);
    expect(parsed.tools.vault_commit).toBe(false);
    // Untouched tools keep their default, so one toggle cannot silently
    // disable the rest of the surface.
    expect(parsed.tools.vault_snapshot).toBe(true);
  });

  it("survives a host restart on the same data dir", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-vault-cfg-"));
    roots.push(root);
    const dataDir = path.join(root, "data");
    const first = new RuntimeHost(dataDir, 3_600_000);
    await first.start();
    const firstClient = new HostClient(dataDir);
    await firstClient.connect();
    await firstClient.request("setSetting", {
      key: "vaultTools",
      value: serializeVaultToolsConfig({
        ...DEFAULT_VAULT_TOOLS_CONFIG,
        enabled: false,
      }),
    });
    firstClient.close();
    await first.stop();

    const second = new RuntimeHost(dataDir, 3_600_000);
    hosts.push(second);
    await second.start();
    const secondClient = new HostClient(dataDir);
    clients.push(secondClient);
    await secondClient.connect();
    expect(
      parseVaultToolsConfig((await settings(secondClient)).vaultTools).enabled,
    ).toBe(false);
  });

  it("rejects an unknown setting key instead of storing it", async () => {
    const client = await hostClient();
    await expect(
      client.request("setSetting", { key: "vaultToolsX", value: "{}" }),
    ).rejects.toThrow(/Unsupported setting/i);
  });
});
