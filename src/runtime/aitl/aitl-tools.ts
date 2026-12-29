import type {
  AitlContractSpec,
  AitlImmunizationScope,
  AitlRoleName,
  AitlTier,
  AitlWitness,
} from "../../shared/aitl-contracts.js";
import type { McpAgentToolProvider } from "../mcp-tool-source.js";
import type { AitlSupervisorService } from "./supervisor.js";

/**
 * Tier-Restricted AITL Blackboard Tool Provider (Strict Depth 0 / 1 / 2 RBAC).
 *
 * - Depth 0 (Chief):      aitl_contract, aitl_team, aitl_escalation
 * - Depth 1 (Team Lead):  aitl_board, aitl_worker, aitl_rfc
 * - Depth 2 (Worker):     aitl_task, aitl_reg_intent
 *
 * SECURITY INVARIANT: Human-override RPCs (aitlHumanPreempt, aitlHumanTeamControl,
 * aitlHumanResolveBreaker, aitlHumanDecideRfc) are NEVER exposed here.
 */

export const AITL_CHIEF_TOOLS = [
  "aitl_contract",
  "aitl_team",
  "aitl_escalation",
] as const;

export const AITL_TEAM_LEAD_TOOLS = [
  "aitl_board",
  "aitl_worker",
  "aitl_rfc",
] as const;

export const AITL_WORKER_TOOLS = ["aitl_task", "aitl_reg_intent"] as const;

export interface AitlToolBinding {
  runId: string;
  tier: AitlTier;
  role: AitlRoleName;
  teamId?: string;
  taskId?: string;
  attempt?: number;
}

function reqStr(args: Record<string, unknown>, key: string): string {
  const val = args[key];
  if (typeof val !== "string" || !val.trim()) {
    throw new Error(`${key} is required`);
  }
  return val.trim();
}

function optStr(
  args: Record<string, unknown>,
  key: string,
): string | undefined {
  const val = args[key];
  return typeof val === "string" && val.trim() ? val.trim() : undefined;
}

function strArr(value: unknown): string[] {
  if (typeof value === "string" && value.trim()) return [value.trim()];
  return Array.isArray(value)
    ? value.filter(
        (v): v is string => typeof v === "string" && v.trim().length > 0,
      )
    : [];
}

function reply(payload: unknown) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

export function createAitlToolProvider(
  supervisor: AitlSupervisorService,
  binding: AitlToolBinding,
): McpAgentToolProvider {
  const allowedByTier: readonly string[] =
    binding.tier === 0
      ? AITL_CHIEF_TOOLS
      : binding.tier === 1
        ? AITL_TEAM_LEAD_TOOLS
        : AITL_WORKER_TOOLS;

  return {
    async listTools() {
      if (binding.tier === 0) {
        return [
          {
            name: "aitl_contract",
            description:
              "Depth-0 Chief tool: publish or inspect Layer-1 Global Contracts (code or Sci) and decide CAS-RFC proposals.",
            parameters: {
              type: "object",
              properties: {
                action: {
                  type: "string",
                  enum: [
                    "publish",
                    "list",
                    "inspect",
                    "approve_rfc",
                    "reject_rfc",
                  ],
                },
                contract_id: { type: "string" },
                producer_team: { type: "string" },
                consumer_teams: { type: "array", items: { type: "string" } },
                spec: {
                  type: "object",
                  description:
                    "Contract spec. Include domain ('code' | 'sci'), schemaText (human-readable summary), plus code fields (requiredFields, optionalFields, fieldTypes, exports) or sciSpec ({ metricSignature, fourierConvention, symbols: { sym: { dimension, unit, domain } }, dimensionalEquations: [{ name, expression, expectedDimension }], asymptoticLimits: [{ expression, variable, point, expected }], identities: [{ lhs, rhs }], surrogateExpression }).",
                  properties: {
                    domain: { type: "string", enum: ["code", "sci"] },
                    schemaText: { type: "string" },
                    requiredFields: {
                      type: "array",
                      items: { type: "string" },
                    },
                    optionalFields: {
                      type: "array",
                      items: { type: "string" },
                    },
                    fieldTypes: { type: "object" },
                    exports: { type: "array", items: { type: "string" } },
                    sciSpec: {
                      type: "object",
                      properties: {
                        metricSignature: { type: "string" },
                        fourierConvention: { type: "string" },
                        symbols: { type: "object" },
                        dimensionalEquations: {
                          type: "array",
                          items: {
                            type: "object",
                            properties: {
                              name: { type: "string" },
                              expression: { type: "string" },
                              expectedDimension: { type: "string" },
                            },
                          },
                        },
                        asymptoticLimits: {
                          type: "array",
                          items: {
                            type: "object",
                            properties: {
                              expression: { type: "string" },
                              variable: { type: "string" },
                              point: { type: "string" },
                              expected: { type: "string" },
                            },
                          },
                        },
                        identities: {
                          type: "array",
                          items: {
                            type: "object",
                            properties: {
                              lhs: { type: "string" },
                              rhs: { type: "string" },
                            },
                          },
                        },
                        surrogateExpression: { type: "string" },
                      },
                    },
                  },
                },
                rfc_id: { type: "string" },
              },
              required: ["action"],
            },
          },
          {
            name: "aitl_team",
            description:
              "Depth-0 Chief tool: create teams, wake Team Leads (dispatch_lead), inspect O(1) progress digests p_g, or pause/resume teams.",
            parameters: {
              type: "object",
              properties: {
                action: {
                  type: "string",
                  enum: [
                    "create",
                    "list",
                    "summary",
                    "dispatch_lead",
                    "pause",
                    "resume",
                  ],
                },
                team_id: { type: "string" },
                name: { type: "string" },
                instructions: { type: "string" },
                territory_globs: { type: "array", items: { type: "string" } },
                shared_manifests: { type: "array", items: { type: "string" } },
                isolation: {
                  type: "string",
                  enum: ["leased", "team-worktree"],
                },
              },
              required: ["action"],
            },
          },
          {
            name: "aitl_escalation",
            description:
              "Depth-0 Chief tool: inspect circuit-broken tasks, perform at-most-once redecomposition (d < D_max), or escalate to human HITL.",
            parameters: {
              type: "object",
              properties: {
                action: {
                  type: "string",
                  enum: ["list", "redecompose", "request_hitl"],
                },
                task_id: { type: "string" },
                children: { type: "array", items: { type: "object" } },
                reason: { type: "string" },
              },
              required: ["action"],
            },
          },
        ];
      }

      if (binding.tier === 1) {
        return [
          {
            name: "aitl_board",
            description:
              "Depth-1 Team Lead tool: inspect team DAG board, create/list subtasks within team territory, or record immunization rules.",
            parameters: {
              type: "object",
              properties: {
                action: {
                  type: "string",
                  enum: [
                    "status",
                    "create_task",
                    "list_tasks",
                    "add_immunization",
                  ],
                },
                task_id: { type: "string" },
                title: { type: "string" },
                prompt: { type: "string" },
                allow_paths: { type: "array", items: { type: "string" } },
                depends_on: { type: "array", items: { type: "string" } },
                pinned_contracts: { type: "object" },
                uses_fields: { type: "object" },
                verify_cmd: { type: "string" },
                verify_sci_contracts: {
                  type: "array",
                  items: { type: "string" },
                },
                scope: {
                  type: "string",
                  enum: ["TASK_LOCAL", "TEAM_INVARIANT", "REPO_GLOBAL"],
                },
                category: { type: "string" },
                rule_text: { type: "string" },
              },
              required: ["action"],
            },
          },
          {
            name: "aitl_worker",
            description:
              "Depth-1 Team Lead tool: dispatch a leaf worker, inspect attempt CoW diff, execute witness-gated L1 preemption, or verify L2 submission.",
            parameters: {
              type: "object",
              properties: {
                action: {
                  type: "string",
                  enum: ["dispatch", "get_diff", "preempt", "verify_submit"],
                },
                task_id: { type: "string" },
                witness: { type: "object" },
                fix_guidance: { type: "string" },
                summary: { type: "string" },
              },
              required: ["action", "task_id"],
            },
          },
          {
            name: "aitl_rfc",
            description:
              "Depth-1 Team Lead tool: propose a versioned CAS-RFC against a Layer-1 Global Contract or check RFC status.",
            parameters: {
              type: "object",
              properties: {
                action: { type: "string", enum: ["propose", "status"] },
                contract_id: { type: "string" },
                base_version: { type: "number" },
                reason: { type: "string" },
                proposed_spec: { type: "object" },
                rfc_id: { type: "string" },
              },
              required: ["action"],
            },
          },
        ];
      }

      // Depth 2: Leaf Worker
      return [
        {
          name: "aitl_task",
          description:
            "Depth-2 Worker tool: inspect task & pinned contracts, emit checkpoint, submit completed task for L2 verification, or report blocker.",
          parameters: {
            type: "object",
            properties: {
              action: {
                type: "string",
                enum: ["status", "checkpoint", "submit", "report_blocker"],
              },
              summary: { type: "string" },
              reason: { type: "string" },
            },
            required: ["action"],
          },
        },
        {
          name: "aitl_reg_intent",
          description:
            "Depth-2 Worker CRDT tool: register a commutative declaration into a declared shared manifest (barrel/router/registry). Synthesized deterministically on L2 commit.",
          parameters: {
            type: "object",
            properties: {
              action: { type: "string", enum: ["register", "list"] },
              manifest_path: { type: "string" },
              symbol_key: { type: "string" },
              declaration: { type: "string" },
            },
            required: ["action"],
          },
        },
      ];
    },

    async callTool(name, args) {
      if (!allowedByTier.includes(name)) {
        throw new Error(
          `AITL_RBAC_DENIED: Depth-${binding.tier} (${binding.role}) cannot invoke tool '${name}'`,
        );
      }

      // ── Depth 0: Chief Orchestrator ──
      if (name === "aitl_contract") {
        const action = reqStr(args, "action");
        if (action === "list") {
          return reply(supervisor.store.listContracts(binding.runId));
        }
        if (action === "inspect") {
          const c = supervisor.store.getContract(
            binding.runId,
            reqStr(args, "contract_id"),
          );
          if (!c) throw new Error("Contract not found");
          return reply(c);
        }
        if (action === "publish") {
          const spec = args.spec as AitlContractSpec | undefined;
          if (!spec || typeof spec !== "object") {
            throw new Error("spec object is required");
          }
          const published = supervisor.publishContract({
            runId: binding.runId,
            contractId: reqStr(args, "contract_id"),
            producerTeam: reqStr(args, "producer_team"),
            consumerTeams: strArr(args.consumer_teams),
            spec,
          });
          return reply(published);
        }
        if (action === "approve_rfc" || action === "reject_rfc") {
          return reply(
            await supervisor.decideRfc({
              rfcId: reqStr(args, "rfc_id"),
              approve: action === "approve_rfc",
            }),
          );
        }
        throw new Error(`Unsupported aitl_contract action: ${action}`);
      }

      if (name === "aitl_team") {
        const action = reqStr(args, "action");
        if (action === "list" || action === "summary") {
          return reply(supervisor.store.buildChiefDigest(binding.runId));
        }
        if (action === "create") {
          const team = await supervisor.createTeam({
            runId: binding.runId,
            teamId: optStr(args, "team_id"),
            name: reqStr(args, "name"),
            territoryGlobs: strArr(args.territory_globs),
            sharedManifests: strArr(args.shared_manifests),
            isolation:
              args.isolation === "team-worktree" ? "team-worktree" : "leased",
          });
          return reply(team);
        }
        if (action === "dispatch_lead") {
          return reply(
            supervisor.launchTeamLead(
              binding.runId,
              reqStr(args, "team_id"),
              optStr(args, "instructions"),
            ),
          );
        }
        if (action === "pause" || action === "resume") {
          return reply(
            supervisor.store.updateTeamStatus(
              binding.runId,
              reqStr(args, "team_id"),
              action === "pause" ? "paused" : "active",
            ),
          );
        }
        throw new Error(`Unsupported aitl_team action: ${action}`);
      }

      if (name === "aitl_escalation") {
        const action = reqStr(args, "action");
        if (action === "list") {
          return reply(supervisor.store.buildChiefDigest(binding.runId));
        }
        if (action === "redecompose") {
          const rawChildren = Array.isArray(args.children)
            ? (args.children as Array<Record<string, unknown>>)
            : [];
          const children = rawChildren.map((c) => ({
            taskId: optStr(c, "task_id"),
            title: reqStr(c, "title"),
            prompt: reqStr(c, "prompt"),
            allowPaths: strArr(c.allow_paths),
            dependsOn: strArr(c.depends_on),
            verifyCmd: optStr(c, "verify_cmd"),
          }));
          return reply(
            supervisor.redecomposeTask({
              runId: binding.runId,
              parentTaskId: reqStr(args, "task_id"),
              children,
              humanOverride: false,
            }),
          );
        }
        if (action === "request_hitl") {
          return reply(
            supervisor.escalateToHitl(
              binding.runId,
              reqStr(args, "reason"),
              optStr(args, "task_id"),
            ),
          );
        }
        throw new Error(`Unsupported aitl_escalation action: ${action}`);
      }

      // ── Depth 1: Team Lead ──
      if (name === "aitl_board") {
        const teamId = binding.teamId;
        if (!teamId) throw new Error("Team Lead binding missing teamId");
        const action = reqStr(args, "action");
        if (action === "status" || action === "list_tasks") {
          return reply({
            team: supervisor.store.getTeam(binding.runId, teamId),
            tasks: supervisor.store.listTasks(binding.runId, teamId),
            leases: supervisor.store
              .listActiveLeases(binding.runId)
              .filter((l) => l.teamId === teamId),
            immunization: supervisor.store.listImmunizationRules(
              binding.runId,
              { teamId },
            ),
          });
        }
        if (action === "create_task") {
          const task = supervisor.store.createTask({
            runId: binding.runId,
            teamId,
            taskId: optStr(args, "task_id"),
            title: reqStr(args, "title"),
            prompt: reqStr(args, "prompt"),
            allowPaths: strArr(args.allow_paths),
            dependsOn: strArr(args.depends_on),
            pinnedContracts:
              args.pinned_contracts && typeof args.pinned_contracts === "object"
                ? (args.pinned_contracts as Record<string, number>)
                : {},
            usesFields:
              args.uses_fields && typeof args.uses_fields === "object"
                ? (args.uses_fields as Record<string, string[]>)
                : {},
            verifyCmd: optStr(args, "verify_cmd"),
            verifySciContracts: strArr(args.verify_sci_contracts),
          });
          return reply(task);
        }
        if (action === "add_immunization") {
          const scope = (optStr(args, "scope") ??
            "TEAM_INVARIANT") as AitlImmunizationScope;
          return reply(
            supervisor.addImmunizationRule({
              runId: binding.runId,
              scope,
              teamId,
              taskId: optStr(args, "task_id"),
              category: reqStr(args, "category"),
              ruleText: reqStr(args, "rule_text"),
            }),
          );
        }
        throw new Error(`Unsupported aitl_board action: ${action}`);
      }

      if (name === "aitl_worker") {
        const teamId = binding.teamId;
        if (!teamId) throw new Error("Team Lead binding missing teamId");
        const action = reqStr(args, "action");
        const taskId = reqStr(args, "task_id");
        const task = supervisor.store.getTask(binding.runId, taskId);
        if (!task || task.teamId !== teamId) {
          throw new Error(`Task ${taskId} does not belong to team ${teamId}`);
        }
        if (action === "get_diff") {
          return reply(supervisor.getTaskAttemptDiff(binding.runId, taskId));
        }
        if (action === "dispatch") {
          return reply(
            await supervisor.dispatchTaskWorker(binding.runId, taskId),
          );
        }
        if (action === "preempt") {
          const witness = args.witness as AitlWitness | undefined;
          if (!witness || typeof witness !== "object") {
            throw new Error(
              "AITL_L1_WITNESS_REQUIRED: L1 preemption requires a typed witness object",
            );
          }
          return reply(
            await supervisor.submitL1Preemption({
              runId: binding.runId,
              taskId,
              witness,
              fixGuidance: reqStr(args, "fix_guidance"),
            }),
          );
        }
        if (action === "verify_submit") {
          return reply(
            await supervisor.verifyAndCommitTask({
              runId: binding.runId,
              taskId,
              summary: optStr(args, "summary") ?? "Team Lead verification",
            }),
          );
        }
        throw new Error(`Unsupported aitl_worker action: ${action}`);
      }

      if (name === "aitl_rfc") {
        const teamId = binding.teamId;
        if (!teamId) throw new Error("Team Lead binding missing teamId");
        const action = reqStr(args, "action");
        if (action === "status") {
          const rfcId = optStr(args, "rfc_id");
          return reply(
            rfcId
              ? supervisor.store.getRfc(rfcId)
              : supervisor.store.listRfcs(binding.runId),
          );
        }
        if (action === "propose") {
          const proposedSpec = args.proposed_spec as
            | AitlContractSpec
            | undefined;
          if (!proposedSpec || typeof proposedSpec !== "object") {
            throw new Error("proposed_spec object is required");
          }
          const baseVersion = Number(args.base_version);
          if (!Number.isSafeInteger(baseVersion) || baseVersion < 1) {
            throw new Error("base_version must be a positive integer");
          }
          return reply(
            supervisor.proposeContractRfc({
              runId: binding.runId,
              contractId: reqStr(args, "contract_id"),
              proposerTeam: teamId,
              baseVersion,
              reason: reqStr(args, "reason"),
              proposedSpec,
            }),
          );
        }
        throw new Error(`Unsupported aitl_rfc action: ${action}`);
      }

      // ── Depth 2: Leaf Worker ──
      if (name === "aitl_task") {
        const taskId = binding.taskId;
        if (!taskId) throw new Error("Worker binding missing taskId");
        const action = reqStr(args, "action");
        if (action === "status") {
          const task = supervisor.store.getTask(binding.runId, taskId);
          return reply({
            task,
            contracts: supervisor.store.listContracts(binding.runId),
            immunization: supervisor.store.listImmunizationRules(
              binding.runId,
              { teamId: binding.teamId, taskId },
            ),
          });
        }
        if (action === "checkpoint") {
          return reply(
            supervisor.recordWorkerCheckpoint(
              binding.runId,
              taskId,
              optStr(args, "summary") ?? "checkpoint",
            ),
          );
        }
        if (action === "submit") {
          return reply(
            await supervisor.verifyAndCommitTask({
              runId: binding.runId,
              taskId,
              summary: optStr(args, "summary") ?? "Worker submission",
            }),
          );
        }
        if (action === "report_blocker") {
          return reply(
            await supervisor.reportWorkerBlocker(
              binding.runId,
              taskId,
              reqStr(args, "reason"),
            ),
          );
        }
        throw new Error(`Unsupported aitl_task action: ${action}`);
      }

      if (name === "aitl_reg_intent") {
        const taskId = binding.taskId;
        const teamId = binding.teamId;
        if (!taskId || !teamId) {
          throw new Error("Worker binding missing teamId/taskId");
        }
        const action = reqStr(args, "action");
        if (action === "list") {
          return reply(
            supervisor.store
              .listManifestIntents(binding.runId)
              .filter((i) => i.taskId === taskId),
          );
        }
        if (action === "register") {
          const task = supervisor.store.getTask(binding.runId, taskId);
          const attempt = task?.attempt ?? binding.attempt ?? 1;
          return reply(
            supervisor.store.bufferManifestIntent({
              runId: binding.runId,
              teamId,
              taskId,
              attempt,
              manifestPath: reqStr(args, "manifest_path"),
              symbolKey: reqStr(args, "symbol_key"),
              declaration: reqStr(args, "declaration"),
            }),
          );
        }
        throw new Error(`Unsupported aitl_reg_intent action: ${action}`);
      }

      throw new Error(`Unsupported AITL tool: ${name}`);
    },
  };
}
