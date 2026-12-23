/** Material Symbols Rounded, drawn only for unmapped legacy icon avatars. */
export const MATERIAL_SYMBOLS_FONT_URL =
  "https://fonts.googleapis.com/css2?family=Material+Symbols+Rounded:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200&display=swap";

const requested = new Set<string>();

/**
 * Appends the stylesheet link unless the document already has one. A link that
 * fails to load is removed and added again when the browser comes online.
 */
function appendStylesheet(url: string, marker: string) {
  if (document.querySelector(`link[href="${url}"]`)) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = url;
  link.dataset[marker] = "";
  link.addEventListener(
    "error",
    () => {
      link.remove();
      window.addEventListener("online", () => appendStylesheet(url, marker), { once: true });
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
function ensureStylesheet(url: string, marker: string) {
  if (requested.has(url) || typeof document === "undefined") return;
  requested.add(url);
  appendStylesheet(url, marker);
}

/** Adds the Material Symbols stylesheet once, the first time it is needed. */
export function ensureMaterialSymbolsFont() {
  ensureStylesheet(MATERIAL_SYMBOLS_FONT_URL, "materialSymbols");
}
