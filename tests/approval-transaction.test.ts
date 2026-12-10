import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { RuntimeStore } from "../src/runtime/store.js";

it("atomically approves only when the associated run is still active and owned by the session", async () => {
  const root = await fs.mkdtemp(
    path.join(os.tmpdir(), "tsunami-approval-txn-"),
  );
  const store = new RuntimeStore(root);
  try {
    const project = store.createProject({ rootPath: root, name: "Fixture" });
    const session = store.createSession(project.id, "active");
    const run = store.createRun(session.id);
    const active = store.createApproval({
      sessionId: session.id,
      runId: run.id,
      tool: "write",
      args: {},
      risk: "fixture",
    });
    expect(store.approveActiveApproval(active.id)).toMatchObject({
      approved: true,
      runId: run.id,
      sessionId: session.id,
    });
    expect(store.getApproval(active.id)?.allowed).toBe(true);

    const staleRun = store.createRun(session.id);
    store.updateRun(staleRun.id, "succeeded");
    const stale = store.createApproval({
      sessionId: session.id,
      runId: staleRun.id,
      tool: "write",
      args: {},
      risk: "fixture",
    });
    expect(store.approveActiveApproval(stale.id)).toMatchObject({
      approved: false,
    });
    expect(store.getApproval(stale.id)?.status).toBe("pending");
    expect(store.getApproval(stale.id)?.allowed).toBeUndefined();

    const otherSession = store.createSession(project.id, "other");
    const foreign = store.createApproval({
      sessionId: session.id,
      runId: store.createRun(otherSession.id).id,
      tool: "write",
      args: {},
      risk: "fixture",
    });
    expect(store.approveActiveApproval(foreign.id)).toMatchObject({
      approved: false,
    });
  } finally {
    store.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
