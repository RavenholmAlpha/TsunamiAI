import type { Language } from "../shared/contracts.js";

/**
 * Small, pure formatting helpers shared by every panel.
 *
 * Panels used to render raw numbers (`8640000`), raw IDs (`r1`, `p1`) and raw
 * enum values in the UI. Formatting lives here so one surface cannot drift from
 * the next: the same duration reads `2h 24m` in the dock, the goal card and the
 * statistics view.
 */

export function formatTokens(value: number | undefined | null): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 1_000_000)
    return (value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1) + "M";
  if (Math.abs(value) >= 1_000)
    return (value / 1_000).toFixed(value >= 100_000 ? 0 : 1) + "k";
  return String(Math.round(value));
}

/** Compact duration: `9.2s`, `4m 12s`, `2h 24m`, `3d 4h`. */
export function formatDuration(ms: number | undefined | null): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1_000) return Math.round(ms) + "ms";
  const seconds = ms / 1_000;
  if (seconds < 60) return trimZero(seconds.toFixed(1)) + "s";
  const minutes = Math.floor(seconds / 60);
  const restSeconds = Math.round(seconds % 60);
  if (minutes < 60)
    return restSeconds ? `${minutes}m ${restSeconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  if (hours < 24)
    return restMinutes ? `${hours}h ${restMinutes}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours ? `${days}d ${restHours}h` : `${days}d`;
}

function trimZero(value: string): string {
  return value.replace(/\.0$/, "");
}

/** `1280×800`-style pixel size for captures and previews. */
export function formatPixels(value: number | undefined | null): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US");
}

/** `3 分钟前` / `3 min ago`; falls back to a clock for anything older than a week. */
export function formatRelativeTime(
  value: string | number | undefined | null,
  language: Language,
  now = Date.now(),
): string {
  if (value === undefined || value === null || value === "") return "—";
  const timestamp = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(timestamp)) return "—";
  const delta = now - timestamp;
  const zh = language === "zh-CN";
  const minute = 60_000;
  if (delta < 0) return zh ? "即将" : "soon";
  if (delta < minute) return zh ? "刚刚" : "just now";
  if (delta < 60 * minute) {
    const value = Math.round(delta / minute);
    return zh ? `${value} 分钟前` : `${value} min ago`;
  }
  if (delta < 24 * 60 * minute) {
    const value = Math.round(delta / (60 * minute));
    return zh ? `${value} 小时前` : `${value} h ago`;
  }
  if (delta < 7 * 24 * 60 * minute) {
    const value = Math.round(delta / (24 * 60 * minute));
    return zh ? `${value} 天前` : `${value} d ago`;
  }
  return formatClock(value, language === "zh-CN");
}

/** `18:06` for today, `11/06 18:06` otherwise. */
export function formatClock(
  value: string | number | undefined | null,
  _zh = true,
  now = Date.now(),
): string {
  if (value === undefined || value === null || value === "") return "—";
  const timestamp = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(timestamp)) return "—";
  const date = new Date(timestamp);
  const current = new Date(now);
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (
    date.getFullYear() === current.getFullYear() &&
    date.getMonth() === current.getMonth() &&
    date.getDate() === current.getDate()
  )
    return time;
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${time}`;
}

/** Absolute timestamp for tooltips and detail rows. */
export function formatDateTime(
  value: string | number | undefined | null,
  _language?: Language,
): string {
  if (value === undefined || value === null || value === "") return "—";
  const timestamp = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(timestamp)) return "—";
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export type Tone = "neutral" | "running" | "waiting" | "ok" | "error" | "idle";

/** One mapping from domain status to a visual tone, shared by dots and chips. */
export function runTone(status: string | undefined): Tone {
  switch (status) {
    case "running":
    case "active":
    case "dispatching":
      return "running";
    case "queued":
    case "waiting":
    case "awaiting_approval":
      return "waiting";
    case "succeeded":
    case "completed":
      return "ok";
    case "failed":
    case "blocked":
    case "budget_exceeded":
      return "error";
    case "cancelled":
    case "interrupted":
    case "unknown":
      return "waiting";
    default:
      return "idle";
  }
}

/** Plan sharing of the remaining percentage so the UI never prints `NaN%`. */
export function percent(
  part: number | undefined,
  total: number | undefined,
): number | null {
  if (!total || !Number.isFinite(total) || total <= 0) return null;
  if (typeof part !== "number" || !Number.isFinite(part)) return null;
  return Math.min(100, Math.max(0, (part / total) * 100));
}

/** `≈` prefix only when the figure is an estimate. */
export function approximate(value: string, estimated: boolean): string {
  return estimated ? `≈${value}` : value;
}

/** Keeps a tidy one-decimal percentage; `48%` rather than `47.6%`. */
export function formatPercent(value: number | null): string {
  if (value === null) return "—";
  const rounded = Math.round(value);
  return `${rounded}%`;
}
