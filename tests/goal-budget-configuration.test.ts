import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import {
  ABSOLUTE_BUDGET_LIMITS,
  resolveExecutionConfig,
} from "../src/runtime/execution-config.js";
import {
  chargeCall,
  readBudget,
  reserveCall,
} from "../src/runtime/goal-budget.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { RuntimeStore } from "../src/runtime/store.js";
import type { AppSnapshot, Goal } from "../src/shared/contracts.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
async function fixture() {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-budget-config-"),
  );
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
it("persists explicit create/update budgets and retains legacy defaults after reopening SQLite", async () => {
  const { host, client, project } = await fixture();
  const legacy = (await client.request("createGoal", {
    projectId: project.id,
    objective: "legacy",
  })) as Goal;
  expect(legacy.budget.tokens).toBe(100000);
  const goal = (await client.request("createGoal", {
    projectId: project.id,
    objective: "large",
    budget: { tokens: 500000, concurrency: 3 },
  })) as Goal;
  expect(goal.budget).toMatchObject({
    tokens: 500000,
    concurrency: 3,
    steps: 20,
  });
  const updated = (await client.request("updateGoal", {
    goalId: goal.id,
    budget: { tokens: 600000, timeMs: 10000 },
  })) as Goal;
  expect(updated.budget).toMatchObject({
    tokens: 600000,
    timeMs: 10000,
    concurrency: 3,
  });
  expect(
    JSON.parse(
      (
        host.store.db
          .prepare("SELECT budget_json FROM goals WHERE id = ?")
          .get(goal.id) as { budget_json: string }
      ).budget_json,
    ),
  ).toEqual(updated.budget);
  const reopened = new RuntimeStore(host.dataDir);
  try {
    expect(reopened.listGoals().find((g) => g.id === goal.id)?.budget).toEqual(
      updated.budget,
    );
  } finally {
    reopened.close();
  }
});
it.each([
  null,
  [],
  "budget",
  { tokens: 0 },
  { tokens: -1 },
  { tokens: 0.1 },
  { tokens: null },
  { tokens: Number.MAX_SAFE_INTEGER + 1 },
  { tokens: ABSOLUTE_BUDGET_LIMITS.tokens + 1 },
  { concurrency: 33 },
  { steps: 10001 },
  { timeMs: ABSOLUTE_BUDGET_LIMITS.timeMs + 1 },
  { costUSD: 1 },
  { mystery: 10 },
])(
  "rejects malformed create/update budget before any Goal mutation: %j",
  async (budget) => {
    const { host, client, project } = await fixture();
    const goal = (await client.request("createGoal", {
      projectId: project.id,
      objective: "unchanged",
    })) as Goal;
    const before = JSON.stringify(host.store.listGoals());
    const events = host.store.listEvents().length;
    await expect(
      client.request("createGoal", {
        projectId: project.id,
        objective: "bad",
        budget,
      }),
    ).rejects.toThrow(/BUDGET|budget/);
    await expect(
      client.request("updateGoal", {
        goalId: goal.id,
        budget,
        status: "active",
        progress: "must roll back",
      }),
    ).rejects.toThrow(/BUDGET|budget/);
    expect(JSON.stringify(host.store.listGoals())).toBe(before);
    expect(host.store.listEvents().length).toBe(events);
  },
);
it("validates finite direct Store inputs, rolls back a failed event and never resets consumed/reserved ledger", async () => {
  const { host, client, project } = await fixture();
  expect(() =>
    host.store.createGoal(project.id, "bad", [], {
      budget: { tokens: Infinity },
    }),
  ).toThrow(/INVALID_BUDGET/);
  expect(() =>
    host.store.createGoal(project.id, "bad", [], { budget: { tokens: NaN } }),
  ).toThrow(/INVALID_BUDGET/);
  const goal = (await client.request("createGoal", {
    projectId: project.id,
    objective: "ledger",
    budget: { tokens: 500000 },
  })) as Goal;
  await client.request("startGoal", { goalId: goal.id });
  const first = reserveCall(host.store, goal.id, "main", 150000);
  chargeCall(host.store, goal.id, first, 100);
  reserveCall(host.store, goal.id, "child", 100000);
  const ledger = readBudget(host.store, goal.id);
  ledger.activeMs = 2000;
  Object.assign(ledger, {
    settledCostUSD: 0.12,
    pricingRevision: "fixture-v1",
  });
  host.store.saveDocument("goal-budget", goal.id, ledger);
  host.store.updateGoal(goal.id, { continuationCount: 4 });
  await client.request("pauseGoal", { goalId: goal.id });
  const before = JSON.stringify(readBudget(host.store, goal.id));
  await expect(
    client.request("updateGoal", {
      goalId: goal.id,
      budget: { tokens: 249999 },
    }),
  ).rejects.toThrow(/requires >= 250000/);
  await expect(
    client.request("updateGoal", { goalId: goal.id, budget: { timeMs: 1999 } }),
  ).rejects.toThrow(/requires >= 2000/);
  await expect(
    client.request("updateGoal", { goalId: goal.id, budget: { steps: 3 } }),
  ).rejects.toThrow(/requires >= 4/);
  const emit = vi.spyOn(host.store, "emit").mockImplementationOnce(() => {
    throw new Error("injected event failure");
  });
  expect(() =>
    host.store.updateGoal(goal.id, { budget: { tokens: 700000 } }),
  ).toThrow(/injected/);
  emit.mockRestore();
  expect(
    host.store.listGoals().find((g) => g.id === goal.id)?.budget.tokens,
  ).toBe(500000);
  const result = (await client.request("updateGoal", {
    goalId: goal.id,
    budget: { tokens: 300000, timeMs: 5000 },
  })) as Goal;
  expect(result.continuationCount).toBe(4);
  expect(JSON.stringify(readBudget(host.store, goal.id))).toBe(before);
  expect(result.budget.tokens).toBe(300000);
});
it("requires pause for active decreases, protects slots, terminal state and true parent constraints", async () => {
  const { host, client, project } = await fixture();
  const parent = (await client.request("createGoal", {
    projectId: project.id,
    objective: "parent",
    budget: { tokens: 500000 },
  })) as Goal;
  const child = (await client.request("createGoal", {
    projectId: project.id,
    objective: "child",
    parentGoalId: parent.id,
    budget: { tokens: 300000 },
  })) as Goal;
  await expect(
    client.request("updateGoal", {
      goalId: child.id,
      budget: { tokens: 500001 },
    }),
  ).rejects.toThrow(/PARENT/);
  await expect(
    client.request("updateGoal", {
      goalId: parent.id,
      budget: { tokens: 299999 },
    }),
  ).rejects.toThrow(/PARENT/);
  await client.request("updateGoal", {
    goalId: parent.id,
    budget: { tokens: 700000 },
  });
  await client.request("updateGoal", {
    goalId: child.id,
    budget: { tokens: 600000 },
  });
  await client.request("startGoal", { goalId: child.id });
  await expect(
    client.request("updateGoal", {
      goalId: child.id,
      budget: { tokens: 500000 },
    }),
  ).rejects.toThrow(/pause/);
  const a = reserveCall(host.store, child.id, "a", 1);
  const b = reserveCall(host.store, child.id, "b", 1);
  await client.request("pauseGoal", { goalId: child.id });
  await expect(
    client.request("updateGoal", {
      goalId: child.id,
      budget: { concurrency: 1 },
    }),
  ).rejects.toThrow(/requires >= 2/);
  chargeCall(host.store, child.id, a);
  chargeCall(host.store, child.id, b);
  await client.request("cancelGoal", { goalId: child.id });
  await expect(
    client.request("updateGoal", {
      goalId: child.id,
      budget: { tokens: 600001 },
    }),
  ).rejects.toThrow(/terminal/);
  const session = host.store.createSession(
    project.id,
    "unbounded parent default",
  );
  const run = host.store.createRun(session.id);
  host.store.setRunConfig(run.id, {
    mode: "execute",
    permissionMode: "ask",
    effectiveConfig: resolveExecutionConfig(host.store, project.id),
  });
  expect(
    resolveExecutionConfig(host.store, project.id, {
      parentSessionId: session.id,
      limits: { tokens: 800000 },
    }).limits.tokens,
  ).toBe(800000);
  host.store.setRunConfig(run.id, {
    mode: "execute",
    permissionMode: "ask",
    goalId: parent.id,
  });
  expect(() =>
    resolveExecutionConfig(host.store, project.id, {
      parentSessionId: session.id,
      limits: { tokens: 700001 },
    }),
  ).toThrow(/PARENT/);
});
it("resumes an explicitly expanded exhausted budget without clearing charges or counting downtime", async () => {
  const { host, client, project } = await fixture();
  const goal = (await client.request("createGoal", {
    projectId: project.id,
    objective: "recover",
    budget: { tokens: 1000 },
  })) as Goal;
  await client.request("startGoal", { goalId: goal.id });
  const call = reserveCall(host.store, goal.id, "fixture", 1000);
  chargeCall(host.store, goal.id, call);
  host.store.updateGoal(goal.id, {
    status: "budget_exceeded",
    blockers: ["Goal shared budget exceeded", "unrelated blocker"],
  });
  await expect(
    client.request("resumeGoal", { goalId: goal.id }),
  ).resolves.toMatchObject({ status: "budget_exceeded" });
  await client.request("updateGoal", {
    goalId: goal.id,
    budget: { tokens: 2000 },
  });
  const result = (await client.request("resumeGoal", {
    goalId: goal.id,
  })) as Goal;
  expect(result.status).toBe("active");
  expect(result.blockers).toEqual(["unrelated blocker"]);
  expect(readBudget(host.store, goal.id).chargedTokens).toBe(1000);
});
it("does not advertise legacy exhausted usage as resumable and accepts exact absolute bounds explicitly", async () => {
  const { host, client, project } = await fixture();
  const goal = (await client.request("createGoal", {
    projectId: project.id,
    objective: "legacy usage",
    budget: { tokens: 1000 },
  })) as Goal;
  host.store.attachGoalRun(goal.id, "legacy-run");
  host.store.updateGoalRun("legacy-run", {
    status: "succeeded",
    tokens: 1000,
    durationMs: 20,
  });
  host.store.updateGoal(goal.id, { status: "budget_exceeded" });
  expect(
    host.store.listGoals().find((g) => g.id === goal.id)?.allowedActions,
  ).not.toContain("resume");
  await client.request("updateGoal", {
    goalId: goal.id,
    budget: { tokens: 2000 },
  });
  expect(
    host.store.listGoals().find((g) => g.id === goal.id)?.allowedActions,
  ).toContain("resume");
  const bound = (await client.request("createGoal", {
    projectId: project.id,
    objective: "explicit input bounds",
    budget: ABSOLUTE_BUDGET_LIMITS,
  })) as Goal;
  expect(bound.budget).toEqual(ABSOLUTE_BUDGET_LIMITS);
});
it("reconciles budget mutation operation fingerprints without repeating or accepting different amounts", async () => {
  const { host, client, project } = await fixture();
  const goal = (await client.request("createGoal", {
    projectId: project.id,
    objective: "idempotent",
  })) as Goal;
  const params = { goalId: goal.id, budget: { tokens: 500000 } };
  await client.request("updateGoal", params, { operationId: "budget-op" });
  await expect(
    client.request("updateGoal", params, { operationId: "budget-op" }),
  ).resolves.toMatchObject({ outcome: "succeeded" });
  await expect(
    client.request(
      "updateGoal",
      { ...params, budget: { tokens: 600000 } },
      { operationId: "budget-op" },
    ),
  ).rejects.toThrow(/CONFLICT/);
  expect(host.store.listGoals()[0]?.budget.tokens).toBe(500000);
});
it.each([128000, 200000])(
  "admits a %i-context local model with an explicit sufficient budget and rejects the insufficient default early",
  async (contextWindow) => {
    const { host, client, project } = await fixture();
    let requests = 0;
    const server = http.createServer((request, response) => {
      requests++;
      request.resume();
      response.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (delta: object, finish_reason: string | null = null) =>
        "data: " +
        JSON.stringify({
          id: "fixture",
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        "\n\n";
      response.end(
        chunk({ role: "assistant", content: "local fixture done" }) +
          chunk({}, "stop") +
          "data: [DONE]\n\n",
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    cleanup.push(async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const address = server.address() as AddressInfo;
    await client.request("saveProvider", {
      id: "large",
      name: "large local",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:" + address.port + "/v1",
      modelId: "fixture",
      contextWindow,
      apiKey: "synthetic",
    });
    const session = host.store.createSession(project.id, "large model");
    const goal = (await client.request("createGoal", {
      projectId: project.id,
      objective: "large context fixture",
    })) as Goal;
    const params = {
      sessionId: session.id,
      prompt: "fixture",
      goalId: goal.id,
      providerId: "large",
    };
    await expect(client.request("sendMessage", params)).rejects.toThrow(
      'requiredMinimumTotalTokens":' + (contextWindow + 1),
    );
    expect(requests).toBe(0);
    expect(host.store.listRuns()).toEqual([]);
    await client.request("updateGoal", {
      goalId: goal.id,
      budget: { tokens: contextWindow + 16384 + 100000 },
    });
    const run = (await client.request("sendMessage", params)) as {
      runId: string;
    };
    await expect
      .poll(() => host.store.getRun(run.runId)?.status, { timeout: 12000 })
      .toBe("succeeded");
    expect(requests).toBeGreaterThan(0);
    expect(readBudget(host.store, goal.id).chargedTokens).toBe(
      contextWindow + 16384,
    );
  },
  20000,
);
it("leaves no server open after a run whose model the budget refuses", async () => {
  const { client, project } = await fixture();
  // Without a context length, nothing can be reserved for a call of the model.
  await client.request("saveProvider", {
    id: "p",
    name: "p",
    protocol: "openai-chat",
    baseUrl: "http://127.0.0.1:9/v1",
    modelId: "fixture",
    apiKey: "synthetic",
    tools: true,
  });
  const servers = () =>
    process.getActiveResourcesInfo().filter((name) => name === "TCPServerWrap");
  const before = servers();
  await client.request("runMultiAgent", {
    projectId: project.id,
    tasks: [{ id: "a", prompt: "one" }],
  });
  await vi.waitFor(async () => {
    const { runs } = (await client.request("snapshot")) as AppSnapshot;
    expect(runs.map(({ status }) => status)).toEqual(["failed"]);
  }, 20_000);
  expect(servers()).toEqual(before);
});
