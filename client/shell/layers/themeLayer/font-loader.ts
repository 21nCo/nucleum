import { ensureStylesheet } from "@21n/ui/elements/avatarPicker/material-symbols-font";
import { DEFAULT_TYPEFACE } from "@nucleum/shared-state/appearance/appearance-mode";
import { FONT_FAMILIES } from "./fonts.config";

const googleFamilies = new Map(
  FONT_FAMILIES.map((family) => [
    family.split(":", 1)[0].replaceAll("+", " "),
    family
  ])
);
/** Requests a featured typeface once, sharing the request with the active theme. */
export function requestTypeface(typeface: string): HTMLLinkElement | null {
  const family = googleFamilies.get(typeface);
  if (!family || typeof document === "undefined") return null;
  const url = `https://fonts.googleapis.com/css2?family=${family}&display=swap`;
  ensureStylesheet(url, "featuredTypeface", `16px "${typeface}"`);
  return document.head.querySelector<HTMLLinkElement>(`link[href="${url}"]`);
}

/** Waits for the selected face to load, fail, or be superseded by another selection. */
export function prepareTypeface(
  typeface: string,
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted || typeof document === "undefined") return Promise.resolve(false);
  const link = requestTypeface(typeface);
  if (!link && typeface !== DEFAULT_TYPEFACE) {
    return Promise.resolve(!googleFamilies.has(typeface));
  }

  return new Promise((resolve) => {
    const listeners = new AbortController();
    const finish = (ready: boolean) => {
      listeners.abort();
      resolve(ready);
    };
    const useFallback = () => finish(false);
    signal?.addEventListener("abort", useFallback, { signal: listeners.signal });
    const loadFont = () => {
      if (!document.fonts) return useFallback();
      void document.fonts.load(`16px "${typeface}"`).then(
        (faces) => finish(faces.length > 0),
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
