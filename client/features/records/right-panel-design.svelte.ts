import { getContext, setContext } from "svelte";
import { derived, type Readable } from "svelte/store";
import { elementControlShape } from "@21n/ui/environment/control-shape";

/**
 * Designs of a resource page's right panel:
 * - current: the boxed style's panel, with dividers and tiles;
 * - cards: the framed styles' panel, where every section is its own rounded
 *   card with a header row, under pill tabs.
 */
export type RightPanelDesign = "current" | "cards";

/** The design in effect for the app style: cards in the framed styles. */
export const framedRightPanelDesign: Readable<RightPanelDesign> = derived(
  elementControlShape,
  (shape) => (shape.isFramed ? "cards" : "current")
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
