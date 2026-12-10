import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { SecretStore } from "../src/runtime/secrets.js";
import { RuntimeStore } from "../src/runtime/store.js";
import type { QueuedMessage } from "../src/shared/contracts.js";

const roots: string[] = [];
const stores: RuntimeStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) {
    const resolved = path.resolve(root);
    if (!resolved.startsWith(path.resolve(os.tmpdir()) + path.sep))
      throw new Error(
        "Refusing to remove a fixture outside the temp directory",
      );
    await fs.rm(resolved, { recursive: true, force: true, maxRetries: 5 });
  }
});

async function fixtureRoot() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-queue-test-"));
  roots.push(root);
  return root;
}

async function modelFixture() {
  const responses: http.ServerResponse[] = [];
  const requests: Record<string, unknown>[] = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += String(chunk);
    });
    request.on("end", () => {
      requests.push(JSON.parse(body));
      responses.push(response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address !== "object") throw new Error("No model port");
  return {
    requests,
    url: `http://127.0.0.1:${address.port}/v1`,
    reply: () => {
      const response = responses.shift();
      if (!response) throw new Error("No pending model request");
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: { content: "Verified fixture reply" },
              finish_reason: "stop",
            },
          ],
        })}\n\ndata: [DONE]\n\n`,
      );
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function setupHost(root: string, url: string) {
  const host = new RuntimeHost(path.join(root, "data"), 3_600_000);
  await host.start();
  const client = new HostClient(host.dataDir);
  const project = (await client.request("createProject", {
    rootPath: root,
  })) as {
    id: string;
  };
  const session = (await client.request("createSession", {
    projectId: project.id,
  })) as { id: string };
  await client.request("saveProvider", {
    id: "queue-fixture",
    name: "Queue fixture",
    protocol: "openai-chat",
    baseUrl: url,
    modelId: "fixture",
    contextWindow: 8192,
    apiKey: "fixture",
    tools: true,
    enabled: true,
  });
  return { host, client, project, session };
}

describe("persistent message queue", () => {
  it("continues queued messages after the UI disconnects and keeps their launch settings", async () => {
    const root = await fixtureRoot();
    const model = await modelFixture();
    const { host, client, session } = await setupHost(root, model.url);
    try {
      await client.request("enqueueMessage", {
        id: "first",
        sessionId: session.id,
        prompt: "First request",
        mode: "execute",
        permissionMode: "ask",
        providerId: "queue-fixture",
      });
      await expect
        .poll(() => model.requests.length, { timeout: 10_000 })
        .toBe(1);
      const second = (await client.request("enqueueMessage", {
        id: "second",
        sessionId: session.id,
        prompt: "Second request",
        mode: "plan",
        permissionMode: "ask",
        providerId: "queue-fixture",
      })) as QueuedMessage;
      expect(second).toMatchObject({
        id: "second",
        status: "queued",
        mode: "plan",
        permissionMode: "ask",
        providerId: "queue-fixture",
      });
      await client.request("setSetting", {
        key: "permissionMode",
        value: "yolo",
      });
      client.close();
      model.reply();
      await expect
        .poll(() => model.requests.length, { timeout: 10_000 })
        .toBe(2);
      model.reply();
      await expect
        .poll(
          () =>
            host.store.listRuns().filter((run) => run.status === "succeeded")
              .length,
          { timeout: 10_000 },
        )
        .toBe(2);
      const messages = host.store.listMessages(session.id);
      expect(
        messages
          .filter((message) => message.role === "user")
          .map((message) => message.text),
      ).toEqual(["First request", "Second request"]);
    } finally {
      client.close();
      await host.stop();
      await model.close();
    }
  }, 30_000);

  it("deduplicates accepted requests and can cancel a pending message", async () => {
    const root = await fixtureRoot();
    const model = await modelFixture();
    const { host, client, session } = await setupHost(root, model.url);
    try {
      const input = {
        id: "first",
        sessionId: session.id,
        prompt: "First request",
        mode: "execute",
        permissionMode: "ask",
        providerId: "queue-fixture",
      };
      const first = (await client.request(
        "enqueueMessage",
        input,
      )) as QueuedMessage;
      const duplicate = (await client.request(
        "enqueueMessage",
        input,
      )) as QueuedMessage;
      expect(duplicate.id).toBe(first.id);
      await expect
        .poll(() => model.requests.length, { timeout: 10_000 })
        .toBe(1);
      await client.request("enqueueMessage", {
        ...input,
        id: "cancel-me",
        prompt: "Do not run this",
      });
      await client.request("cancelQueuedMessage", { id: "cancel-me" });
      model.reply();
      await expect
        .poll(() => host.store.listRuns()[0]?.status, { timeout: 10_000 })
        .toBe("succeeded");
      expect(model.requests).toHaveLength(1);
      expect(
        host.store
          .listMessages(session.id)
          .filter((message) => message.role === "user"),
      ).toHaveLength(1);
      expect(host.store.getQueuedMessage("cancel-me")?.status).toBe(
        "cancelled",
      );
      await expect(
        client.request("enqueueMessage", {
          ...input,
          prompt: "Different payload",
        }),
      ).rejects.toThrow(/different|conflict/i);
    } finally {
      client.close();
      await host.stop();
      await model.close();
    }
  }, 30_000);

  it("persists queued content and requires explicit retry after an interrupted dispatch", async () => {
    const root = await fixtureRoot();
    const store = new RuntimeStore(root);
    stores.push(store);
    const project = store.createProject({ rootPath: root });
    const session = store.createSession(project.id);
    store.enqueueMessage({
      id: "persisted",
      sessionId: session.id,
      prompt: "Persist this task",
      mode: "execute",
      permissionMode: "ask",
      providerId: "fixture",
      attachmentIds: [],
    });
    expect(store.claimNextQueuedMessage(session.id)?.id).toBe("persisted");
    store.close();
    const reopened = new RuntimeStore(root);
    stores.push(reopened);
    try {
      reopened.recoverMessageQueue();
      expect(reopened.getQueuedMessage("persisted")).toMatchObject({
        prompt: "Persist this task",
        status: "failed",
      });
      expect(reopened.claimNextQueuedMessage(session.id)).toBeUndefined();
      reopened.retryQueuedMessage("persisted");
      expect(reopened.claimNextQueuedMessage(session.id)?.prompt).toBe(
        "Persist this task",
      );
    } finally {
      reopened.close();
    }
  });

  it("restores an unclaimed queue when the Host starts", async () => {
    const root = await fixtureRoot();
    const model = await modelFixture();
    const dataDir = path.join(root, "data");
    const store = new RuntimeStore(dataDir);
    stores.push(store);
    const project = store.createProject({ rootPath: root });
    const session = store.createSession(project.id);
    store.saveProvider({
      id: "queue-fixture",
      name: "Queue fixture",
      protocol: "openai-chat",
      baseUrl: model.url,
      modelId: "fixture",
      credentialRef: "queue-fixture-key",
      enabled: true,
      capabilities: {
        tools: true,
        images: false,
        reasoning: false,
        parallelTools: false,
      },
    });
    await new SecretStore(dataDir).set("queue-fixture-key", "fixture");
    store.enqueueMessage({
      id: "startup",
      sessionId: session.id,
      prompt: "Run after recovery",
      mode: "plan",
      permissionMode: "ask",
      providerId: "queue-fixture",
      attachmentIds: [],
    });
    store.close();
    const host = new RuntimeHost(dataDir, 3_600_000);
    try {
      await host.start();
      await expect
        .poll(() => model.requests.length, { timeout: 10_000 })
        .toBe(1);
      model.reply();
      await expect
        .poll(() => host.store.listRuns()[0]?.status, { timeout: 10_000 })
        .toBe("succeeded");
    } finally {
      await host.stop();
      await model.close();
    }
  }, 30_000);

  it("fails closed if the saved model configuration changes while a task is queued", async () => {
    const root = await fixtureRoot();
    const model = await modelFixture();
    const { host, client, session } = await setupHost(root, model.url);
    try {
      const input = {
        id: "first",
        sessionId: session.id,
        prompt: "First request",
        mode: "execute",
        permissionMode: "ask",
        providerId: "queue-fixture",
      };
      await client.request("enqueueMessage", input);
      await expect
        .poll(() => model.requests.length, { timeout: 10_000 })
        .toBe(1);
      await client.request("enqueueMessage", {
        ...input,
        id: "pinned-model",
        prompt: "Use the original model",
      });
      await client.request("saveProvider", {
        id: "queue-fixture",
        name: "Queue fixture",
        protocol: "openai-chat",
        baseUrl: model.url,
        modelId: "changed-model",
        apiKey: "fixture",
        tools: true,
        enabled: true,
      });
      model.reply();
      await expect
        .poll(() => host.store.getQueuedMessage("pinned-model")?.status, {
          timeout: 10_000,
        })
        .toBe("failed");
      expect(model.requests).toHaveLength(1);
      expect(host.store.getQueuedMessage("pinned-model")?.error).toMatch(
        /model|configuration/i,
      );
    } finally {
      client.close();
      await host.stop();
      await model.close();
    }
  }, 30_000);

  it("preserves partial Goal metrics when an aborted run does not include final usage", async () => {
    const root = await fixtureRoot();
    const model = await modelFixture();
    const { host, client, project, session } = await setupHost(root, model.url);
    try {
      const goal = (await client.request("createGoal", {
        projectId: project.id,
        objective: "Preserve partial usage",
        acceptanceCriteria: ["verified"],
      })) as { id: string };
      const run = (await client.request("sendMessage", {
        sessionId: session.id,
        prompt: "Hold this goal run",
        mode: "goal",
        goalId: goal.id,
        providerId: "queue-fixture",
        permissionMode: "ask",
      })) as { runId: string };
      await expect
        .poll(() => model.requests.length, { timeout: 10_000 })
        .toBe(1);
      host.store.updateGoalRun(run.runId, {
        tokens: 45,
        durationMs: 200,
        evidence: ["partial result"],
      });
      await client.request("pauseGoal", { goalId: goal.id });
      await client.request("abortRun", { runId: run.runId });
      await expect
        .poll(() => host.store.getGoalRun(run.runId)?.status, {
          timeout: 5_000,
        })
        .toBe("cancelled");
      expect(host.store.getGoalRun(run.runId)).toMatchObject({
        tokens: 45,
        durationMs: 200,
        evidence: ["partial result"],
      });
    } finally {
      client.close();
      await host.stop();
      await model.close();
    }
  }, 30_000);

  it("cancels an unconfirmed intent before a delayed original request can arrive", async () => {
    const root = await fixtureRoot();
    const model = await modelFixture();
    const { host, client, project, session } = await setupHost(root, model.url);
    try {
      const input = {
        id: "late-original",
        projectId: project.id,
        sessionId: session.id,
        prompt: "This request was cancelled before acknowledgement",
        mode: "execute",
        permissionMode: "ask",
        providerId: "queue-fixture",
        attachmentIds: [],
      };
      await client.request("cancelQueuedMessage", input);
      await expect(
        client.request("enqueueMessage", input),
      ).resolves.toMatchObject({
        id: "late-original",
        status: "cancelled",
      });
      expect(host.store.listRuns()).toEqual([]);
      expect(host.store.listMessages(session.id)).toEqual([]);
      expect(model.requests).toEqual([]);
    } finally {
      client.close();
      await host.stop();
      await model.close();
    }
  });

  it("does not leave a runnable row if an unknown cancellation is interrupted", async () => {
    const root = await fixtureRoot();
    const model = await modelFixture();
    const { host, client, project, session } = await setupHost(root, model.url);
    const cancelled = vi
      .spyOn(host.store, "cancelQueuedMessage")
      .mockImplementationOnce(() => {
        throw new Error("Injected interruption before cancellation commit");
      });
    try {
      await expect(
        client.request("cancelQueuedMessage", {
          id: "atomic-cancel",
          projectId: project.id,
          sessionId: session.id,
          prompt: "Never execute",
          mode: "execute",
          permissionMode: "ask",
          providerId: "queue-fixture",
          attachmentIds: [],
        }),
      ).rejects.toThrow(/Injected interruption/);
      expect(host.store.getQueuedMessage("atomic-cancel")).toBeUndefined();
    } finally {
      cancelled.mockRestore();
      client.close();
      await host.stop();
      await model.close();
    }
  });
});
