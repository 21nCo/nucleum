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

/** Loads the first-view weights and the font subsets used by its text. */
async function loadFirstViewWeights(
  face: string,
  getText?: () => string | undefined
): Promise<boolean> {
  if (!document.fonts) return false;
  try {
    const text = getText?.();
    const weights = await Promise.all(
      FIRST_VIEW_WEIGHTS.map((weight) => {
        const font = `${weight} 16px "${face}"`;
        return text ? document.fonts.load(font, ` ${text}`) : document.fonts.load(font);
      })
    );
    return weights.every((faces) => faces.length > 0);
  } catch {
    return false;
  }
}

/** Reads a kept typeface into the document unless its stylesheet was requested already. */
async function prepareStoredTypeface(
  typeface: string,
  url: string,
  getText?: () => string | undefined
): Promise<boolean> {
  if (findStylesheet(url) || !(await restoreTypeface(typeface, url))) return false;
  if (await loadFirstViewWeights(typeface, getText)) return true;
  await discardRestoredTypeface(typeface);
  return false;
}

/** Follows a shared-loader replacement, or replaces a link with failed extra faces on reconnect. */
function watchTypefaceRetry(
  typeface: string,
  failedLink: HTMLLinkElement | null,
  signal: AbortSignal,
  reconnected: boolean,
  retry: () => void
) {
  const observer = new MutationObserver(checkReplacement);
  const stop = () => {
    observer.disconnect();
    signal.removeEventListener("abort", stop);
    window.removeEventListener("online", retryFailedFaces);
  };

  function checkReplacement() {
    const link = requestTypeface(typeface);
    if (!link || link === failedLink) return;
    stop();
    retry();
  }

  function retryFailedFaces() {
    if (!failedLink?.isConnected) return;
    failedLink.replaceWith(failedLink.cloneNode());
    checkReplacement();
  }

  signal.addEventListener("abort", stop, { once: true });
  observer.observe(document.head, { childList: true });
  window.addEventListener("online", retryFailedFaces);
  if (reconnected && failedLink?.isConnected) retryFailedFaces();
  else checkReplacement();
}

/** Waits for the selected face to load, fail, or be superseded by another selection. */
function prepareRequestedTypeface(
  typeface: string,
  signal?: AbortSignal,
  onFailure?: (link: HTMLLinkElement | null, reconnected: boolean) => void,
  getText?: () => string | undefined
): Promise<boolean> {
  const face = activeTypefaceFamily(typeface);
  const isBundled = face !== typeface || typeface === DEFAULT_TYPEFACE;
  const link = isBundled ? null : requestTypeface(typeface);
  if (!link && !isBundled) {
    const isFeatured = googleFamilies.has(typeface);
    if (isFeatured) onFailure?.(link, false);
    return Promise.resolve(!isFeatured);
  }

  return new Promise((resolve) => {
    const listeners = new AbortController();
    let reconnected = false;
    const finish = (ready: boolean) => {
      if (listeners.signal.aborted) return;
      listeners.abort();
      resolve(ready);
      if (!ready && link && !signal?.aborted) onFailure?.(link, reconnected);
    };
    const useFallback = () => finish(false);
    signal?.addEventListener("abort", useFallback, { signal: listeners.signal });
    window.addEventListener("online", () => {
      reconnected = true;
    }, { signal: listeners.signal });
    const loadFont = () => void loadFirstViewWeights(face, getText).then(finish);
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
  canKeep = true,
  getText?: () => string | undefined
): Promise<boolean> {
  if (signal?.aborted || typeof document === "undefined") return false;
  const isBundled = activeTypefaceFamily(typeface) !== typeface;
  const url = isBundled ? undefined : stylesheetUrl(typeface);
  const canRestore =
    typeof caches !== "undefined" &&
    (canKeep || typefaceRestoration(typeface) !== undefined);
  const isRestored =
    url !== undefined && canRestore && (await prepareStoredTypeface(typeface, url, getText));
  if (signal?.aborted) return false;
  const onFailure = signal && onRetryReady
    ? (link: HTMLLinkElement | null, reconnected: boolean) => {
        watchTypefaceRetry(typeface, link, signal, reconnected, () => {
          void prepareTypeface(typeface, signal, onRetryReady, canKeep, getText).then((ready) => {
            if (ready && !signal.aborted) onRetryReady();
          });
        });
      }
    : undefined;
  const isReady =
    isRestored || (await prepareRequestedTypeface(typeface, signal, onFailure, getText));
  if (isReady && url && canKeep && !signal?.aborted) storeTypeface(typeface, url, signal);
  return isReady;
}
