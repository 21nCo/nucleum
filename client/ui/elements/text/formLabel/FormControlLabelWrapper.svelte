<script lang="ts">
  import type { Snippet } from "svelte";
  import view from "@21n/ui/environment/view.store";
  import { Orientation } from "@21n/ui/elements/direction.enum";
  import type { InputLabel } from "@21n/ui/elements/input/input.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import FormControlLabel from "@21n/ui/elements/text/formLabel/FormControlLabel.svelte";
  let {
    props = undefined,
    size = Size.md,
    isFill = false,
    width = undefined,
    isCellEnd = false,
    isTextOnly = false,
    children = undefined
  }: {
    props?: InputLabel | undefined;
    size?: Size.md | Size.sm;
    /** Stretches to its row's height, such as for a boxed-style cell field. */
    isFill?: boolean;
    /** Width class in place of the full width, such as w-72. */
    width?: string;
    /**
     * A boxed cell that ends its row: marked so the row can draw the field's
     * end border, such as the context tab taking the accent while it has focus.
     */
    isCellEnd?: boolean;
    /** Shows the text without a label element, for a control that has its own. */
    isTextOnly?: boolean;
    children?: Snippet | undefined;
  } = $props();
</script>

<div
  data-cell-end={isCellEnd ? "" : undefined}
  class={cn("relative flex", {
    "flex-col":
      props?.orientation === Orientation.Vertical ||
      (!props?.orientation && $view.isPortrait),
    "gap-2":
      (props?.orientation === Orientation.Vertical ||
        (!props?.orientation && $view.isPortrait)) &&
      size === Size.md,
    "gap-1.5":
      (props?.orientation === Orientation.Vertical ||
        (!props?.orientation && $view.isPortrait)) &&
      size === Size.sm,
    "flex-row items-center gap-2":
      props?.orientation === Orientation.Horizontal ||
      (!props?.orientation && !$view.isPortrait),
    "flex-wrap":
      !props?.isWrapText &&
      (props?.orientation === Orientation.Horizontal ||
        (!props?.orientation && !$view.isPortrait)),
    "text-b2": size === Size.sm,
    "w-full": !props?.isShrink && !width,
    [width ?? ""]: Boolean(width),
    "justify-between":
      !props?.isShrink &&
      (props?.orientation === Orientation.Horizontal ||
        (!props?.orientation && !$view.isPortrait)),
    "self-stretch !items-stretch": isFill
  })}
>
  {#if props?.label}
    <FormControlLabel {props} {isTextOnly} />
  {/if}
  {@render children?.()}
</div>
