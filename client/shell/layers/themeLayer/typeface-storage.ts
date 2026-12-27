import { logger } from "@nucleum/client/runtime/logging/logger";

const CACHE_NAME = "typefaces-v1";

interface StoredTypeface {
  style: HTMLStyleElement;
  faceKeys: Set<string>;
}

const restorations = new Map<string, Promise<StoredTypeface | null>>();
const pendingStores = new Map<string, Promise<void>>();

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
      stylesheet = await fetch(stylesheetUrl, { cache: "force-cache" });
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
        if (!(await cache.match(url))) {
          await cache.add(new Request(url, { cache: "force-cache" }));
        }
      })
    );
  } catch (error) {
    logger.debug({ at: "typefaceStorage.store", error });
  }
}

/**
 * Resolves once the current faces have been stored or storage has failed.
 * With a selection signal, also keeps faces that finish loading later.
 */
export function storeTypeface(
  typeface: string,
  stylesheetUrl: string,
  signal?: AbortSignal
) {
  if (typeof caches === "undefined") return;
  const store = () => {
    const stored = (pendingStores.get(typeface) ?? Promise.resolve())
      .then(() => storeLoadedFaces(typeface, stylesheetUrl))
      .finally(() => {
        if (pendingStores.get(typeface) === stored) pendingStores.delete(typeface);
      });
    pendingStores.set(typeface, stored);
    return stored;
  };
  const stored = store();
  if (signal) document.fonts.addEventListener("loadingdone", store, { signal });
  return stored;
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
    const faces = readFaces(css, typeface);
    const urls = new Set(faces.map(({ url }) => url));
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
    const storedUrls = new Set(stored.map(({ url }) => url));
    const faceKeys = new Set(faces.filter(({ url }) => storedUrls.has(url)).map(({ key }) => key));
    return { style, faceKeys };
  } catch (error) {
    logger.debug({ at: "typefaceStorage.restore", error });
    return null;
  }
}

/** Restores a kept typeface once and reports whether its faces are in the document. */
export async function restoreTypeface(
  typeface: string,
  stylesheetUrl: string
): Promise<StoredTypeface | null> {
  if (typeof caches === "undefined") return null;
  let restoration = restorations.get(typeface);
  if (!restoration) {
    restoration = insertStoredStylesheet(typeface, stylesheetUrl).then((stored) => {
      if (!stored) restorations.delete(typeface);
      return stored;
    });
    restorations.set(typeface, restoration);
  }
  return restoration;
}

/** Prepares every face kept on this browser without requesting unstored files. */
export async function loadStoredFaces(typeface: string, { faceKeys }: StoredTypeface) {
  const faces = [...document.fonts].filter((face) =>
    face.family.replace(/["']/g, "") === typeface && faceKeys.has(faceKey(face))
  );
  try {
    await Promise.all(faces.map((face) => face.load()));
    return faces.length > 0;
  } catch {
    return false;
  }
}

/** Gives the running or finished restoration of a typeface, if there is one. */
export function typefaceRestoration(typeface: string) {
  return restorations.get(typeface);
}

/** Removes a restored typeface whose faces did not load. */
export async function discardRestoredTypeface(typeface: string) {
  const restoration = restorations.get(typeface);
  restorations.delete(typeface);
  (await restoration)?.style.remove();
}
