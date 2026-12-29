<script lang="ts">
  import type { HTMLAttributes } from "svelte/elements";
  import { viewportOverlayClass } from "./overlay-classes";

  /** Covers the viewport while leaving content and its lifecycle to the caller. */
  let {
    children,
    class: className,
    ...attributes
  }: HTMLAttributes<HTMLDivElement> = $props();
</script>

<div {...attributes} class={[viewportOverlayClass, "w-full h-full", className]}>
  {@render children?.()}
</div>
