export type PluginCapability = string;

export interface CapabilityScope {
  readonly granted: readonly PluginCapability[];
  has(capability: PluginCapability): boolean;
  assert(capability: PluginCapability): void;
}

export function createCapabilityScope(
  granted: readonly PluginCapability[],
): CapabilityScope {
  const set = new Set(granted);
  return Object.freeze({
    granted: Object.freeze([...set]),
    has: (capability: string) => set.has(capability),
    assert: (capability: string) => {
      if (!set.has(capability))
        throw new Error(`Plugin capability denied: ${capability}`);
    },
  });
}

export function validateConfig(
  config: unknown,
  schema: Record<string, unknown> | undefined,
): void {
  if (!schema) return;
  const type = schema.type;
  if (
    type === "object" &&
    (config === null || typeof config !== "object" || Array.isArray(config))
  )
    throw new Error("Plugin config must be an object");
  const value = (config ?? {}) as Record<string, unknown>;
  const required = schema.required;
  if (Array.isArray(required))
    for (const key of required)
      if (typeof key === "string" && !(key in value))
        throw new Error(`Plugin config missing required property: ${key}`);
  const properties = schema.properties;
  if (
    properties &&
    typeof properties === "object" &&
    !Array.isArray(properties)
  ) {
    for (const [key, rule] of Object.entries(
      properties as Record<string, unknown>,
    )) {
      if (!(key in value) || !rule || typeof rule !== "object") continue;
      const expected = (rule as Record<string, unknown>).type;
      if (expected === "string" && typeof value[key] !== "string")
        throw new Error(`Plugin config property ${key} must be string`);
      if (
        expected === "number" &&
        (typeof value[key] !== "number" ||
          !Number.isFinite(value[key] as number))
      )
        throw new Error(`Plugin config property ${key} must be number`);
      if (expected === "boolean" && typeof value[key] !== "boolean")
        throw new Error(`Plugin config property ${key} must be boolean`);
    }
  }
}

export function resolveCapabilities(
  manifest: readonly string[] = [],
  requested: readonly string[] = [],
  allowed?: readonly string[],
): string[] {
  const declared = new Set(manifest);
  const policy = allowed ? new Set(allowed) : undefined;
  for (const capability of requested) {
    if (!declared.has(capability))
      throw new Error(`Plugin capability denied: ${capability}`);
    if (policy && !policy.has(capability))
      throw new Error(`Plugin capability denied by host policy: ${capability}`);
  }
  return [...new Set(manifest)].filter(
    (capability) => !policy || policy.has(capability),
  );
}
