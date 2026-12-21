import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { EngineAdapter } from "../src/runtime/engine-adapter.js";
import { resolveExecutionConfig } from "../src/runtime/execution-config.js";
import {
  executionCapabilities,
  requireExecutionMode,
} from "../src/runtime/execution-isolation.js";
import {
  chargeCall,
  readBudget,
  recoverBudget,
  reserveCall,
  startBudgetProxy,
} from "../src/runtime/goal-budget.js";
import { GoalController } from "../src/runtime/goal-controller.js";
import {
  goalCriteria,
  readGoalQuality,
  recordReview,
  recordVerification,
} from "../src/runtime/goal-quality.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { InteractionService } from "../src/runtime/interactions.js";
import { RuntimeStore } from "../src/runtime/store.js";
import type { ProviderProtocol } from "../src/shared/contracts.js";
import {
  parseHostRequestFailure,
  requestTimeoutMs,
} from "../src/shared/request-policy.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-maturity-"));
  const store = new RuntimeStore(root);
  cleanup.push(async () => {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const project = store.createProject({
    rootPath: root,
    permissionMode: "ask",
  });
  const session = store.createSession(project.id, "old");
  return { root, store, project, session };
}
it("pages a session independently of global windows, ties and foreign cursors", async () => {
  const { store, project, session, root } = await fixture();
  const ids = Array.from(
    { length: 7 },
    (_, i) => store.addMessage(session.id, "user", "old " + i).id,
  );
  store.db
    .prepare("UPDATE messages SET created_at = ?")
    .run("2026-01-01T00:00:00.000Z");
  await fs.mkdir(path.join(root, "other"));
  const otherProject = store.createProject({
    rootPath: path.join(root, "other"),
  });
  const other = store.createSession(otherProject.id, "new");
  for (let i = 0; i < 501; i++) store.addMessage(other.id, "user", "noise");
  const first = store.listSessionMessages(project.id, session.id, undefined, 3);
  expect(first.items.map((m) => m.id)).toEqual(ids.slice(-3));
  store.addMessage(session.id, "assistant", "new during paging");
  const second = store.listSessionMessages(
    project.id,
    session.id,
    first.nextCursor,
    3,
  );
  const third = store.listSessionMessages(
    project.id,
    session.id,
    second.nextCursor,
    3,
  );
  expect(
    [...third.items, ...second.items, ...first.items].map((m) => m.id),
  ).toEqual(ids);
  expect(third.hasMore).toBe(false);
  expect(() =>
    store.listSessionMessages(otherProject.id, other.id, first.nextCursor),
  ).toThrow(/cursor/);
  expect(() => store.listSessionMessages(otherProject.id, session.id)).toThrow(
    /belong/,
  );
  expect(() =>
    store.listSessionMessages(project.id, session.id, "broken"),
  ).toThrow(/cursor/);
  expect(() =>
    store.listSessionMessages(project.id, session.id, undefined, 201),
  ).toThrow(/limit/);
});
it("includes old active runs and persisted approval identity in consistent snapshots", async () => {
  const { store, project, session } = await fixture();
  const run = store.createRun(session.id);
  const approval = store.createApproval({
    projectId: project.id,
    sessionId: session.id,
    runId: run.id,
    agentId: "child",
    parentSessionId: "parent",
    cwd: project.rootPath,
    tool: "shell",
    args: { command: "echo test" },
    risk: "command",
  });
  for (let i = 0; i < 105; i++)
    store.updateRun(store.createRun(session.id).id, "succeeded");
  const snapshot = store.snapshot(
    { status: "ready", endpoint: "fixture", version: "test" },
    0,
    1,
  );
  expect(snapshot.schemaVersion).toBe(2);
  expect(snapshot.activeRuns?.map((r) => r.id)).toContain(run.id);
  expect(snapshot.pendingApprovals).toContainEqual(
    expect.objectContaining({
      id: approval.id,
      revision: 1,
      agentId: "child",
      cwd: project.rootPath,
      scope: "once",
    }),
  );
  store.resolveApproval(approval.id, false);
  expect(store.snapshot(snapshot.host).pendingApprovals).toEqual([]);
  expect(store.getApproval(approval.id)?.revision).toBe(2);
});
it("does not promote project ask and pins a saved schedule model configuration", async () => {
  const { store, project } = await fixture();
  expect(
    resolveExecutionConfig(store, project.id, { permissionMode: "yolo" })
      .permissionMode,
  ).toBe("ask");
  const schedule = store.createSchedule({
    projectId: project.id,
    name: "job",
    template: "task",
  });
  expect(
    store.listSchedules().find((s) => s.id === schedule.id)?.executionConfig
      ?.permissionMode,
  ).toBe("ask");
  store.db
    .prepare("UPDATE schedules SET template_json = ? WHERE id = ?")
    .run(JSON.stringify({ prompt: "legacy" }), schedule.id);
  expect(store.listSchedules()[0]).toMatchObject({
    enabled: false,
    configurationStatus: "needs_configuration",
  });
});
it("rejects isolated before executing a supplied launch callback", () => {
  const launch = vi.fn();
  expect(() => {
    requireExecutionMode("isolated");
    launch();
  }).toThrow(/ISOLATION_UNAVAILABLE/);
  expect(launch).not.toHaveBeenCalled();
  expect(requireExecutionMode("trusted_local")).toBe("trusted_local");
  expect(executionCapabilities()).toMatchObject({
    isolated: { available: false },
    implementationStatus: { F07A: "not_implemented", F07C: "not_verified" },
  });
});
it("rejects actual Engine launch in isolated mode without preparing credentials or starting target", async () => {
  const { root } = await fixture();
  const marker = path.join(root, "launched");
  await fs.writeFile(
    path.join(root, "rpc-entry.js"),
    "require('node:fs').writeFileSync(" +
      JSON.stringify(marker) +
      ", 'launched');",
  );
  const adapter = new EngineAdapter({
    projectRoot: root,
    engineRoot: root,
    executionMode: "isolated",
    model: {
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:1",
      modelId: "fixture",
    },
  });
  const result = await adapter.run({ message: "must not execute" });
  expect(result.error).toContain("ISOLATION_UNAVAILABLE");
  expect(result.accepted).toBe(false);
  expect(adapter.agentDir).toBeUndefined();
  await expect(fs.stat(marker)).rejects.toThrow();
  await adapter.dispose();
});
it("responds explicitly to unsupported Engine UI requests and handles structured input", async () => {
  const adapter = new EngineAdapter({
    projectRoot: process.cwd(),
    model: {
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:1",
      modelId: "fixture",
    },
    onInteractionRequest: async () => ({ value: "answer" }),
  });
  const state = adapter as unknown as {
    handleExtensionUiRequest(input: Record<string, unknown>): Promise<void>;
    writeRpc(input: Record<string, unknown>): void;
  };
  const write = vi.spyOn(state, "writeRpc").mockImplementation(() => {});
  await state.handleExtensionUiRequest({
    id: "unknown",
    method: "custom_unknown",
  });
  expect(write).toHaveBeenLastCalledWith(
    expect.objectContaining({
      id: "unknown",
      cancelled: true,
      error: { code: "UNSUPPORTED_UI_METHOD", method: "custom_unknown" },
    }),
  );
  await state.handleExtensionUiRequest({
    id: "input",
    method: "input",
    title: "name",
  });
  expect(write).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: "input", value: "answer" }),
  );
  await adapter.dispose();
});
it("keeps terminal narration unverified, records manual acceptance and resolves blocked goals", async () => {
  const { store, project } = await fixture();
  const goal = store.createGoal(project.id, "deliver", ["test"]);
  const controller = new GoalController(store);
  controller.start(goal.id);
  controller.evidence(goal.id, "Tests and review have not been run.");
  expect(() => controller.complete(goal.id, ["all passed"])).toThrow(
    /verification/,
  );
  controller.block(goal.id, "waiting for fixture");
  expect(
    controller.resolveBlockers(goal.id, "human", "fixture prepared").status,
  ).toBe("paused");
  expect(controller.resume(goal.id).status).toBe("active");
  expect(
    controller.acceptUnverified(goal.id, "human", "accept known gap").status,
  ).toBe("completed");
  expect(store.listGoals()[0]?.quality).toMatchObject({
    completionKind: "accepted_unverified",
    acceptanceDecision: { actor: "human", reason: "accept known gap" },
  });
});
it("requires passing criterion and independent review on the exact current version", async () => {
  const { store, project, session } = await fixture();
  const goal = store.createGoal(project.id, "deliver", ["test"]);
  const controller = new GoalController(store);
  controller.start(goal.id);
  const run = store.createRun(session.id);
  store.updateRun(run.id, "succeeded");
  const { criteriaRevision, criteria } = goalCriteria(goal);
  const record = {
    id: "verification",
    criterionId: criteria[0]!.id,
    criteriaRevision,
    result: "pass" as const,
    runId: run.id,
    command: "npm test",
    exitCode: 0,
    startedAt: new Date(0).toISOString(),
    endedAt: new Date(1).toISOString(),
    outputRef: "fixture:log",
    summary: "one test",
    worktreeDigest: "tree",
    source: "fixture",
  };
  expect(() =>
    recordVerification(store, goal, { ...record, exitCode: 1 }),
  ).toThrow(/Failed/);
  recordVerification(store, goal, record);
  expect(() => controller.complete(goal.id, [], "tree")).toThrow(/review/);
  recordReview(store, goal, {
    id: "review",
    reviewer: "independent-fixture",
    independent: true,
    verdict: "pass",
    findings: [],
    criteriaRevision,
    worktreeDigest: "tree",
    timestamp: new Date().toISOString(),
  });
  expect(() => controller.complete(goal.id, [], "changed-tree")).toThrow(
    /verification/,
  );
  expect(controller.complete(goal.id, ["fixture log"], "tree").status).toBe(
    "completed",
  );
  expect(readGoalQuality(store, store.listGoals()[0]!).completionKind).toBe(
    "verified",
  );
});
it("reserves shared token and concurrency caps atomically and charges retries after recovery", async () => {
  const { store, project } = await fixture();
  const goal = store.createGoal(project.id, "budget");
  new GoalController(store).start(goal.id);
  store.db
    .prepare("UPDATE goals SET budget_json = ? WHERE id = ?")
    .run(
      JSON.stringify({ steps: 10, tokens: 100, timeMs: 10000, concurrency: 1 }),
      goal.id,
    );
  const first = reserveCall(store, goal.id, "main", 60);
  expect(() => reserveCall(store, goal.id, "child", 30)).toThrow(/BUDGET/);
  chargeCall(store, goal.id, first);
  chargeCall(store, goal.id, first);
  expect(readBudget(store, goal.id).chargedTokens).toBe(60);
  reserveCall(store, goal.id, "retry", 40, "retry");
  recoverBudget(store, goal.id);
  expect(readBudget(store, goal.id)).toMatchObject({
    chargedTokens: 100,
    reservedTokens: 0,
  });
  expect(() => reserveCall(store, goal.id, "summary", 1, "summary")).toThrow(
    /BUDGET/,
  );
});
it("enforces a live deadline despite continuous model output and closes the request", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-live-budget-"));
  const openResponses = new Set<http.ServerResponse>();
  let requests = 0;
  let closedAt = 0;
  const server = http.createServer((request, response) => {
    requests++;
    request.resume();
    response.writeHead(200, { "content-type": "text/event-stream" });
    openResponses.add(response);
    const timer = setInterval(
      () =>
        response.write(
          "data: " +
            JSON.stringify({
              id: "stream",
              object: "chat.completion.chunk",
              choices: [
                {
                  index: 0,
                  delta: { content: "still running " },
                  finish_reason: null,
                },
              ],
            }) +
            "\n\n",
        ),
      25,
    );
    response.on("close", () => {
      clearInterval(timer);
      openResponses.delete(response);
      closedAt = Date.now();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as net.AddressInfo;
  const host = new RuntimeHost(path.join(root, "data"));
  const client = new HostClient(host.dataDir);
  cleanup.push(async () => {
    client.close();
    await host.stop();
    for (const response of openResponses) response.destroy();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await host.start();
  const project = (await client.request("createProject", {
    rootPath: root,
  })) as { id: string };
  const session = (await client.request("createSession", {
    projectId: project.id,
  })) as { id: string };
  await client.request("saveProvider", {
    id: "live",
    name: "Live",
    protocol: "openai-chat",
    baseUrl: "http://127.0.0.1:" + address.port + "/v1",
    modelId: "fixture",
    contextWindow: 8192,
    apiKey: "fixture",
  });
  const goal = host.store.createGoal(
    project.id,
    "stop continuously streaming output",
    ["deadline"],
  );
  const setBudget = (timeMs: number) =>
    host.store.db
      .prepare("UPDATE goals SET budget_json = ? WHERE id = ?")
      .run(
        JSON.stringify({ steps: 10, tokens: 100000, timeMs, concurrency: 1 }),
        goal.id,
      );
  setBudget(60_000);
  const run = (await client.request("sendMessage", {
    sessionId: session.id,
    prompt: "stream forever",
    mode: "goal",
    goalId: goal.id,
    providerId: "live",
  })) as { runId: string };
  // Starting the Engine can take longer than a short budget, so the budget
  // runs out only while the model is already streaming.
  await expect.poll(() => requests, { timeout: 30_000 }).toBeGreaterThan(0);
  expect(closedAt).toBe(0);
  const deadline = Date.now();
  setBudget(1);
  await expect
    .poll(() => host.store.listGoals().find((g) => g.id === goal.id)?.status, {
      timeout: 4000,
    })
    .toBe("budget_exceeded");
  await expect.poll(() => closedAt, { timeout: 2000 }).toBeGreaterThan(0);
  expect(closedAt - deadline).toBeLessThanOrEqual(2000);
  expect(host.store.getRun(run.runId)?.status).toBe("cancelled");
}, 60_000);
it("persists structured questions, validates answers and resolves once", async () => {
  const { store, session } = await fixture();
  const service = new InteractionService(store, () => {});
  const run = store.createRun(session.id);
  const abort = new AbortController();
  const waiting = service.request(
    session.id,
    run.id,
    { method: "select", title: "choose", options: ["A", "B"] },
    abort.signal,
  );
  const request = service.list()[0]!;
  expect(() => service.answer(request.id, request.revision, "C")).toThrow(
    /Invalid/,
  );
  service.answer(request.id, request.revision, "B");
  expect(await waiting).toMatchObject({ value: "B" });
  expect(() => service.answer(request.id, request.revision, "A")).toThrow(
    /CONFLICT/,
  );
  const pending = service.request(
    session.id,
    run.id,
    { method: "input" },
    abort.signal,
  );
  abort.abort();
  expect(await pending).toMatchObject({ cancelled: true });
});
it("invalidates old plan approval on edit and binds execution to session/version/digest", async () => {
  const { store, session } = await fixture();
  const service = new InteractionService(store, () => {});
  const first = service.proposePlan(session.id, "first");
  service.decidePlan(first.id, first.version, first.digest, true, "human");
  const edited = service.proposePlan(session.id, "edited", first.id);
  expect(() =>
    service.consumePlan(first.id, session.id, first.version, first.digest),
  ).toThrow(/NOT_APPROVED/);
  service.decidePlan(edited.id, edited.version, edited.digest, true, "human");
  expect(
    service.consumePlan(edited.id, session.id, edited.version, edited.digest)
      .status,
  ).toBe("consumed");
  expect(() =>
    service.consumePlan(edited.id, session.id, edited.version, edited.digest),
  ).toThrow(/NOT_APPROVED/);
});
it("persists mutation outcomes, deduplicates operation IDs and rejects conflicting reuse", async () => {
  const { store } = await fixture();
  expect(store.claimOperation("op", "hash")).toBe(true);
  store.finishOperation("op", "succeeded", { once: 1 });
  expect(store.claimOperation("op", "hash")).toBe(false);
  expect(store.getOperation("op")).toMatchObject({
    outcome: "succeeded",
    result: { once: 1 },
  });
  expect(() => store.claimOperation("op", "other")).toThrow(/CONFLICT/);
});
it("restores authoritative approvals through HostClient and resolves an operation once", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-approval-reconcile-"),
  );
  const host = new RuntimeHost(root);
  const client = new HostClient(root);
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
  const session = host.store.createSession(project.id, "source");
  const run = host.store.createRun(session.id);
  let effects = 0;
  const state = host as unknown as {
    requestApproval(input: Record<string, unknown>): Promise<boolean>;
  };
  const waiting = state
    .requestApproval({
      sessionId: session.id,
      runId: run.id,
      tool: "shell",
      args: { command: "fixture" },
      risk: "command",
    })
    .then((allowed) => {
      if (allowed) effects++;
      return allowed;
    });
  await client.connect();
  const snapshot = (await client.request("snapshot")) as {
    hostEpoch: string;
    snapshotSequence: number;
    pendingApprovals: {
      id: string;
      revision: number;
      projectId: string;
      cwd: string;
    }[];
  };
  expect(snapshot.hostEpoch).toBeTruthy();
  const approval = snapshot.pendingApprovals[0]!;
  expect(approval).toMatchObject({
    projectId: project.id,
    cwd: root,
    revision: 1,
  });
  const params = {
    approvalId: approval.id,
    expectedRevision: 1,
    decision: "approved",
    operationId: "approve-once",
  };
  await client.request("resolveApproval", params);
  expect(await waiting).toBe(true);
  await expect(
    client.request("resolveApproval", params),
  ).resolves.toMatchObject({ outcome: "succeeded" });
  expect(effects).toBe(1);
  await expect(
    client.request("resolveApproval", {
      ...params,
      decision: "denied",
      operationId: "stale",
    }),
  ).resolves.toMatchObject({
    outcome: "conflict",
    approval: { status: "approved" },
  });
  expect(
    ((await client.request("snapshot")) as { pendingApprovals: unknown[] })
      .pendingApprovals,
  ).toEqual([]);
  await expect(
    client.request("getOperation", { operationId: "approve-once" }),
  ).resolves.toMatchObject({ outcome: "succeeded" });
  const goal = host.store.createGoal(project.id, "no bypass", ["test"]);
  const failure = await client
    .request(
      "updateGoal",
      { goalId: goal.id, status: "completed" },
      { operationId: "no-bypass" },
    )
    .catch((error) => error);
  expect(parseHostRequestFailure(failure)).toMatchObject({
    outcome: "unknown",
    operationId: "no-bypass",
  });
  expect(host.store.listGoals().find((g) => g.id === goal.id)?.status).toBe(
    "draft",
  );
});
it("persists interrupted questions and rejects old approval after process recovery", async () => {
  const { store, session } = await fixture();
  const run = store.createRun(session.id);
  const service = new InteractionService(store, () => {});
  const abort = new AbortController();
  const waiting = service.request(
    session.id,
    run.id,
    { method: "input", required: true },
    abort.signal,
  );
  const request = service.list()[0]!;
  const recovered = new InteractionService(store, () => {});
  recovered.recover();
  expect(recovered.list()[0]?.status).toBe("interrupted");
  expect(() => recovered.answer(request.id, 1, "late")).toThrow(/CONFLICT/);
  abort.abort();
  // The original process would be gone; settle its synthetic waiter explicitly.
  (
    service as unknown as {
      pending: Map<string, (result: Record<string, unknown>) => void>;
    }
  ).pending.get(request.id)?.({ cancelled: true });
  await waiting;
});
/** Let a goal make one call of a model at this address, as the Engine does. */
async function callOfGoal(
  baseUrl: string,
  protocol: ProviderProtocol = "openai-chat",
) {
  const { store, project, session } = await fixture();
  const goal = store.createGoal(project.id, "usage");
  new GoalController(store).start(goal.id);
  const proxy = await startBudgetProxy(
    store,
    goal.id,
    store.createRun(session.id).id,
    {
      id: "fixture",
      name: "fixture",
      protocol,
      baseUrl,
      modelId: "fixture",
      contextWindow: 1024,
      hasCredential: false,
      capabilities: {
        tools: false,
        images: false,
        reasoning: false,
        parallelTools: false,
      },
      enabled: true,
      updatedAt: new Date().toISOString(),
    },
    new AbortController().signal,
  );
  try {
    const response = await fetch(
      proxy.baseUrl +
        (protocol === "openai-responses" ? "/responses" : "/chat/completions"),
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: [] }),
      },
    );
    const answer = await response.text();
    await expect
      .poll(() => readBudget(store, goal.id).calls[0]?.status)
      .not.toBe("reserved");
    return { answer, budget: readBudget(store, goal.id) };
  } finally {
    await proxy.dispose();
  }
}
const listen = async (server: net.Server) => {
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  cleanup.push(async () => {
    if (server instanceof http.Server) server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return (server.address() as net.AddressInfo).port;
};
it.each([
  ["openai-chat", { usage: { total_tokens: 18_000 } }],
  [
    "openai-responses",
    {
      type: "response.completed",
      response: { usage: { input_tokens: 17_000, output_tokens: 1_000 } },
    },
  ],
] as const)(
  "reports a provider (%s) exceeding its declared reservation rather than hiding overshoot",
  async (protocol, answer) => {
    const port = await listen(
      http.createServer((request, response) => {
        request.resume();
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(`data: ${JSON.stringify(answer)}\n\n`);
      }),
    );
    const { budget } = await callOfGoal(`http://127.0.0.1:${port}`, protocol);
    expect(budget.chargedTokens).toBe(18000);
    expect(budget.overshootTokens).toBe(18000 - 1024 - 16384);
  },
);
describe("a goal behind a proxy", () => {
  const behind = (proxy: string) => {
    for (const name of ["http_proxy", "https_proxy", "no_proxy"])
      for (const spelling of [name, name.toUpperCase()])
        vi.stubEnv(spelling, undefined);
    // Set after clearing uppercase spellings so case-insensitive Windows env keeps it.
    vi.stubEnv("http_proxy", proxy);
  };
  it.each([
    [
      "asks for a password",
      "http",
      "HTTP/1.1 407 Proxy Authentication Required\r\n\r\n",
      "Proxy response (407)",
    ],
    ["hangs up", "http", "", "Proxy Connection failed"],
    [
      "is none for SOCKS",
      "socks5",
      "HTTP/1.1 400 Bad Request\r\n\r\n",
      "SOCKS",
    ],
  ])(
    "is not charged when the proxy %s, and names the reason",
    async (_, protocol, answer, reason) => {
      const port = await listen(
        net.createServer((socket) => {
          socket.on("error", () => {});
          socket.once("data", () => socket.end(answer));
        }),
      );
      behind(`${protocol}://127.0.0.1:${port}`);
      const result = await callOfGoal("http://model.example.test");
      expect(result.answer).toContain(
        "GOAL_MODEL_UNREACHABLE: http://model.example.test: ",
      );
      expect(result.answer).toContain(reason);
      expect(result.answer).not.toContain("cancelled");
      expect(result.budget).toMatchObject({
        chargedTokens: 0,
        reservedTokens: 0,
        calls: [{ status: "released" }],
      });
    },
  );
  it("is charged for a call that the model got, also without an answer", async () => {
    const model = await listen(
      http.createServer((request) => {
        request.resume().on("end", () => request.socket.destroy());
      }),
    );
    const proxy = http.createServer();
    proxy.on("connect", (_request, socket) => {
      const inner = net.connect(model, "127.0.0.1", () => {
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        socket.pipe(inner).pipe(socket);
      });
      inner.on("error", () => socket.destroy());
      socket.on("error", () => inner.destroy());
    });
    behind(`http://127.0.0.1:${await listen(proxy)}`);
    const { budget } = await callOfGoal("http://model.example.test");
    expect(budget).toMatchObject({
      chargedTokens: 1024 + 16_384,
      calls: [{ status: "charged" }],
    });
  });
});
it("times out and cancels waiting requests without replay, releasing pending slots", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-deadline-"));
  const host = new RuntimeHost(root);
  const client = new HostClient(root);
  cleanup.push(async () => {
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  await host.start();
  await client.connect();
  const state = client as unknown as {
    socket: net.Socket;
    pending: Map<string, unknown>;
  };
  const write = vi.spyOn(state.socket, "write").mockReturnValue(true);
  try {
    await expect(
      client.request(
        "createSession",
        { projectId: "fixture" },
        { timeoutMs: 10, operationId: "deadline-op" },
      ),
    ).rejects.toMatchObject({
      code: "REQUEST_TIMEOUT",
      outcome: "unknown",
      operationId: "deadline-op",
    });
    const abort = new AbortController();
    const pending = client.request("hostStatus", {}, { signal: abort.signal });
    const rejection = expect(pending).rejects.toMatchObject({
      code: "REQUEST_CANCELLED",
    });
    await Promise.resolve();
    abort.abort();
    await rejection;
    expect(state.pending.size).toBe(0);
    expect(write).toHaveBeenCalledTimes(2);
    expect(requestTimeoutMs("hostStatus")).toBe(15000);
    expect(requestTimeoutMs("createSession")).toBe(30000);
    expect(requestTimeoutMs("backupData")).toBe(300000);
    expect(requestTimeoutMs("downloadUpdate")).toBe(300000);
  } finally {
    write.mockRestore();
  }
});
