import { ensureStylesheet } from "@21n/ui/elements/avatarPicker/material-symbols-font";
import { DEFAULT_TYPEFACE } from "@nucleum/shared-state/appearance/appearance-mode";
import { FONT_FAMILIES } from "./fonts.config";

const googleFamilies = new Map(
  FONT_FAMILIES.map((family) => [
    family.split(":", 1)[0].replaceAll("+", " "),
    family
  ])
);

const FIRST_VIEW_WEIGHTS = [400, 500, 600, 700];

/** Resolves the bundled face used for the active Sen preference. */
export function activeTypefaceFamily(typeface: string): string {
  return typeface === "Sen" ? "Sen Variable" : typeface;
}

/** Requests a featured typeface once, sharing the request with the active theme. */
export function requestTypeface(typeface: string): HTMLLinkElement | null {
  const family = googleFamilies.get(typeface);
  if (!family || typeof document === "undefined") return null;
  const url = `https://fonts.googleapis.com/css2?family=${family}&display=swap`;
  ensureStylesheet(url, "featuredTypeface", `16px "${typeface}"`);
  return document.head.querySelector<HTMLLinkElement>(`link[href="${url}"]`);
}

/** Watches for the shared stylesheet loader's replacement after a failed request. */
function watchTypefaceRetry(
  typeface: string,
  failedLink: HTMLLinkElement | null,
  signal: AbortSignal,
  onReady: () => void
) {
  let observedLink = failedLink;
  const observer = new MutationObserver(checkReplacement);
  const stop = () => {
    observer.disconnect();
    signal.removeEventListener("abort", stop);
  };

  function checkReplacement() {
    const link = requestTypeface(typeface);
    if (!link || link === observedLink) return;
    observedLink = link;
    void prepareTypeface(typeface, signal).then((ready) => {
      if (!ready || signal.aborted || observedLink !== link) return;
      stop();
      onReady();
    });
  }

  signal.addEventListener("abort", stop, { once: true });
  observer.observe(document.head, { childList: true });
  checkReplacement();
}

/** Waits for the selected face to load, fail, or be superseded by another selection. */
export function prepareTypeface(
  typeface: string,
  signal?: AbortSignal,
  onRetryReady?: () => void
): Promise<boolean> {
  if (signal?.aborted || typeof document === "undefined") return Promise.resolve(false);
  const face = activeTypefaceFamily(typeface);
  const isBundled = face !== typeface || typeface === DEFAULT_TYPEFACE;
  const link = isBundled ? null : requestTypeface(typeface);
  if (!link && !isBundled) {
    const isFeatured = googleFamilies.has(typeface);
    if (isFeatured && signal && onRetryReady) {
      watchTypefaceRetry(typeface, link, signal, onRetryReady);
    }
    return Promise.resolve(!isFeatured);
  }

  return new Promise((resolve) => {
    const listeners = new AbortController();
    const finish = (ready: boolean) => {
      listeners.abort();
      resolve(ready);
      if (!ready && link && signal && !signal.aborted && onRetryReady) {
        watchTypefaceRetry(typeface, link, signal, onRetryReady);
      }
    };
    const useFallback = () => finish(false);
    signal?.addEventListener("abort", useFallback, { signal: listeners.signal });
    const loadFont = () => {
      if (!document.fonts) return useFallback();
      void Promise.all(
        FIRST_VIEW_WEIGHTS.map((weight) => document.fonts.load(`${weight} 16px "${face}"`))
      ).then(
        (weights) => finish(weights.every((faces) => faces.length > 0)),
        useFallback
      );
    };
    if (!link || link.sheet) loadFont();
    else {
      link.addEventListener("load", loadFont, { signal: listeners.signal });
      link.addEventListener("error", useFallback, { signal: listeners.signal });
    }
  });
}
