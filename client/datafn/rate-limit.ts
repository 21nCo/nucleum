const RATE_LIMIT_CODES = new Set(["RATE_LIMITED", "DATAFN_ROUTE_RATE_LIMITED"]);
const FIRST_RETRY_DELAY_MS = 2_000;
const MAX_RETRY_DELAY_MS = 60_000;

/** Whether DataFn refused a request because the account sent too many. */
export function isRateLimitError(error: unknown) {
  return RATE_LIMIT_CODES.has(
    String((error as { code?: unknown } | null | undefined)?.code)
  );
}

/**
 * How long to wait before sending a refused request again: the time the server
 * named, or else a delay that doubles with each attempt, counted from 1. Both
 * are capped at a minute, the length of the server's rate limit window.
 */
export function resolveRetryDelay(error: unknown, attempt: number) {
  const named = (
    error as { details?: { retryAfterMs?: unknown } } | null | undefined
  )?.details?.retryAfterMs;
  const delay =
    typeof named === "number" && named > 0
      ? named
      : FIRST_RETRY_DELAY_MS * 2 ** (attempt - 1);
  return Math.min(delay, MAX_RETRY_DELAY_MS);
}
