const WIDTH = "28rem";
const WIDTH_2K = "32rem";
const FRAMED_GAP = "var(--app-shell-gap)";

/**
 * Layout classes of a right-side drawer and of what sits beside it, built from
 * one width per breakpoint and the gap of a framed app style. Tailwind cannot
 * find built class names in source files, so the Tailwind config safelists them.
 */
export const RIGHT_DRAWER_CLASSES = {
  /** Width of the drawer and its gap from the right edge. */
  panel: `right-0 w-[${WIDTH}] 2k:w-[${WIDTH_2K}] app-framed:right-[${FRAMED_GAP}]`,
  /** Right offset that ends an element where the open drawer begins. */
  beside: `right-[${WIDTH}] 2k:right-[${WIDTH_2K}] app-framed:right-[calc(${WIDTH}+${FRAMED_GAP})] 2k:app-framed:right-[calc(${WIDTH_2K}+${FRAMED_GAP})]`
};
