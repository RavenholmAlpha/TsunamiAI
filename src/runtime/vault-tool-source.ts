import { enabledVaultTools, type VaultToolsConfig } from "./vault-tools.js";

/** Identifiers the generated tools bind their Vault writes to. */
export interface VaultToolRuntimeContext {
  taskId: string;
  runId: string;
  workspaceId?: string;
  snapshotVersion?: number;
}

export interface VaultToolSourceOptions {
  /** Absolute path to vault-bundle.cjs or the Vault dist core entry. */
  bundlePath: string;
  context: VaultToolRuntimeContext;
  config: VaultToolsConfig;
  /** Recorded as the commit author in Vault. */
  agentId: string;
  /** VAULT_* environment the child needs to resolve its database. */
  env?: Record<string, string | undefined>;
}

const RUNTIME =
  "let seq = 0;\nlet svc;\n\n// Engine tools run in Engine's process, so the same CommonJS Vault bundle the host\n// uses is loaded here. Vault's SQLite file is WAL with a busy timeout, which\n// is what makes this second reader/writer safe alongside the host.\nfunction S() {\n  if (svc) return svc;\n  for (const k of Object.keys(ENV)) process.env[k] = ENV[k];\n  const m = createRequire(import.meta.url)(BUNDLE);\n  if (!m || !m.services) throw new Error('Vault services export is missing');\n  svc = m.services;\n  return svc;\n}\nfunction ok(t, d) { return { content: [{ type: 'text', text: String(t) }], details: d }; }\nfunction list(v) { if (!Array.isArray(v)) return undefined; const a = v.map(String).filter((x) => x.length > 0); return a.length ? a : undefined; }\nfunction ws() { return CONTEXT.workspaceId ? { workspace_id: CONTEXT.workspaceId } : {}; }\n\nconst H = {\n  vault_snapshot: (p) => {\n    const s = list(p.scopes);\n    const snap = S().snapshot.getSnapshot({ task_id: CONTEXT.taskId, run_id: CONTEXT.runId, ...ws(), ...(s ? { scopes: s } : {}) });\n    return ok(JSON.stringify(snap, null, 2));\n  },\n  vault_search: (p) => {\n    const q = String(p.query || '').trim();\n    if (!q) throw new Error('query is required');\n    const n = Number(p.limit);\n    const limit = Number.isFinite(n) && n > 0 ? Math.min(n, MAXR) : MAXR;\n    const t = p.type === 'commit' || p.type === 'artifact' ? p.type : undefined;\n    const r = S().search.fullTextSearch(CONTEXT.taskId, q, { limit, ...(t ? { type: t } : {}) });\n    if (!Array.isArray(r) || r.length === 0) return ok('No Vault results for: ' + q);\n    return ok(r.map((x) => x.type + ' ' + x.id + ': ' + x.title_or_summary).join('\\n'));\n  },\n  vault_commit: (p) => {\n    const summary = String(p.summary || '').trim();\n    if (!summary) throw new Error('summary is required');\n    const body = typeof p.artifact === 'string' ? p.artifact : undefined;\n    const scopes = list(p.scopes), risks = list(p.risks), next = list(p.next_actions);\n    const commit = () => S().commit.appendCommit({\n      task_id: CONTEXT.taskId, run_id: CONTEXT.runId, agent_id: AGENT_ID, summary,\n      idempotency_key: 'vault-tool-' + CONTEXT.runId + '-' + ++seq + '-' + Date.now(),\n      ...ws(),\n      ...(typeof CONTEXT.snapshotVersion === 'number' ? { observed_snapshot_version: CONTEXT.snapshotVersion } : {}),\n      ...(scopes ? { scopes } : {}), ...(risks ? { risks } : {}), ...(next ? { next_actions: next } : {}),\n      ...(body ? { artifacts: [{ kind: String(p.artifact_kind || 'note'), title: summary.slice(0, 120), content: body, mime_type: 'text/plain' }] } : {}),\n    });\n    let res, others = '';\n    try { res = commit(); } catch (e) {\n      // The host and other runs commit as well. The model neither sees nor sends the version: commit on the current one.\n      if (!(e && e.code === 'STALE_SNAPSHOT') && !/is stale \\(current/.test(String(e && e.message))) throw e;\n      CONTEXT.snapshotVersion = S().snapshot.getSnapshot({ task_id: CONTEXT.taskId, run_id: CONTEXT.runId, ...ws() }).snapshot_version;\n      others = '. Others have committed since this run read Vault; vault_snapshot shows it.';\n      res = commit();\n    }\n    if (res && res.created && typeof CONTEXT.snapshotVersion === 'number') CONTEXT.snapshotVersion += 1;\n    const id = res && res.commit ? res.commit.id : undefined;\n    const head = res && res.created === false ? 'Vault commit already recorded' : 'Recorded Vault commit';\n    return ok(head + (id ? ' ' + id : '') + others, { created: res ? res.created : undefined });\n  },\n  vault_claim_scope: (p) => {\n    const scope = String(p.scope || '').trim();\n    if (!scope) throw new Error('scope is required');\n    const n = Number(p.ttl_seconds);\n    const ttl = Number.isFinite(n) && n > 0 ? Math.round(n) : TTL;\n    const c = S().scope.claimScope({ task_id: CONTEXT.taskId, run_id: CONTEXT.runId, scope, ttl_seconds: ttl, ...ws(), ...(p.scope_kind ? { scope_kind: String(p.scope_kind) } : {}) });\n    const conflicts = c && Array.isArray(c.conflicts) ? c.conflicts : [];\n    if (conflicts.length > 0)\n      return ok('CONFLICT: ' + scope + ' is already held. Do not edit it; report the conflict.\\n' + conflicts.map((x) => '- ' + x.scope + ' held by run ' + x.run_id + ' (' + x.level + ')').join('\\n'), { conflicts: conflicts.length });\n    return ok('Claimed ' + scope + ' (lease ' + c.lease.id + ', expires ' + c.lease.expires_at + ')', { leaseId: c.lease.id });\n  },\n  vault_release_scope: (p) => {\n    const id = String(p.lease_id || '').trim();\n    if (!id) throw new Error('lease_id is required');\n    S().scope.releaseScope(id);\n    return ok('Released lease ' + id);\n  },\n  vault_list_leases: () => {\n    const l = S().scope.listActiveLeases(CONTEXT.taskId);\n    if (!Array.isArray(l) || l.length === 0) return ok('No active Vault leases for this task.');\n    return ok(l.map((x) => (x.scope_name || x.scope_id) + ' held by run ' + x.run_id + ' until ' + x.expires_at).join('\\n'));\n  },\n};\n\nexport default function tsunamiVaultTools(engine) {\n  for (const spec of TOOLS) {\n    const h = H[spec.name];\n    if (!h) continue;\n    engine.registerTool({\n      name: spec.name, label: spec.label, description: spec.description, parameters: spec.parameters,\n      async execute(_id, params) {\n        try {\n          return await h(params && typeof params === 'object' ? params : {});\n        } catch (e) {\n          // The Engine takes a call for failed only if it throws.\n          throw new Error('Vault tool failed: ' + (e && e.message ? e.message : String(e)));\n        }\n      },\n    });\n  }\n}\n";

/**
 * Generate the Engine extension that exposes VAULT to the agent. Returns an empty
 * string when the configuration leaves no Vault tool enabled, so the caller can
 * skip writing and registering the extension entirely.
 */
export function buildVaultToolExtension(
  options: VaultToolSourceOptions,
): string {
  const specs = enabledVaultTools(options.config);
  if (specs.length === 0) return "";
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(options.env ?? {}))
    if (typeof value === "string" && key.startsWith("VAULT_")) env[key] = value;
  const declared = specs.map((spec) => ({
    name: spec.name,
    label: spec.label,
    description: spec.description,
    parameters: spec.parameters,
  }));
  return [
    'import { createRequire } from "node:module";',
    `const BUNDLE = ${JSON.stringify(options.bundlePath)};`,
    `const CONTEXT = ${JSON.stringify(options.context)};`,
    `const AGENT_ID = ${JSON.stringify(options.agentId)};`,
    `const TTL = ${options.config.defaultTtlSeconds};`,
    `const MAXR = ${options.config.maxSearchResults};`,
    `const ENV = ${JSON.stringify(env)};`,
    `const TOOLS = ${JSON.stringify(declared)};`,
    "",
    RUNTIME,
  ].join("\n");
}
