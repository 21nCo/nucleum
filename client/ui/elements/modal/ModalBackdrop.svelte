<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import { fade, type FadeParams } from "svelte/transition";
  import { viewportOverlayClass } from "./overlay-classes";

  /** Places modal content on a fading backdrop without managing dismissal or focus. */
  let {
    children,
    class: className,
    fillsViewport = true,
    fadeParams = { duration: 100 },
    ...attributes
  }: HTMLAttributes<HTMLDivElement> & {
    fillsViewport?: boolean;
    fadeParams?: FadeParams;
  } = $props();
</script>

<div
  {...attributes}
  class={[
    "pop-overlay",
    fillsViewport ? viewportOverlayClass : "fixed z-50",
    className
  ]}
  transition:fade={fadeParams}
>
  {@render children?.()}
</div>
