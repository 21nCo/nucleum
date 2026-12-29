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

const fontsWithoutTabularSupport = [
  "Albert Sans",
  "Arvo",
  "Comic Neue",
  "Didact Gothic",
  "DM Sans",
  "Lexend",
  "Maven Pro",
  "Oxygen",
  "Parkinsans",
  "Poppins",
  "Quicksand"
];
const fontsWithNoisyGridNumbers = ["Albert Sans", "DM Sans", "Space Grotesk", "Twenty One Native"];
const textInputTypes = new Set(["text", "search", "tel", "url", "email", "number"]);

/** Whether tabular numbers use the selected family instead of the bundled fallback. */
export function usesTypefaceForTabularNumbers(typeface: string) {
  return !fontsWithoutTabularSupport.includes(typeface);
}

/** Whether the selected family's numbers are used in dense calendar grids. */
export function usesTypefaceForGridNumbers(typeface: string) {
  return !fontsWithNoisyGridNumbers.includes(typeface);
}

/**
 * Groups laid-out text by the style and weight it will use with the new family.
 * `leavesOutCovered` skips text in layers that the shell draws another layer over.
 */
export function collectTypefaceSamples(
  root: HTMLElement,
  typeface: string,
  leavesOutCovered = false
) {
  const weight = adjustedWeights[typeface] ??
    (root.classList.contains(`font-[${getComputedStyle(root).fontWeight}]`) ? "400" : undefined);
  if (!weight) return measureSamples(root, typeface, leavesOutCovered);

  const previous = root.style.getPropertyValue("font-weight");
  const priority = root.style.getPropertyPriority("font-weight");
  root.style.setProperty("font-weight", weight);
  try {
    return measureSamples(root, typeface, leavesOutCovered);
  } finally {
    root.style.setProperty("font-weight", previous, priority);
  }
}

function isOnScreen(rects: DOMRectList) {
  return Array.from(rects).some((rect) =>
    rect.width > 0 && rect.height > 0 &&
    rect.bottom > 0 && rect.right > 0 &&
    rect.top < window.innerHeight && rect.left < window.innerWidth
  );
}

/** Identifies inherited app typography and numbers that will switch from a fallback. */
function usesSelectedFamily(
  element: Element,
  style: CSSStyleDeclaration,
  root: HTMLElement,
  rootStyle: CSSStyleDeclaration,
  typeface: string
) {
  const numbers = element.closest(".number-grid-size, .tabular-nums");
  if (numbers && root.contains(numbers) &&
      style.fontFamily === getComputedStyle(numbers).fontFamily) {
    return numbers.classList.contains("number-grid-size")
      ? usesTypefaceForGridNumbers(typeface)
      : usesTypefaceForTabularNumbers(typeface);
  }
  return style.fontFamily === rootStyle.fontFamily;
}

function measureSamples(root: HTMLElement, typeface: string, leavesOutCovered: boolean) {
  const rootStyle = getComputedStyle(root);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  const formats = new Map<Element, string | undefined>();
  const samples = new Map<string, Set<string>>();

  function formatFor(element: Element) {
    if (!formats.has(element)) {
      const style = getComputedStyle(element);
      const format = !(leavesOutCovered && element.closest("[data-layer-covered]")) &&
        style.visibility === rootStyle.visibility &&
        usesSelectedFamily(element, style, root, rootStyle, typeface)
        ? `${style.fontStyle || "normal"} ${style.fontWeight || "400"}`
        : undefined;
      formats.set(element, format);
    }
    return formats.get(element);
  }

  function addSample(format: string, text: string) {
    const glyphs = samples.get(format) ?? new Set<string>();
    for (const glyph of text) glyphs.add(glyph);
    samples.set(format, glyphs);
  }

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const content = node.textContent?.trim();
    const parent = node.parentElement;
    if (!content || !parent) continue;

    const format = formatFor(parent);
    if (!format) continue;

    range.selectNodeContents(node);
    if (range.getClientRects && isOnScreen(range.getClientRects())) addSample(format, content);
  }

  for (const field of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")) {
    if (field instanceof HTMLInputElement && !textInputTypes.has(field.type)) continue;
    const text = (field.value || field.placeholder).trim();
    if (!text || !isOnScreen(field.getClientRects())) continue;
    const format = formatFor(field);
    if (format) addSample(format, text);
  }

  return [...samples].sort(([a], [b]) => a.localeCompare(b))
    .map(([format, glyphs]) => [format, [...glyphs].sort().join("")] as const);
}
