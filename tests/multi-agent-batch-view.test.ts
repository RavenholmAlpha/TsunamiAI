import { describe, expect, it } from "vitest";
import {
  type MultiAgentBatchView,
  reduceMultiAgentBatches,
  summarizeDiff,
} from "../src/renderer/GoalPanel.js";
import type { RunEvent } from "../src/shared/contracts.js";

function event(
  type: string,
  payload: Record<string, unknown>,
  runId?: string,
): RunEvent {
  return {
    eventId: `evt_${type}_${Math.random()}`,
    sequence: 1,
    timestamp: new Date(0).toISOString(),
    schemaVersion: 1,
    type,
    ...(runId ? { runId } : {}),
    payload,
  } as RunEvent;
}

const initial: MultiAgentBatchView[] = [
  {
    batchId: "multi_1",
    done: false,
    tasks: [
      { taskId: "task-1", title: "Parser", status: "pending" },
      { taskId: "task-2", title: "Tests", status: "pending" },
    ],
  },
];

describe("reduceMultiAgentBatches", () => {
  it("tracks dispatch, completion, cancellation and batch end", () => {
    let batches = reduceMultiAgentBatches(
      initial,
      event(
        "multi_agent.dispatched",
        { batchId: "multi_1", taskId: "task-1", worktreePath: "C:/wt/task-1" },
        "run-1",
      ),
    );
    expect(batches[0]?.tasks[0]).toMatchObject({
      status: "running",
      runId: "run-1",
      worktreePath: "C:/wt/task-1",
    });
    batches = reduceMultiAgentBatches(
      batches,
      event(
        "multi_agent.completed",
        {
          batchId: "multi_1",
          taskId: "task-1",
          status: "succeeded",
          verified: true,
          diff: "diff --git a/x b/x\n--- a/x\n+++ b/x\n+one\n+two\n-old\n",
        },
        "run-1",
      ),
    );
    expect(batches[0]?.tasks[0]).toMatchObject({
      status: "succeeded",
      verified: true,
      diffSummary: "1 file, +2 −1",
    });
    batches = reduceMultiAgentBatches(
      batches,
      event(
        "multi_agent.dispatched",
        { batchId: "multi_1", taskId: "task-2" },
        "run-2",
      ),
    );
    // cancelled carries only the worker runId, not the batchId.
    batches = reduceMultiAgentBatches(
      batches,
      event("multi_agent.cancelled", { taskId: "task-2" }, "run-2"),
    );
    expect(batches[0]?.tasks[1]?.status).toBe("cancelled");
    batches = reduceMultiAgentBatches(
      batches,
      event("multi_agent.finished", { batchId: "multi_1" }),
    );
    expect(batches[0]?.done).toBe(true);
  });

  it("leaves a completion without a verification claim unverified", () => {
    const batches = reduceMultiAgentBatches(
      initial,
      event("multi_agent.completed", {
        batchId: "multi_1",
        taskId: "task-1",
        status: "succeeded",
      }),
    );
    expect(batches[0]?.tasks[0]).toMatchObject({
      status: "succeeded",
      verified: false,
    });
  });

  it("records skipped reasons and aborted batch errors", () => {
    let batches = reduceMultiAgentBatches(
      initial,
      event("multi_agent.skipped", {
        batchId: "multi_1",
        taskId: "task-2",
        reason: "dependency failed",
      }),
    );
    expect(batches[0]?.tasks[1]).toMatchObject({
      status: "skipped",
      error: "dependency failed",
    });
    batches = reduceMultiAgentBatches(
      batches,
      event("multi_agent.aborted", { batchId: "multi_1", error: "boom" }),
    );
    expect(batches[0]).toMatchObject({ done: true, error: "boom" });
  });

  it("ignores unrelated events and unknown batches", () => {
    expect(reduceMultiAgentBatches(initial, event("run.finished", {}))).toBe(
      initial,
    );
    expect(
      reduceMultiAgentBatches(
        initial,
        event("multi_agent.finished", { batchId: "other" }),
      ),
    ).toBe(initial);
  });
});

describe("summarizeDiff", () => {
  it("returns empty for no diff and counts files and lines", () => {
    expect(summarizeDiff("")).toBe("");
    expect(
      summarizeDiff("diff --git a/a b/a\n+x\ndiff --git a/b b/b\n-y\n-z\n"),
    ).toBe("2 files, +1 −2");
  });
});
