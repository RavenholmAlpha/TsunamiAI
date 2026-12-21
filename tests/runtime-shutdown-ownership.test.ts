import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { EngineAdapter } from "../src/runtime/engine-adapter.js";
import { GitService } from "../src/runtime/git.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { MultiAgentCoordinator } from "../src/runtime/multi-agent.js";
import { SubagentService } from "../src/runtime/subagent-service.js";

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  vi.restoreAllMocks();
});
async function fixture(expectsFinalizationFailure = false) {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-shutdown-owner-"),
  );
  const seen = deferred();
  const server = http.createServer((request, response) => {
    request.resume();
    seen.resolve();
    response.writeHead(200, { "content-type": "text/event-stream" });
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
                  delta: { content: "continuing " },
                  finish_reason: null,
                },
              ],
            }) +
            "\n\n",
        ),
      25,
    );
    response.once("close", () => clearInterval(timer));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const host = new RuntimeHost(path.join(root, "data"));
  const client = new HostClient(host.dataDir);
  await host.start();
  const project = host.store.createProject({ rootPath: root });
  const session = host.store.createSession(project.id, "live");
  await client.request("saveProvider", {
    id: "fixture",
    name: "fixture",
    protocol: "openai-chat",
    modelId: "fixture",
    baseUrl: "http://127.0.0.1:" + address.port + "/v1",
    apiKey: "synthetic",
    contextWindow: 8192,
  });
  const goal = host.store.createGoal(project.id, "live cancellation", [], {
    budget: { timeMs: 60000 },
  });
  cleanup.push(async () => {
    client.close();
    if (expectsFinalizationFailure)
      await expect(host.stop()).rejects.toThrow(/finalization/);
    else await host.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const run = (await client.request("sendMessage", {
    sessionId: session.id,
    prompt: "continue",
    goalId: goal.id,
    providerId: "fixture",
  })) as { runId: string };
  await seen.promise;
  return { host, client, run, goal };
}
it.each([false, true])(
  "owns late dispose across visible cancellation and immediate idempotent stop (deadline=%s)",
  async (deadline) => {
    const entered = deferred();
    const release = deferred();
    const original = EngineAdapter.prototype.dispose;
    vi.spyOn(EngineAdapter.prototype, "dispose").mockImplementation(
      async function (this: EngineAdapter) {
        entered.resolve();
        await release.promise;
        return original.call(this);
      },
    );
    const { host, client, run, goal } = await fixture();
    const close = vi.spyOn(host.store, "close");
    const unhandled: unknown[] = [];
    const listener = (error: unknown) => unhandled.push(error);
    process.on("unhandledRejection", listener);
    let cancelled: Promise<unknown> | undefined;
    try {
      if (deadline) {
        // Only now: starting the Engine can take longer than a short budget.
        host.store.db
          .prepare("UPDATE goals SET budget_json=? WHERE id=?")
          .run(JSON.stringify({ ...goal.budget, timeMs: 1 }), goal.id);
        await expect
          .poll(
            () => host.store.listGoals().find((g) => g.id === goal.id)?.status,
            { timeout: 5000 },
          )
          .toBe("budget_exceeded");
      } else
        cancelled = client.request("abortRun", { runId: run.runId }).then(
          () => undefined,
          (error) => error,
        );
      await entered.promise;
      expect(host.store.getRun(run.runId)?.status).toBe("cancelled");
      const stopping = host.stop();
      expect(host.stop()).toBe(stopping);
      const observed = expect(stopping).resolves.toBeUndefined();
      expect(close).not.toHaveBeenCalled();
      release.resolve();
      await observed;
      await cancelled;
      expect(close).toHaveBeenCalledTimes(1);
      await host.stop();
      expect(close).toHaveBeenCalledTimes(1);
      expect(unhandled).toEqual([]);
    } finally {
      release.resolve();
      process.off("unhandledRejection", listener);
    }
  },
  20000,
);
it.each(["coordinator", "subagent"] as const)(
  "drains admitted %s workspace preparation before Store.close",
  async (owner) => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-preparing-owner-"),
    );
    // Only a Git project gives its workers worktrees.
    const repository = path.join(root, "project");
    await fs.mkdir(repository);
    const git = new GitService();
    await git.run(repository, ["init", "-q"]);
    const host = new RuntimeHost(path.join(root, "data"));
    await host.start();
    const project = host.store.createProject({ rootPath: repository });
    const parent = host.store.createSession(project.id, "parent");
    const entered = deferred();
    const release = deferred();
    vi.spyOn(GitService.prototype, "createWorktree").mockImplementation(
      async () => {
        entered.resolve();
        await release.promise;
        return { path: root, branch: "fixture" } as Awaited<
          ReturnType<GitService["createWorktree"]>
        >;
      },
    );
    const state = host as unknown as {
      coordinator: MultiAgentCoordinator;
      subagents: SubagentService;
    };
    const operation =
      owner === "coordinator"
        ? state.coordinator.createWorkspace(
            project.id,
            "batch",
            "task",
            "fixture",
            "ask",
          )
        : state.subagents.spawn(
            { sessionId: parent.id, permissionMode: "ask" },
            {
              description: "fixture",
              prompt: "fixture",
              subagent_type: "general-purpose",
              run_in_background: true,
            },
          );
    const rejected = operation.then(
      () => "resolved",
      (error) => String(error),
    );
    try {
      await entered.promise;
      const close = vi.spyOn(host.store, "close");
      const stopping = host.stop();
      const observed = expect(stopping).resolves.toBeUndefined();
      expect(close).not.toHaveBeenCalled();
      release.resolve();
      await observed;
      expect(await rejected).toMatch(/stopping/);
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      release.resolve();
      await host.stop();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  15000,
);
it("observes late finalization rejection and closes Store only after all writers settle", async () => {
  const entered = deferred();
  const release = deferred();
  const original = EngineAdapter.prototype.dispose;
  vi.spyOn(EngineAdapter.prototype, "dispose").mockImplementation(
    async function (this: EngineAdapter) {
      entered.resolve();
      await release.promise;
      await original.call(this);
      throw new Error("deliberate late dispose failure");
    },
  );
  const { host, client, run } = await fixture(true);
  const close = vi.spyOn(host.store, "close");
  const aborted = client.request("abortRun", { runId: run.runId }).then(
    () => undefined,
    (error) => error,
  );
  await entered.promise;
  const stopping = host.stop();
  const failure = expect(stopping).rejects.toThrow(/finalization/);
  expect(close).not.toHaveBeenCalled();
  release.resolve();
  await failure;
  await aborted;
  expect(close).toHaveBeenCalledTimes(1);
}, 20000);
