import { getContext, setContext } from "svelte";
import { derived, writable, type Readable } from "svelte/store";
import { elementControlShape } from "@21n/ui/environment/control-shape";

/**
 * Designs of a resource page's right panel in the framed app styles, tried
 * out through the resource-panel-design Iterbar slot:
 * - current: the panel as it was, with dividers and tiles;
 * - canvas: the body reads as a raised sheet and the panel sits on the app
 *   background, with text tabs, small uppercase labels and icon lists;
 * - cards: every section is its own rounded card with a header row, under
 *   pill tabs;
 * - sheet: one elevated sheet with a full-width segmented switcher, read as
 *   a form of label and value rows, with the side note as a composer.
 * The boxed style always draws the current design.
 */
export type RightPanelDesign = "current" | "canvas" | "cards" | "sheet";

/** The design the resource-panel-design slot picked for the open page. */
export const rightPanelDesign = writable<RightPanelDesign>("current");

/** The design in effect for the app style: framed styles only. */
export const framedRightPanelDesign: Readable<RightPanelDesign> = derived(
  [rightPanelDesign, elementControlShape],
  ([design, shape]) => (shape.isFramed ? design : "current")
);

const scopeKey = Symbol("right-panel-design-scope");

/** Marks the components below as the content of a resource page's right panel. */
export function provideRightPanelScope() {
  setContext(scopeKey, true);
}

/**
 * The design for a component that may render inside a right panel; outside
 * one, such as on a narrow page, it keeps the current design.
 */
export function useRightPanelDesign(): Readable<RightPanelDesign> {
  const isInPanel = getContext<boolean | undefined>(scopeKey) === true;
  return derived(framedRightPanelDesign, (design) =>
    isInPanel ? design : "current"
  );
}
