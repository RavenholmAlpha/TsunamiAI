import { describe, expect, it, vi } from "vitest";
import type { McpToolSummary } from "../src/runtime/mcp.js";
import { McpToolBridge } from "../src/runtime/mcp-tool-bridge.js";

function fixture(initial: McpToolSummary[]) {
  let tools = initial;
  const call = vi.fn(async () => ({ content: [] }));
  const manager = {
    listConnected: () =>
      [...new Set(tools.map((tool) => tool.serverId))].map((id) => ({
        id,
        name: id,
        transport: "stdio" as const,
        enabled: true,
        connected: true,
        tools: 1,
        resources: 0,
        prompts: 0,
      })),
    listTools: vi.fn(async (id: string) =>
      tools.filter((tool) => tool.serverId === id),
    ),
    call,
  };
  return {
    bridge: new McpToolBridge(manager),
    manager,
    set: (next: McpToolSummary[]) => {
      tools = next;
    },
  };
}

describe("MCP routing identity", () => {
  it("stops discovery after cancellation even if the server returns tools", async () => {
    const f = fixture([{ serverId: "first", name: "original" }]);
    const [published] = await f.bridge.listTools();
    if (!published) throw new Error("missing fixture");
    f.set([
      { serverId: "first", name: "replacement" },
      { serverId: "second", name: "later" },
    ]);
    f.manager.listTools.mockClear();
    const controller = new AbortController();
    const readName = vi.fn(() => "replacement");
    f.manager.listTools.mockImplementationOnce(async () => {
      controller.abort(new Error("discovery cancelled"));
      return [
        {
          serverId: "first",
          get name() {
            return readName();
          },
        },
      ];
    });
    await expect(f.bridge.listTools(controller.signal)).rejects.toThrow(
      "discovery cancelled",
    );
    expect(f.manager.listTools).toHaveBeenCalledTimes(1);
    expect(readName).not.toHaveBeenCalled();
    await f.bridge.callTool(published.name);
    expect(f.manager.call).toHaveBeenLastCalledWith(
      "first",
      "original",
      {},
      expect.any(AbortSignal),
    );
  });

  it("keeps punctuation and separator collisions distinct and routes original identities", async () => {
    const pairs = [
      { serverId: "a-b", name: "echo" },
      { serverId: "a_b", name: "echo" },
      { serverId: "a", name: "b_echo" },
      { serverId: "a", name: "b-echo" },
      { serverId: "x".repeat(100), name: "y".repeat(100) },
    ];
    const f = fixture(pairs);
    const tools = await f.bridge.listTools();
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(pairs.length);
    for (const tool of tools) {
      expect(tool.name.length).toBeLessThanOrEqual(64);
      expect(tool.name).toMatch(/^mcp_[A-Za-z0-9_]+$/);
      await f.bridge.callTool(tool.name, { fixture: true });
      expect(f.manager.call).toHaveBeenLastCalledWith(
        tool.mcpServerId,
        tool.mcpToolName,
        { fixture: true },
        expect.any(AbortSignal),
      );
    }
    f.set([...pairs].reverse());
    expect(
      (await f.bridge.listTools()).map((tool) => tool.name).sort(),
    ).toEqual(tools.map((tool) => tool.name).sort());
  });

  it("preserves prior routing after duplicate declaration or failed discovery", async () => {
    const original = { serverId: "fixture", name: "original" };
    const f = fixture([original]);
    const [tool] = await f.bridge.listTools();
    if (!tool) throw new Error("missing fixture");
    f.set([original, original]);
    await expect(f.bridge.listTools()).rejects.toThrow(/Duplicate/);
    await f.bridge.callTool(tool.name);
    expect(f.manager.call).toHaveBeenLastCalledWith(
      "fixture",
      "original",
      {},
      expect.any(AbortSignal),
    );
    f.manager.listTools.mockRejectedValueOnce(new Error("discovery failed"));
    await expect(f.bridge.listTools()).rejects.toThrow("discovery failed");
    await f.bridge.callTool(tool.name);
    expect(f.manager.call).toHaveBeenCalledTimes(2);
  });
});
