import { describe, expect, it } from "vitest";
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

  it("prefers a retry-after hint but still caps it", () => {
    expect(backoffDelayMs(1, policy, 3000)).toBe(3000);
    expect(backoffDelayMs(1, policy, 60_000)).toBe(8000);
  });
});

describe("retryAfterMs", () => {
  it("parses seconds and milliseconds", () => {
    expect(retryAfterMs("429; retry-after: 7")).toBe(7000);
    expect(retryAfterMs("Retry after 250ms")).toBe(250);
    expect(retryAfterMs("no hint")).toBeUndefined();
  });
});

describe("sleep", () => {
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
