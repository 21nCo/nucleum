/** Material Symbols Rounded, drawn only for unmapped legacy icon avatars. */
export const MATERIAL_SYMBOLS_FONT_URL =
  "https://fonts.googleapis.com/css2?family=Material+Symbols+Rounded:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200&display=swap";

let isRequested = false;

/** Adds the Material Symbols stylesheet once, the first time it is needed. */
export function ensureMaterialSymbolsFont() {
  if (isRequested || typeof document === "undefined") return;
  isRequested = true;
  if (document.querySelector(`link[href="${MATERIAL_SYMBOLS_FONT_URL}"]`)) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = MATERIAL_SYMBOLS_FONT_URL;
  link.dataset.materialSymbols = "";
  document.head.appendChild(link);
}
