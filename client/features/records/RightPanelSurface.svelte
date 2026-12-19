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
    header = undefined,
    children
  }: {
    /** Layout classes the panel keeps in every design. */
    class?: string;
    /** Surface classes of the current design, such as its divider and fill. */
    currentClass?: string;
    testId?: string;
    /** The panel's view switcher, drawn above its content. */
    header?: Snippet | undefined;
    children: Snippet;
  } = $props();

  provideRightPanelScope();
</script>

<div
  class={cn(className, {
    [currentClass]: $design === "current",
    "bg-transparent": $design === "cards"
  })}
  data-right-panel-design={$design}
  data-testid={testId}
>
  {#if header}
    {@render header()}
  {/if}
  {@render children()}
</div>
