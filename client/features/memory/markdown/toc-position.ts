/** A heading's top edge, in viewport pixels. */
export type HeadingTop = { id: string; top: number };

/** How far down the viewport a heading counts as the one being read. */
export const TOC_READING_LINE = 0.3;

/**
 * The section being read: the last heading whose top has passed the reading
 * line. Before the first heading nothing is current.
 */
export function resolveCurrentHeadingId(
  headings: HeadingTop[],
  readingLine: number
): string | undefined {
  let current: string | undefined;
  for (const heading of headings) {
    if (heading.top <= readingLine) current = heading.id;
    else break;
  }
  return current;
}

const SCROLLING_KEYS = new Set([
  " ",
  "PageUp",
  "PageDown",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End"
]);

const EDITABLE_SELECTOR = [
  "input",
  "textarea",
  "select",
  "[contenteditable]:not([contenteditable='false'])",
  "[role='textbox']"
].join(",");

const SPACE_ACTIVATED_SELECTOR = [
  "button",
  "summary",
  "[role='button']",
  "[role='checkbox']",
  "[role='switch']",
  "[role='menuitem']",
  "[role='option']",
  "[role='radio']",
  "[role='tab']"
].join(",");

/**
 * Whether a key press scrolls the page: a scrolling key (Space, Page Up or
 * Down, the up and down arrows, Home, End) pressed outside a field or editor,
 * where those keys type or move the caret instead. Space on a button or other
 * control activates it rather than scrolling.
 */
export function isPageScrollKey(event: Pick<KeyboardEvent, "key" | "target">) {
  if (!SCROLLING_KEYS.has(event.key)) return false;
  const target = event.target;
  if (!(target instanceof Element)) return true;
  if (target.closest(EDITABLE_SELECTOR)) return false;
  return !(event.key === " " && target.closest(SPACE_ACTIVATED_SELECTOR));
}
