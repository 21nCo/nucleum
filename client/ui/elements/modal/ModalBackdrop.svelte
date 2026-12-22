<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import { fade } from "svelte/transition";
  import { viewportOverlayClass } from "./overlay-classes";

  /** Places modal content on a fading backdrop without managing dismissal or focus. */
  let {
    children,
    class: className,
    fillsViewport = true,
    ...attributes
  }: HTMLAttributes<HTMLDivElement> & { fillsViewport?: boolean } = $props();
</script>

<div
  {...attributes}
  class={[
    "pop-overlay",
    fillsViewport ? viewportOverlayClass : "fixed z-50",
    className
  ]}
  transition:fade={{ duration: 100 }}
>
  {@render children?.()}
</div>
