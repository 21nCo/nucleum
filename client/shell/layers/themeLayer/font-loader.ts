import { ensureStylesheet } from "@21n/ui/elements/avatarPicker/material-symbols-font";
import { DEFAULT_TYPEFACE } from "@nucleum/shared-state/appearance/appearance-mode";
import { FONT_FAMILIES } from "./fonts.config";
import {
  discardRestoredTypeface,
  loadStoredFaces,
  restoreTypeface,
  storeTypeface,
  typefaceRestoration
} from "./typeface-storage";
import { collectTypefaceSamples, type TypefaceView } from "./typeface-view";

const googleFamilies = new Map(
  FONT_FAMILIES.map((family) => [
    family.split(":", 1)[0].replaceAll("+", " "),
    family
  ])
);

const pendingPicks = new Map<string, AbortController>();
const PICK_STORAGE_WAIT_MS = 2000;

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

/** Loads only the styles, weights and Unicode ranges used by the sampled text. */
async function loadSamples(
  family: string,
  samples: ReturnType<typeof collectTypefaceSamples>
) {
  try {
    const faces = await Promise.all(
      samples.map(([format, text]) =>
        document.fonts.load(`${format} 16px "${family}"`, text)
      )
    );
    return faces.some((matching) => matching.length > 0) ||
      (await document.fonts.load(`16px "${family}"`)).length > 0;
  } catch {
    return false;
  }
}

/** Rechecks the rendered view before applying, and preloads late startup text as it mounts. */
async function loadViewFaces(
  family: string,
  view?: TypefaceView,
  signal?: AbortSignal
) {
  if (!document.fonts || signal?.aborted) return false;
  const root = view?.root();
  if (!root) return loadSamples(family, []);

  let lastSample: string | undefined;
  let pending: Promise<boolean>;
  const sampleView = () => {
    const samples = collectTypefaceSamples(root, family);
    const key = JSON.stringify(samples);
    if (key !== lastSample) {
      lastSample = key;
      pending = loadSamples(family, samples);
    }
    return pending;
  };
  sampleView();

  const windowSignal = view?.startupWindow;
  const listeners = new AbortController();
  if (windowSignal && !windowSignal.aborted) {
    const observer = new MutationObserver((records) => {
      if (records.some(({ target, attributeName }) => target !== root || attributeName !== "style")) {
        sampleView();
      }
    });
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden", "value", "placeholder"]
    });
    listeners.signal.addEventListener("abort", () => observer.disconnect(), { once: true });
    windowSignal.addEventListener("abort", () => listeners.abort(), { signal: listeners.signal });
    signal?.addEventListener("abort", () => listeners.abort(), { signal: listeners.signal });
    root.addEventListener("input", sampleView, { capture: true, signal: listeners.signal });
  }

  try {
    if (windowSignal && !windowSignal.aborted && !listeners.signal.aborted) {
      await new Promise<void>((resolve) => {
        listeners.signal.addEventListener("abort", () => resolve(), { once: true });
      });
    }
    while (!signal?.aborted) {
      const current = sampleView();
      const ready = await current;
      if (signal?.aborted) return false;
      if (current === sampleView()) return ready;
    }
    return false;
  } finally {
    listeners.abort();
  }
}

/** Reads a kept typeface into the document unless its stylesheet was requested already. */
async function prepareStoredTypeface(
  typeface: string,
  url: string,
  view?: TypefaceView,
  signal?: AbortSignal
): Promise<boolean> {
  if (findStylesheet(url)) return false;
  const stored = await restoreTypeface(typeface, url);
  if (!stored || signal?.aborted) return false;
  const ready = view?.startupWindow
    ? await loadStoredFaces(typeface, stored)
    : await loadViewFaces(typeface, view, signal);
  if (ready) return true;
  if (signal?.aborted) return false;
  await discardRestoredTypeface(typeface);
  return false;
}

/** Gives a manually picked face time to persist before it applies. */
async function waitForPickedStorage(stored: Promise<void>) {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      stored,
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, PICK_STORAGE_WAIT_MS);
      })
    ]);
  } finally {
    clearTimeout(timeout);
  }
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
  view?: TypefaceView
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
    const loadFont = () =>
      void loadViewFaces(
        face,
        isBundled && view ? { root: view.root } : view,
        listeners.signal
      ).then(finish);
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
  view?: TypefaceView
): Promise<boolean> {
  if (signal?.aborted || typeof document === "undefined") return false;
  const isBundled = activeTypefaceFamily(typeface) !== typeface;
  const url = isBundled ? undefined : stylesheetUrl(typeface);
  if (!document.fonts) {
    if (url) requestTypeface(typeface);
    return true;
  }
  const canRestore =
    typeof caches !== "undefined" &&
    (canKeep || typefaceRestoration(typeface) !== undefined);
  const isRestored =
    url !== undefined && canRestore && (await prepareStoredTypeface(typeface, url, view, signal));
  if (signal?.aborted) return false;
  const onFailure = signal && onRetryReady
    ? (link: HTMLLinkElement | null, reconnected: boolean) => {
        watchTypefaceRetry(typeface, link, signal, reconnected, () => {
          void prepareTypeface(typeface, signal, onRetryReady, canKeep, view).then((ready) => {
            if (ready && !signal.aborted) onRetryReady();
          });
        });
      }
    : undefined;
  const isReady =
    isRestored || (await prepareRequestedTypeface(typeface, signal, onFailure, view));
  if (isReady && url && canKeep && !signal?.aborted) {
    const stored = storeTypeface(typeface, url, signal);
    if (stored && !view?.startupWindow && pendingPicks.has(typeface)) {
      await waitForPickedStorage(stored);
    }
  }
  return isReady && !signal?.aborted;
}

/** Keeps an explicit pick after it loads, even if its retry outlives the picker. */
export function keepPickedTypeface(typeface: string) {
  if (typeof caches === "undefined" ||
    !stylesheetUrl(typeface) || pendingPicks.has(typeface)) return;
  const controller = new AbortController();
  pendingPicks.set(typeface, controller);
  const finish = () => {
    pendingPicks.delete(typeface);
    controller.abort();
  };
  void prepareTypeface(typeface, controller.signal, finish, true, {
    root: () => document.getElementById("ntheme") ?? undefined
  }).then((ready) => {
    if (ready) finish();
  });
}
