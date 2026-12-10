import { describe, expect, it } from "vitest";
import { goalActionForStatus } from "../src/renderer/GoalPanel";
import { mergeHistory } from "../src/renderer/useSessionHistory";
import {
  approvalEvent,
  recoverApprovals,
} from "../src/renderer/workspaceRecovery";
import { maturitySnapshot } from "./maturity-workspace.fixture";

describe("maturity workspace state boundaries", () => {
  it("restores persisted approvals without events and retains source identity", () => {
    const queue = recoverApprovals(maturitySnapshot, []);
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({
      projectId: "p2",
      sessionId: "s2",
      runId: "r2",
      agentId: "worker-2",
      payload: { revision: 1, cwd: "C:/fixture/other-project" },
    });
  });
  it("does not resurrect an approval resolved after the snapshot", () => {
    const created = approvalEvent(maturitySnapshot.pendingApprovals![0]!);
    const resolved = {
      ...created,
      eventId: "resolved",
      sequence: 11,
      type: "approval.resolved",
    };
    expect(
      recoverApprovals(maturitySnapshot, [
        resolved,
        { ...created, sequence: 9 },
      ]),
    ).toEqual([]);
  });
  it("ignores legacy peers instead of treating old events as authoritative", () => {
    expect(
      recoverApprovals({ ...maturitySnapshot, schemaVersion: undefined }, []),
    ).toEqual([]);
  });
  it("deduplicates page boundaries while retaining equal-timestamp insertion order", () => {
    const message = (id: string, text = id) => ({
      id,
      sessionId: "s",
      role: "user" as const,
      text,
      createdAt: "2026-01-01",
    });
    expect(
      mergeHistory(
        [message("z"), message("a")],
        [message("a", "updated"), message("b")],
      ).map((item) => [item.id, item.text]),
    ).toEqual([
      ["z", "z"],
      ["a", "updated"],
      ["b", "b"],
    ]);
  });
  it("does not offer direct start for blocked or exhausted Goals", () => {
    expect(goalActionForStatus("blocked")).toBeUndefined();
    expect(goalActionForStatus("budget_exceeded")).toBeUndefined();
  });
});
