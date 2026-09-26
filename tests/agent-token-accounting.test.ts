import { expect, it } from "vitest";
import { extractPiTokens } from "../src/runtime/agent-engine.js";
import type { PiAdapterEvent } from "../src/runtime/pi-adapter.js";

it("sums completed assistant message usage across a tool loop", () => {
  const events: PiAdapterEvent[] = [
    {
      type: "message_update",
      assistantMessageEvent: {
        type: "message_end",
        message: { role: "assistant" },
      },
      usage: { totalTokens: 12 },
      raw: {
        type: "message_update",
        assistantMessageEvent: { type: "message_end" },
        usage: { totalTokens: 12 },
      },
    },
    {
      type: "tool_execution_end",
      toolCallId: "tool-1",
      toolName: "bash",
      raw: { type: "tool_execution_end" },
    },
    {
      type: "message_update",
      assistantMessageEvent: {
        type: "message_end",
        message: { role: "assistant" },
      },
      usage: { totalTokens: 7 },
      raw: {
        type: "message_update",
        assistantMessageEvent: { type: "message_end" },
        usage: { totalTokens: 7 },
      },
    },
  ];
  expect(extractPiTokens(events)).toBe(19);
});
