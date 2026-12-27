import { logger } from "@nucleum/client/runtime/logging/logger";

const CACHE_NAME = "typefaces-v1";

const restorations = new Map<string, Promise<HTMLStyleElement | null>>();

let pendingStore = Promise.resolve();

/** Identifies a face within its family by the descriptors its stylesheet sets. */
function faceKey({ style, weight, unicodeRange }: FontFace) {
  return [style, weight, unicodeRange].join("|");
}

/** Lists the faces in a font stylesheet with the address of each font file. */
function readFaces(css: string, typeface: string) {
  return (css.match(/@font-face\s*{[^}]*}/g) ?? []).flatMap((rule) => {
    const url = /url\((https:[^)]+)\)/.exec(rule)?.[1];
    if (!url) return [];
    const descriptor = (name: string) =>
      new RegExp(`${name}:\\s*([^;}]+)`).exec(rule)?.[1].trim();
    const face = new FontFace(typeface, `url(${url})`, {
      style: descriptor("font-style"),
      weight: descriptor("font-weight"),
      unicodeRange: descriptor("unicode-range")
    });
    return [{ url, key: faceKey(face) }];
  });
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function storeLoadedFaces(typeface: string, stylesheetUrl: string) {
  try {
    const cache = await caches.open(CACHE_NAME);
    let stylesheet = await cache.match(stylesheetUrl);
    if (!stylesheet) {
      stylesheet = await fetch(stylesheetUrl);
      if (!stylesheet.ok) return;
      await cache.put(stylesheetUrl, stylesheet.clone());
    }
    const loaded = new Set(
      [...document.fonts]
        .filter(
          (face) =>
            face.status === "loaded" &&
            face.family.replace(/["']/g, "") === typeface
        )
        .map(faceKey)
    );
    const files = new Set(
      readFaces(await stylesheet.text(), typeface)
        .filter(({ key }) => loaded.has(key))
        .map(({ url }) => url)
    );
    await Promise.all(
      [...files].map(async (url) => {
        if (!(await cache.match(url))) await cache.add(url);
      })
    );
  } catch (error) {
    logger.debug({ at: "typefaceStorage.store", error });
  }
}

/**
 * Keeps the stylesheet and the files the browser has loaded for a typeface, now
 * and whenever a later load adds a face, until the signal aborts. Files the
 * browser never needed are not downloaded.
 */
export function storeTypeface(
  typeface: string,
  stylesheetUrl: string,
  signal?: AbortSignal
) {
  if (typeof caches === "undefined") return;
  const store = () => {
    pendingStore = pendingStore.then(() =>
      storeLoadedFaces(typeface, stylesheetUrl)
    );
  };
  store();
  document.fonts.addEventListener("loadingdone", store, { signal });
}

/**
 * Adds the kept stylesheet to the document with its kept files inlined, which
 * the content security policy allows for `data:` addresses only.
 */
async function insertStoredStylesheet(typeface: string, stylesheetUrl: string) {
  try {
    const cache = await caches.open(CACHE_NAME);
    const css = await (await cache.match(stylesheetUrl))?.text();
    if (!css) return null;
    const urls = new Set(readFaces(css, typeface).map(({ url }) => url));
    const files = await Promise.all(
      [...urls].map(async (url) => {
        const file = await cache.match(url);
        return file ? [{ url, data: await readAsDataUrl(await file.blob()) }] : [];
      })
    );
    const stored = files.flat();
    if (!stored.length) return null;
    const style = document.createElement("style");
    style.dataset.storedTypeface = typeface;
    style.textContent = stored.reduce(
      (text, { url, data }) => text.replaceAll(url, data),
      css
    );
    document.head.appendChild(style);
    return style;
  } catch (error) {
    logger.debug({ at: "typefaceStorage.restore", error });
    return null;
  }
}

/** Restores a kept typeface once and reports whether its faces are in the document. */
export async function restoreTypeface(
  typeface: string,
  stylesheetUrl: string
): Promise<boolean> {
  if (typeof caches === "undefined") return false;
  let restoration = restorations.get(typeface);
  if (!restoration) {
    restoration = insertStoredStylesheet(typeface, stylesheetUrl).then((style) => {
      if (!style) restorations.delete(typeface);
      return style;
    });
    restorations.set(typeface, restoration);
  }
  return (await restoration) !== null;
}

/** Gives the running or finished restoration of a typeface, if there is one. */
export function typefaceRestoration(typeface: string) {
  return restorations.get(typeface);
}

/** Removes a restored typeface whose faces did not load. */
export async function discardRestoredTypeface(typeface: string) {
  const restoration = restorations.get(typeface);
  restorations.delete(typeface);
  (await restoration)?.remove();
}
