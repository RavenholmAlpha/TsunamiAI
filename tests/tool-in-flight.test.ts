import { describe, expect, it } from "vitest";
import { hasToolInFlight } from "../src/runtime/agent-engine.js";

describe("hasToolInFlight", () => {
  it("is false once every started tool has ended", () => {
    expect(
      hasToolInFlight([
        { type: "tool_execution_start", toolCallId: "a" },
        { type: "tool_execution_end", toolCallId: "a" },
        { type: "message_end" },
      ]),
    ).toBe(false);
  });

  it("is true while a tool has not reported its end", () => {
    expect(
      hasToolInFlight([
        { type: "tool_execution_start", toolCallId: "a" },
        { type: "tool_execution_end", toolCallId: "a" },
        { type: "tool_execution_start", toolCallId: "b" },
      ]),
    ).toBe(true);
    expect(hasToolInFlight([{ type: "tool_execution_start" }])).toBe(true);
  });
});
