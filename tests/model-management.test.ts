import fs from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import type { AppSnapshot } from "../src/shared/contracts.js";

const roots: string[] = [];
const hosts: RuntimeHost[] = [];
const clients: HostClient[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const host of hosts.splice(0)) await host.stop();
  for (const server of servers.splice(0))
    await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

async function hostClient(): Promise<HostClient> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-models-"));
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

async function modelServer(
  handler: (url: string, headers: IncomingHttpHeaders) => unknown,
): Promise<string> {
  const server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(handler(request.url ?? "", request.headers)));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  return `http://127.0.0.1:${address.port}`;
}

describe("model management", () => {
  it("discovers OpenAI compatible models with the saved credential", async () => {
    const client = await hostClient();
    const baseUrl = await modelServer((url, headers) => {
      expect(url).toBe("/v1/models");
      expect(headers.authorization).toBe("Bearer shared-key");
      return {
        data: [{ id: "z-model" }, { id: "a-model" }, { id: "z-model" }],
      };
    });
    await client.request("saveProvider", {
      id: "first",
      name: "Fixture",
      protocol: "openai-chat",
      baseUrl: `${baseUrl}/v1`,
      modelId: "a-model",
      apiKey: "shared-key",
    });

    await expect(
      client.request("listModels", { sourceProviderId: "first" }),
    ).resolves.toEqual([{ id: "a-model" }, { id: "z-model" }]);
  });

  it("adds another model using the same provider credential and keeps it after deleting the first", async () => {
    const client = await hostClient();
    const baseUrl = await modelServer((_url, headers) => {
      expect(headers.authorization).toBe("Bearer shared-key");
      return { data: [{ id: "second" }] };
    });
    await client.request("saveProvider", {
      id: "first",
      name: "Fixture",
      protocol: "openai-responses",
      baseUrl: `${baseUrl}/v1`,
      modelId: "first",
      apiKey: "shared-key",
    });
    await client.request("saveProvider", {
      id: "second",
      sourceProviderId: "first",
      modelId: "second",
    });
    const snapshot = (await client.request("snapshot")) as AppSnapshot;
    expect(snapshot.providers).toHaveLength(2);
    expect(
      snapshot.providers.find((item) => item.id === "second"),
    ).toMatchObject({
      name: "Fixture",
      modelId: "second",
      credentialRef: "provider:first",
    });

    await client.request("saveProvider", { id: "first", _delete: true });
    await expect(
      client.request("listModels", { sourceProviderId: "second" }),
    ).resolves.toEqual([{ id: "second" }]);
    // Adding a model that already exists on the same connection reuses the
    // existing entry instead of creating a duplicate.
    await expect(
      client.request("saveProvider", {
        id: "duplicate",
        sourceProviderId: "second",
        modelId: "second",
      }),
    ).resolves.toMatchObject({ id: "second", modelId: "second" });
    const after = (await client.request("snapshot")) as AppSnapshot;
    expect(after.providers.map((item) => item.id)).not.toContain("duplicate");
  });

  it("discovers Anthropic model pages using an unsaved API key", async () => {
    const client = await hostClient();
    const baseUrl = await modelServer((url, headers) => {
      expect(headers.authorization).toBeUndefined();
      expect(headers["x-api-key"]).toBe("draft-key");
      expect(headers["anthropic-version"]).toBe("2023-06-01");
      if (url === "/v1/models")
        return {
          data: [{ id: "claude-a", display_name: "Claude A" }],
          has_more: true,
          last_id: "claude-a",
        };
      expect(url).toBe("/v1/models?after_id=claude-a");
      return {
        data: [{ id: "claude-b", display_name: "Claude B" }],
        has_more: false,
      };
    });
    await expect(
      client.request("listModels", {
        protocol: "anthropic",
        baseUrl,
        apiKey: "draft-key",
      }),
    ).resolves.toEqual([
      { id: "claude-a", name: "Claude A" },
      { id: "claude-b", name: "Claude B" },
    ]);
  });

  it("offers the bundled Codex model catalog for visual selection", async () => {
    const client = await hostClient();
    const models = (await client.request("listModels", {
      protocol: "openai-codex",
      baseUrl: "https://chatgpt.com/backend-api",
    })) as Array<{ id: string }>;
    expect(models.some((item) => item.id === "gpt-5.6-luna")).toBe(true);
    expect(models.every((item) => typeof item.id === "string")).toBe(true);
  });
});
