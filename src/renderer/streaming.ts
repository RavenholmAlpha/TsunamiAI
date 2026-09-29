import type { RunEvent } from "../shared/contracts";

/** Assistant text streamed so far, keyed by run id. */
export type StreamingText = Readonly<Record<string, StreamingEntry>>;

export interface StreamingEntry {
  sessionId: string;
  text: string;
}

const TERMINAL = new Set([
  "assistant.final",
  "run.finished",
  "run.failed",
  "run.cancelled",
  "run.interrupted",
  "run.unknown",
]);

/**
 * Fold one Host event into the streaming buffer. Deltas append; the final
 * answer or any terminal run event drops the entry, because the persisted
 * message from the next snapshot replaces the partial text.
 */
export function reduceStreaming(
  state: StreamingText,
  event: RunEvent,
): StreamingText {
  const runId = event.runId;
  if (!runId) return state;
  if (event.type === "assistant.delta") {
    const text = event.payload.text;
    if (typeof text !== "string" || !text || !event.sessionId) return state;
    const previous = state[runId];
    return {
      ...state,
      [runId]: {
        sessionId: event.sessionId,
        text: (previous?.text ?? "") + text,
      },
    };
  }
  if (TERMINAL.has(event.type) && runId in state) {
    const { [runId]: _dropped, ...rest } = state;
    return rest;
  }
  return state;
}

/** Streaming text for one session, if a run in it is producing output. */
export function streamingForSession(
  state: StreamingText,
  sessionId: string | undefined,
): { runId: string; text: string } | undefined {
  if (!sessionId) return undefined;
  for (const [runId, entry] of Object.entries(state))
    if (entry.sessionId === sessionId) return { runId, text: entry.text };
  return undefined;
}

/** Deltas are high-frequency and carried by the streaming buffer instead. */
export function isBufferedEvent(event: RunEvent): boolean {
  return event.type !== "assistant.delta";
}
