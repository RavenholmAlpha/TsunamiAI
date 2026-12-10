import crypto from "node:crypto";
import type { McpManager, McpToolSummary } from "./mcp.js";
import {
  MAX_MCP_TOOL_SCHEMAS_BYTES,
  MAX_MCP_TOOLS_PER_RUN,
  mcpToolSchemaBytes,
  validateMcpToolSchemas,
} from "./mcp-tool-source.js";
import type { ToolSchema } from "./providers.js";

/** A Engine/provider-compatible tool declaration backed by an MCP server. */
export type EngineMcpTool = ToolSchema & {
  mcpServerId: string;
  mcpToolName: string;
};

export class McpToolBridge {
  private readonly tools = new Map<
    string,
    { serverId: string; toolName: string }
  >();

  constructor(
    private readonly manager: Pick<
      McpManager,
      "listConnected" | "listTools" | "call"
    >,
  ) {}

  async listTools(signal?: AbortSignal): Promise<EngineMcpTool[]> {
    signal?.throwIfAborted?.();
    const declarations: EngineMcpTool[] = [];
    const discovered = new Map<
      string,
      { serverId: string; toolName: string }
    >();
    let aggregateBytes = 0;
    let count = 0;
    for (const server of this.manager.listConnected()) {
      signal?.throwIfAborted?.();
      const tools = await this.manager.listTools(server.id, signal);
      signal?.throwIfAborted?.();
      for (const tool of tools) {
        count++;
        if (count > MAX_MCP_TOOLS_PER_RUN)
          throw new Error(
            `MCP server exposed more than ${MAX_MCP_TOOLS_PER_RUN} tools for one run`,
          );
        if (tool.serverId !== server.id || !tool.name)
          throw new Error("Invalid MCP tool ownership or empty name");
        const name = bridgeName(tool);
        const declaration: EngineMcpTool = {
          name,
          description: tool.description ?? `MCP tool ${tool.name}`,
          parameters: tool.inputSchema ?? { type: "object", properties: {} },
          mcpServerId: tool.serverId,
          mcpToolName: tool.name,
        };
        aggregateBytes += mcpToolSchemaBytes(declaration);
        if (aggregateBytes > MAX_MCP_TOOL_SCHEMAS_BYTES)
          throw new Error(
            "MCP tool declarations exceed the 1 MiB per-run schema limit",
          );
        if (discovered.has(name))
          throw new Error("Duplicate MCP tool declaration: " + name);
        discovered.set(name, { serverId: tool.serverId, toolName: tool.name });
        declarations.push(declaration);
      }
    }
    signal?.throwIfAborted?.();
    validateMcpToolSchemas(declarations);
    this.tools.clear();
    for (const [name, target] of discovered) this.tools.set(name, target);
    return declarations;
  }

  async callTool(
    name: string,
    arguments_: Record<string, unknown> = {},
    signal?: AbortSignal,
  ): Promise<Awaited<ReturnType<McpManager["call"]>>> {
    signal?.throwIfAborted?.();
    let target = this.tools.get(name);
    if (!target) {
      // Allow callers to invoke a freshly discovered tool without an explicit
      // listTools call first.
      await this.listTools(signal);
      target = this.tools.get(name);
    }
    if (!target) throw new Error("MCP tool is not configured: " + name);
    signal?.throwIfAborted?.();
    return this.manager.call(
      target.serverId,
      target.toolName,
      arguments_,
      signal ?? new AbortController().signal,
    );
  }
}

function bridgeName(tool: McpToolSummary): string {
  const label = `${tool.serverId}_${tool.name}`
    .replace(/[^a-zA-Z0-9_]/g, "_")
    .slice(0, 27);
  const identity = crypto
    .createHash("sha256")
    .update(JSON.stringify([tool.serverId, tool.name]))
    .digest("hex")
    .slice(0, 32);
  return `mcp_${label}_${identity}`;
}
