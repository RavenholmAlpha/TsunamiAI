import { describe, expect, it } from "vitest";
import { reduceSubagents } from "../src/renderer/GoalPanel.js";
import type { RunEvent } from "../src/shared/contracts.js";

function event(type: string, payload: Record<string, unknown>): RunEvent {
  return {
    eventId: `evt_${type}_${Math.random()}`,
    sequence: 1,
    timestamp: new Date(0).toISOString(),
    schemaVersion: 1,
    type,
    payload,
  } as RunEvent;
}

describe("reduceSubagents", () => {
  it("tracks a worker from dispatch to merge", () => {
    let list = reduceSubagents(
      [],
      event("multi_agent.dispatched", {
        agentId: "agent_1",
        role: "general-purpose",
        parentSessionId: "s1",
        worktreePath: "/wt/1",
      }),
    );
    expect(list).toEqual([
      {
        agentId: "agent_1",
        role: "general-purpose",
        parentSessionId: "s1",
        worktreePath: "/wt/1",
        status: "running",
      },
    ]);
    list = reduceSubagents(
      list,
      event("multi_agent.completed", {
        agentId: "agent_1",
        status: "succeeded",
        diffSummary: "+ x",
      }),
    );
    expect(list[0]).toMatchObject({ status: "succeeded", diffSummary: "+ x" });
    list = reduceSubagents(
      list,
      event("multi_agent.merged", { agentId: "agent_1" }),
    );
    expect(list[0]).toMatchObject({ status: "merged" });
    expect(list[0]?.worktreePath).toBeUndefined();
  });

  it("marks discards and ignores batch events and unknown agents", () => {
    const start = reduceSubagents(
      [],
      event("multi_agent.dispatched", {
        agentId: "a",
        role: "explore",
        parentSessionId: "s1",
      }),
    );
    expect(
      reduceSubagents(
        start,
        event("multi_agent.discarded", { agentId: "a" }),
      )[0],
    ).toMatchObject({ status: "discarded" });
    expect(
      reduceSubagents(
        start,
        event("multi_agent.dispatched", { batchId: "multi_1", taskId: "t" }),
      ),
    ).toBe(start);
    expect(
      reduceSubagents(start, event("multi_agent.merged", { agentId: "zzz" })),
    ).toBe(start);
  });
});
