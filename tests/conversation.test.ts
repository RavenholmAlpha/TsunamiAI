import { describe, expect, it } from "vitest";
import { groupTranscript } from "../src/renderer/conversation.js";
import type { Message, RunSummary } from "../src/shared/contracts.js";

function message(
  partial: Partial<Message> & Pick<Message, "role" | "text">,
): Message {
  return {
    id: partial.id ?? Math.random().toString(36).slice(2),
    sessionId: "s",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...partial,
  };
}

describe("transcript grouping", () => {
  it("collapses tool calls and counts changed lines", () => {
    const blocks = groupTranscript([
      message({ role: "user", text: "rename it" }),
      message({
        role: "assistant",
        toolName: "edit",
        toolState: "prepared",
        text: 'edit {"path":"src/a.ts","oldText":"one\\ntwo","newText":"one\\nthree\\nfour"}',
      }),
      message({
        role: "tool",
        toolName: "edit",
        toolState: "succeeded",
        text: "ok",
      }),
      message({ role: "assistant", text: "Done." }),
    ]);
    expect(blocks.map((block) => block.kind)).toEqual([
      "message",
      "activity",
      "message",
    ]);
    const activity = blocks[1];
    if (activity?.kind !== "activity") throw new Error("expected activity");
    expect(activity.calls).toHaveLength(1);
    expect(activity.changes).toEqual([
      { path: "src/a.ts", added: 2, removed: 1 },
    ]);
    expect(blocks[2]).toMatchObject({ kind: "message" });
  });

  it("places persisted changes after the assistant answer and suppresses tool-call estimates", () => {
    const user = message({ id: "user-1", role: "user", text: "edit" });
    const blocks = groupTranscript(
      [
        user,
        message({
          role: "assistant",
          toolName: "edit",
          toolState: "prepared",
          text: 'edit {"path":"a.ts","oldText":"x","newText":"y"}',
        }),
        message({ role: "tool", toolName: "edit", text: "ok" }),
        message({ role: "assistant", text: "Done" }),
      ],
      [
        {
          id: "run-1",
          sessionId: "s",
          userMessageId: user.id,
          status: "succeeded",
          startedAt: "2026-01-01T00:00:00.000Z",
          changes: [{ path: "a.ts", status: "modified", added: 4, removed: 2 }],
        } satisfies RunSummary,
      ],
    );
    expect(blocks.map((block) => block.kind)).toEqual([
      "message",
      "activity",
      "message",
      "changes",
    ]);
    expect(blocks[1]).toMatchObject({ changes: [] });
    expect(blocks[3]).toMatchObject({
      changes: [{ path: "a.ts", added: 4, removed: 2 }],
    });
  });
});
