import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { McpManager } from "../src/runtime/mcp.js";
import { McpToolBridge } from "../src/runtime/mcp-tool-bridge.js";
import { RuntimeStore } from "../src/runtime/store.js";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

function fixtureConfig(id = "fixture") {
  return {
    id,
    name: "Fixture",
    transport: "stdio" as const,
    command: process.execPath,
    args: [path.resolve("tests/fixtures/mcp-server.mjs")],
    env: { MCP_FIXTURE_SECRET: "do-not-persist" },
    bearerToken: "do-not-persist-either",
    credentialRef: "mcp:fixture-token",
    autoReconnect: false,
  };
}

describe("MCP host lifecycle", () => {
  it("dispatches UI-shaped add, toggle, connect, disconnect, update, and remove commands", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-mcp-host-"));
    roots.push(root);
    const dataDir = path.join(root, "data");
    const host = new RuntimeHost(dataDir, 3_600_000);
    const client = new HostClient(dataDir);
    host.vault.initialize = () => ({ available: false, message: "disabled" });
    try {
      await host.start();
      const { id: _id, ...uiConfig } = fixtureConfig();
      const added = (await client.request("configureMcp", {
        action: "add",
        ...uiConfig,
      })) as { id: string; connected: boolean };
      expect(added).toMatchObject({ id: "fixture", connected: true });

      const disabled = (await client.request("configureMcp", {
        action: "toggle",
        id: "fixture",
        enabled: false,
      })) as { enabled: boolean; connected: boolean };
      expect(disabled).toMatchObject({ enabled: false, connected: false });

      const connected = (await client.request("configureMcp", {
        action: "connect",
        id: "fixture",
      })) as { connected: boolean };
      expect(connected.connected).toBe(true);

      const updated = (await client.request("configureMcp", {
        action: "update",
        id: "fixture",
        config: { name: "Updated Fixture MCP" },
      })) as { name: string; connected: boolean };
      expect(updated).toMatchObject({
        name: "Updated Fixture MCP",
        connected: true,
      });

      const disconnected = (await client.request("configureMcp", {
        action: "disconnect",
        id: "fixture",
      })) as { connected: boolean };
      expect(disconnected.connected).toBe(false);

      const removed = await client.request("configureMcp", {
        action: "remove",
        id: "fixture",
      });
      expect(removed).toMatchObject({ id: "fixture", removed: true });
      expect(
        ((await client.request("snapshot")) as { mcpServers: unknown[] })
          .mcpServers,
      ).toEqual([]);
    } finally {
      client.close();
      await host.stop();
    }
  });

  it("persists redacted MCP config and reconnects enabled servers after restart", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-mcp-restart-"),
    );
    roots.push(root);
    const dataDir = path.join(root, "data");
    const first = new RuntimeHost(dataDir, 3_600_000);
    first.vault.initialize = () => ({ available: false, message: "disabled" });
    const firstClient = new HostClient(dataDir);
    try {
      await first.start();
      await firstClient.request("configureMcp", {
        action: "add",
        config: fixtureConfig(),
      });
      const row = first.store.db
        .prepare("SELECT config_json FROM mcp_servers WHERE id = ?")
        .get("fixture") as { config_json: string };
      const persisted = JSON.parse(row.config_json) as Record<string, unknown>;
      expect(persisted.credentialRef).toBe("mcp:fixture-token");
      expect(persisted.bearerToken).toBeUndefined();
      expect(JSON.stringify(persisted)).not.toContain("do-not-persist");
    } finally {
      firstClient.close();
      await first.stop();
    }

    const second = new RuntimeHost(dataDir, 3_600_000);
    second.vault.initialize = () => ({ available: false, message: "disabled" });
    const secondClient = new HostClient(dataDir);
    try {
      await second.start();
      const snapshot = (await secondClient.request("snapshot")) as {
        mcpServers: Array<{ id: string; connected: boolean }>;
      };
      expect(snapshot.mcpServers).toContainEqual(
        expect.objectContaining({ id: "fixture", connected: true }),
      );
    } finally {
      secondClient.close();
      await second.stop();
    }
  });

  it("exposes Engine-compatible tool schemas and preserves structured results and cancellation", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-mcp-bridge-"),
    );
    roots.push(root);
    const store = new RuntimeStore(path.join(root, "data"));
    const manager = new McpManager(store);
    try {
      await manager.connect(fixtureConfig());
      const bridge = new McpToolBridge(manager);
      const tools = await bridge.listTools();
      const echoName = tools.find((tool) => tool.mcpToolName === "echo")?.name;
      expect(echoName).toMatch(/^mcp_fixture_echo_[a-f0-9]{32}$/);
      if (!echoName) throw new Error("Missing echo declaration");
      expect(tools).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: echoName,
            description: "Echo text",
            parameters: expect.any(Object),
          }),
        ]),
      );
      const result = await bridge.callTool(
        echoName,
        { text: "hello" },
        new AbortController().signal,
      );
      expect(result).toMatchObject({
        content: [{ type: "text", text: "hello" }],
      });

      const controller = new AbortController();
      controller.abort();
      await expect(
        bridge.callTool(echoName, { text: "cancelled" }, controller.signal),
      ).rejects.toThrow();
    } finally {
      await manager.disconnectAll();
      store.close();
    }
  });
});
