import type { PermissionMode } from "../shared/contracts.js";
import type { ApprovalRequest } from "./agent-engine.js";
import type { McpAgentToolProvider } from "./mcp-tool-source.js";
import { isInternalAitlRole } from "./subagent-roles.js";
import type { ParentContext, SubagentService } from "./subagent-service.js";

export const SUBAGENT_TOOL_NAMES = [
  "agent",
  "send_message",
  "wait_agents",
  "cancel_agent",
  "merge_agent",
  "review_agent",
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
        .filter((role) => !isInternalAitlRole(role.name))
        .map((role) => `- ${role.name}: ${role.description}`)
        .join("\n");
      return [
        {
          name: "agent",
          description: [
            "Launch a sub-agent to handle a task autonomously. Returns its final answer.",
            "Agents with worktree isolation work on their own git branch; review the returned diff and use merge_agent to bring changes back.",
            "Use review_agent to page through a finished worktree agent's full diff when the returned summary is truncated.",
            "Set run_in_background to continue working; you will be notified when it finishes.",
            "For independent review, use verifier and include acceptance criteria, changed paths, the diff and test evidence. The verifier cannot run tests and its response is not automatic approval to merge.",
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
            "Stop one of your running sub-agents. With discard: true, delete its worktree and branch only after explicit approval; uncommitted changes may be lost.",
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
        {
          name: "review_agent",
          description:
            "Read a page of a finished worktree sub-agent's complete diff against its launch baseline. Includes committed and untracked files. Start at offset 0, then pass nextOffset and currentTree as expected_tree. If the snapshot changed, restart. This does not run tests or approve a merge.",
          parameters: {
            type: "object",
            properties: {
              id: {
                type: "string",
                description: "agentId owned by this parent",
              },
              offset: {
                type: "integer",
                minimum: 0,
                description:
                  "UTF-16 character offset; use nextOffset from preceding page",
              },
              limit: { type: "integer", minimum: 2, maximum: 12000 },
              expected_tree: {
                type: "string",
                description:
                  "currentTree from preceding page; required when offset > 0",
              },
            },
            required: ["id"],
          },
        },
      ];
    },
    async callTool(name, args) {
      if (name === "review_agent") {
        if (args.offset !== undefined && typeof args.offset !== "number")
          throw new Error("offset must be a number");
        if (args.limit !== undefined && typeof args.limit !== "number")
          throw new Error("limit must be a number");
        if (
          args.expected_tree !== undefined &&
          typeof args.expected_tree !== "string"
        )
          throw new Error("expected_tree must be a string");
        return reply(
          await service.reviewDiff(
            parent.sessionId,
            requireString(args, "id"),
            args.offset as number | undefined,
            args.limit as number | undefined,
            args.expected_tree as string | undefined,
          ),
        );
      }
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
        if (args.discard === true) {
          const record = service.get(id);
          if (!record || record.parentSessionId !== parent.sessionId)
            throw new Error("Sub-agent not found: " + id);
          const target = {
            id,
            runId: record.runId,
            worktreePath: record.worktreePath,
            branch: record.branch,
          };
          const allowed =
            parent.permissionMode === "yolo"
              ? true
              : approve
                ? await approve({
                    tool: "discard_agent",
                    args: target,
                    risk: "Deletes the sub-agent worktree and branch, including uncommitted changes.",
                  })
                : false;
          if (allowed !== true)
            return reply({ discarded: false, reason: "Discard was denied" });
          const current = service.get(id);
          if (
            !current ||
            current.parentSessionId !== parent.sessionId ||
            current.runId !== target.runId ||
            current.worktreePath !== target.worktreePath ||
            current.branch !== target.branch
          )
            return reply({
              discarded: false,
              reason: "Sub-agent changed while awaiting approval; review again",
            });
          return reply(await service.cancel(parent.sessionId, id, true));
        }
        return reply(await service.cancel(parent.sessionId, id));
      }
      if (name === "merge_agent") {
        const id = requireString(args, "id");
        // Default deny: without an approver nothing is merged (except in explicit YOLO mode).
        return reply(
          await service.merge(parent.sessionId, id, () =>
            parent.permissionMode === "yolo"
              ? Promise.resolve(true)
              : approve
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
      const description = requireString(args, "description");
      const prompt = requireString(args, "prompt");
      const subagentType = requireString(args, "subagent_type");
      if (isInternalAitlRole(subagentType)) {
        throw new Error(
          `Agent type ${subagentType} is reserved for AITL Swarm orchestration and cannot be spawned via the agent tool`,
        );
      }
      const result = await service.spawn(parent, {
        description,
        prompt,
        subagent_type: subagentType,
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
