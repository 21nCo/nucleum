/** Material Symbols Rounded, drawn only for unmapped legacy icon avatars. */
export const MATERIAL_SYMBOLS_FONT_URL =
  "https://fonts.googleapis.com/css2?family=Material+Symbols+Rounded:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200&display=swap";

/** Noto Color Emoji, drawn for emoji avatars outside Apple platforms. */
export const NOTO_COLOR_EMOJI_FONT_URL =
  "https://fonts.googleapis.com/css2?family=Noto+Color+Emoji+Compat&display=swap";

const requested = new Set<string>();

/**
 * Adds a font stylesheet to the document once. Avatars render in long
 * lists, so a per-instance `<svelte:head>` link would add and remove one
 * stylesheet per avatar and make the browser restyle the whole app.
 */
function ensureStylesheet(url: string, marker: string) {
  if (requested.has(url) || typeof document === "undefined") return;
  requested.add(url);
  if (document.querySelector(`link[href="${url}"]`)) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = url;
  link.dataset[marker] = "";
  document.head.appendChild(link);
}

/** Adds the Material Symbols stylesheet once, the first time it is needed. */
export function ensureMaterialSymbolsFont() {
  ensureStylesheet(MATERIAL_SYMBOLS_FONT_URL, "materialSymbols");
}

/** Adds the Noto Color Emoji stylesheet once, the first time it is needed. */
export function ensureNotoColorEmojiFont() {
  ensureStylesheet(NOTO_COLOR_EMOJI_FONT_URL, "notoColorEmoji");
}
