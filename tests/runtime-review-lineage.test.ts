import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { resolveExecutionConfig } from "../src/runtime/execution-config.js";
import { RuntimeHost } from "../src/runtime/host.js";
import type { MultiAgentCoordinator } from "../src/runtime/multi-agent.js";

const execute = promisify(execFile);
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
async function fixture() {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-review-lineage-"),
  );
  const repo = path.join(root, "repo");
  await fs.mkdir(repo);
  for (const args of [
    ["init", "-q"],
    ["config", "user.name", "Fixture"],
    ["config", "user.email", "fixture@example.invalid"],
  ])
    await execute("git", args, { cwd: repo });
  await fs.writeFile(path.join(repo, "README"), "fixture");
  await execute("git", ["add", "."], { cwd: repo });
  await execute("git", ["commit", "-qm", "initial"], { cwd: repo });
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const data = JSON.parse(body);
      const messages = data.messages as { role: string }[];
      const called = messages.some((message) => message.role === "tool");
      const delta = called
        ? { content: "fixture complete" }
        : {
            tool_calls: [
              {
                index: 0,
                id: "lineage_write",
                type: "function",
                function: {
                  name: "write",
                  arguments: JSON.stringify({
                    path: "effect.txt",
                    content: "allowed fixture",
                  }),
                },
              },
            ],
          };
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        "data: " +
          JSON.stringify({
            choices: [
              {
                index: 0,
                delta,
                finish_reason: called ? "stop" : "tool_calls",
              },
            ],
          }) +
          "\n\ndata: [DONE]\n\n",
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const host = new RuntimeHost(path.join(root, "data"));
  const client = new HostClient(host.dataDir);
  await host.start();
  cleanup.push(async () => {
    client.close();
    await host.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  const project = host.store.createProject({
    rootPath: repo,
    permissionMode: "yolo",
  });
  await client.request("saveProvider", {
    id: "local",
    name: "Local",
    protocol: "openai-chat",
    baseUrl: "http://127.0.0.1:" + address.port + "/v1",
    modelId: "fixture",
    apiKey: "synthetic",
    contextWindow: 8192,
    tools: true,
  });
  const parent = host.store.createSession(project.id, "parent");
  const run = host.store.createRun(parent.id);
  host.store.setRunConfig(run.id, {
    mode: "execute",
    permissionMode: "yolo",
    effectiveConfig: resolveExecutionConfig(host.store, project.id, {
      permissionMode: "yolo",
      providerId: "local",
    }),
  });
  host.store.updateRun(run.id, "succeeded");
  return { root, repo, host, client, project, parent };
}
it("current ask bounds a historical yolo parent and a real write remains approval-gated", async () => {
  const { repo, host, client, project, parent } = await fixture();
  host.store.db
    .prepare("UPDATE projects SET permission_mode='ask' WHERE id=?")
    .run(project.id);
  const child = host.store.createSession(
    project.id,
    "child",
    "execute",
    "native",
    parent.id,
  );
  expect(
    resolveExecutionConfig(host.store, project.id, {
      parentSessionId: parent.id,
      permissionMode: "yolo",
    }).permissionMode,
  ).toBe("ask");
  const started = (await client.request("sendMessage", {
    sessionId: child.id,
    prompt: "write fixture",
    permissionMode: "yolo",
    providerId: "local",
  })) as { runId: string };
  await expect
    .poll(() => host.store.listPendingApprovals().length, { timeout: 10000 })
    .toBe(1);
  expect(
    host.store.getRunConfig(started.runId)?.effectiveConfig?.permissionMode,
  ).toBe("ask");
  await expect(fs.stat(path.join(repo, "effect.txt"))).rejects.toThrow();
  await client.request("abortRun", { runId: started.runId });
}, 20000);
it("Host rejects unrelated project parents before batch owner or worker side effects", async () => {
  const { root, host, client, parent } = await fixture();
  const foreignRoot = path.join(root, "foreign");
  await fs.mkdir(foreignRoot);
  const foreign = host.store.createProject({
    rootPath: foreignRoot,
    permissionMode: "ask",
  });
  const before = host.store.listSessions().length;
  await expect(
    client.request("runMultiAgent", {
      projectId: foreign.id,
      parentSessionId: parent.id,
      permissionMode: "yolo",
      providerId: "local",
      tasks: [{ id: "task", prompt: "write fixture" }],
    }),
  ).rejects.toThrow(/Parent session.*trusted worker lineage/);
  expect(host.store.listSessions()).toHaveLength(before);
  expect(host.store.listUnfinishedAgentGroups()).toEqual([]);
  expect(() =>
    resolveExecutionConfig(host.store, foreign.id, {
      parentSessionId: parent.id,
    }),
  ).toThrow(/Parent session/);
});
it("actual coordinator-created worker lineage admits a legal worker but preserves current ancestor ceilings", async () => {
  const { host, client, project, parent } = await fixture();
  const coordinator = (
    host as unknown as { coordinator: MultiAgentCoordinator }
  ).coordinator;
  const worker = await coordinator.createWorkspace(
    project.id,
    "batch",
    "worker",
    "Trusted worker",
    "yolo",
  );
  expect(
    host.store.projectPolicyChain(worker.projectId).map((p) => p.id),
  ).toEqual([worker.projectId, project.id]);
  const session = host.store.createSession(
    worker.projectId,
    "worker",
    "execute",
    "native",
    parent.id,
  );
  expect(
    resolveExecutionConfig(host.store, worker.projectId, {
      parentSessionId: parent.id,
      permissionMode: "yolo",
    }).permissionMode,
  ).toBe("yolo");
  const started = (await client.request("sendMessage", {
    sessionId: session.id,
    permissionMode: "yolo",
    providerId: "local",
    prompt: "write fixture",
  })) as { runId: string };
  await expect
    .poll(() => host.store.getRun(started.runId)?.status, { timeout: 10000 })
    .toBe("succeeded");
  expect(
    await fs.readFile(path.join(worker.worktreePath, "effect.txt"), "utf8"),
  ).toBe("allowed fixture");
  expect(host.store.listPendingApprovals()).toEqual([]);
  host.store.db
    .prepare("UPDATE projects SET permission_mode='ask' WHERE id=?")
    .run(project.id);
  expect(
    resolveExecutionConfig(host.store, worker.projectId, {
      parentSessionId: parent.id,
      permissionMode: "yolo",
    }).permissionMode,
  ).toBe("ask");
}, 20000);
