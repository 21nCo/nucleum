import { ensureStylesheet } from "@21n/ui/elements/avatarPicker/material-symbols-font";
import { DEFAULT_TYPEFACE } from "@nucleum/shared-state/appearance/appearance-mode";
import { FONT_FAMILIES } from "./fonts.config";
import {
  completeRestoredTypeface,
  discardRestoredTypeface,
  familyFaces,
  leaveOutMissingFaces,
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

type TypefacePick = { attempt?: Promise<void> };
const pendingPicks = new Map<string, TypefacePick>();
/** Layers that stay mounted while another layer hides them. */
const coveredLayers = ["[inert]", "[hidden]", "[data-layer-covered]"]
  .flatMap((layer) => [layer, `${layer} *`]).join(", ");
const pendingStartupView =
  `[data-layout-ready="false"], :is([data-first-view-pending], [aria-busy="true"]):not(${coveredLayers})`;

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
  signal?: AbortSignal,
  hasKeptFaces = false
) {
  if (!document.fonts || signal?.aborted) return false;
  const root = view?.root();
  if (!root) return hasKeptFaces || loadSamples(family, []);

  let lastSample: string | undefined;
  let pending: Promise<boolean>;
  const sampleView = () => {
    const samples = collectTypefaceSamples(root, family, !!view?.startupWindow);
    const key = JSON.stringify(samples);
    if (key !== lastSample) {
      lastSample = key;
      pending = hasKeptFaces && !samples.length
        ? Promise.resolve(true)
        : loadSamples(family, samples);
    }
    return pending;
  };
  sampleView();

  const windowSignal = view?.startupWindow;
  if (windowSignal && !windowSignal.aborted) {
    await waitForStartupSamples(root, sampleView, windowSignal, signal, hasKeptFaces ? family : undefined);
  }

  if (hasKeptFaces) return !signal?.aborted;
  while (!signal?.aborted) {
    const current = sampleView();
    const ready = await current;
    if (signal?.aborted) return false;
    if (current === sampleView()) return ready;
  }
  return false;
}

/** Reads a kept typeface into the document unless its stylesheet was requested already. */
async function prepareStoredTypeface(
  typeface: string,
  url: string,
  view?: TypefaceView,
  signal?: AbortSignal,
  canKeep = true
): Promise<boolean> {
  if (findStylesheet(url)) return false;
  if (canKeep && !view?.startupWindow) await completeRestoredTypeface(typeface, url);
  const stored = await restoreTypeface(typeface, url);
  if (!stored || signal?.aborted) return false;

  if (view?.startupWindow) {
    if (await loadStoredFaces(typeface, stored) && !signal?.aborted) {
      await loadViewFaces(typeface, view, signal, true);
      if (!signal?.aborted) leaveOutMissingFaces(typeface, stored);
      return !signal?.aborted;
    }
  } else if (await loadViewFaces(typeface, view, signal)) {
    return true;
  }
  if (signal?.aborted) return false;
  await discardRestoredTypeface(typeface);
  return false;
}

/** Watches the startup view so late text loads its faces within the same deadline. */
function waitForStartupSamples(
  root: HTMLElement,
  sampleView: () => Promise<boolean>,
  startupWindow: AbortSignal,
  signal?: AbortSignal,
  keptFamily?: string
) {
  return new Promise<void>((resolve) => {
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    let checking: Promise<boolean> | undefined;
    const finish = () => {
      observer.disconnect();
      listeners.abort();
      resolve();
    };
    const checkView = () => {
      const current = sampleView();
      if (!keptFamily || current === checking || root.querySelector(pendingStartupView)) return;
      checking = current;
      void current.then(async (isLoaded) => {
        if (listeners.signal.aborted || current !== checking) return;
        if (!isLoaded) {
          await Promise.allSettled(
            familyFaces(keptFamily).filter(({ status }) => status === "loading").map((face) => face.load())
          );
        }
        if (listeners.signal.aborted || current !== checking) return;
        checking = undefined;
        if (current !== sampleView()) checkView();
        else if (!root.querySelector(pendingStartupView)) finish();
      });
    };
    const observer = new MutationObserver((records) => {
      if (records.some(({ target, attributeName }) => target !== root || attributeName !== "style")) {
        checkView();
      }
    });
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden", "value", "placeholder",
        "inert", "data-layer-covered", "data-layout-ready", "data-first-view-pending", "aria-busy"]
    });
    startupWindow.addEventListener("abort", finish, options);
    signal?.addEventListener("abort", finish, options);
    root.addEventListener("input", checkView, { capture: true, ...options });
    checkView();
  });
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
      ).then(finish, useFallback);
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
export function prepareTypeface(
  typeface: string,
  signal?: AbortSignal,
  onRetryReady?: () => void,
  canKeep = true,
  view?: TypefaceView
): Promise<boolean> {
  const onFailure = signal && onRetryReady
    ? (link: HTMLLinkElement | null, reconnected: boolean) => {
        watchTypefaceRetry(typeface, link, signal, reconnected, () => {
          void prepareTypeface(typeface, signal, onRetryReady, canKeep, view).then((ready) => {
            if (ready && !signal.aborted) onRetryReady();
          });
        });
      }
    : undefined;
  return prepareTypefaceAttempt(typeface, signal, onFailure, canKeep, view);
}

/** Prepares one attempt, giving the caller control over any later retry. */
async function prepareTypefaceAttempt(
  typeface: string,
  signal: AbortSignal | undefined,
  onFailure: Parameters<typeof prepareRequestedTypeface>[2],
  canKeep: boolean,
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
  const waitForStorage = !view?.startupWindow && pendingPicks.has(typeface);
  const isRestored =
    url !== undefined && canRestore && (await prepareStoredTypeface(typeface, url, view, signal, canKeep));
  if (signal?.aborted) return false;
  const isReady =
    isRestored || (await prepareRequestedTypeface(typeface, signal, onFailure, view));
  if (isReady && url && canKeep && !signal?.aborted) {
    const stored = storeTypeface(typeface, url, signal);
    if (waitForStorage) await stored;
  }
  return isReady && !signal?.aborted;
}

/**
 * Keeps a picked typeface and retries failed downloads on reconnect. Resolves
 * once the current attempt has written its files or has failed, however long
 * that takes.
 */
export function keepPickedTypeface(typeface: string) {
  if (typeof caches === "undefined" || !stylesheetUrl(typeface)) return;
  const existing = pendingPicks.get(typeface);
  if (existing) return existing.attempt;
  const pick: TypefacePick = {};
  pendingPicks.set(typeface, pick);
  const controller = new AbortController();
  const finish = () => {
    if (pendingPicks.get(typeface) === pick) pendingPicks.delete(typeface);
    controller.abort();
  };

  /** Starts the first download, or the next one on a reconnect. */
  function startAttempt() {
    let isRetrying = false;
    const onFailure = (link: HTMLLinkElement | null, reconnected: boolean) => {
      isRetrying = true;
      watchTypefaceRetry(typeface, link, controller.signal, reconnected, startAttempt);
    };
    const attempt = prepareTypefaceAttempt(typeface, controller.signal, onFailure, true, {
      root: () => document.getElementById("ntheme") ?? undefined
    }).then((ready) => {
      if (ready || !isRetrying) finish();
    }, finish).finally(() => {
      if (pick.attempt === attempt) pick.attempt = undefined;
    });
    pick.attempt = attempt;
    return attempt;
  }

  return startAttempt();
}
