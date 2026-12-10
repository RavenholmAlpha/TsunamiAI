import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import type { SubagentRecord } from "../src/runtime/subagent-service.js";
import type { ApprovalSummary, RunEvent } from "../src/shared/contracts.js";

it("emits the same durable approval identity for concurrent cross-project child sources", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-approval-identity-"),
  );
  const host = new RuntimeHost(path.join(root, "data"));
  const client = new HostClient(host.dataDir);
  const waiting: Promise<boolean>[] = [];
  try {
    await host.start();
    await fs.mkdir(path.join(root, "B"));
    const a = host.store.createProject({ rootPath: root, name: "A" });
    const b = host.store.createProject({
      rootPath: path.join(root, "B"),
      name: "B",
    });
    host.store.setSetting("lastProjectId", a.id);
    const state = host as unknown as {
      requestApproval(input: Record<string, unknown>): Promise<boolean>;
      subagents: { records: Map<string, SubagentRecord> };
    };
    const events: RunEvent[] = [];
    client.onEvent((event) => {
      if (event.type === "approval.created") events.push(event);
    });
    await client.connect();
    for (const project of [a, b]) {
      const parent = host.store.createSession(project.id, "same title");
      const child = host.store.createSession(
        project.id,
        "same title",
        "execute",
        "native",
        parent.id,
      );
      const run = host.store.createRun(child.id);
      const record: SubagentRecord = {
        id: "agent_" + project.id,
        parentSessionId: parent.id,
        sessionId: child.id,
        runId: run.id,
        projectId: project.id,
        role: "general-purpose",
        description: "fixture",
        status: "running",
        permissionMode: "ask",
        readOnly: false,
        background: true,
      };
      host.store.saveSubagent(record);
      state.subagents.records.set(record.id, record);
      waiting.push(
        state.requestApproval({
          sessionId: child.id,
          runId: run.id,
          tool: "shell",
          args: { command: "echo fixture" },
          risk: "command",
        }),
      );
    }
    await expect.poll(() => events.length).toBe(2);
    const snapshot = (await client.request("snapshot")) as {
      pendingApprovals: ApprovalSummary[];
    };
    for (const event of events) {
      const approval = event.payload.approval as ApprovalSummary;
      const queried = await client.request("getApproval", {
        approvalId: approval.id,
      });
      expect(approval).toEqual(queried);
      expect(
        snapshot.pendingApprovals.find((a) => a.id === approval.id),
      ).toEqual(approval);
      expect(event).toMatchObject({
        projectId: approval.projectId,
        sessionId: approval.sessionId,
        runId: approval.runId,
        agentId: approval.agentId,
      });
      for (const key of [
        "revision",
        "cwd",
        "agentId",
        "parentSessionId",
        "projectId",
        "sessionId",
        "runId",
        "scope",
      ] as const)
        expect(event.payload[key]).toEqual(approval[key]);
      expect(approval.agentId).toBe("agent_" + approval.projectId);
      expect(approval.cwd).toBe(
        approval.projectId === a.id ? a.rootPath : b.rootPath,
      );
      expect(approval.revision).toBe(1);
      expect(approval.scope).toBe("once");
      await client.request("resolveApproval", {
        approvalId: approval.id,
        expectedRevision: 1,
        decision: "denied",
        operationId: "deny_" + approval.id,
      });
    }
    expect(await Promise.all(waiting)).toEqual([false, false]);
  } finally {
    client.close();
    await host.stop();
    await Promise.all(waiting);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
it("does not weaken the rejection of legacy/missing-identity grant requests", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-approval-missing-"),
  );
  const host = new RuntimeHost(root);
  const client = new HostClient(root);
  try {
    await host.start();
    const project = host.store.createProject({ rootPath: root });
    const session = host.store.createSession(project.id, "legacy");
    const run = host.store.createRun(session.id);
    const approval = host.store.createApproval({
      sessionId: session.id,
      runId: run.id,
      tool: "shell",
      args: {},
      risk: "legacy",
    });
    await expect(
      client.request("approve", { approvalId: approval.id, allowed: true }),
    ).resolves.toMatchObject({ resolved: false });
    expect(host.store.getApproval(approval.id)).toMatchObject({
      status: "denied",
      allowed: false,
    });
  } finally {
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
