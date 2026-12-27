/** An app view whose text must be ready when the selected face is applied. */
export interface TypefaceView {
  root: () => HTMLElement | undefined;
  startupWindow?: AbortSignal;
}

const adjustedWeights: Record<string, string> = {
  Sora: "350",
  "Space Grotesk": "401",
  Quicksand: "500"
};

/** Groups laid-out text by the style and weight it will use with the new family. */
export function collectTypefaceSamples(root: HTMLElement, typeface: string) {
  const weight = adjustedWeights[typeface] ??
    (root.classList.contains(`font-[${getComputedStyle(root).fontWeight}]`) ? "400" : undefined);
  if (!weight) return measureSamples(root);

  const previous = root.style.getPropertyValue("font-weight");
  const priority = root.style.getPropertyPriority("font-weight");
  root.style.setProperty("font-weight", weight);
  try {
    return measureSamples(root);
  } finally {
    root.style.setProperty("font-weight", previous, priority);
  }
}

function measureSamples(root: HTMLElement) {
  const rootStyle = getComputedStyle(root);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const formats = new Map<Element, string | undefined>();
  const samples = new Map<string, Set<string>>();

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const content = node.textContent?.trim();
    const parent = node.parentElement;
    if (!content || !parent) continue;

    if (!formats.has(parent)) {
      const style = getComputedStyle(parent);
      if (style.fontFamily === rootStyle.fontFamily && style.visibility === rootStyle.visibility) {
        formats.set(parent, `${style.fontStyle || "normal"} ${style.fontWeight || "400"}`);
      } else {
        formats.set(parent, undefined);
      }
    }
    const format = formats.get(parent);
    if (!format) continue;

    range.selectNodeContents(node);
    if (!Array.from(range.getClientRects?.() ?? []).some((rect) =>
      rect.bottom > 0 && rect.right > 0 &&
      rect.top < window.innerHeight && rect.left < window.innerWidth
    )) continue;
    const glyphs = samples.get(format) ?? new Set<string>();
    for (const glyph of content) glyphs.add(glyph);
    samples.set(format, glyphs);
  }
  return [...samples].sort(([a], [b]) => a.localeCompare(b))
    .map(([format, glyphs]) => [format, [...glyphs].sort().join("")] as const);
}
