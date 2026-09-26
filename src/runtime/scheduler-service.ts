/** Pure scheduling primitives. Persistence, timers and task execution belong to Runtime Host. */

export type CronField = ReadonlySet<number>;
export type Schedule =
  | { kind: "interval"; intervalMs: number }
  | {
      kind: "cron";
      minute: CronField;
      hour: CronField;
      dayOfMonth: CronField;
      month: CronField;
      dayOfWeek: CronField;
      dayOfMonthWildcard: boolean;
      dayOfWeekWildcard: boolean;
    };

const UNIT_MS: Record<string, number> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** Accepts `every 15m`, `every 1d 2h`, or five-field cron. */
export function parseSchedule(expression: string): Schedule {
  const input = expression.trim();
  const interval = /^every\s+(.+)$/i.exec(input);
  if (interval) {
    const parts = [...interval[1]!.matchAll(/(\d+)\s*(ms|s|m|h|d)\b/gi)];
    if (
      !parts.length ||
      parts
        .map((part) => part[0])
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase() !==
        interval[1]!.replace(/\s+/g, " ").trim().toLowerCase()
    ) {
      throw new Error("Invalid interval; use `every 15m` or `every 1d 2h`");
    }
    const intervalMs = parts.reduce(
      (sum, part) => sum + Number(part[1]) * UNIT_MS[part[2]!.toLowerCase()]!,
      0,
    );
    if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0)
      throw new Error("Interval must be a positive safe duration");
    return { kind: "interval", intervalMs };
  }

  const fields = input.split(/\s+/);
  if (fields.length !== 5)
    throw new Error(
      "Cron expression must have five fields: minute hour day-of-month month day-of-week",
    );
  const parseField = (
    field: string,
    min: number,
    max: number,
    normalize?: (n: number) => number,
  ): CronField => {
    const values = new Set<number>();
    for (const item of field.split(",")) {
      const [base, stepText] = item.split("/");
      if (item.split("/").length > 2)
        throw new Error(`Invalid cron field: ${field}`);
      const step = stepText === undefined ? 1 : Number(stepText);
      if (!Number.isInteger(step) || step < 1)
        throw new Error(`Invalid cron step: ${field}`);
      let start: number;
      let end: number;
      if (base === "*") {
        start = min;
        end = max;
      } else if (/^\d+$/.test(base!)) {
        start = Number(base);
        end = stepText === undefined ? start : max;
      } else {
        const range = /^(\d+)-(\d+)$/.exec(base!);
        if (!range) throw new Error(`Invalid cron field: ${field}`);
        start = Number(range[1]);
        end = Number(range[2]);
      }
      if (start < min || end > max || start > end)
        throw new Error(`Cron value out of range: ${field}`);
      for (let value = start; value <= end; value += step)
        values.add(normalize ? normalize(value) : value);
    }
    if (!values.size) throw new Error(`Empty cron field: ${field}`);
    return values;
  };
  return {
    kind: "cron",
    minute: parseField(fields[0]!, 0, 59),
    hour: parseField(fields[1]!, 0, 23),
    dayOfMonth: parseField(fields[2]!, 1, 31),
    month: parseField(fields[3]!, 1, 12),
    dayOfWeek: parseField(fields[4]!, 0, 7, (n) => (n === 7 ? 0 : n)),
    dayOfMonthWildcard: fields[2] === "*",
    dayOfWeekWildcard: fields[4] === "*",
  };
}

function zonedParts(
  date: Date,
  timeZone: string,
): {
  minute: number;
  hour: number;
  day: number;
  month: number;
  weekday: number;
} {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    minute: "numeric",
    hour: "numeric",
    day: "numeric",
    month: "numeric",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)!.value;
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(
    get("weekday"),
  );
  return {
    minute: Number(get("minute")),
    hour: Number(get("hour")),
    day: Number(get("day")),
    month: Number(get("month")),
    weekday,
  };
}

function cronMatches(
  schedule: Extract<Schedule, { kind: "cron" }>,
  date: Date,
  timeZone: string,
): boolean {
  const p = zonedParts(date, timeZone);
  if (
    !schedule.minute.has(p.minute) ||
    !schedule.hour.has(p.hour) ||
    !schedule.month.has(p.month)
  )
    return false;
  const dom = schedule.dayOfMonth.has(p.day);
  const dow = schedule.dayOfWeek.has(p.weekday);
  const dayMatches = schedule.dayOfMonthWildcard
    ? dow
    : schedule.dayOfWeekWildcard
      ? dom
      : dom || dow;
  return dayMatches;
}

/** Finds the first scheduled instant strictly after `after`; scans absolute UTC minutes so DST gaps/repeats behave correctly. */
export function computeNextOccurrence(
  schedule: Schedule,
  after: Date,
  timeZone = "UTC",
): Date {
  if (!Number.isFinite(after.getTime()))
    throw new Error("Invalid reference date");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(after);
  } catch {
    throw new Error(`Invalid timezone: ${timeZone}`);
  }
  if (schedule.kind === "interval") {
    const next =
      (Math.floor(after.getTime() / schedule.intervalMs) + 1) *
      schedule.intervalMs;
    if (!Number.isFinite(next))
      throw new Error("Next occurrence is outside supported date range");
    return new Date(next);
  }
  let candidate = Math.floor(after.getTime() / 60_000) * 60_000 + 60_000;
  // Five years supports leap-day cron expressions while retaining a hard bound.
  const end = candidate + 5 * 366 * 24 * 60 * 60_000;
  for (; candidate <= end; candidate += 60_000) {
    const date = new Date(candidate);
    if (cronMatches(schedule, date, timeZone)) return date;
  }
  throw new Error("Cron expression has no occurrence within five years");
}

export type MisfirePolicy =
  | { policy: "skip" }
  | { policy: "once" }
  | { policy: "limited"; limit: number };

/** Returns scheduled instants after lastOccurrence through now, capped by the explicit misfire policy. */
export function getDueOccurrences(
  schedule: Schedule,
  now: Date,
  lastOccurrence: Date,
  misfire: MisfirePolicy,
  timeZone = "UTC",
): Date[] {
  if (misfire.policy === "skip") return [];
  if (
    misfire.policy === "limited" &&
    (!Number.isInteger(misfire.limit) ||
      misfire.limit < 1 ||
      misfire.limit > 100)
  ) {
    throw new Error("Catch-up limit must be an integer from 1 to 100");
  }
  if (now.getTime() <= lastOccurrence.getTime()) return [];
  const limit = misfire.policy === "once" ? 1 : misfire.limit;
  const due: Date[] = [];
  let cursor = lastOccurrence;
  // Calculate incrementally. The cap bounds post-sleep recovery work even for high-frequency schedules.
  while (due.length < limit) {
    const next = computeNextOccurrence(schedule, cursor, timeZone);
    if (next.getTime() > now.getTime()) break;
    due.push(next);
    cursor = next;
  }
  return due;
}

/** A key names the logical scheduled run, independent of retries or Host/UI reconnection. */
export function createRunKey(taskId: string, scheduledAt: Date): string {
  if (!taskId.trim() || !Number.isFinite(scheduledAt.getTime()))
    throw new Error("A task id and valid scheduled time are required");
  return `${encodeURIComponent(taskId)}:${scheduledAt.toISOString()}`;
}

export interface RetryPolicy {
  baseDelayMs: number;
  maxDelayMs: number;
  maxAttempts: number;
}

/** attempt is one-based; null means retries are exhausted. random allows deterministic jitter tests. */
export function getRetryDelayMs(
  policy: RetryPolicy,
  attempt: number,
  random: () => number = Math.random,
): number | null {
  if (
    !Number.isInteger(policy.maxAttempts) ||
    policy.maxAttempts < 1 ||
    !Number.isFinite(policy.baseDelayMs) ||
    policy.baseDelayMs < 0 ||
    !Number.isFinite(policy.maxDelayMs) ||
    policy.maxDelayMs < 0
  ) {
    throw new Error("Invalid retry policy");
  }
  if (!Number.isInteger(attempt) || attempt < 1)
    throw new Error("Retry attempt must be a positive integer");
  if (attempt >= policy.maxAttempts) return null;
  const jitter = random();
  if (!Number.isFinite(jitter) || jitter < 0 || jitter > 1)
    throw new Error("Retry jitter source must return a value from 0 to 1");
  const exponential = Math.min(
    policy.maxDelayMs,
    policy.baseDelayMs * 2 ** (attempt - 1),
  );
  return Math.min(policy.maxDelayMs, Math.round(exponential * (0.5 + jitter)));
}
