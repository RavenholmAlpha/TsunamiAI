/**
 * Retry policy for transient model-provider failures. Only failures that
 * happened before any tool executed in the attempt are retried, so a retry
 * never replays a side effect.
 */

export type ProviderErrorKind = "transient" | "fatal";

export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 5,
  baseDelayMs: 2_000,
  maxDelayMs: 60_000,
};

const FATAL_PATTERNS = [
  /\b(401|403)\b/,
  /unauthori[sz]ed/i,
  /invalid[_ ]api[_ ]key/i,
  /authentication/i,
  /permission denied/i,
  /context[_ ](length|window)/i,
  /maximum context/i,
  /too many tokens/i,
  /invalid[_ ]request/i,
  /\b400\b/,
  /aborted|cancelled|canceled/i,
];

const TRANSIENT_PATTERNS = [
  /\b429\b/,
  /\b5\d\d\b/,
  /rate[_ ]?limit/i,
  /overloaded/i,
  /too many requests/i,
  /temporarily unavailable/i,
  /service unavailable/i,
  /bad gateway/i,
  /gateway timeout/i,
  /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE/,
  /socket hang up/i,
  /stream (was )?interrupted/i,
  /premature close/i,
  /network error/i,
  /fetch failed/i,
  /timed? ?out/i,
];

/** Classify a provider error message. Unknown errors are fatal. */
export function classifyProviderError(message: string): ProviderErrorKind {
  if (FATAL_PATTERNS.some((pattern) => pattern.test(message))) return "fatal";
  if (TRANSIENT_PATTERNS.some((pattern) => pattern.test(message)))
    return "transient";
  return "fatal";
}

/** Parse a retry-after hint (seconds) from an error message, in ms. */
export function retryAfterMs(message: string): number | undefined {
  const match =
    /retry[- ]after[^0-9+-]{0,4}([+-]?\d+(?:\.\d+)?)\s*(ms|s)?/i.exec(message);
  if (!match) return undefined;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 0) return undefined;
  const milliseconds = match[2]?.toLowerCase() === "ms" ? value : value * 1000;
  return Number.isFinite(milliseconds) ? milliseconds : undefined;
}

/**
 * Delay before retry number `attempt` (1-based), exponential with full
 * jitter in [delay/2, delay], capped at maxDelayMs. A retry-after hint wins
 * but is still capped.
 */
export function backoffDelayMs(
  attempt: number,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
  hintMs?: number,
  random: () => number = Math.random,
): number {
  if (hintMs !== undefined && Number.isFinite(hintMs) && hintMs >= 0)
    return Math.min(hintMs, policy.maxDelayMs);
  const exp =
    policy.baseDelayMs === 0
      ? 0
      : Math.min(
          policy.baseDelayMs * 2 ** Math.max(0, attempt - 1),
          policy.maxDelayMs,
        );
  return Math.round(exp / 2 + (exp / 2) * random());
}

/** Resolve after ms, or reject early when the signal aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("aborted"));
    if (!Number.isFinite(ms) || ms < 0 || ms > 2_147_483_647)
      return reject(
        new RangeError(
          "Retry delay must be between 0 and 2147483647 milliseconds",
        ),
      );
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
