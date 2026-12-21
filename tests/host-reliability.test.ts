import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import { RuntimeStore } from "../src/runtime/store.js";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("Runtime Host reliability", () => {
  it("classifies stale runs with an active tool as unknown", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-recovery-"));
    roots.push(root);
    const store = new RuntimeStore(root);
    const project = store.createProject({ rootPath: root, name: "Fixture" });
    const session = store.createSession(project.id, "Recovery");
    const unknownRun = store.createRun(session.id, "fixture", "fixture");
    store.updateRun(unknownRun.id, "running");
    store.emit({
      projectId: project.id,
      sessionId: session.id,
      runId: unknownRun.id,
      type: "tool.running",
      payload: { tool: "write_file" },
    });
    const interruptedRun = store.createRun(session.id, "fixture", "fixture");
    // Every run starts with this event; without one its history counts as lost.
    store.emit({
      projectId: project.id,
      sessionId: session.id,
      runId: interruptedRun.id,
      type: "run.queued",
      payload: {},
    });
    store.updateRun(interruptedRun.id, "running");
    const recovered = store.recoverStaleRunsDetailed();
    expect(recovered).toEqual([
      { runId: unknownRun.id, status: "unknown" },
      { runId: interruptedRun.id, status: "interrupted" },
    ]);
    expect(
      store.listRuns().find((run) => run.id === unknownRun.id)?.status,
    ).toBe("unknown");
    expect(
      store.listRuns().find((run) => run.id === interruptedRun.id)?.status,
    ).toBe("interrupted");
    store.close();
  });

  it("persists approval state independently from the in-memory resolver", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-approval-"));
    roots.push(root);
    const store = new RuntimeStore(root);
    const project = store.createProject({ rootPath: root, name: "Fixture" });
    const session = store.createSession(project.id, "Approval");
    const run = store.createRun(session.id);
    const approval = store.createApproval({
      projectId: project.id,
      sessionId: session.id,
      runId: run.id,
      tool: "shell",
      args: { command: "echo ok" },
      risk: "shell command",
    });
    expect(store.listPendingApprovals()).toHaveLength(1);
    expect(store.resolveApproval(approval.id, true)).toBe(true);
    expect(store.listPendingApprovals()).toHaveLength(0);
    expect(store.getApproval(approval.id)?.allowed).toBe(true);
    store.close();
  });

  it("catches up persisted events and deduplicates them after reconnect", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "tsunami-events-"));
    roots.push(root);
    const dataDir = path.join(root, "data");
    const host = new RuntimeHost(dataDir);
    await host.start();
    try {
      const stored = host.store.emit({
        type: "fixture.persisted",
        payload: { ok: true },
      });
      const first = new HostClient(dataDir);
      const received: string[] = [];
      first.onEvent((event) => received.push(event.eventId));
      await first.connect();
      expect(received).toContain(stored.eventId);
      first.close();

      const second = new HostClient(dataDir);
      const replayed: string[] = [];
      second.onEvent((event) => replayed.push(event.eventId));
      await second.connect();
      expect(replayed).toEqual([]);
      second.close();
    } finally {
      await host.stop();
    }
  });

  it("does not replace a live host when a second host starts", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-single-host-"),
    );
    roots.push(root);
    const dataDir = path.join(root, "data");
    const first = new RuntimeHost(dataDir);
    await first.start();
    const second = new RuntimeHost(dataDir);
    await expect(second.start()).rejects.toThrow(/already running/i);
    const client = new HostClient(dataDir);
    await expect(client.request("hostStatus")).resolves.toMatchObject({
      status: "ready",
    });
    client.close();
    await first.stop();
    await second.stop();
  });

  it("refuses a schedule without a pinned model rather than returning a fake queued result", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-schedule-host-"),
    );
    roots.push(root);
    const dataDir = path.join(root, "data");
    const host = new RuntimeHost(dataDir, 60 * 60 * 1000);
    const client = new HostClient(dataDir);
    const events: string[] = [];
    client.onEvent((event) => events.push(event.type));
    try {
      await host.start();
      const project = (await client.request("createProject", {
        rootPath: root,
        name: "Schedule Host",
      })) as { id: string };
      const schedule = (await client.request("createSchedule", {
        projectId: project.id,
        name: "manual",
        intervalMs: 60 * 60 * 1000,
        template: "manual schedule fixture",
      })) as { id: string };
      await expect(
        client.request("runSchedule", { scheduleId: schedule.id }),
      ).rejects.toThrow(/NEEDS_CONFIGURATION/);
      expect(host.store.listRuns()).toEqual([]);
      expect(events).not.toContain("schedule.started");
    } finally {
      client.close();
      await host.stop();
    }
  });

  it("aborts the active Engine request when Host IPC cancels a run", async () => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-abort-host-"),
    );
    roots.push(root);
    const dataDir = path.join(root, "data");
    let markRequestSeen: (() => void) | undefined;
    let markRequestClosed: (() => void) | undefined;
    const requestSeen = new Promise<void>((resolve) => {
      markRequestSeen = resolve;
    });
    const requestClosed = new Promise<void>((resolve) => {
      markRequestClosed = resolve;
    });
    const server = http.createServer((request, response) => {
      if (request.url !== "/v1/chat/completions") {
        response.writeHead(404);
        response.end();
        return;
      }
      request.resume();
      request.on("end", () => markRequestSeen?.());
      // The request body has already ended by the time the model is waiting
      // for a response, so Node emits `close` rather than `aborted` when the
      // Engine worker tears down the pending HTTP connection.
      request.on("close", () => markRequestClosed?.());
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    expect(address && typeof address === "object").toBe(true);
    if (!address || typeof address !== "object")
      throw new Error("Server did not start");
    const host = new RuntimeHost(dataDir, 60 * 60 * 1000);
    const client = new HostClient(dataDir);
    try {
      await host.start();
      const project = (await client.request("createProject", {
        rootPath: root,
        name: "Abort Host",
      })) as { id: string };
      const session = (await client.request("createSession", {
        projectId: project.id,
        title: "Abort fixture",
      })) as { id: string };
      await client.request("saveProvider", {
        id: "abort-fixture",
        name: "Abort fixture",
        protocol: "openai-chat",
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        modelId: "fixture",
        apiKey: "fixture",
        tools: true,
      });
      const run = (await client.request("sendMessage", {
        sessionId: session.id,
        prompt: "Hold this request until cancellation.",
        mode: "execute",
        permissionMode: "auto",
      })) as { runId: string };
      await requestSeen;
      await client.request("abortRun", { runId: run.runId });
      await Promise.race([
        requestClosed,
        new Promise<never>((_, reject) =>
          setTimeout(
            () =>
              reject(new Error("Engine request was not closed after abort")),
            5_000,
          ),
        ),
      ]);
      const snapshot = (await client.request("snapshot")) as {
        runs: Array<{ id: string; status: string }>;
      };
      expect(
        snapshot.runs.find((candidate) => candidate.id === run.runId)?.status,
      ).toBe("cancelled");
    } finally {
      client.close();
      await host.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
