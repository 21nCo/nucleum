import { writable } from "svelte/store";
import type { ControlShape } from "@21n/ui/environment/control-shape";

/**
 * How a resource page draws its right panel in the framed app styles, while
 * the resource-panel-frame Iterbar slot tries them out:
 * - line: a divider beside the panel and under its switcher, as before;
 * - open: no dividers, the panel sits on the page with its switcher chips;
 * - card: the panel is an inset rounded card holding its switcher.
 * The boxed style always draws the line.
 */
export type RightPanelFrame = "line" | "open" | "card";

/** The frame the resource-panel-frame slot picked for the open page. */
export const rightPanelFrame = writable<RightPanelFrame>("line");

/** Classes of the right panel column for a frame, in the given app style. */
export function rightPanelFrameClass(
  frame: RightPanelFrame,
  shape: ControlShape
): string {
  if (!shape.isFramed || frame === "line") return "border-l border-brs2";
  if (frame === "open") return "";
  return [
    "my-2 mr-2 border border-brs2 shadow-sm overflow-hidden",
    shape.isRounded ? "rounded-3xl" : "rounded-xl"
  ].join(" ");
}
