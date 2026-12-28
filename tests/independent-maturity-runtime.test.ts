import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, expect, it, vi } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { EngineAdapter } from "../src/runtime/engine-adapter.js";
import { readBudget, startBudgetProxy } from "../src/runtime/goal-budget.js";
import { GoalController } from "../src/runtime/goal-controller.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { InteractionService } from "../src/runtime/interactions.js";
import { RuntimeStore } from "../src/runtime/store.js";
import type {
  AppSnapshot,
  Goal,
  ProviderConfig,
  SessionMessagePage,
} from "../src/shared/contracts.js";
import {
  independentEvidencePath,
  prepareIndependentEvidence,
} from "./independent-evidence-path.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-independent-"));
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
  const session = host.store.createSession(project.id, "independent");
  return { root, host, client, project, session };
}
let evidencePreparation: Promise<void> | undefined;
async function evidence(name: string, value: unknown) {
  await (evidencePreparation ??= prepareIndependentEvidence());
  await fs.writeFile(
    independentEvidencePath(name + ".json"),
    JSON.stringify(value, null, 2),
  );
}
async function localModel(stream = false) {
  let count = 0;
  let firstAt = 0;
  const server = http.createServer((req, res) => {
    count++;
    firstAt ||= performance.now();
    req.resume();
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta: object, finish_reason: string | null = null) =>
      "data: " +
      JSON.stringify({
        id: "independent",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta, finish_reason }],
      }) +
      "\n\n";
    res.write(
      chunk({ role: "assistant", content: "independent local response " }),
    );
    if (!stream) res.end(chunk({}, "stop") + "data: [DONE]\n\n");
    else {
      const timer = setInterval(
        () => res.write(chunk({ content: "still active " })),
        80,
      );
      res.once("close", () => clearInterval(timer));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const port = (server.address() as { port: number }).port;
  return {
    baseUrl: "http://127.0.0.1:" + port + "/v1",
    count: () => count,
    firstAt: () => firstAt,
  };
}
it("independently recovers concurrent cross-project approvals and all old history through actual HostClient", async () => {
  const { root, host, client, project, session } = await fixture();
  const otherRoot = path.join(root, "other");
  await fs.mkdir(otherRoot);
  const other = host.store.createProject({
    rootPath: otherRoot,
    permissionMode: "ask",
  });
  const second = host.store.createSession(other.id, session.title);
  const ids = Array.from(
    { length: 123 },
    (_, i) => host.store.addMessage(session.id, "user", "old-" + i).id,
  );
  for (let i = 0; i < 521; i++)
    host.store.addMessage(second.id, "user", "noise");
  const runs = [
    host.store.createRun(session.id),
    host.store.createRun(second.id),
  ];
  const privateHost = host as unknown as {
    requestApproval(input: Record<string, unknown>): Promise<boolean>;
  };
  const waiters = runs.map((run, i) =>
    privateHost.requestApproval({
      sessionId: i ? second.id : session.id,
      runId: run.id,
      tool: "shell",
      args: { command: "synthetic-only" },
      risk: "command",
    }),
  );
  for (let i = 0; i < 110; i++)
    host.store.updateRun(host.store.createRun(second.id).id, "succeeded");
  const first = (await client.request("snapshot")) as AppSnapshot;
  client.close();
  const reconnected = new HostClient(host.dataDir);
  cleanup.push(async () => reconnected.close());
  const recovered = (await reconnected.request("snapshot", {
    afterSequence: first.snapshotSequence,
  })) as AppSnapshot;
  expect(recovered.pendingApprovals?.map((a) => a.sessionId).sort()).toEqual(
    [session.id, second.id].sort(),
  );
  expect(recovered.activeRuns?.map((r) => r.id)).toEqual(
    expect.arrayContaining(runs.map((r) => r.id)),
  );
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const page = (await reconnected.request("listSessionMessages", {
      projectId: project.id,
      sessionId: session.id,
      limit: 29,
      beforeCursor: cursor,
    })) as SessionMessagePage;
    seen.unshift(...page.items.map((m) => m.id));
    cursor = page.nextCursor;
  } while (cursor);
  expect(seen).toEqual(ids);
  for (const a of recovered.pendingApprovals ?? [])
    await reconnected.request("resolveApproval", {
      approvalId: a.id,
      expectedRevision: a.revision,
      decision: "denied",
    });
  expect(await Promise.all(waiters)).toEqual([false, false]);
});
it.each([128000, 200000])(
  "independently proves usable configurable %i-context Goal rather than all-refusal",
  async (contextWindow) => {
    const { host, client, project, session } = await fixture();
    const model = await localModel();
    await client.request("saveProvider", {
      id: "local",
      name: "local synthetic",
      protocol: "openai-chat",
      modelId: "independent",
      baseUrl: model.baseUrl,
      contextWindow,
      apiKey: "synthetic-only",
    });
    const goal = (await client.request("createGoal", {
      projectId: project.id,
      objective: "local positive control",
    })) as Goal;
    const params = {
      sessionId: session.id,
      prompt: "reply once",
      providerId: "local",
      goalId: goal.id,
    };
    await expect(client.request("sendMessage", params)).rejects.toThrow(
      /requiredMinimumTotalTokens/,
    );
    expect(model.count()).toBe(0);
    await client.request("updateGoal", {
      goalId: goal.id,
      budget: { tokens: contextWindow + 18000 },
    });
    const run = (await client.request("sendMessage", params)) as {
      runId: string;
    };
    await expect
      .poll(() => host.store.getRun(run.runId)?.status, { timeout: 25_000 })
      .toBe("succeeded");
    expect(model.count()).toBe(1);
    const ledger = readBudget(host.store, goal.id);
    expect(ledger.chargedTokens).toBe(contextWindow + 16384);
    await evidence("admission-" + contextWindow, {
      contextWindow,
      count: model.count(),
      ledger,
    });
  },
  45_000,
);
it("measures continuous real Engine cancellation against actual deadline without fake timers", async () => {
  const { host, client, project, session } = await fixture();
  const model = await localModel(true);
  await client.request("saveProvider", {
    id: "stream",
    name: "stream",
    protocol: "openai-chat",
    modelId: "independent",
    baseUrl: model.baseUrl,
    contextWindow: 1024,
    apiKey: "synthetic-only",
  });
  const timeMs =
    process.platform === "win32" ? 25_000 : process.env.CI ? 15_000 : 5000;
  const goal = (await client.request("createGoal", {
    projectId: project.id,
    objective: "continuous stream",
    budget: { tokens: 100000, timeMs },
  })) as Goal;
  const start = performance.now();
  const run = (await client.request("sendMessage", {
    sessionId: session.id,
    prompt: "keep responding",
    providerId: "stream",
    goalId: goal.id,
  })) as { runId: string };
  await expect.poll(model.count, { timeout: timeMs - 1000 }).toBeGreaterThan(0);
  const agents = (
    host as unknown as {
      activeAgents: Map<
        string,
        { adapters: Map<string, { process?: { pid?: number } }> }
      >;
    }
  ).activeAgents;
  const pid = agents.get(run.runId)?.adapters.get(run.runId)?.process?.pid;
  expect(pid).toBeGreaterThan(0);
  await expect
    .poll(() => host.store.getRun(run.runId)?.status, {
      timeout: timeMs + 4000,
    })
    .toBe("cancelled");
  await expect
    .poll(
      () => {
        try {
          process.kill(pid!, 0);
          return false;
        } catch {
          return true;
        }
      },
      { timeout: 2000 },
    )
    .toBe(true);
  const elapsed = performance.now() - start;
  await evidence("real-cancellation", {
    elapsedMs: elapsed,
    excessOverBudgetMs: elapsed - timeMs,
    firstResponseMs: model.firstAt() - start,
    run: host.store.getRun(run.runId),
    ledger: readBudget(host.store, goal.id),
  });
  expect(elapsed - timeMs).toBeLessThanOrEqual(2000);
  expect(host.store.listGoals().find((g) => g.id === goal.id)?.status).toBe(
    "budget_exceeded",
  );
}, 50_000);
it("attributes real shared proxy main child retry calls exactly once", async () => {
  const { host, project, session } = await fixture();
  const model = await localModel();
  const goal = host.store.createGoal(project.id, "shared calls", [], {
    budget: { tokens: 200000 },
  });
  new GoalController(host.store).start(goal.id);
  const child = host.store.createSession(
    project.id,
    "child",
    "execute",
    "native",
    session.id,
  );
  const mainRun = host.store.createRun(session.id);
  const childRun = host.store.createRun(child.id);
  const provider = {
    id: "local",
    name: "local",
    protocol: "openai-chat",
    modelId: "local",
    contextWindow: 1024,
    baseUrl: model.baseUrl,
    enabled: true,
    hasCredential: false,
    capabilities: {
      tools: false,
      images: false,
      reasoning: false,
      parallelTools: false,
    },
    updatedAt: new Date().toISOString(),
  } as ProviderConfig;
  const a = await startBudgetProxy(
    host.store,
    goal.id,
    mainRun.id,
    provider,
    new AbortController().signal,
  );
  const b = await startBudgetProxy(
    host.store,
    goal.id,
    childRun.id,
    provider,
    new AbortController().signal,
  );
  cleanup.push(async () => {
    a.dispose();
    b.dispose();
  });
  for (const proxy of [a, b]) {
    const response = await fetch(proxy.baseUrl + "/chat/completions", {
      method: "POST",
      body: JSON.stringify({ messages: [] }),
    });
    expect(response.ok).toBe(true);
    await response.text();
  }
  b.setAttempt(2);
  const retry = await fetch(b.baseUrl + "/chat/completions", {
    method: "POST",
    body: "{}",
  });
  await retry.text();
  await expect
    .poll(
      () =>
        readBudget(host.store, goal.id).calls.filter(
          (c) => c.status === "charged",
        ).length,
    )
    .toBe(3);
  const ledger = readBudget(host.store, goal.id);
  expect(ledger.calls.map((c) => c.kind)).toEqual([
    "main",
    "subagent",
    "retry",
  ]);
  expect(ledger.chargedTokens).toBe(3 * (1024 + 16384));
  expect(ledger.reservedTokens).toBe(0);
  await evidence("shared-attribution", ledger);
});
it("does not accept narrative as verification and preserves audited blocked recovery", async () => {
  const { host, client, project } = await fixture();
  const goal = host.store.createGoal(project.id, "quality", ["test", "review"]);
  const controller = new GoalController(host.store);
  controller.start(goal.id);
  await expect(
    client.request("completeGoal", {
      goalId: goal.id,
      evidence: ["Tests and review have not been run."],
    }),
  ).rejects.toThrow();
  controller.block(goal.id, "needs input");
  await expect(
    client.request("startGoal", { goalId: goal.id }),
  ).rejects.toThrow(/blocked/);
  await expect(
    client.request("resolveGoalBlockers", {
      goalId: goal.id,
      actor: "independent human fixture",
      reason: "fake blocker solved",
    }),
  ).resolves.toMatchObject({ status: "paused" });
  await client.request("resumeGoal", { goalId: goal.id });
  await expect(
    client.request("acceptGoalUnverified", {
      goalId: goal.id,
      actor: "human fixture",
      reason: "explicitly not verified",
    }),
  ).resolves.toMatchObject({
    status: "completed",
    quality: { completionKind: "accepted_unverified" },
  });
});
it("persists question and plan transitions without reusing stale answers or approvals", async () => {
  const { host, session } = await fixture();
  const service = new InteractionService(host.store, () => {});
  const run = host.store.createRun(session.id);
  const abort = new AbortController();
  const waiting = service.request(
    session.id,
    run.id,
    { method: "multiselect", title: "choose", options: ["one", "two"] },
    abort.signal,
  );
  const question = service.list()[0]!;
  expect(() => service.answer(question.id, 1, ["one", "one"])).toThrow();
  service.answer(question.id, 1, ["two"]);
  expect(await waiting).toMatchObject({ value: ["two"] });
  const plan = service.proposePlan(session.id, "first");
  service.decidePlan(plan.id, plan.version, plan.digest, true, "human");
  const second = service.proposePlan(session.id, "edited", plan.id);
  const recovered = new InteractionService(host.store, () => {});
  expect(recovered.getPlan(plan.id)?.version).toBe(second.version);
  expect(() =>
    recovered.consumePlan(plan.id, session.id, plan.version, plan.digest),
  ).toThrow();
});
it("rejects actual isolated Engine before preparing credentials or target effects", async () => {
  const { root } = await fixture();
  const marker = path.join(root, "must-not-launch");
  const adapter = new EngineAdapter({
    projectRoot: root,
    engineRoot: root,
    executionMode: "isolated",
    model: {
      protocol: "openai-chat",
      modelId: "local",
      baseUrl: "http://127.0.0.1:1",
    },
  });
  cleanup.push(async () => adapter.dispose());
  const result = await adapter.run({ message: "no launch" });
  expect(result.accepted).toBe(false);
  expect(result.error).toContain("ISOLATION_UNAVAILABLE");
  expect(adapter.agentDir).toBeUndefined();
  await expect(fs.stat(marker)).rejects.toThrow();
});
it("migration retries recover partial DDL and preserve preexisting data and relationships", async () => {
  const { host, project, session } = await fixture();
  host.store.addMessage(session.id, "user", "legacy retained");
  host.store.db.exec("ALTER TABLE approvals DROP COLUMN identity_json");
  host.store.db.exec("ALTER TABLE sessions DROP COLUMN pinned");
  const original = host.store.db.exec.bind(host.store.db);
  const spy = vi.spyOn(host.store.db, "exec").mockImplementation((sql) => {
    if (String(sql).includes("ADD COLUMN pinned"))
      throw new Error("independent migration fault");
    return original(sql);
  });
  expect(() =>
    (host.store as unknown as { migrate(): void }).migrate(),
  ).toThrow(/independent migration fault/);
  spy.mockRestore();
  const afterFault = host.store.db
    .prepare("PRAGMA table_info(approvals)")
    .all() as { name: string }[];
  (host.store as unknown as { migrate(): void }).migrate();
  const reopened = new RuntimeStore(host.dataDir);
  try {
    expect(reopened.listMessages(session.id)[0]?.text).toBe("legacy retained");
    expect(reopened.listProjects()[0]?.id).toBe(project.id);
  } finally {
    reopened.close();
  }
  await evidence("migration-interruption", {
    identityColumnCommittedBeforeFailedMigration: afterFault.some(
      (c) => c.name === "identity_json",
    ),
    retryPreservedMessage: true,
  });
  expect(host.store.db.pragma("foreign_key_check")).toEqual([]);
  expect(host.store.db.pragma("integrity_check")).toEqual([
    { integrity_check: "ok" },
  ]);
});
it("settled mutation recovery uses explicit operation query and does not duplicate sessions", async () => {
  const { client, project } = await fixture();
  const params = { projectId: project.id, title: "dedupe" };
  const options = { operationId: "independent-create-session" };
  const original = await client.request("createSession", params, options);
  const replay = await client.request("createSession", params, options);
  const operation = (await client.request("getOperation", {
    operationId: options.operationId,
  })) as { result: unknown };
  await evidence("mutation-result-shape", { original, replay, operation });
  expect(operation.result).toEqual(original);
  const snapshot = (await client.request("snapshot")) as AppSnapshot;
  expect(snapshot.sessions.filter((s) => s.title === "dedupe")).toHaveLength(1);
});
it("default history page remains loadable under byte-heavy but allowed messages", async () => {
  const { host, client, project, session } = await fixture();
  await client.connect();
  const expected = Array.from({ length: 50 }, (_, i) =>
    host.store.addMessage(
      session.id,
      "assistant",
      "large-" + i + "x".repeat(100000),
    ),
  );
  host.store.db
    .prepare("UPDATE messages SET created_at = ? WHERE session_id = ?")
    .run("2026-01-01T00:00:00Z", session.id);
  const run = host.store.createRun(session.id);
  const approval = host.store.createApproval({
    projectId: project.id,
    sessionId: session.id,
    runId: run.id,
    agentId: "main",
    cwd: project.rootPath,
    tool: "shell",
    args: { command: "synthetic only" },
    risk: "command",
  });
  const pages: SessionMessagePage[] = [];
  const all: string[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = (await client.request("listSessionMessages", {
      projectId: project.id,
      sessionId: session.id,
      beforeCursor: cursor,
    })) as SessionMessagePage;
    expect(page.items.length).toBeGreaterThan(0);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(
      512 * 1024,
    );
    expect(page.serializedBytes).toBeLessThanOrEqual(512 * 1024);
    expect(
      page.items.every(
        (item) => !item.content || item.content.state !== "partial",
      ),
    ).toBe(true);
    all.unshift(...page.items.map((item) => item.id));
    pages.push(page);
    if (page.hasMore) {
      expect(page.nextCursor).toBeTruthy();
      expect(cursors.has(page.nextCursor!)).toBe(false);
      cursors.add(page.nextCursor!);
    } else expect(page.nextCursor).toBeUndefined();
    cursor = page.nextCursor;
  } while (cursor);
  expect(pages.length).toBeGreaterThan(1);
  expect(all).toEqual(expected.map((item) => item.id));
  expect(new Set(all).size).toBe(50);
  const smaller = (await client.request("listSessionMessages", {
    projectId: project.id,
    sessionId: session.id,
    limit: 1,
  })) as SessionMessagePage;
  expect(smaller.items).toHaveLength(1);
  expect(smaller.items[0]!.text).toBe(expected.at(-1)!.text);
  expect(smaller.hasMore).toBe(true);
  const reconnects: unknown[] = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const fresh = new HostClient(host.dataDir);
    try {
      const snapshot = (await fresh.request("snapshot", {
        includeHistory: false,
      })) as AppSnapshot;
      expect(snapshot.schemaVersion).toBe(2);
      expect(snapshot.hostEpoch).toBeTruthy();
      expect(snapshot.snapshotSequence).toBeGreaterThan(0);
      expect(snapshot.pendingApprovals?.map((item) => item.id)).toContain(
        approval.id,
      );
      expect(snapshot.activeRuns?.map((item) => item.id)).toContain(run.id);
      expect(Buffer.byteLength(JSON.stringify(snapshot))).toBeLessThanOrEqual(
        3 * 1024 * 1024,
      );
      const page = (await fresh.request("listSessionMessages", {
        projectId: project.id,
        sessionId: session.id,
        limit: 1,
      })) as SessionMessagePage;
      expect(page.items[0]!.text).toBe(expected.at(-1)!.text);
      const state = fresh as unknown as {
        socket?: { destroyed: boolean };
        pending: Map<string, unknown>;
      };
      expect(Boolean(state.socket && !state.socket.destroyed)).toBe(true);
      expect(state.pending.size).toBe(0);
      reconnects.push({
        attempt,
        success: true,
        sequence: snapshot.snapshotSequence,
        epoch: snapshot.hostEpoch,
        approvals: snapshot.pendingApprovals?.length,
        active: snapshot.activeRuns?.length,
        snapshotBytes: Buffer.byteLength(JSON.stringify(snapshot)),
        pending: state.pending.size,
      });
    } finally {
      fresh.close();
    }
  }
  expect(reconnects).toHaveLength(2);
  await evidence("history-byte-recovery", {
    inputCount: 50,
    bytesPerMessage: 100000,
    pageCount: pages.length,
    delivered: all.length,
    unique: new Set(all).size,
    byteSizes: pages.map((page) => page.serializedBytes),
    limitOneBodyComplete: true,
    reconnects,
  });
});
