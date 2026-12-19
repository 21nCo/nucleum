import { convertToRGBA } from "@21n/ui/environment/colors";
import { NodeType } from "@nucleum/schema/legacy/node-type.enum";

const KINDLE_COLORS: Record<string, string> = {
  blue: "0, 0, 255",
  green: "0, 255, 0",
  yellow: "255, 255, 0",
  orange: "255, 128, 0",
  pink: "255, 0, 255"
};

/**
 * The highlight colour of a web text clip (its highlighter's colour) or a
 * Kindle highlight (its Kindle colour), at the given opacity; undefined when
 * it has none.
 */
export function resolveClipHighlightColor(
  item: any,
  highlighters: { id: string; color: string }[] | undefined,
  opacity = 0.4
): string | undefined {
  if (item?.contentType === NodeType.WEB_TEXT_BOOKMARK && item.body?.highlighterId) {
    const color = highlighters?.find((x) => x.id === item.body.highlighterId)?.color;
    return color ? convertToRGBA(color, opacity) : undefined;
  }
  if (item?.contentType === NodeType.KINDLE_HIGHLIGHT && item.body?.color) {
    const rgb = KINDLE_COLORS[item.body.color];
    return rgb ? `rgba(${rgb}, ${opacity * 0.75})` : undefined;
  }
  return undefined;
}

/** Where a Kindle passage sits in its book, such as Page 42 · Location 610. */
export function resolveKindlePlace(item: any): string {
  return [
    item?.body?.page ? `Page ${item.body.page}` : "",
    item?.body?.location ? `Location ${item.body.location}` : ""
  ]
    .filter(Boolean)
    .join(" · ");
}
