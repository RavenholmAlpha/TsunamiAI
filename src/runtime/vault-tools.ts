import type { ToolSchema } from "./providers.js";

/**
 * VAULT agent tooling: what the agent CAN call, what it is TOLD to call, and
 * how that behaviour is configured.
 *
 * Kept free of Node and Engine APIs so the registry, configuration parsing and
 * prompt generation are unit testable. The Engine extension source generator in
 * vault-tool-source.ts consumes this module.
 */

export type VaultToolName =
  | "vault_snapshot"
  | "vault_search"
  | "vault_commit"
  | "vault_claim_scope"
  | "vault_release_scope"
  | "vault_list_leases";

export const VAULT_TOOL_NAMES: readonly VaultToolName[] = [
  "vault_snapshot",
  "vault_search",
  "vault_commit",
  "vault_claim_scope",
  "vault_release_scope",
  "vault_list_leases",
];

export interface VaultToolSpec {
  name: VaultToolName;
  label: string;
  description: string;
  /** true when the tool writes collaboration state. */
  mutating: boolean;
  parameters: ToolSchema["parameters"];
}

/** Declarations Engine registers, mirroring the embedded Vault service contracts. */
export const VAULT_TOOL_SPECS: readonly VaultToolSpec[] = [
  {
    name: "vault_snapshot",
    label: "Vault snapshot",
    description:
      "Read the current shared collaboration snapshot for this task: active scopes, recent commits and open questions from other agents. Call this before planning work that may overlap another agent.",
    mutating: false,
    parameters: {
      type: "object",
      properties: {
        scopes: {
          type: "array",
          items: { type: "string" },
          description: "Optional scope filter, such as a file or module path.",
        },
      },
      required: [],
    },
  },
  {
    name: "vault_search",
    description:
      "Full-text search prior commits and artifacts recorded in Vault for this task. Use it to recover earlier decisions instead of repeating work.",
    label: "Vault search",
    mutating: false,
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Free text query." },
        type: {
          type: "string",
          enum: ["commit", "artifact"],
          description: "Restrict results to commits or artifacts.",
        },
        limit: { type: "number", description: "Maximum results to return." },
      },
      required: ["query"],
    },
  },
  {
    name: "vault_commit",
    label: "Vault commit",
    description:
      "Record a traceable result in Vault: what changed, which scopes it touched, remaining risks and next actions. Call this when a meaningful unit of work is complete.",
    mutating: true,
    parameters: {
      type: "object",
      properties: {
        summary: { type: "string", description: "What was done." },
        scopes: {
          type: "array",
          items: { type: "string" },
          description: "Scopes this result touched.",
        },
        risks: { type: "array", items: { type: "string" } },
        next_actions: { type: "array", items: { type: "string" } },
        artifact: {
          type: "string",
          description: "Optional evidence body, such as a diff or test output.",
        },
        artifact_kind: {
          type: "string",
          description: "Artifact kind, for example diff, log or note.",
        },
      },
      required: ["summary"],
    },
  },
  {
    name: "vault_claim_scope",
    label: "Vault claim scope",
    description:
      "Claim an exclusive lease on a scope (a file, directory or module) before modifying it, so parallel agents do not collide. Reports conflicts when another run already holds it.",
    mutating: true,
    parameters: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          description: "Scope identifier, usually a repository-relative path.",
        },
        scope_kind: {
          type: "string",
          description: "Optional scope kind, for example file or module.",
        },
        ttl_seconds: {
          type: "number",
          description: "Lease lifetime in seconds.",
        },
      },
      required: ["scope"],
    },
  },
  {
    name: "vault_release_scope",
    label: "Vault release scope",
    description:
      "Release a scope lease once the work on it is finished, so other agents can proceed without waiting for the TTL.",
    mutating: true,
    parameters: {
      type: "object",
      properties: {
        lease_id: {
          type: "string",
          description: "Lease id returned by vault_claim_scope.",
        },
      },
      required: ["lease_id"],
    },
  },
  {
    name: "vault_list_leases",
    label: "Vault list leases",
    description:
      "List the scope leases currently held for this task, including the runs that hold them.",
    mutating: false,
    parameters: { type: "object", properties: {}, required: [] },
  },
];

/** User-facing policy for how the agent may use VAULT. */
export interface VaultToolsConfig {
  /** Master switch: when false no Vault tool is registered at all. */
  enabled: boolean;
  /** Per-tool availability. A missing entry means the default applies. */
  tools: Record<VaultToolName, boolean>;
  /** Append usage guidance to the system prompt so the agent actually calls. */
  promptGuidance: boolean;
  /** Default lease TTL when the agent does not pass one. */
  defaultTtlSeconds: number;
  /** Upper bound applied to vault_search results. */
  maxSearchResults: number;
  /** Require approval for mutating Vault calls under the ask permission mode. */
  approveMutations: boolean;
}

export const DEFAULT_VAULT_TOOLS_CONFIG: VaultToolsConfig = {
  enabled: true,
  tools: {
    vault_snapshot: true,
    vault_search: true,
    vault_commit: true,
    vault_claim_scope: true,
    vault_release_scope: true,
    vault_list_leases: true,
  },
  promptGuidance: true,
  defaultTtlSeconds: 900,
  maxSearchResults: 10,
  approveMutations: true,
};

const MIN_TTL_SECONDS = 30;
const MAX_TTL_SECONDS = 86_400;
const MAX_SEARCH_RESULTS = 50;

function clampInteger(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parse a stored configuration. Settings are persisted as a JSON string, and a
 * malformed or partial value must degrade to the documented defaults rather
 * than disabling collaboration silently.
 */
export function parseVaultToolsConfig(raw: unknown): VaultToolsConfig {
  let source: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return { ...DEFAULT_VAULT_TOOLS_CONFIG };
    try {
      source = JSON.parse(trimmed);
    } catch {
      return { ...DEFAULT_VAULT_TOOLS_CONFIG };
    }
  }
  if (!isRecord(source)) return { ...DEFAULT_VAULT_TOOLS_CONFIG };
  const toolsSource = isRecord(source.tools) ? source.tools : {};
  const tools = {} as Record<VaultToolName, boolean>;
  for (const name of VAULT_TOOL_NAMES) {
    const value = toolsSource[name];
    tools[name] =
      typeof value === "boolean"
        ? value
        : DEFAULT_VAULT_TOOLS_CONFIG.tools[name];
  }
  return {
    enabled:
      typeof source.enabled === "boolean"
        ? source.enabled
        : DEFAULT_VAULT_TOOLS_CONFIG.enabled,
    tools,
    promptGuidance:
      typeof source.promptGuidance === "boolean"
        ? source.promptGuidance
        : DEFAULT_VAULT_TOOLS_CONFIG.promptGuidance,
    defaultTtlSeconds: clampInteger(
      source.defaultTtlSeconds,
      DEFAULT_VAULT_TOOLS_CONFIG.defaultTtlSeconds,
      MIN_TTL_SECONDS,
      MAX_TTL_SECONDS,
    ),
    maxSearchResults: clampInteger(
      source.maxSearchResults,
      DEFAULT_VAULT_TOOLS_CONFIG.maxSearchResults,
      1,
      MAX_SEARCH_RESULTS,
    ),
    approveMutations:
      typeof source.approveMutations === "boolean"
        ? source.approveMutations
        : DEFAULT_VAULT_TOOLS_CONFIG.approveMutations,
  };
}

/** Serialize for the settings store. */
export function serializeVaultToolsConfig(config: VaultToolsConfig): string {
  return JSON.stringify(config);
}

/** Specs the agent may call under this configuration. */
export function enabledVaultTools(config: VaultToolsConfig): VaultToolSpec[] {
  if (!config.enabled) return [];
  return VAULT_TOOL_SPECS.filter((spec) => config.tools[spec.name]);
}

/** Mutating Vault tools that the permission policy should gate. */
export function mutatingVaultTools(config: VaultToolsConfig): VaultToolName[] {
  if (!config.approveMutations) return [];
  return enabledVaultTools(config)
    .filter((spec) => spec.mutating)
    .map((spec) => spec.name);
}

/**
 * Usage guidance appended to the system prompt. Registering a tool only makes
 * it callable; models reliably reach for collaboration state only when the
 * prompt states when to call it.
 */
export function vaultToolsPrompt(config: VaultToolsConfig): string {
  const specs = enabledVaultTools(config);
  if (!config.promptGuidance || specs.length === 0) return "";
  const available = new Set(specs.map((spec) => spec.name));
  const rules: string[] = [];
  if (available.has("vault_snapshot"))
    rules.push(
      "Call vault_snapshot before you plan changes, so you inherit other agents' active scopes and recent results instead of guessing.",
    );
  if (available.has("vault_search"))
    rules.push(
      "Call vault_search before re-deriving a decision that an earlier run may already have recorded.",
    );
  if (available.has("vault_claim_scope"))
    rules.push(
      "Call vault_claim_scope for each file or module you are about to modify. If it reports a conflict, do not edit that scope: report the conflict instead.",
    );
  if (available.has("vault_release_scope"))
    rules.push(
      "Call vault_release_scope as soon as you finish with a scope you claimed.",
    );
  if (available.has("vault_commit"))
    rules.push(
      "Call vault_commit when a meaningful unit of work is complete, with the scopes you touched and any remaining risks, so the next agent can verify your evidence.",
    );
  if (available.has("vault_list_leases"))
    rules.push(
      "Call vault_list_leases when you need to know which scopes are currently held.",
    );
  return [
    "VAULT collaboration state is available through the vault_* tools. It is the shared, traceable memory across agents and runs.",
    ...rules.map((rule) => "- " + rule),
  ].join("\n");
}
