<script lang="ts">
  import type { Snippet } from "svelte";
  import { toolbarState } from "@nucleum/extensions/clipper/contentScripts/toolbar.store";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { resolveHoverState } from "@21n/ui/actions/interaction-dom";
  import { fly, scale } from "svelte/transition";
  let {
    isHovering = $bindable(false),
    isWithoutToolbarContext = false,
    isTabStop = false,
    onHover = undefined,
    children
  }: {
    isHovering?: boolean;
    isWithoutToolbarContext?: boolean;
    /**
     * Puts the pane itself in the tab order and shows the browser's focus ring on it, for content that has no control to focus.
     */
    isTabStop?: boolean;
    onHover?: ((event: CustomEvent<boolean>) => void) | undefined;
    children?: Snippet;
  } = $props();

  let isPointerHovering = false;
  let isFocusWithin = false;

  /**
   * Syncs the pane's active hover or focus state and notifies listeners on changes.
   */
  function updateHoveringState() {
    const nextHovering = isPointerHovering || isFocusWithin;
    if (nextHovering === isHovering) return;
    isHovering = nextHovering;
    onHover?.(new CustomEvent<boolean>("hover", { detail: nextHovering }));
  }

  function onMouseOver(event: MouseEvent) {
    if (!resolveHoverState(event)) return;
    isPointerHovering = true;
    updateHoveringState();
  }

  function onMouseLeave() {
    isPointerHovering = false;
    updateHoveringState();
  }

  /**
   * Counts only focus the browser shows as keyboard focus, so a click inside the pane does not keep it open after the pointer leaves.
   */
  function onFocusIn(event: FocusEvent) {
    isFocusWithin =
      event.target instanceof Element && event.target.matches(":focus-visible");
    updateHoveringState();
  }

  function onFocusOut(event: FocusEvent) {
    const container = event.currentTarget;
    if (
      container instanceof HTMLElement &&
      event.relatedTarget instanceof Node &&
      container.contains(event.relatedTarget)
    ) {
      return;
    }
    isFocusWithin = false;
    updateHoveringState();
  }

  /**
   * To prevent default shortcuts interfering with the feedback pane linking or notes.
   *
   * Ex: Pressing I on Youtube minimizes the player and closes the feedback pane.
   * @param e
   */
  function onKey(e: KeyboardEvent) {
    e.stopPropagation();
  }

  function resolveFlyParams(position: Placement) {
    if (position === Placement.Right) {
      return {
        x: 10,
        duration: 300
      };
    } else if (position === Placement.Left) {
      return {
        x: -10,
        duration: 300
      };
    } else if (position === Placement.Bottom) {
      return {
        y: 10,
        duration: 300
      };
    }
  }
</script>

<div
  role="dialog"
  aria-label="Memotron clipper"
  tabindex={isTabStop ? 0 : -1}
  onmouseover={onMouseOver}
  onmouseleave={onMouseLeave}
  onfocus={onFocusIn}
  onblur={onFocusOut}
  onfocusin={onFocusIn}
  onfocusout={onFocusOut}
  onkeydown={onKey}
  onkeyup={onKey}
  class={cn(
    "fixed w-96 min-h-80 h-fit max-h-[40rem] mo:max-h-full flex flex-col items-center justify-center gap-4 p-4 text-center bg-bgs1 shadow-md rounded-md border border-brs2",
    {
      "outline-none": !isTabStop,
      "inset-y-0 my-auto":
        $toolbarState.position === Placement.Right ||
        $toolbarState.position === Placement.Left,
      "inset-x-0 mx-auto": $toolbarState.position === Placement.Bottom,
      "bottom-4":
        $toolbarState.position === Placement.Bottom && isWithoutToolbarContext,
      "bottom-20 2k:bottom-24":
        $toolbarState.position === Placement.Bottom && !isWithoutToolbarContext,
      "right-4":
        $toolbarState.position === Placement.Right && isWithoutToolbarContext,
      "right-16 2k:right-20":
        $toolbarState.position === Placement.Right && !isWithoutToolbarContext,
      "left-4":
        $toolbarState.position === Placement.Left && isWithoutToolbarContext,
      "left-16 2k:left-20":
        $toolbarState.position === Placement.Left && !isWithoutToolbarContext
    }
  )}
  in:fly={resolveFlyParams($toolbarState.position)}
  out:scale
>
  {@render children?.()}
</div>
