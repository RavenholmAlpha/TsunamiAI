import type {
  EffectiveExecutionConfig,
  Goal,
  PermissionMode,
} from "../shared/contracts.js";
import { providerRevision } from "../shared/provider-revision.js";
import { requireExecutionMode } from "./execution-isolation.js";
import { sessionGoalId } from "./goal-budget.js";
import type { RuntimeStore } from "./store.js";
export const ABSOLUTE_BUDGET_LIMITS: Readonly<Goal["budget"]> = Object.freeze({
  steps: 10_000,
  tokens: 1_000_000_000,
  timeMs: 7 * 24 * 60 * 60_000,
  concurrency: 32,
});
export function validateBudget(
  value: unknown,
  defaults: Goal["budget"],
  ceiling?: Partial<Goal["budget"]>,
): Goal["budget"] {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw new Error(
      "INVALID_BUDGET: budget must be a plain object; monetary hard caps are unsupported",
    );
  const next = { ...defaults };
  for (const [key, amount] of Object.entries(value)) {
    if (!Object.hasOwn(ABSOLUTE_BUDGET_LIMITS, key))
      throw new Error(
        "INVALID_BUDGET: unknown budget field " +
          key +
          "; monetary hard caps are unsupported",
      );
    const name = key as keyof Goal["budget"];
    if (
      typeof amount !== "number" ||
      !Number.isSafeInteger(amount) ||
      amount <= 0 ||
      amount > ABSOLUTE_BUDGET_LIMITS[name]
    )
      throw new Error(
        "INVALID_BUDGET: " +
          key +
          " must be a positive safe integer <= " +
          ABSOLUTE_BUDGET_LIMITS[name],
      );
    next[name] = amount;
  }
  for (const key of Object.keys(next) as (keyof Goal["budget"])[]) {
    if (
      !Number.isSafeInteger(next[key]) ||
      next[key] <= 0 ||
      next[key] > ABSOLUTE_BUDGET_LIMITS[key]
    )
      throw new Error("INVALID_BUDGET: invalid effective " + key);
    if (ceiling?.[key] !== undefined && next[key] > ceiling[key]!)
      throw new Error(
        "PARENT_BUDGET_EXCEEDED: " + key + " must be <= " + ceiling[key],
      );
  }
  return next;
}
const ranks: Record<PermissionMode, number> = {
  ask: 0,
  auto: 1,
  full: 2,
  yolo: 3,
};
export function resolveExecutionConfig(
  store: RuntimeStore,
  projectId: string,
  request: {
    permissionMode?: unknown;
    providerId?: string;
    executionMode?: unknown;
    parentSessionId?: string;
    limits?: unknown;
  } = {},
): EffectiveExecutionConfig {
  const project = store.listProjects().find((p) => p.id === projectId);
  if (!project) throw new Error("Project not found");
  const parentSession = request.parentSessionId
    ? store.getSession(request.parentSessionId)
    : undefined;
  if (request.parentSessionId && !parentSession)
    throw new Error("Parent session not found");
  const policyChain = store.projectPolicyChain(projectId);
  if (
    parentSession &&
    !policyChain.some((policy) => policy.id === parentSession.projectId)
  )
    throw new Error(
      "Parent session does not belong to this project or its trusted worker lineage",
    );
  const parentRun = parentSession
    ? (store.db
        .prepare(
          "SELECT id FROM runs WHERE session_id = ? ORDER BY rowid DESC LIMIT 1",
        )
        .get(parentSession.id) as { id: string } | undefined)
    : undefined;
  const parent = parentRun
    ? publicEffectiveConfig(store.getRunConfig(parentRun.id)?.effectiveConfig)
    : undefined;
  const parentProject = parentSession
    ? policyChain.find((policy) => policy.id === parentSession.projectId)
    : undefined;
  const ceilings = [
    ...policyChain.map((policy) => policy.permissionMode),
    ...(parentSession
      ? [
          parentRun
            ? (parent?.permissionMode ?? ("ask" as PermissionMode))
            : (parentProject?.permissionMode ?? project.permissionMode),
        ]
      : []),
  ];
  if (ceilings.some((value) => !Object.hasOwn(ranks, value)))
    throw new Error("Invalid project permission policy");
  const ceiling = ceilings.reduce(
    (strictest, value) => (ranks[value] < ranks[strictest] ? value : strictest),
    project.permissionMode,
  );
  const mode = request.permissionMode ?? ceiling;
  if (typeof mode !== "string" || !Object.hasOwn(ranks, mode))
    throw new Error("Invalid permission mode");
  const permissionMode =
    ranks[mode as PermissionMode] > ranks[ceiling]
      ? ceiling
      : (mode as PermissionMode);
  const requestedProviderId =
    typeof request.providerId === "string" && request.providerId.trim()
      ? request.providerId.trim()
      : undefined;
  const providerId = requestedProviderId ?? parent?.providerId;
  const provider = providerId
    ? store.listProviders().find((p) => p.id === providerId && p.enabled)
    : store.listProviders().find((p) => p.enabled);
  if (providerId && !provider)
    throw new Error("Selected model provider is unavailable");
  const defaults = {
    steps: 20,
    tokens: 100_000,
    timeMs: 900_000,
    concurrency: 2,
  };
  const parentGoalId = parentSession
    ? sessionGoalId(store, parentSession.id)
    : undefined;
  const ceilingBudget = parentGoalId
    ? store.listGoals().find((goal) => goal.id === parentGoalId)?.budget
    : undefined;
  const inherited = { ...defaults, ...ceilingBudget };
  // Limits are enforced by the budget of a goal: that of the parent, or the one that a schedule
  // or a batch creates from its limits. A run that is held to none must not name any.
  const limits =
    ceilingBudget || "limits" in request
      ? validateBudget(
          request.limits === undefined ? {} : request.limits,
          inherited,
          ceilingBudget,
        )
      : {};
  return {
    revision: 1,
    projectRoot: project.rootPath,
    permissionMode,
    executionMode: requireExecutionMode(
      request.executionMode ?? parent?.executionMode,
    ),
    source: parentSession
      ? "parent"
      : request.permissionMode
        ? "explicit"
        : "project",
    limits,
    ...(provider
      ? {
          providerId: provider.id,
          providerConfigRevision: providerRevision(provider),
          model: provider.modelId,
        }
      : {}),
  };
}
export function publicEffectiveConfig(
  value: unknown,
): EffectiveExecutionConfig | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const record = value as Record<string, unknown>;
  if (
    record.revision !== 1 ||
    typeof record.projectRoot !== "string" ||
    !record.projectRoot ||
    typeof record.permissionMode !== "string" ||
    !Object.hasOwn(ranks, record.permissionMode) ||
    typeof record.executionMode !== "string" ||
    !["trusted_local", "isolated"].includes(record.executionMode) ||
    typeof record.source !== "string" ||
    !["project", "parent", "explicit"].includes(record.source) ||
    !record.limits ||
    typeof record.limits !== "object" ||
    Array.isArray(record.limits)
  )
    return undefined;
  const limits: EffectiveExecutionConfig["limits"] = {};
  for (const key of Object.keys(
    ABSOLUTE_BUDGET_LIMITS,
  ) as (keyof Goal["budget"])[]) {
    const amount = (record.limits as Record<string, unknown>)[key];
    if (amount === undefined) continue;
    if (
      typeof amount !== "number" ||
      !Number.isSafeInteger(amount) ||
      amount <= 0
    )
      return undefined;
    limits[key] = amount;
  }
  const result: EffectiveExecutionConfig = {
    revision: 1,
    projectRoot: record.projectRoot,
    permissionMode: record.permissionMode as PermissionMode,
    executionMode:
      record.executionMode as EffectiveExecutionConfig["executionMode"],
    source: record.source as EffectiveExecutionConfig["source"],
    limits,
  };
  for (const key of [
    "providerId",
    "providerConfigRevision",
    "model",
    "parentConfigRevision",
  ] as const) {
    if (record[key] !== undefined) {
      if (typeof record[key] !== "string") return undefined;
      result[key] = record[key];
    }
  }
  return result;
}
export function validateExecutionConfig(
  store: RuntimeStore,
  config: EffectiveExecutionConfig,
): void {
  requireExecutionMode(config.executionMode);
  const provider = store
    .listProviders()
    .find((p) => p.id === config.providerId && p.enabled);
  if (!provider || providerRevision(provider) !== config.providerConfigRevision)
    throw new Error(
      "NEEDS_CONFIGURATION: saved model configuration changed or was removed",
    );
}
