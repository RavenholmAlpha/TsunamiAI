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
