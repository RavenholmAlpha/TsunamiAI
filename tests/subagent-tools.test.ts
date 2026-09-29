import { describe, expect, it } from "vitest";
import {
  composeToolProviders,
  type McpAgentToolProvider,
} from "../src/runtime/mcp-tool-source.js";
import type { SubagentService } from "../src/runtime/subagent-service.js";
import { createSubagentToolProvider } from "../src/runtime/subagent-tools.js";

function provider(name: string, reply: string): McpAgentToolProvider {
  return {
    listTools: async () => [{ name, description: "", parameters: {} }],
    callTool: async () => reply,
  };
}

describe("composeToolProviders", () => {
  it("routes calls by tool name", async () => {
    const composed = composeToolProviders(
      provider("x", "A"),
      undefined,
      provider("y", "B"),
    );
    expect(composed).toBeDefined();
    expect((await composed?.listTools())?.map((tool) => tool.name)).toEqual([
      "x",
      "y",
    ]);
    expect(await composed?.callTool("y", {})).toBe("B");
    await expect(composed?.callTool("z", {})).rejects.toThrow(/not available/);
  });

  it("returns undefined when no provider is present", () => {
    expect(composeToolProviders(undefined)).toBeUndefined();
  });
});

describe("subagent tool provider", () => {
  it("lists agent with role descriptions and forwards spawn", async () => {
    const spawned: unknown[] = [];
    const service = {
      roles: () => [{ name: "explore", description: "Read-only search" }],
      spawn: async (parent: unknown, input: unknown) => {
        spawned.push({ parent, input });
        return {
          id: "agent_1",
          status: "succeeded",
          answer: "ok",
          changedFiles: [],
          diffSummary: "",
        };
      },
    } as unknown as SubagentService;
    const tools = createSubagentToolProvider(
      service,
      { sessionId: "s1", permissionMode: "auto" },
      "/repo",
    );
    const agent = (await tools.listTools()).find((t) => t.name === "agent");
    expect(agent?.description).toContain("explore: Read-only search");
    const out = await tools.callTool("agent", {
      description: "d",
      prompt: "p",
      subagent_type: "explore",
      permission_mode: "yolo",
    });
    expect(out).toMatchObject({
      agentId: "agent_1",
      status: "succeeded",
      answer: "ok",
    });
    expect(spawned[0]).toMatchObject({
      parent: { sessionId: "s1" },
      input: { subagent_type: "explore", permission_mode: "yolo" },
    });
  });

  it("rejects missing required arguments", async () => {
    const tools = createSubagentToolProvider(
      { roles: () => [] } as unknown as SubagentService,
      { sessionId: "s", permissionMode: "auto" },
      "/r",
    );
    await expect(tools.callTool("agent", { prompt: "p" })).rejects.toThrow(
      /description/,
    );
  });
});
