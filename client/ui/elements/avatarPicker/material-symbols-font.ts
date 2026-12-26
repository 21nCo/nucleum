/** Material Symbols Rounded, drawn only for unmapped legacy icon avatars. */
export const MATERIAL_SYMBOLS_FONT_URL =
  "https://fonts.googleapis.com/css2?family=Material+Symbols+Rounded:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200&display=swap";

/** The family name the stylesheet gives its font face, as a CSS font value. */
const MATERIAL_SYMBOLS_FONT = '24px "Material Symbols Rounded"';

const requested = new Set<string>();

/**
 * How often the browser has come online since this module loaded. A request
 * compares it with the count at its start to see a reconnect it was pending for.
 */
let reconnects = 0;

if (typeof window !== "undefined") {
  window.addEventListener("online", () => {
    reconnects += 1;
  });
}

/**
 * Appends the stylesheet link unless the document already has one. When the
 * stylesheet or the font file it names fails to load, the link is removed and
 * added again when the browser comes online, or at once if it came online while
 * the request was pending. A failed font face never loads again by itself; a
 * new link makes a new face, which does. The font is loaded by name because
 * Safari sends no `loadingerror` event for a failed face.
 */
function appendStylesheet(url: string, marker: string, fontValue: string) {
  if (document.querySelector(`link[href="${url}"]`)) return;
  const reconnectsAtStart = reconnects;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = url;
  link.dataset[marker] = "";
  const retry = () => appendStylesheet(url, marker, fontValue);
  const retryWhenOnline = () => {
    link.remove();
    if (reconnects > reconnectsAtStart) retry();
    else window.addEventListener("online", retry, { once: true });
  };
  link.addEventListener("error", retryWhenOnline, { once: true });
  link.addEventListener(
    "load",
    () => {
      document.fonts?.load(fontValue).catch(retryWhenOnline);
    },
    { once: true }
  );
  document.head.appendChild(link);
}

/**
 * Adds a font stylesheet to the document once. Avatars render in long
 * lists, so a per-instance `<svelte:head>` link would add and remove one
 * stylesheet per avatar and make the browser restyle the whole app. The
 * address stays recorded after a failure, so avatars add no request of their
 * own while the retry waits.
 */
export function ensureStylesheet(url: string, marker: string, fontValue: string) {
  if (requested.has(url) || typeof document === "undefined") return;
  requested.add(url);
  appendStylesheet(url, marker, fontValue);
}

/** Adds the Material Symbols stylesheet once, the first time it is needed. */
export function ensureMaterialSymbolsFont() {
  ensureStylesheet(MATERIAL_SYMBOLS_FONT_URL, "materialSymbols", MATERIAL_SYMBOLS_FONT);
}
