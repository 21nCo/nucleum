/** Browsers refuse keepalive requests once about 64 KB of bodies are under way. */
const KEEPALIVE_LIMIT_BYTES = 60_000;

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

/**
 * `fetch` whose requests finish after the page is gone when they start while it
 * is hidden or closing. A body over the browser's keepalive limit is sent as an
 * ordinary request, which the browser may cancel with the page.
 */
export const fetchThroughPageClose: typeof fetch = async (input, init) => {
  const bytes =
    isPageLeaving() && typeof init?.body === "string"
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
