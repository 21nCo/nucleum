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
