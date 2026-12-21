<script lang="ts">
  import type { Snippet } from "svelte";
  import { cn } from "@21n/ui/environment/presentation";
  import {
    elementControlShape as shape,
    stageRadiusClass
  } from "@21n/ui/environment/control-shape";

  /**
   * A page-filling stage for a resource's media or cover: a surface with the
   * app style's stage corners, inset from the page in the framed styles and
   * edge to edge in the boxed style.
   */
  let {
    class: className = "",
    children
  }: {
    /** The surface's fill and layout, such as its background. */
    class?: string;
    children: Snippet;
  } = $props();
</script>

<div class={cn("flex w-full h-full", { "p-4": $shape.isFramed })}>
  <div class={cn(className, stageRadiusClass($shape))}>
    {@render children()}
  </div>
</div>
