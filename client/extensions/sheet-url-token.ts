let captured: string | null = null;

/**
 * Reads a start-up token into memory and tidies the address. The share app
 * calls this before its router starts.
 */
export function captureUrlToken() {
  const url = new URL(window.location.href);
  const value = url.searchParams.get("token");
  if (value === null) return;
  captured = value;
  url.searchParams.delete("token");
  window.history.replaceState(window.history.state, "", url);
}

/** Returns the start-up token, reading it first if needed. */
export function takeUrlToken() {
  captureUrlToken();
  const value = captured;
  captured = null;
  return value;
}
