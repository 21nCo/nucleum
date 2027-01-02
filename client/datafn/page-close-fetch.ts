/** Browsers refuse keepalive requests once about 64 KB of bodies are under way. */
export const KEEPALIVE_LIMIT_BYTES = 60_000;

let isPageClosing = false;
let keepaliveBytes = 0;

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => (isPageClosing = true), {
    capture: true
  });
  window.addEventListener("pageshow", () => (isPageClosing = false), {
    capture: true
  });
}

function isPageLeaving() {
  return (
    isPageClosing ||
    (typeof document !== "undefined" && document.visibilityState === "hidden")
  );
}

/** A transaction, such as a paste, is lost whole when the page closes before the service has read it. */
function isTransaction(input: RequestInfo | URL) {
  return String(input).endsWith("/datafn/transact");
}

/**
 * `fetch` whose requests finish after the page is gone when they start while it
 * is hidden or closing, or carry a transaction. A body over the browser's
 * keepalive limit is sent as an ordinary request, which the browser may cancel
 * with the page.
 */
export const fetchThroughPageClose: typeof fetch = async (input, init) => {
  const bytes =
    (isTransaction(input) || isPageLeaving()) && typeof init?.body === "string"
      ? new TextEncoder().encode(init.body).byteLength
      : 0;
  if (bytes === 0 || keepaliveBytes + bytes > KEEPALIVE_LIMIT_BYTES) {
    return await fetch(input, init);
  }
  keepaliveBytes += bytes;
  try {
    return await fetch(input, { ...init, keepalive: true });
  } finally {
    keepaliveBytes -= bytes;
  }
};
