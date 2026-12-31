const RATE_LIMIT_CODES = new Set(["RATE_LIMITED", "DATAFN_ROUTE_RATE_LIMITED"]);
const FIRST_RETRY_DELAY_MS = 2_000;
const MAX_RETRY_DELAY_MS = 60_000;

/** Whether DataFn refused a request because the account sent too many. */
export function isRateLimitError(error: unknown) {
  return RATE_LIMIT_CODES.has(
    String((error as { code?: unknown } | null | undefined)?.code)
  );
}

/** Uses the time the server names or doubles the delay, capped at the one-minute rate window. */
export function resolveRetryDelay(error: unknown, attempt: number) {
  const details = (
    error as { details?: { retryAfterMs?: unknown; resetAt?: unknown } } | null | undefined
  )?.details;
  const named = details?.retryAfterMs ?? Date.parse(String(details?.resetAt)) - Date.now();
  const delay =
    typeof named === "number" && named > 0
      ? named
      : FIRST_RETRY_DELAY_MS * 2 ** (attempt - 1);
  return Math.min(delay, MAX_RETRY_DELAY_MS);
}
