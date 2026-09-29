import type { McpManager, McpToolSummary } from "./mcp.js";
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

  constructor(private readonly manager: McpManager) {}

  async listTools(signal?: AbortSignal): Promise<EngineMcpTool[]> {
    signal?.throwIfAborted?.();
    const declarations: EngineMcpTool[] = [];
    this.tools.clear();
    for (const server of this.manager.listConnected()) {
      const tools = await this.manager.listTools(server.id, signal);
      for (const tool of tools) {
        const name = bridgeName(tool);
        this.tools.set(name, { serverId: tool.serverId, toolName: tool.name });
        declarations.push({
          name,
          description: tool.description ?? `MCP tool ${tool.name}`,
          parameters: tool.inputSchema ?? { type: "object", properties: {} },
          mcpServerId: tool.serverId,
          mcpToolName: tool.name,
        });
      }
    }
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
  const server = tool.serverId.replace(/[^a-zA-Z0-9_]/g, "_");
  const name = tool.name.replace(/[^a-zA-Z0-9_]/g, "_");
  return `mcp_${server}_${name}`;
}
