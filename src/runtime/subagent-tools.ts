import type { PermissionMode } from "../shared/contracts.js";
import type { ApprovalRequest } from "./agent-engine.js";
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
  approve?: (request: ApprovalRequest) => Promise<boolean>,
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
        {
          name: "send_message",
          description:
            "Send a follow-up message to one of your sub-agents. It continues in the same session; if it is still running, the message is queued as its next turn.",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string", description: "agentId" },
              message: { type: "string" },
            },
            required: ["to", "message"],
          },
        },
        {
          name: "wait_agents",
          description:
            "Wait for background sub-agents to finish and return their results. On timeout, returns their current status without stopping them.",
          parameters: {
            type: "object",
            properties: {
              ids: { type: "array", items: { type: "string" } },
              timeout_ms: { type: "number" },
            },
            required: ["ids"],
          },
        },
        {
          name: "cancel_agent",
          description:
            "Stop one of your running sub-agents. With discard: true, also delete its worktree and branch.",
          parameters: {
            type: "object",
            properties: {
              id: { type: "string" },
              discard: { type: "boolean" },
            },
            required: ["id"],
          },
        },
        {
          name: "merge_agent",
          description:
            "Merge a finished worktree sub-agent's changes into your working tree. Requires a clean working tree; on conflict the merge is aborted and the conflicting files are returned. Needs user approval.",
          parameters: {
            type: "object",
            properties: { id: { type: "string", description: "agentId" } },
            required: ["id"],
          },
        },
      ];
    },
    async callTool(name, args) {
      if (name === "send_message")
        return reply(
          await service.sendMessage(
            parent.sessionId,
            requireString(args, "to"),
            requireString(args, "message"),
          ),
        );
      if (name === "wait_agents") {
        const ids = Array.isArray(args.ids)
          ? args.ids.filter((id): id is string => typeof id === "string")
          : [];
        if (ids.length === 0) throw new Error("ids is required");
        const timeout =
          typeof args.timeout_ms === "number" && args.timeout_ms > 0
            ? args.timeout_ms
            : undefined;
        return reply(await service.wait(parent.sessionId, ids, timeout));
      }
      if (name === "cancel_agent") {
        const id = requireString(args, "id");
        return reply(
          args.discard === true
            ? await service.cancel(parent.sessionId, id, true)
            : await service.cancel(parent.sessionId, id),
        );
      }
      if (name === "merge_agent") {
        const id = requireString(args, "id");
        // Default deny: without an approver nothing is merged.
        return reply(
          await service.merge(parent.sessionId, id, () =>
            approve
              ? approve({
                  tool: "merge_agent",
                  args: { id },
                  risk: "Merges a sub-agent branch into the working tree.",
                })
              : Promise.resolve(false),
          ),
        );
      }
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
      return reply({ agentId: id, ...rest });
    },
  };
}

function reply(payload: unknown) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}
