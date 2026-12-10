import { describe, expect, it, vi } from "vitest";
import {
  backoffDelayMs,
  classifyProviderError,
  retryAfterMs,
  sleep,
} from "../src/runtime/retry-policy.js";

describe("classifyProviderError", () => {
  it.each([
    "429 Too Many Requests",
    "Rate limit exceeded",
    "503 Service Unavailable",
    "Anthropic API overloaded",
    "fetch failed: ECONNRESET",
    "request timed out",
  ])("treats %s as transient", (message) => {
    expect(classifyProviderError(message)).toBe("transient");
  });

  it.each([
    "401 Unauthorized",
    "invalid_api_key",
    "400 invalid_request_error",
    "prompt exceeds maximum context length",
    "request aborted by user",
    "something unexpected",
  ])("treats %s as fatal", (message) => {
    expect(classifyProviderError(message)).toBe("fatal");
  });
});

describe("backoffDelayMs", () => {
  const policy = { maxAttempts: 5, baseDelayMs: 1000, maxDelayMs: 8000 };

  it("grows exponentially with jitter in [delay/2, delay]", () => {
    expect(backoffDelayMs(1, policy, undefined, () => 0)).toBe(500);
    expect(backoffDelayMs(1, policy, undefined, () => 1)).toBe(1000);
    expect(backoffDelayMs(3, policy, undefined, () => 1)).toBe(4000);
  });

  it("caps at maxDelayMs", () => {
    expect(backoffDelayMs(10, policy, undefined, () => 1)).toBe(8000);
  });

  it("falls back from invalid hints and keeps huge retry indices finite", () => {
    for (const hint of [NaN, Infinity, -Infinity, -1])
      expect(backoffDelayMs(1, policy, hint, () => 0)).toBe(500);
    expect(backoffDelayMs(1, policy, 0, () => 1)).toBe(0);
    expect(backoffDelayMs(2048, policy, undefined, () => 1)).toBe(8000);
    expect(
      backoffDelayMs(2048, { ...policy, baseDelayMs: 0 }, undefined, () => 1),
    ).toBe(0);
  });

  it("prefers a retry-after hint but still caps it", () => {
    expect(backoffDelayMs(1, policy, 3000)).toBe(3000);
    expect(backoffDelayMs(1, policy, 60_000)).toBe(8000);
  });
});

describe("retryAfterMs", () => {
  it("rejects negative and overflowing delays without losing signs", () => {
    expect(retryAfterMs("retry-after: -5")).toBeUndefined();
    expect(retryAfterMs("Retry after -0.5s")).toBeUndefined();
    expect(retryAfterMs("retry-after: -250ms")).toBeUndefined();
    expect(retryAfterMs(`retry-after: ${"9".repeat(308)}s`)).toBeUndefined();
    expect(retryAfterMs(`retry-after: ${"9".repeat(309)}ms`)).toBeUndefined();
    expect(retryAfterMs("retry-after: +2.5s")).toBe(2500);
    expect(retryAfterMs("retry-after: 0ms")).toBe(0);
  });
  it("parses seconds and milliseconds", () => {
    expect(retryAfterMs("429; retry-after: 7")).toBe(7000);
    expect(retryAfterMs("Retry after 250ms")).toBe(250);
    expect(retryAfterMs("no hint")).toBeUndefined();
  });
});

describe("sleep", () => {
  it("rejects invalid delays before scheduling and cleans cancelled maximum delays", async () => {
    vi.useFakeTimers();
    try {
      for (const delay of [-1, NaN, Infinity, -Infinity, 2_147_483_648]) {
        await expect(sleep(delay)).rejects.toThrow(RangeError);
        expect(vi.getTimerCount()).toBe(0);
      }
      const controller = new AbortController();
      const maximum = sleep(2_147_483_647, controller.signal);
      const rejected = expect(maximum).rejects.toThrow("aborted");
      expect(vi.getTimerCount()).toBe(1);
      controller.abort();
      await rejected;
      expect(vi.getTimerCount()).toBe(0);
      const zero = sleep(0);
      await vi.advanceTimersByTimeAsync(1);
      await expect(zero).resolves.toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it("rejects when aborted", async () => {
    const controller = new AbortController();
    const pending = sleep(10_000, controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow("aborted");
  });
});

describe("interrupted upstream streams", () => {
  it("are transient", () => {
    expect(
      classifyProviderError("Upstream response stream was interrupted"),
    ).toBe("transient");
    expect(classifyProviderError("Premature close")).toBe("transient");
  });
});
