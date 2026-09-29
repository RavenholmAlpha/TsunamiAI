import { describe, expect, it } from "vitest";
import { formatToolDuration } from "../src/renderer/App";

describe("formatToolDuration", () => {
  it("formats sub-second, seconds and minutes", () => {
    expect(formatToolDuration(840)).toBe("840ms");
    expect(formatToolDuration(3200)).toBe("3.2s");
    expect(formatToolDuration(64_000)).toBe("1m 04s");
  });

  it("rejects invalid durations", () => {
    expect(formatToolDuration(Number.NaN)).toBeNull();
    expect(formatToolDuration(-5)).toBeNull();
  });
});
