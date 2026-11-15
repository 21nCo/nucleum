/** How wide a note's text runs. */
export enum ReadingWidth {
  Narrow = "narrow",
  Wide = "wide",
  Full = "full"
}

/** Options for the reading width setting, in the order they show. */
export const READING_WIDTH_OPTIONS = [
  { value: ReadingWidth.Narrow, label: "Narrow" },
  { value: ReadingWidth.Wide, label: "Wide" },
  { value: ReadingWidth.Full, label: "Full" }
];

/**
 * A note's reading width. Notes saved before the setting existed keep their
 * "Expand to full width" choice as Full, and otherwise read as Wide.
 */
export function resolveReadingWidth(config?: {
  readingWidth?: unknown;
  isWidened?: boolean;
}): ReadingWidth {
  const value = config?.readingWidth;
  if (Object.values(ReadingWidth).includes(value as ReadingWidth))
    return value as ReadingWidth;
  return config?.isWidened ? ReadingWidth.Full : ReadingWidth.Wide;
}
