import { describe, expect, it } from "vitest";
import {
  computeNextOccurrence,
  createRunKey,
  getDueOccurrences,
  getRetryDelayMs,
  parseSchedule,
} from "../src/runtime/scheduler-service";

describe("scheduler service", () => {
  it("parses interval schedules and rejects invalid values", () => {
    expect(parseSchedule("every 15m")).toEqual({
      kind: "interval",
      intervalMs: 900_000,
    });
    expect(parseSchedule("every 1d 2h")).toEqual({
      kind: "interval",
      intervalMs: 93_600_000,
    });
    expect(() => parseSchedule("every 0s")).toThrow();
    expect(() => parseSchedule("garbage")).toThrow();
  });

  it("computes interval occurrences from the previous scheduled instant", () => {
    const schedule = parseSchedule("every 1h");
    expect(
      computeNextOccurrence(
        schedule,
        new Date("2025-01-01T00:15:00Z"),
        "UTC",
      ).toISOString(),
    ).toBe("2025-01-01T01:00:00.000Z");
  });

  it("matches cron in the requested timezone across UTC offset changes", () => {
    const schedule = parseSchedule("30 9 * * 1-5");
    expect(
      computeNextOccurrence(
        schedule,
        new Date("2025-03-07T15:00:00Z"),
        "America/New_York",
      ).toISOString(),
    ).toBe("2025-03-10T13:30:00.000Z");
  });

  it("supports day-of-month and day-of-week cron OR semantics", () => {
    const schedule = parseSchedule("0 0 13 * 5");
    expect(
      computeNextOccurrence(
        schedule,
        new Date("2025-06-12T23:59:00Z"),
        "UTC",
      ).toISOString(),
    ).toBe("2025-06-13T00:00:00.000Z");
  });

  it("bounds misfire catch-up according to the selected policy", () => {
    const schedule = parseSchedule("every 1h");
    const due = getDueOccurrences(
      schedule,
      new Date("2025-01-01T06:00:00Z"),
      new Date("2025-01-01T01:00:00Z"),
      {
        policy: "limited",
        limit: 2,
      },
    );
    expect(due.map((date) => date.toISOString())).toEqual([
      "2025-01-01T02:00:00.000Z",
      "2025-01-01T03:00:00.000Z",
    ]);
    expect(
      getDueOccurrences(
        schedule,
        new Date("2025-01-01T06:00:00Z"),
        new Date("2025-01-01T01:00:00Z"),
        { policy: "once" },
      ),
    ).toHaveLength(1);
    expect(
      getDueOccurrences(
        schedule,
        new Date("2025-01-01T06:00:00Z"),
        new Date("2025-01-01T01:00:00Z"),
        { policy: "skip" },
      ),
    ).toHaveLength(0);
  });

  it("creates stable, schedule-specific run keys and exponential retry delays", () => {
    expect(createRunKey("task-a", new Date("2025-01-01T00:00:00Z"))).toBe(
      createRunKey("task-a", new Date("2025-01-01T00:00:00Z")),
    );
    expect(createRunKey("task-a", new Date("2025-01-01T00:00:00Z"))).not.toBe(
      createRunKey("task-b", new Date("2025-01-01T00:00:00Z")),
    );
    expect(
      getRetryDelayMs(
        { baseDelayMs: 1000, maxDelayMs: 10000, maxAttempts: 4 },
        3,
        () => 0.5,
      ),
    ).toBe(4000);
    expect(
      getRetryDelayMs(
        { baseDelayMs: 1000, maxDelayMs: 1500, maxAttempts: 4 },
        3,
        () => 0.5,
      ),
    ).toBe(1500);
    expect(
      getRetryDelayMs(
        { baseDelayMs: 1000, maxDelayMs: 10000, maxAttempts: 4 },
        5,
      ),
    ).toBeNull();
  });
});
