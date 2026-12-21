import { describe, expect, it } from "vitest";
import {
  isBufferedEvent,
  reduceStreaming,
  type StreamingText,
  streamingForSession,
} from "../src/renderer/streaming.js";
import type { RunEvent } from "../src/shared/contracts.js";

let seq = 0;
function event(
  type: string,
  payload: Record<string, unknown> = {},
  runId = "run-1",
  sessionId = "s-1",
): RunEvent {
  seq += 1;
  return {
    type,
    runId,
    sessionId,
    payload,
    eventId: `e-${seq}`,
    sequence: seq,
  } as unknown as RunEvent;
}

describe("streaming assistant text", () => {
  it("appends deltas per run and exposes them per session", () => {
    let state: StreamingText = {};
    state = reduceStreaming(state, event("assistant.delta", { text: "Hel" }));
    state = reduceStreaming(state, event("assistant.delta", { text: "lo" }));
    state = reduceStreaming(
      state,
      event("assistant.delta", { text: "other" }, "run-2", "s-2"),
    );
    expect(streamingForSession(state, "s-1")).toEqual({
      runId: "run-1",
      text: "Hello",
    });
    expect(streamingForSession(state, "s-2")?.text).toBe("other");
    expect(streamingForSession(state, "s-3")).toBeUndefined();
  });

  it("drops the partial text once the run ends or the final answer lands", () => {
    for (const terminal of ["assistant.final", "run.failed", "run.cancelled"]) {
      let state: StreamingText = {};
      state = reduceStreaming(state, event("assistant.delta", { text: "x" }));
      state = reduceStreaming(state, event(terminal));
      expect(streamingForSession(state, "s-1")).toBeUndefined();
    }
  });

  it("replaces an answer that broke off, but not what was said before the last tool call", () => {
    const fold = (...events: RunEvent[]) =>
      streamingForSession(events.reduce(reduceStreaming, {}), "s-1");
    const text = (...events: RunEvent[]) => fold(...events)?.text;
    const said = event("assistant.delta", { text: "I look it up." });
    const call = event("tool.prepared", { toolCallId: "1", tool: "read" });
    const broken = event("assistant.delta", { text: "The phase " });
    const retry = event("run.retrying", { attempt: 1, error: "terminated" });
    expect(text(said, call, broken)).toBe("I look it up.\n\nThe phase ");
    expect(text(said, call, broken, retry)?.trim()).toBe("I look it up.");
    expect(fold(broken, retry)).toEqual({
      runId: "run-1",
      text: "",
      retrying: "terminated",
    });
    expect(
      fold(said, call, broken, retry, event("assistant.delta", { text: "It" })),
    ).toEqual({ runId: "run-1", text: "I look it up.\n\nIt" });
  });

  it("ignores malformed deltas and keeps state identity for unrelated events", () => {
    const state: StreamingText = {};
    expect(reduceStreaming(state, event("assistant.delta", { text: 3 }))).toBe(
      state,
    );
    expect(reduceStreaming(state, event("tool.running"))).toBe(state);
  });

  it("keeps deltas out of the capped event buffer", () => {
    expect(isBufferedEvent(event("assistant.delta", { text: "x" }))).toBe(
      false,
    );
    expect(isBufferedEvent(event("tool.running"))).toBe(true);
  });
});
