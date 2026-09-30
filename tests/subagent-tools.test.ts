import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildMcpToolExtension,
  composeToolProviders,
  type McpAgentToolProvider,
  startMcpToolEndpoint,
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
      structuredContent: {
        agentId: "agent_1",
        status: "succeeded",
        answer: "ok",
      },
    });
    expect(spawned[0]).toMatchObject({
      parent: { sessionId: "s1" },
      input: { subagent_type: "explore", permission_mode: "yolo" },
    });
  });

  it("delivers the agent answer and diff through the actual Engine bridge", async () => {
    const service = {
      roles: () => [{ name: "explore", description: "Read-only search" }],
      spawn: async () => ({
        id: "agent_bridge",
        status: "succeeded",
        answer: "Found the parser",
        changedFiles: ["parser.ts"],
        diffSummary: "+ repaired parser",
      }),
    } as unknown as SubagentService;
    const endpoint = await startMcpToolEndpoint(
      createSubagentToolProvider(
        service,
        { sessionId: "parent", permissionMode: "auto" },
        "/repo",
      ),
    );
    if (!endpoint) throw new Error("Endpoint missing");
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "subagent-bridge-"));
    try {
      const file = path.join(dir, "tools.mjs");
      await fs.writeFile(file, buildMcpToolExtension(endpoint), "utf8");
      type Tool = {
        name: string;
        execute: (
          id: string,
          args: Record<string, unknown>,
        ) => Promise<{ content: { text: string }[] }>;
      };
      const extension = (await import(pathToFileURL(file).href)) as {
        default: (engine: { registerTool: (tool: Tool) => void }) => void;
      };
      const tools: Tool[] = [];
      extension.default({ registerTool: (tool) => tools.push(tool) });
      const agent = tools.find((tool) => tool.name === "agent");
      if (!agent) throw new Error("Agent tool missing");
      const result = await agent.execute("call", {
        description: "Find parser",
        prompt: "Find the parser",
        subagent_type: "explore",
      });
      expect(JSON.parse(result.content[0]?.text ?? "")).toEqual({
        agentId: "agent_bridge",
        status: "succeeded",
        answer: "Found the parser",
        changedFiles: ["parser.ts"],
        diffSummary: "+ repaired parser",
      });
    } finally {
      await endpoint.close();
      await fs.rm(dir, { recursive: true, force: true });
    }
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

  it("exposes follow-up tools bound to the parent session", async () => {
    const calls: unknown[][] = [];
    const service = {
      roles: () => [],
      wait: async (...args: unknown[]) => {
        calls.push(["wait", ...args]);
        return [{ id: "a", status: "succeeded", answer: "x" }];
      },
      sendMessage: async (...args: unknown[]) => {
        calls.push(["send", ...args]);
        return { id: "a", status: "queued" };
      },
      cancel: async (...args: unknown[]) => {
        calls.push(["cancel", ...args]);
        return { id: "a", status: "cancelled" };
      },
    } as unknown as SubagentService;
    const tools = createSubagentToolProvider(
      service,
      { sessionId: "s1", permissionMode: "auto" },
      "/r",
    );
    expect((await tools.listTools()).map((tool) => tool.name)).toEqual([
      "agent",
      "send_message",
      "wait_agents",
      "cancel_agent",
      "merge_agent",
    ]);
    await tools.callTool("wait_agents", { ids: ["a"] });
    await tools.callTool("send_message", { to: "a", message: "more" });
    await tools.callTool("cancel_agent", { id: "a" });
    expect(calls).toEqual([
      ["wait", "s1", ["a"], undefined],
      ["send", "s1", "a", "more"],
      ["cancel", "s1", "a"],
    ]);
    await expect(tools.callTool("wait_agents", { ids: [] })).rejects.toThrow(
      /ids/,
    );
  });

  it("merge_agent asks the approver and denies without one", async () => {
    const approvals: string[] = [];
    const service = {
      roles: () => [],
      merge: async (
        _parent: string,
        _id: string,
        approve: () => Promise<boolean>,
      ) => ({ merged: await approve() }),
      cancel: async (...args: unknown[]) => ({ args }),
    } as unknown as SubagentService;
    const parent = { sessionId: "s1", permissionMode: "auto" as const };
    const withApprover = createSubagentToolProvider(
      service,
      parent,
      "/r",
      async (request) => {
        approvals.push(request.tool);
        return true;
      },
    );
    expect(
      await withApprover.callTool("merge_agent", { id: "a" }),
    ).toMatchObject({ structuredContent: { merged: true } });
    expect(approvals).toEqual(["merge_agent"]);
    const withoutApprover = createSubagentToolProvider(service, parent, "/r");
    expect(
      await withoutApprover.callTool("merge_agent", { id: "a" }),
    ).toMatchObject({ structuredContent: { merged: false } });
    expect(
      await withApprover.callTool("cancel_agent", { id: "a", discard: true }),
    ).toMatchObject({ structuredContent: { args: ["s1", "a", true] } });
  });
});
