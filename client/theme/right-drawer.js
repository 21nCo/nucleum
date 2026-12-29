/**
 * Layout classes for the right drawer and adjacent content. Keep the complete
 * class names here so Tailwind can discover both layouts in the source.
 */
export const RIGHT_DRAWER_CLASSES = {
  /** Width of the drawer and its gap from the right edge. */
  panel: "right-0 w-[28rem] 2k:w-[32rem] app-framed:right-[var(--app-shell-gap)]",
  /** Right offset that ends an element where the open drawer begins. */
  beside:
    "right-[28rem] 2k:right-[32rem] app-framed:right-[calc(28rem+var(--app-shell-gap))] 2k:app-framed:right-[calc(32rem+var(--app-shell-gap))]"
};
