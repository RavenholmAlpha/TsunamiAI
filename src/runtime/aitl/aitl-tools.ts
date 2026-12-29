import type {
  AitlImmunizationScope,
  AitlRoleName,
  AitlTier,
} from "../../shared/aitl-contracts.js";
import type { McpAgentToolProvider } from "../mcp-tool-source.js";
import { normalizeContractSpec } from "./contracts-compiler.js";
import type { AitlSupervisorService } from "./supervisor.js";
import { normalizeWitnessInput } from "./witness-verifier.js";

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
    ? value
        .map((v) => (typeof v === "string" ? v.trim() : ""))
        .filter((v) => v.length > 0)
    : [];
}

function parseJsonIfString(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return value;
    }
  }
  return value;
}

function normalizePinnedContractsArg(
  raw: unknown,
  supervisor: AitlSupervisorService,
  runId: string,
): Record<string, number> {
  const parsed = parseJsonIfString(raw);
  const out: Record<string, number> = {};
  if (typeof parsed === "string" && parsed.trim()) {
    const cid = parsed.trim();
    out[cid] = supervisor.store.getContract(runId, cid)?.version ?? 1;
    return out;
  }
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (typeof item === "string" && item.trim()) {
        const cid = item.trim();
        out[cid] = supervisor.store.getContract(runId, cid)?.version ?? 1;
      } else if (item && typeof item === "object" && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>;
        const cid = String(
          rec.contractId ?? rec.contract_id ?? rec.id ?? "",
        ).trim();
        if (!cid) continue;
        const ver = Number(rec.version);
        out[cid] =
          Number.isSafeInteger(ver) && ver >= 1
            ? ver
            : (supervisor.store.getContract(runId, cid)?.version ?? 1);
      }
    }
    return out;
  }
  if (parsed && typeof parsed === "object") {
    for (const [key, val] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      const cid = key.trim();
      if (!cid) continue;
      const ver = Number(val);
      out[cid] =
        Number.isSafeInteger(ver) && ver >= 1
          ? ver
          : (supervisor.store.getContract(runId, cid)?.version ?? 1);
    }
  }
  return out;
}

function normalizeUsesFieldsArg(raw: unknown): Record<string, string[]> {
  const parsed = parseJsonIfString(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {};
  }
  const out: Record<string, string[]> = {};
  for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
    const cid = key.trim();
    if (!cid) continue;
    out[cid] = strArr(parseJsonIfString(val));
  }
  return out;
}

const VALID_IMMUNIZATION_SCOPES = new Set<AitlImmunizationScope>([
  "TASK_LOCAL",
  "TEAM_INVARIANT",
  "REPO_GLOBAL",
]);

const CONTRACT_SPEC_JSON_SCHEMA = {
  type: "object",
  description:
    "Contract spec. Include domain ('code' | 'sci'), schemaText (human-readable summary), plus code fields (requiredFields, optionalFields, fieldTypes, exports, endpoints) or sciSpec ({ metricSignature, fourierConvention, variableDomains, symbols: { sym: { dimension, unit, domain } }, dimensionalEquations: [{ name, expression, expectedDimension }], asymptoticLimits: [{ expression, variable, point, expected, tolerance }], identities: [{ lhs, rhs, domain }], surrogateExpression, referenceAnchors }).",
  properties: {
    domain: { type: "string", enum: ["code", "sci"] },
    schemaText: { type: "string" },
    requiredFields: { type: "array", items: { type: "string" } },
    optionalFields: { type: "array", items: { type: "string" } },
    fieldTypes: {
      type: "object",
      additionalProperties: { type: "string" },
    },
    exports: { type: "array", items: { type: "string" } },
    endpoints: {
      type: "array",
      items: {
        type: "object",
        properties: {
          method: { type: "string" },
          path: { type: "string" },
          requestFields: { type: "array", items: { type: "string" } },
          responseFields: { type: "array", items: { type: "string" } },
        },
        required: ["method", "path"],
      },
    },
    sciSpec: {
      type: "object",
      properties: {
        metricSignature: { type: "string" },
        fourierConvention: { type: "string" },
        variableDomains: {
          type: "object",
          additionalProperties: { type: "string" },
        },
        symbols: {
          type: "object",
          additionalProperties: {
            type: "object",
            properties: {
              dimension: { type: "string" },
              unit: { type: "string" },
              domain: { type: "string" },
              description: { type: "string" },
            },
          },
        },
        dimensionalEquations: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              expression: { type: "string" },
              expectedDimension: { type: "string" },
            },
            required: ["name", "expression", "expectedDimension"],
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
              tolerance: { type: "number" },
            },
            required: ["expression", "variable", "point", "expected"],
          },
        },
        identities: {
          type: "array",
          items: {
            type: "object",
            properties: {
              lhs: { type: "string" },
              rhs: { type: "string" },
              domain: { type: "string" },
            },
            required: ["lhs", "rhs"],
          },
        },
        surrogateExpression: { type: "string" },
        referenceAnchors: { type: "array", items: { type: "string" } },
      },
    },
  },
};

const PINNED_CONTRACTS_JSON_SCHEMA = {
  type: "object",
  description:
    'Map of contractId -> pinned positive integer version, e.g. { "AuthDTO": 1 }.',
  additionalProperties: { type: "integer" },
};

const USES_FIELDS_JSON_SCHEMA = {
  type: "object",
  description:
    'Map of contractId -> array of field/symbol names consumed by this task, e.g. { "AuthDTO": ["token", "userId"] }.',
  additionalProperties: {
    type: "array",
    items: { type: "string" },
  },
};

const WITNESS_JSON_SCHEMA = {
  type: "object",
  description:
    "Structured L1 counterexample witness verified deterministically by Host (FPR_L1 = 0).",
  properties: {
    type: {
      type: "string",
      enum: [
        "CONTRACT_AST_CLASH",
        "LAYER_IMPORT_VIOLATION",
        "ACTION_ERROR_CYCLE",
      ],
    },
    targetPath: {
      type: "string",
      description:
        "Workspace-relative path to the file exhibiting the violation (required for CONTRACT_AST_CLASH and LAYER_IMPORT_VIOLATION).",
    },
    contractId: { type: "string" },
    symbolOrField: { type: "string" },
    expected: { type: "string" },
    observed: { type: "string" },
    forbiddenImport: { type: "string" },
    unverifiedCitationId: { type: "string" },
    errorFingerprints: { type: "array", items: { type: "string" } },
    summary: { type: "string" },
  },
  required: ["type", "summary"],
};

const REDECOMPOSE_CHILDREN_JSON_SCHEMA = {
  type: "array",
  description:
    "Replacement child subtasks replacing the circuit-broken parent task.",
  items: {
    type: "object",
    properties: {
      task_id: { type: "string" },
      title: { type: "string" },
      prompt: { type: "string" },
      allow_paths: { type: "array", items: { type: "string" } },
      depends_on: { type: "array", items: { type: "string" } },
      forbidden_import_patterns: { type: "array", items: { type: "string" } },
      pinned_contracts: PINNED_CONTRACTS_JSON_SCHEMA,
      uses_fields: USES_FIELDS_JSON_SCHEMA,
      verify_cmd: { type: "string" },
      verify_sci_contracts: { type: "array", items: { type: "string" } },
    },
    required: ["title", "prompt", "allow_paths"],
  },
};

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
                spec: CONTRACT_SPEC_JSON_SCHEMA,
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
                forbidden_import_patterns: {
                  type: "array",
                  items: { type: "string" },
                  description:
                    "Cross-layer import prefixes forbidden in this team's files (enforced by L1 LAYER_IMPORT_VIOLATION verifier).",
                },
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
                children: REDECOMPOSE_CHILDREN_JSON_SCHEMA,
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
                forbidden_import_patterns: {
                  type: "array",
                  items: { type: "string" },
                },
                pinned_contracts: PINNED_CONTRACTS_JSON_SCHEMA,
                uses_fields: USES_FIELDS_JSON_SCHEMA,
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
                witness: WITNESS_JSON_SCHEMA,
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
                proposed_spec: CONTRACT_SPEC_JSON_SCHEMA,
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
          const parsedSpec = parseJsonIfString(args.spec);
          if (
            !parsedSpec ||
            (typeof parsedSpec !== "object" && typeof parsedSpec !== "string")
          ) {
            throw new Error("spec object is required");
          }
          const run = supervisor.store.getRun(binding.runId);
          const spec = normalizeContractSpec(parsedSpec, run?.domain ?? "code");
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
          const rfcId = reqStr(args, "rfc_id");
          const rfc = supervisor.store.getRfc(rfcId);
          if (!rfc || rfc.runId !== binding.runId) {
            throw new Error(
              `RFC '${rfcId}' does not belong to run ${binding.runId}`,
            );
          }
          return reply(
            await supervisor.decideRfc({
              rfcId,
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
          const forbiddenRaw =
            args.forbidden_import_patterns ?? args.forbiddenImportPatterns;
          const team = await supervisor.createTeam({
            runId: binding.runId,
            teamId: optStr(args, "team_id"),
            name: reqStr(args, "name"),
            territoryGlobs: strArr(args.territory_globs),
            sharedManifests: strArr(args.shared_manifests),
            ...(forbiddenRaw !== undefined
              ? { forbiddenImportPatterns: strArr(forbiddenRaw) }
              : {}),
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
            supervisor.setTeamStatus(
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
          const parsedChildren = parseJsonIfString(args.children);
          if (!Array.isArray(parsedChildren) || parsedChildren.length === 0) {
            throw new Error(
              "children must be a non-empty array of subtask objects",
            );
          }
          const children = parsedChildren.map((rawChild, idx) => {
            if (
              !rawChild ||
              typeof rawChild !== "object" ||
              Array.isArray(rawChild)
            ) {
              throw new Error(
                `children[${idx}] must be an object with title, prompt, and allow_paths`,
              );
            }
            const c = rawChild as Record<string, unknown>;
            const pinnedRaw = c.pinned_contracts ?? c.pinnedContracts;
            const usesRaw = c.uses_fields ?? c.usesFields;
            return {
              taskId: optStr(c, "task_id") ?? optStr(c, "taskId"),
              title: reqStr(c, "title"),
              prompt: reqStr(c, "prompt"),
              allowPaths: strArr(c.allow_paths ?? c.allowPaths),
              dependsOn: strArr(c.depends_on ?? c.dependsOn),
              ...(c.forbidden_import_patterns !== undefined ||
              c.forbiddenImportPatterns !== undefined
                ? {
                    forbiddenImportPatterns: strArr(
                      c.forbidden_import_patterns ?? c.forbiddenImportPatterns,
                    ),
                  }
                : {}),
              ...(pinnedRaw !== undefined
                ? {
                    pinnedContracts: normalizePinnedContractsArg(
                      pinnedRaw,
                      supervisor,
                      binding.runId,
                    ),
                  }
                : {}),
              ...(usesRaw !== undefined
                ? { usesFields: normalizeUsesFieldsArg(usesRaw) }
                : {}),
              verifyCmd: optStr(c, "verify_cmd") ?? optStr(c, "verifyCmd"),
              verifySciContracts: strArr(
                c.verify_sci_contracts ?? c.verifySciContracts,
              ),
            };
          });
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
          const task = supervisor.createTask({
            runId: binding.runId,
            teamId,
            taskId: optStr(args, "task_id") ?? optStr(args, "taskId"),
            title: reqStr(args, "title"),
            prompt: reqStr(args, "prompt"),
            allowPaths: strArr(args.allow_paths ?? args.allowPaths),
            dependsOn: strArr(args.depends_on ?? args.dependsOn),
            forbiddenImportPatterns: strArr(
              args.forbidden_import_patterns ?? args.forbiddenImportPatterns,
            ),
            pinnedContracts: normalizePinnedContractsArg(
              args.pinned_contracts ?? args.pinnedContracts,
              supervisor,
              binding.runId,
            ),
            usesFields: normalizeUsesFieldsArg(
              args.uses_fields ?? args.usesFields,
            ),
            verifyCmd: optStr(args, "verify_cmd") ?? optStr(args, "verifyCmd"),
            verifySciContracts: strArr(
              args.verify_sci_contracts ?? args.verifySciContracts,
            ),
          });
          return reply(task);
        }
        if (action === "add_immunization") {
          const rawScope = optStr(args, "scope") as
            | AitlImmunizationScope
            | undefined;
          const scope: AitlImmunizationScope =
            rawScope && VALID_IMMUNIZATION_SCOPES.has(rawScope)
              ? rawScope
              : "TEAM_INVARIANT";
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
          const witness = normalizeWitnessInput(
            parseJsonIfString(args.witness),
          );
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
          if (rfcId) {
            const rfc = supervisor.store.getRfc(rfcId);
            if (!rfc || rfc.runId !== binding.runId) {
              throw new Error(
                `RFC '${rfcId}' does not belong to run ${binding.runId}`,
              );
            }
            return reply(rfc);
          }
          return reply(supervisor.store.listRfcs(binding.runId));
        }
        if (action === "propose") {
          const contractId = reqStr(args, "contract_id");
          const parsedProposed = parseJsonIfString(
            args.proposed_spec ?? args.proposedSpec,
          );
          if (
            !parsedProposed ||
            (typeof parsedProposed !== "object" &&
              typeof parsedProposed !== "string")
          ) {
            throw new Error("proposed_spec object is required");
          }
          const current = supervisor.store.getContract(
            binding.runId,
            contractId,
          );
          const run = supervisor.store.getRun(binding.runId);
          const proposedSpec = normalizeContractSpec(
            parsedProposed,
            current?.domain ?? run?.domain ?? "code",
          );
          const baseVersion = Number(args.base_version ?? args.baseVersion);
          if (!Number.isSafeInteger(baseVersion) || baseVersion < 1) {
            throw new Error("base_version must be a positive integer");
          }
          return reply(
            supervisor.proposeContractRfc({
              runId: binding.runId,
              contractId,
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
            supervisor.registerManifestIntent({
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
