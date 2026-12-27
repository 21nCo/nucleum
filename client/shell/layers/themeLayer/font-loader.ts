import { ensureStylesheet } from "@21n/ui/elements/avatarPicker/material-symbols-font";
import { DEFAULT_TYPEFACE } from "@nucleum/shared-state/appearance/appearance-mode";
import { FONT_FAMILIES } from "./fonts.config";
import {
  discardRestoredTypeface,
  restoreTypeface,
  storeTypeface,
  typefaceRestoration
} from "./typeface-storage";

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

function stylesheetUrl(typeface: string) {
  const family = googleFamilies.get(typeface);
  return family && `https://fonts.googleapis.com/css2?family=${family}&display=swap`;
}

function findStylesheet(url: string) {
  return document.head.querySelector<HTMLLinkElement>(`link[href="${url}"]`);
}

/**
 * Requests a featured typeface once, sharing the request with the active theme.
 * A typeface restored from the browser needs no request.
 */
export function requestTypeface(typeface: string): HTMLLinkElement | null {
  const url = stylesheetUrl(typeface);
  if (!url || typeof document === "undefined") return null;
  const restoration = typefaceRestoration(typeface);
  if (restoration) {
    void restoration.then((style) => {
      if (!style) requestTypeface(typeface);
    });
    return null;
  }
  ensureStylesheet(url, "featuredTypeface", `16px "${typeface}"`);
  return findStylesheet(url);
}

/** Loads the first-view weights of a face the document already declares. */
async function loadFirstViewWeights(face: string): Promise<boolean> {
  if (!document.fonts) return false;
  try {
    const weights = await Promise.all(
      FIRST_VIEW_WEIGHTS.map((weight) =>
        document.fonts.load(`${weight} 16px "${face}"`)
      )
    );
    return weights.every((faces) => faces.length > 0);
  } catch {
    return false;
  }
}

/** Reads a kept typeface into the document unless its stylesheet was requested already. */
async function prepareStoredTypeface(typeface: string, url: string): Promise<boolean> {
  if (findStylesheet(url) || !(await restoreTypeface(typeface, url))) return false;
  if (await loadFirstViewWeights(typeface)) return true;
  await discardRestoredTypeface(typeface);
  return false;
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
function prepareRequestedTypeface(
  typeface: string,
  signal?: AbortSignal,
  onRetryReady?: () => void
): Promise<boolean> {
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
    const loadFont = () => void loadFirstViewWeights(face).then(finish);
    if (!link || link.sheet) loadFont();
    else {
      link.addEventListener("load", loadFont, { signal: listeners.signal });
      link.addEventListener("error", useFallback, { signal: listeners.signal });
    }
  });
}

/**
 * Prepares the selected face, from the browser's kept copy when there is one,
 * and keeps a downloaded face for the next start. Pass `canKeep` as false on
 * pages the app does not own, whose storage belongs to another site.
 */
export async function prepareTypeface(
  typeface: string,
  signal?: AbortSignal,
  onRetryReady?: () => void,
  canKeep = true
): Promise<boolean> {
  if (signal?.aborted || typeof document === "undefined") return false;
  const isBundled = activeTypefaceFamily(typeface) !== typeface;
  const url = isBundled ? undefined : stylesheetUrl(typeface);
  const canRestore =
    typeof caches !== "undefined" &&
    (canKeep || typefaceRestoration(typeface) !== undefined);
  const isRestored =
    url !== undefined && canRestore && (await prepareStoredTypeface(typeface, url));
  if (signal?.aborted) return false;
  const isReady =
    isRestored || (await prepareRequestedTypeface(typeface, signal, onRetryReady));
  if (isReady && url && canKeep && !signal?.aborted) storeTypeface(typeface, url, signal);
  return isReady;
}
