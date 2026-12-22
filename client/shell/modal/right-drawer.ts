/**
 * Layout classes of a right-side drawer and of what sits beside it. Both sets
 * use the same width (28rem, 32rem at `2k`) and the same gap in a framed app
 * style; Tailwind needs each class spelled out, so change them together here.
 */
export const RIGHT_DRAWER_CLASSES = {
  /** Width of the drawer and its gap from the right edge. */
  panel:
    "right-0 w-[28rem] 2k:w-[32rem] app-framed:right-[var(--app-shell-gap)]",
  /** Right offset that ends an element where the open drawer begins. */
  beside:
    "right-[28rem] 2k:right-[32rem] app-framed:right-[calc(28rem+var(--app-shell-gap))] 2k:app-framed:right-[calc(32rem+var(--app-shell-gap))]"
} as const;
