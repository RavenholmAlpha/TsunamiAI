import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  buildMcpToolExtension,
  type McpAgentToolProvider,
  startMcpToolEndpoint,
} from "../src/runtime/mcp-tool-source.js";
import { buildPermissionExtension } from "../src/runtime/engine-adapter.js";

interface RegisteredTool {
  name: string;
  execute: (
    id: string,
    params: unknown,
    signal?: AbortSignal,
  ) => Promise<{ content: { text: string }[]; details: { failed: boolean } }>;
}

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await fs.rm(dir, { recursive: true, force: true });
});

async function importSource<T>(source: string, name: string): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-mcp-ext-"));
  dirs.push(dir);
  const file = path.join(dir, name);
  await fs.writeFile(file, source, "utf8");
  return (await import(pathToFileURL(file).href)) as T;
}

function provider(calls: unknown[]): McpAgentToolProvider {
  return {
    listTools: async () => [
      {
        name: "mcp_fixture_echo",
        description: "Echo text",
        parameters: {
          type: "object",
          properties: { text: { type: "string" } },
        },
      },
    ],
    callTool: async (name, args) => {
      calls.push({ name, args });
      if (args.fail)
        return { isError: true, content: [{ type: "text", text: "boom" }] };
      return { content: [{ type: "text", text: `echo:${String(args.text)}` }] };
    },
  };
}

describe("MCP tools exposed to the Engine agent", () => {
  it("returns no endpoint when no MCP tool is connected", async () => {
    const endpoint = await startMcpToolEndpoint({
      listTools: async () => [],
      callTool: async () => ({}),
    });
    expect(endpoint).toBeUndefined();
  });

  it("rejects requests without the run token or for undeclared tools", async () => {
    const calls: unknown[] = [];
    const endpoint = await startMcpToolEndpoint(provider(calls));
    if (!endpoint) throw new Error("endpoint missing");
    try {
      const body = JSON.stringify({ name: "mcp_fixture_echo", arguments: {} });
      const noAuth = await fetch(endpoint.url, { method: "POST", body });
      expect(noAuth.status).toBe(401);
      const wrong = await fetch(endpoint.url, {
        method: "POST",
        body,
        headers: { authorization: "Bearer nope" },
      });
      expect(wrong.status).toBe(401);
      const undeclared = await fetch(endpoint.url, {
        method: "POST",
        body: JSON.stringify({ name: "mcp_other_tool" }),
        headers: { authorization: `Bearer ${endpoint.token}` },
      });
      expect(undeclared.status).toBe(404);
      expect(calls).toHaveLength(0);
      expect(new URL(endpoint.url).hostname).toBe("127.0.0.1");
    } finally {
      await endpoint.close();
    }
  });

  it("registers Engine tools that forward calls to the Host MCP bridge", async () => {
    const calls: unknown[] = [];
    const endpoint = await startMcpToolEndpoint(provider(calls));
    if (!endpoint) throw new Error("endpoint missing");
    try {
      const ext = await importSource<{
        default: (engine: { registerTool: (tool: RegisteredTool) => void }) => void;
      }>(buildMcpToolExtension(endpoint), "tsunami-mcp-tools.mjs");
      const tools: RegisteredTool[] = [];
      ext.default({ registerTool: (tool) => tools.push(tool) });
      expect(tools.map((tool) => tool.name)).toEqual(["mcp_fixture_echo"]);
      const tool = tools[0];
      if (!tool) throw new Error("tool missing");

      const ok = await tool.execute("1", { text: "hi" });
      expect(ok.content[0]?.text).toBe("echo:hi");
      expect(ok.details.failed).toBe(false);
      expect(calls).toEqual([
        { name: "mcp_fixture_echo", args: { text: "hi" } },
      ]);

      const failed = await tool.execute("2", { fail: true });
      expect(failed.details.failed).toBe(true);
      expect(failed.content[0]?.text).toContain("boom");
    } finally {
      await endpoint.close();
    }
  });

  it("requires approval for MCP tools in ask mode but not in auto mode", async () => {
    type Decide = (event: { toolName: string; input: unknown }) => {
      needsApproval: boolean;
    };
    const build = (permissionMode: "ask" | "auto") =>
      buildPermissionExtension({
        projectRoot: os.tmpdir(),
        permissionMode,
        includeCompatibilityTools: false,
        mutatingVaultTools: [],
      });
    const ask = await importSource<{ decision: Decide }>(
      build("ask"),
      "ask.mjs",
    );
    const auto = await importSource<{ decision: Decide }>(
      build("auto"),
      "auto.mjs",
    );
    const event = { toolName: "mcp_fixture_echo", input: {} };
    expect(ask.decision(event).needsApproval).toBe(true);
    expect(auto.decision(event).needsApproval).toBe(false);
  });
});
