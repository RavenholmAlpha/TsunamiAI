import { expect, it } from "vitest";
import type { McpToolSummary } from "../src/runtime/mcp.js";
import { McpToolBridge } from "../src/runtime/mcp-tool-bridge.js";
import {
  MAX_MCP_TOOL_SCHEMA_BYTES,
  MAX_MCP_TOOL_SCHEMAS_BYTES,
  MAX_MCP_TOOLS_PER_RUN,
  validateMcpToolSchemas,
} from "../src/runtime/mcp-tool-source.js";

const tool = (name: string, description = "fixture") => ({
  name,
  description,
  parameters: { type: "object", properties: {} },
});

it("accepts declarations at supported count/size and rejects oversized individual and aggregate schemas", () => {
  expect(MAX_MCP_TOOL_SCHEMAS_BYTES).toBe(1024 * 1024);
  validateMcpToolSchemas(
    Array.from({ length: MAX_MCP_TOOLS_PER_RUN }, (_, i) => tool(`tool_${i}`)),
  );
  const oversized = tool("large", "x".repeat(MAX_MCP_TOOL_SCHEMA_BYTES));
  expect(() => validateMcpToolSchemas([oversized])).toThrow(
    /response byte limit/,
  );
  const schemaBytes = 40 * 1024;
  const many = Array.from({ length: 30 }, (_, i) =>
    tool(`tool_${i}`, "d".repeat(schemaBytes)),
  );
  expect(() => validateMcpToolSchemas(many)).toThrow(
    /1 MiB per-run schema limit/,
  );
  expect(() =>
    validateMcpToolSchemas(
      Array.from({ length: MAX_MCP_TOOLS_PER_RUN + 1 }, (_, i) =>
        tool(`tool_${i}`),
      ),
    ),
  ).toThrow(/more than 128 tools/);
});

it("stops consuming oversized provider declarations and does not query later servers", async () => {
  const oversized = new Array(MAX_MCP_TOOLS_PER_RUN + 100);
  let readCount = 0;
  let queriedSecondServer = false;
  const first: McpToolSummary[] = new Proxy(oversized as McpToolSummary[], {
    get(target, key, receiver) {
      if (
        typeof key === "string" &&
        key !== "" &&
        String(Number(key)) === key
      ) {
        readCount++;
        return {
          serverId: "first",
          name: `tool_${key}`,
          inputSchema: { type: "object" },
        };
      }
      if (key === "length") return MAX_MCP_TOOLS_PER_RUN + 100;
      return Reflect.get(target, key, receiver);
    },
  });
  const bridge = new McpToolBridge({
    listConnected: () => [
      {
        id: "first",
        name: "first",
        transport: "stdio",
        enabled: true,
        connected: true,
        tools: 0,
        resources: 0,
        prompts: 0,
      },
      {
        id: "second",
        name: "second",
        transport: "stdio",
        enabled: true,
        connected: true,
        tools: 0,
        resources: 0,
        prompts: 0,
      },
    ],
    listTools: async (serverId: string) => {
      if (serverId === "second") queriedSecondServer = true;
      if (serverId === "first") return first;
      return [];
    },
    call: async (_server: string, name: string) => ({
      content: [{ type: "text" as const, text: name }],
      isError: false,
      toolResult: { name },
    }),
  });
  await expect(bridge.listTools()).rejects.toThrow(/more than 128 tools/);
  expect(readCount).toBeLessThanOrEqual(MAX_MCP_TOOLS_PER_RUN + 1);
  expect(queriedSecondServer).toBe(false);
});

it("accepts exactly the tool limit followed by an empty server", async () => {
  let extra = false;
  const queried: string[] = [];
  const bridge = new McpToolBridge({
    listConnected: () =>
      ["full", "empty"].map((id) => ({
        id,
        name: id,
        transport: "stdio" as const,
        enabled: true,
        connected: true,
        tools: 0,
        resources: 0,
        prompts: 0,
      })),
    listTools: async (id): Promise<McpToolSummary[]> => {
      queried.push(id);
      return Array.from(
        { length: id === "full" ? MAX_MCP_TOOLS_PER_RUN : extra ? 1 : 0 },
        (_, i) => ({
          serverId: id,
          name: `tool_${i}`,
          inputSchema: { type: "object" },
        }),
      );
    },
    call: async (serverId, name) => ({
      content: [{ type: "text" as const, text: name }],
      isError: false,
      toolResult: { serverId, name },
    }),
  });
  const tools = await bridge.listTools();
  expect(tools).toHaveLength(MAX_MCP_TOOLS_PER_RUN);
  expect(queried).toEqual(["full", "empty"]);
  extra = true;
  await expect(bridge.listTools()).rejects.toThrow(/more than 128 tools/);
  await expect(bridge.callTool(tools[0]!.name)).resolves.toMatchObject({
    toolResult: { serverId: "full", name: "tool_0" },
  });
});

it("does not replace an existing bridge route with partial oversized discovery", async () => {
  let oversized = false;
  const manager = {
    listConnected: () => [
      {
        id: "server",
        name: "server",
        transport: "stdio" as const,
        enabled: true,
        connected: true,
        tools: 1,
        resources: 0,
        prompts: 0,
      },
    ],
    listTools: async (_serverId: string): Promise<McpToolSummary[]> =>
      oversized
        ? Array.from({ length: MAX_MCP_TOOLS_PER_RUN + 1 }, (_, i) => ({
            serverId: "server",
            name: `tool_${i}`,
            inputSchema: { type: "object" },
          }))
        : [{ serverId: "server", name: "ok", inputSchema: { type: "object" } }],
    call: async (_serverId: string, name: string) => ({
      content: [{ type: "text" as const, text: name }],
      isError: false,
      toolResult: { name },
    }),
  };
  const bridge = new McpToolBridge(manager);
  const [published] = await bridge.listTools();
  expect(published).toBeDefined();
  if (!published) throw new Error("fixture declaration missing");
  const validName = published.name;
  oversized = true;
  await expect(bridge.listTools()).rejects.toThrow(/more than 128 tools/);
  await expect(bridge.callTool(validName)).resolves.toMatchObject({
    content: [{ text: "ok" }],
  });
});
