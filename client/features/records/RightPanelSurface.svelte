<script lang="ts">
  import type { Snippet } from "svelte";
  import { cn } from "@21n/ui/environment/presentation";
  import {
    framedRightPanelDesign as design,
    provideRightPanelScope
  } from "@nucleum/features/records/right-panel-design.svelte";

  /**
   * The right panel of a resource page: draws its surface for the design in
   * effect and lets the content inside follow that design.
   */
  let {
    class: className = "",
    currentClass = "border-l border-brs2",
    testId = undefined,
    children
  }: {
    /** Layout classes the panel keeps in every design. */
    class?: string;
    /** Surface classes of the current design, such as its divider and fill. */
    currentClass?: string;
    testId?: string;
    children: Snippet;
  } = $props();

  provideRightPanelScope();
</script>

<div
  class={cn(className, {
    [currentClass]: $design === "current",
    "bg-frame-ground shadow-[inset_10px_0_14px_-12px_rgb(0_0_0/0.18)]":
      $design === "canvas",
    "bg-transparent": $design === "cards",
    "relative z-10 bg-bgs1 shadow-[-10px_0_28px_-14px_rgb(0_0_0/0.28)]":
      $design === "sheet"
  })}
  data-right-panel-design={$design}
  data-testid={testId}
>
  {@render children()}
</div>
