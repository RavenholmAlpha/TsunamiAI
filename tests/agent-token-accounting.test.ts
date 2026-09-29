import { expect, it } from "vitest";
import {
  extractEngineTokens,
  extractEngineUsage,
  runCost,
} from "../src/runtime/agent-engine.js";
import type { EngineAdapterEvent } from "../src/runtime/engine-adapter.js";

it("sums completed assistant message usage across a tool loop", () => {
  const events: EngineAdapterEvent[] = [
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
  expect(extractEngineTokens(events)).toBe(19);
});

it("breaks usage down by category and prices it", () => {
  const end = (usage: Record<string, number>): EngineAdapterEvent => ({
    type: "message_update",
    assistantMessageEvent: {
      type: "message_end",
      message: { role: "assistant" },
    },
    usage,
    raw: {
      type: "message_update",
      assistantMessageEvent: { type: "message_end" },
      usage,
    },
  });
  const partial: EngineAdapterEvent = {
    type: "message_update",
    assistantMessageEvent: { type: "text_delta" },
    usage: { input: 999, output: 999 },
    raw: {
      type: "message_update",
      assistantMessageEvent: { type: "text_delta" },
      usage: { input: 999, output: 999 },
    },
  };
  const events = [
    partial,
    end({
      input: 1000,
      output: 200,
      cacheRead: 500,
      cacheWrite: 0,
      totalTokens: 1700,
    }),
    end({ input: 300, output: 100, cacheRead: 0, cacheWrite: 50 }),
  ];
  const usage = extractEngineUsage(events);
  expect(usage).toEqual({
    input: 1300,
    output: 300,
    cacheRead: 500,
    cacheWrite: 50,
    total: 1700 + 450,
  });
  // $3/M input, $15/M output, $0.3/M cache read, $3.75/M cache write.
  expect(
    runCost(usage, { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }),
  ).toBeCloseTo(0.0039 + 0.0045 + 0.00015 + 0.0001875, 6);
  expect(runCost(usage, undefined)).toBeUndefined();
});
