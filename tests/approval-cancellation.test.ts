import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { HostClient } from "../src/desktop/host-client.js";
import { RuntimeHost } from "../src/runtime/host.js";
import type { RunEvent } from "../src/shared/contracts.js";

type ApprovalHooks = {
  requestApproval(input: {
    tool: string;
    args: Record<string, unknown>;
    risk: string;
    runId: string;
    sessionId: string;
  }): Promise<boolean>;
  broadcast(event: RunEvent): void;
};

it.each(["abort", "terminal", "stop"] as const)(
  "denies unresolved approvals on %s and refuses later approval creation",
  async (action) => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "tsunami-approval-cancel-"),
    );
    const host = new RuntimeHost(root);
    const hooks = host as unknown as ApprovalHooks;
    const client = new HostClient(root);
    let stopped = false;
    await host.start();
    try {
      const project = host.store.createProject({
        rootPath: root,
        name: "Fixture",
      });
      const session = host.store.createSession(project.id, "Approval");
      const run = host.store.createRun(session.id);
      const input = {
        tool: "write",
        args: { path: "fixture.txt" },
        risk: "fixture",
        runId: run.id,
        sessionId: session.id,
      };
      const waiting = hooks.requestApproval(input);
      const approval = host.store.listPendingApprovals()[0];
      expect(approval).toBeDefined();
      if (action === "abort")
        await client.request("abortRun", { runId: run.id });
      else if (action === "terminal") {
        host.store.updateRun(run.id, "succeeded");
        hooks.broadcast(
          host.store.emit({
            type: "run.finished",
            runId: run.id,
            sessionId: session.id,
            payload: {},
          }),
        );
      } else {
        client.close();
        await host.stop();
        stopped = true;
      }
      expect(await waiting).toBe(false);
      expect(await hooks.requestApproval(input)).toBe(false);
      if (!stopped) {
        expect(host.store.listPendingApprovals()).toEqual([]);
        const replay = await client.request("approve", {
          approvalId: approval!.id,
          allowed: true,
          remember: true,
        });
        expect(replay).toMatchObject({ resolved: false });
        expect(host.store.getApproval(approval!.id)?.allowed).toBe(false);
      }
    } finally {
      client.close();
      if (!stopped) await host.stop();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
);
