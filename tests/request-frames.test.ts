import { expect, it, vi } from "vitest";
import {
  HOST_REQUEST_FRAME_TIMEOUT_MS,
  HOST_REQUEST_IDLE_TIMEOUT_MS,
  MAX_HOST_FRAME_FRAGMENTS,
  MAX_HOST_REQUEST_BYTES,
  RequestFrames,
} from "../src/runtime/request-frames.js";

it("expires a slow-drip frame despite activity before every idle deadline", async () => {
  vi.useFakeTimers();
  const frames = new RequestFrames();
  const expired = vi.fn();
  try {
    frames.push("x", () => undefined);
    frames.touch(expired);
    const step = HOST_REQUEST_IDLE_TIMEOUT_MS / 2;
    for (
      let elapsed = step;
      elapsed < HOST_REQUEST_FRAME_TIMEOUT_MS;
      elapsed += step
    ) {
      await vi.advanceTimersByTimeAsync(step);
      expect(expired).not.toHaveBeenCalled();
      frames.push("x", () => undefined);
      frames.touch(expired);
    }
    await vi.advanceTimersByTimeAsync(step);
    expect(expired).toHaveBeenCalledTimes(1);
    expect(frames.hasPartialFrame).toBe(false);
    expect(() => frames.push("late\n", () => undefined)).toThrow(/closed/);
    await vi.advanceTimersByTimeAsync(HOST_REQUEST_FRAME_TIMEOUT_MS);
    expect(expired).toHaveBeenCalledTimes(1);
  } finally {
    frames.close();
    vi.useRealTimers();
  }
});

it("clears the absolute deadline when a frame completes", async () => {
  vi.useFakeTimers();
  const frames = new RequestFrames(64, HOST_REQUEST_FRAME_TIMEOUT_MS * 2);
  const expired = vi.fn();
  const lines: string[] = [];
  try {
    frames.push("first", (line) => lines.push(line));
    frames.touch(expired);
    await vi.advanceTimersByTimeAsync(HOST_REQUEST_FRAME_TIMEOUT_MS - 1);
    frames.push("\nsecond", (line) => lines.push(line));
    frames.touch(expired);
    await vi.advanceTimersByTimeAsync(2);
    expect(expired).not.toHaveBeenCalled();
    frames.push("\n", (line) => lines.push(line));
    frames.touch(expired);
    await vi.advanceTimersByTimeAsync(HOST_REQUEST_FRAME_TIMEOUT_MS * 2);
    expect(expired).not.toHaveBeenCalled();
    expect(lines).toEqual(["first", "second"]);
  } finally {
    frames.close();
    vi.useRealTimers();
  }
});

it("bounds retained tiny fragments independently of frame bytes", () => {
  const allowed = new RequestFrames();
  const lines: string[] = [];
  for (let i = 0; i < MAX_HOST_FRAME_FRAGMENTS; i++)
    allowed.push("a", (line) => lines.push(line));
  allowed.push("\nnext\n", (line) => lines.push(line));
  expect(lines).toEqual(["a".repeat(MAX_HOST_FRAME_FRAGMENTS), "next"]);
  expect(allowed.hasPartialFrame).toBe(false);
  const excess = new RequestFrames();
  const emit = vi.fn();
  for (let i = 0; i < MAX_HOST_FRAME_FRAGMENTS; i++) excess.push("a", emit);
  expect(() => excess.push("b\nlater\n", emit)).toThrow(/fragment limit/);
  expect(excess.hasPartialFrame).toBe(false);
  expect(emit).not.toHaveBeenCalled();
  expect(() => excess.push("retry\n", emit)).toThrow(/closed/);
});

it("closes permanently when the frame consumer throws", async () => {
  vi.useFakeTimers();
  const frames = new RequestFrames(64, 30);
  try {
    const idle = vi.fn();
    frames.push("first", () => undefined);
    frames.touch(idle);
    const error = new Error("consumer failed");
    const seen: string[] = [];
    expect(() =>
      frames.push("\nsecond\npartial", (line) => {
        seen.push(line);
        throw error;
      }),
    ).toThrow(error);
    expect(seen).toEqual(["first"]);
    expect(frames.hasPartialFrame).toBe(false);
    expect(() => frames.push("later\n", () => undefined)).toThrow(/closed/);
    await vi.advanceTimersByTimeAsync(100);
    expect(idle).not.toHaveBeenCalled();
  } finally {
    frames.close();
    vi.useRealTimers();
  }
});

it("accepts fragmented and coalesced frames with a per-frame rather than per-connection cap", () => {
  const frames = new RequestFrames(6);
  const lines: string[] = [];
  const emit = (line: string) => {
    lines.push(line);
  };
  frames.push("abc", emit);
  frames.push("def\nx\ny\n", emit);
  frames.push("\n", emit);
  expect(lines).toEqual(["abcdef", "x", "y", ""]);
});
it("stops the current push when its callback closes the reader", () => {
  const frames = new RequestFrames(32);
  const lines: string[] = [];
  frames.push("first\nsecond\npartial", (line) => {
    lines.push(line);
    frames.close();
  });
  expect(lines).toEqual(["first"]);
  expect(frames.hasPartialFrame).toBe(false);
  expect(() => frames.push("late\n", () => undefined)).toThrow(/closed/);
});

it("stops coalesced dispatch when the consumer closes its connection", () => {
  const frames = new RequestFrames(32);
  const lines: string[] = [];
  let open = true;
  frames.push(
    "unauthorized\nok\n",
    (line) => {
      lines.push(line);
      open = false;
    },
    () => open,
  );
  expect(lines).toEqual(["unauthorized"]);
});
it("expires stalled partial frames, releases fragments, and resets timeout on activity", async () => {
  vi.useFakeTimers();
  try {
    const frames = new RequestFrames(64, 30);
    const lines: string[] = [];
    let expired = 0;
    frames.push("slow", (line) => lines.push(line));
    frames.touch(() => {
      expired++;
    });
    await vi.advanceTimersByTimeAsync(15);
    frames.push("er", (line) => lines.push(line));
    frames.touch(() => {
      expired++;
    });
    await vi.advanceTimersByTimeAsync(20);
    expect(expired).toBe(0);
    expect(frames.hasPartialFrame).toBe(true);
    await vi.advanceTimersByTimeAsync(20);
    expect(expired).toBe(1);
    expect(frames.hasPartialFrame).toBe(false);
    expect(() => frames.push("late\\n", () => undefined)).toThrow(/closed/);
    const fresh = new RequestFrames(64, 30);
    fresh.push("ok\n", (line) => lines.push(line));
    expect(lines).toEqual(["ok"]);
    expect(HOST_REQUEST_IDLE_TIMEOUT_MS).toBeGreaterThan(0);
  } finally {
    vi.useRealTimers();
  }
});

it("rejects timer overflow values instead of scheduling an immediate timeout", () => {
  for (const timeout of [
    0,
    -1,
    NaN,
    Infinity,
    1.5,
    2_147_483_648,
    Number.MAX_SAFE_INTEGER,
  ])
    expect(() => new RequestFrames(64, timeout)).toThrow(/idle timeout/);
  expect(() => new RequestFrames(64, 2_147_483_647)).not.toThrow();
});

it("counts UTF-8 bytes and permanently rejects oversized unfinished frames", () => {
  const frames = new RequestFrames(6);
  const lines: string[] = [];
  frames.push("中文\n", (line) => {
    lines.push(line);
  });
  expect(lines).toEqual(["中文"]);
  frames.push("中文", () => undefined);
  expect(() => frames.push("x", () => undefined)).toThrow(/byte limit/);
  expect(() => frames.push("ok\n", () => undefined)).toThrow(/closed/);
});
it("emits preceding complete frames but never dispatches the oversized frame or later data", () => {
  const frames = new RequestFrames(4);
  const lines: string[] = [];
  expect(() =>
    frames.push("ok\n12345\nafter\n", (line) => {
      lines.push(line);
    }),
  ).toThrow(/byte limit/);
  expect(lines).toEqual(["ok"]);
});
it("leaves room for a supported base64 attachment and rejects invalid budgets", () => {
  expect(MAX_HOST_REQUEST_BYTES).toBeGreaterThan(
    Math.ceil((25 * 1024 * 1024 * 4) / 3) + 4096,
  );
  for (const limit of [0, -1, Infinity, NaN, 1.5])
    expect(() => new RequestFrames(limit)).toThrow();
});
