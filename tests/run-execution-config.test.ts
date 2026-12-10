import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import type {
  AppSnapshot,
  EffectiveExecutionConfig,
  RunSummary,
} from "../src/shared/contracts.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-run-config-"));
  const host = new RuntimeHost(path.join(root, "data"));
  const client = new HostClient(host.dataDir);
  cleanup.push(async () => {
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await host.start();
  const project = host.store.createProject({
    rootPath: root,
    permissionMode: "ask",
  });
  return { root, host, client, project };
}
it("returns the same safe persisted main/child policy through getRun, active queries and snapshots", async () => {
  const { host, client, project } = await fixture();
  const parent = host.store.createSession(project.id, "parent");
  const child = host.store.createSession(
    project.id,
    "child",
    "execute",
    "native",
    parent.id,
  );
  for (const [session, source] of [
    [parent, "explicit"],
    [child, "parent"],
  ] as const) {
    const run = host.store.createRun(
      session.id,
      "historic-provider",
      "historic-model",
    );
    const config: EffectiveExecutionConfig = {
      revision: 1,
      projectRoot: project.rootPath,
      permissionMode: "ask",
      executionMode: "trusted_local",
      providerId: "historic-provider",
      model: "historic-model",
      providerConfigRevision: "historic-revision",
      parentConfigRevision: "parent-revision",
      source,
      limits: { steps: 20, tokens: 500000, timeMs: 60000, concurrency: 2 },
    };
    const raw = {
      mode: "execute",
      permissionMode: "ask",
      prompt: "SENSITIVE_PROMPT",
      apiKey: "SENSITIVE_KEY",
      credentialRef: "SENSITIVE_REF",
      effectiveConfig: {
        ...config,
        apiKey: "SENSITIVE_NESTED_KEY",
        limits: { ...config.limits, secret: "SENSITIVE_LIMIT" },
      },
    };
    host.store.db
      .prepare("UPDATE runs SET config_json = ? WHERE id = ?")
      .run(JSON.stringify(raw), run.id);
    const queried = (await client.request("getRun", {
      runId: run.id,
    })) as RunSummary;
    expect(queried.effectiveConfigStatus).toBe("known");
    expect(queried.effectiveConfig).toEqual(config);
    const active = (await client.request("listActiveRuns", {
      sessionId: session.id,
    })) as { items: RunSummary[] };
    const snapshot = (await client.request("snapshot")) as AppSnapshot;
    for (const item of [
      active.items.find((r) => r.id === run.id),
      snapshot.runs.find((r) => r.id === run.id),
      snapshot.activeRuns?.find((r) => r.id === run.id),
    ])
      expect(item?.effectiveConfig).toEqual(config);
    const serialized = JSON.stringify({
      queried,
      active,
      runs: snapshot.runs,
      activeRuns: snapshot.activeRuns,
    });
    expect(serialized).not.toContain("SENSITIVE");
    expect(serialized).not.toContain("config_json");
    expect(serialized).not.toContain("launchConfig");
    host.store.db
      .prepare("UPDATE projects SET permission_mode = 'yolo' WHERE id = ?")
      .run(project.id);
    await client.request("saveProvider", {
      id: "historic-provider",
      name: "changed",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:1/v1",
      modelId: "changed-model",
      apiKey: "synthetic-changed",
      contextWindow: 128000,
    });
    expect(
      ((await client.request("getRun", { runId: run.id })) as RunSummary)
        .effectiveConfig,
    ).toEqual(config);
  }
});
it.each([
  JSON.stringify({
    effectiveConfig: {
      revision: 1,
      projectRoot: "x",
      permissionMode: ["ask"],
      executionMode: ["trusted_local"],
      source: ["explicit"],
      limits: {},
    },
  }),
  null,
  "bad-json",
  JSON.stringify({ mode: "execute", permissionMode: "full" }),
  JSON.stringify({ effectiveConfig: { revision: 2, projectRoot: "missing" } }),
  JSON.stringify({
    effectiveConfig: {
      revision: 1,
      projectRoot: "x",
      permissionMode: "ask",
      executionMode: "trusted_local",
      source: "explicit",
      limits: { tokens: -1 },
    },
  }),
])(
  "keeps missing/corrupt/legacy configuration explicitly unknown: %s",
  async (raw) => {
    const { host, client, project } = await fixture();
    const session = host.store.createSession(project.id, "old");
    const run = host.store.createRun(
      session.id,
      "legacy-provider",
      "legacy-model",
    );
    host.store.db
      .prepare("UPDATE runs SET config_json = ? WHERE id = ?")
      .run(raw, run.id);
    const result = (await client.request("getRun", {
      runId: run.id,
    })) as RunSummary;
    expect(result.effectiveConfigStatus).toBe("unknown");
    expect(result.effectiveConfig).toBeUndefined();
    const snapshot = (await client.request("snapshot")) as AppSnapshot;
    expect(
      snapshot.activeRuns?.find((r) => r.id === run.id)?.effectiveConfigStatus,
    ).toBe("unknown");
    expect(
      (
        (await client.request("listActiveRuns")) as { items: RunSummary[] }
      ).items.find((r) => r.id === run.id)?.effectiveConfigStatus,
    ).toBe("unknown");
  },
);
