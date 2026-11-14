import { getContext, setContext } from "svelte";

/**
 * How a title rendered in the top bar sizes itself: `bar` fills the bar's
 * height like the view tabs beside it; `compact` fits the second of two
 * rows, under a host or parent row.
 */
export type TitleDensity = "bar" | "compact";

const TITLE_DENSITY_KEY = Symbol("top-bar-title-density");

/** Sets the density for titles rendered below this component. */
export function setTitleDensity(density: () => TitleDensity) {
  setContext(TITLE_DENSITY_KEY, density);
}

/** Density of the top bar title this component renders in, if any. */
export function getTitleDensity(): (() => TitleDensity) | undefined {
  return getContext<(() => TitleDensity) | undefined>(TITLE_DENSITY_KEY);
}
