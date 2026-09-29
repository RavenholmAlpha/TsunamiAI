import { describe, expect, it } from "vitest";
import {
  isNearBottom,
  reduceApprovals,
  removeApproval,
} from "../src/renderer/approvalQueue.js";
import type { RunEvent } from "../src/shared/contracts.js";

function event(
  type: string,
  payload: Record<string, unknown> = {},
  runId = "run-1",
): RunEvent {
  return {
    eventId: `${type}-${String(payload.approvalId ?? runId)}`,
    sequence: 1,
    timestamp: "2026-01-01T00:00:00.000Z",
    schemaVersion: 1,
    runId,
    type,
    payload,
  };
}

describe("approval queue", () => {
  it("keeps concurrent approvals instead of overwriting the first", () => {
    let queue = reduceApprovals(
      [],
      event("approval.created", { approvalId: "a" }),
    );
    queue = reduceApprovals(
      queue,
      event("approval.created", { approvalId: "b" }, "run-2"),
    );
    expect(queue.map((item) => item.payload.approvalId)).toEqual(["a", "b"]);
    // Replayed events do not duplicate an entry.
    expect(
      reduceApprovals(queue, event("approval.created", { approvalId: "a" })),
    ).toBe(queue);
  });

  it("drops resolved approvals and those of runs that ended", () => {
    let queue = reduceApprovals(
      [],
      event("approval.created", { approvalId: "a" }),
    );
    queue = reduceApprovals(
      queue,
      event("approval.created", { approvalId: "b" }, "run-2"),
    );
    expect(
      reduceApprovals(
        queue,
        event("approval.resolved", { approvalId: "a" }),
      ).map((item) => item.payload.approvalId),
    ).toEqual(["b"]);
    expect(
      reduceApprovals(queue, event("run.cancelled", {}, "run-2")).map(
        (item) => item.payload.approvalId,
      ),
    ).toEqual(["a"]);
    expect(removeApproval(queue, "missing")).toBe(queue);
  });

  it("detects whether the transcript is scrolled to the bottom", () => {
    expect(
      isNearBottom({ scrollTop: 920, scrollHeight: 1000, clientHeight: 60 }),
    ).toBe(true);
    expect(
      isNearBottom({ scrollTop: 200, scrollHeight: 1000, clientHeight: 60 }),
    ).toBe(false);
  });
});
