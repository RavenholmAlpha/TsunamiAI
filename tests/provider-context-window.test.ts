import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import type { AppSnapshot, ProviderConfig } from "../src/shared/contracts.js";

const roots: string[] = [];
const hosts: RuntimeHost[] = [];
const clients: HostClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const host of hosts.splice(0)) await host.stop();
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

async function hostClient(): Promise<HostClient> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-ctx-window-"));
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

/** Mirrors what ProviderDialog sends for one model connection. */
function dialogData(
  overrides: Record<string, unknown>,
): Record<string, unknown> {
  return {
    id: "dialog-provider",
    name: "Fixture",
    protocol: "openai-chat",
    baseUrl: "https://example.com/v1",
    modelId: "fixture-model",
    apiKey: "fixture-key",
    tools: true,
    images: true,
    reasoning: false,
    parallelTools: true,
    ...overrides,
  };
}

async function provider(
  client: HostClient,
  id = "dialog-provider",
): Promise<ProviderConfig> {
  const snapshot = (await client.request("snapshot")) as AppSnapshot;
  const found = snapshot.providers.find((item) => item.id === id);
  if (!found) throw new Error("Provider not found");
  return found;
}

describe("provider context window", () => {
  it("stores the number the dialog sends and keeps it when the field is left empty", async () => {
    const client = await hostClient();
    await client.request(
      "saveProvider",
      dialogData({ contextWindow: 128_000 }),
    );
    expect((await provider(client)).contextWindow).toBe(128_000);

    /* An empty field omits the key, so the stored window survives a save. */
    await client.request(
      "saveProvider",
      dialogData({ modelId: "fixture-model-2" }),
    );
    const saved = await provider(client);
    expect(saved.modelId).toBe("fixture-model-2");
    expect(saved.contextWindow).toBe(128_000);
  });

  it("leaves a new provider unknown when no window is entered", async () => {
    const client = await hostClient();
    await client.request("saveProvider", dialogData({}));
    expect((await provider(client)).contextWindow).toBeUndefined();
  });

  it("accepts the 1024 floor and rejects smaller or fractional windows", async () => {
    const client = await hostClient();
    await expect(
      client.request("saveProvider", dialogData({ contextWindow: 1000 })),
    ).rejects.toThrow(/contextWindow/);
    await expect(
      client.request("saveProvider", dialogData({ contextWindow: 1024.5 })),
    ).rejects.toThrow(/contextWindow/);
    await client.request("saveProvider", dialogData({ contextWindow: 1_024 }));
    expect((await provider(client)).contextWindow).toBe(1024);
  });

  it("inherits the connection window for a model added from an existing provider", async () => {
    const client = await hostClient();
    await client.request(
      "saveProvider",
      dialogData({ contextWindow: 200_000 }),
    );
    await client.request("saveProvider", {
      id: "dialog-provider-2",
      sourceProviderId: "dialog-provider",
      modelId: "second-model",
    });
    expect((await provider(client, "dialog-provider-2")).contextWindow).toBe(
      200_000,
    );
    /* The dialog prefills the source window so the field shows what is stored;
       this branch currently ignores a window sent with the request. Update this
       expectation together with host.ts if that ever changes. */
    await client.request("saveProvider", {
      id: "dialog-provider-3",
      sourceProviderId: "dialog-provider",
      modelId: "third-model",
      contextWindow: 999_000,
    });
    expect((await provider(client, "dialog-provider-3")).contextWindow).toBe(
      200_000,
    );
  });
});
