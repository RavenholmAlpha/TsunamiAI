import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { approvalRuleKey, RuntimeHost } from "../src/runtime/host.js";

it.each([
  "succeeded",
  "failed",
  "cancelled",
  "interrupted",
  "unknown",
  "missing",
  "foreign",
] as const)("refuses stale pending approval for %s run", async (state) => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-stale-approval-"),
  );
  const host = new RuntimeHost(root);
  const client = new HostClient(root);
  await host.start();
  try {
    const project = host.store.createProject({
      rootPath: root,
      name: "Fixture",
    });
    const session = host.store.createSession(project.id, "Owner");
    const other = host.store.createSession(project.id, "Other");
    const run = host.store.createRun(
      state === "foreign" ? other.id : session.id,
    );
    if (state !== "missing" && state !== "foreign")
      host.store.updateRun(run.id, state);
    const approval = host.store.createApproval({
      sessionId: session.id,
      runId: state === "missing" ? "absent" : run.id,
      tool: "write",
      args: { path: "fixture" },
      risk: "fixture",
    });
    expect(
      await client.request("approve", {
        approvalId: approval.id,
        allowed: true,
        remember: true,
      }),
    ).toMatchObject({ resolved: false });
    expect(host.store.getApproval(approval.id)?.allowed).toBe(false);
    const rules = (
      host as unknown as { sessionApprovalRules: Map<string, Set<string>> }
    ).sessionApprovalRules;
    expect(rules.get(session.id)?.size ?? 0).toBe(0);
  } finally {
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

it("cannot remember an already resolved approval through replayed IPC", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-approval-replay-"),
  );
  const host = new RuntimeHost(root);
  const client = new HostClient(root);
  await host.start();
  try {
    const project = host.store.createProject({
      rootPath: root,
      name: "Fixture",
    });
    const session = host.store.createSession(project.id, "Approval");
    const run = host.store.createRun(session.id);
    const create = () =>
      host.store.createApproval({
        projectId: project.id,
        sessionId: session.id,
        runId: run.id,
        tool: "write",
        args: { path: "a", content: "x" },
        risk: "write",
      });
    const rejected = create();
    host.store.resolveApproval(rejected.id, false);
    await client.request("approve", {
      approvalId: rejected.id,
      allowed: true,
      remember: true,
    });
    const rules = (
      host as unknown as { sessionApprovalRules: Map<string, Set<string>> }
    ).sessionApprovalRules;
    expect(rules.get(session.id)?.size ?? 0).toBe(0);
    const orphaned = create();
    await expect(
      client.request("approve", { approvalId: orphaned.id, allowed: true }),
    ).resolves.toMatchObject({ resolved: false });
    const waiting = (
      host as unknown as {
        requestApproval(input: Record<string, unknown>): Promise<boolean>;
      }
    ).requestApproval({
      projectId: project.id,
      sessionId: session.id,
      runId: run.id,
      tool: "write",
      args: { path: "a", content: "x" },
      risk: "write",
    });
    const pending = host.store.listPendingApprovals()[0]!;
    await client.request("approve", {
      approvalId: pending.id,
      allowed: true,
      remember: true,
    });
    expect(await waiting).toBe(true);
    expect(
      rules
        .get(session.id)
        ?.has(approvalRuleKey("write", { path: "a", content: "x" }, "write")!),
    ).toBe(true);
    expect(
      rules
        .get(session.id)
        ?.has(approvalRuleKey("write", { path: "b", content: "x" }, "write")!),
    ).toBe(false);
  } finally {
    client.close();
    await host.stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
