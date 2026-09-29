import type { PermissionMode } from "../shared/contracts.js";
import type { McpAgentToolProvider } from "./mcp-tool-source.js";
import type { ParentContext, SubagentService } from "./subagent-service.js";

export const SUBAGENT_TOOL_NAMES = [
  "agent",
  "send_message",
  "wait_agents",
  "cancel_agent",
  "merge_agent",
] as const;

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || !value.trim())
    throw new Error(`${key} is required`);
  return value;
}

/** Model-facing sub-agent tools, bound to one parent run. */
export function createSubagentToolProvider(
  service: SubagentService,
  parent: ParentContext,
  projectRoot: string,
): McpAgentToolProvider {
  return {
    async listTools() {
      const roles = service
        .roles(projectRoot)
        .map((role) => `- ${role.name}: ${role.description}`)
        .join("\n");
      return [
        {
          name: "agent",
          description: [
            "Launch a sub-agent to handle a task autonomously. Returns its final answer.",
            "Agents with worktree isolation work on their own git branch; review the returned diff and use merge_agent to bring changes back.",
            "Set run_in_background to continue working; you will be notified when it finishes.",
            "Available agent types:",
            roles,
          ].join("\n"),
          parameters: {
            type: "object",
            properties: {
              description: {
                type: "string",
                description: "Short (3-5 word) task label",
              },
              prompt: {
                type: "string",
                description: "Complete, self-contained instructions",
              },
              subagent_type: { type: "string" },
              run_in_background: { type: "boolean" },
              permission_mode: {
                type: "string",
                enum: ["ask", "auto", "full", "yolo"],
              },
              depends_on: { type: "array", items: { type: "string" } },
            },
            required: ["description", "prompt", "subagent_type"],
          },
        },
      ];
    },
    async callTool(name, args) {
      if (name !== "agent") throw new Error(`Tool is not available: ${name}`);
      const result = await service.spawn(parent, {
        description: requireString(args, "description"),
        prompt: requireString(args, "prompt"),
        subagent_type: requireString(args, "subagent_type"),
        ...(args.run_in_background === true ? { run_in_background: true } : {}),
        ...(typeof args.permission_mode === "string"
          ? { permission_mode: args.permission_mode as PermissionMode }
          : {}),
        ...(Array.isArray(args.depends_on)
          ? {
              depends_on: args.depends_on.filter(
                (d): d is string => typeof d === "string",
              ),
            }
          : {}),
      });
      const { id, ...rest } = result as { id: string } & Record<
        string,
        unknown
      >;
      return { agentId: id, ...rest };
    },
  };
}
