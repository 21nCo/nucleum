<script lang="ts">
  import type { Snippet } from "svelte";
  import { Orientation } from "@21n/ui/elements/direction.enum";
  import {
    InputStyle,
    type InputLabel,
    type PopoverInputOptions
  } from "@21n/ui/elements/input/input.type";
  import { bg, cn } from "@21n/ui/environment/presentation";
  import Popover from "@21n/ui/elements/popover/Popover.svelte";
  import FormControlLabelWrapper from "@21n/ui/elements/text/formLabel/FormControlLabelWrapper.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  let {
    class: classList = "",
    style = InputStyle.BORDERED,
    size = Size.md,
    label = undefined,
    parentBgIndex = 1,
    isFocused = false,
    popoverOptions = undefined,
    isActive = $bindable(false),
    children = undefined,
    popover = undefined,
    onShow = undefined,
    isCell = false,
    cellEdges = "both",
    width = undefined,
    isPlainContainer = false
  }: {
    class?: string;
    style?: InputStyle;
    size?: Size.md | Size.sm;
    label?: InputLabel | undefined;
    parentBgIndex?: number;
    isFocused?: boolean;
    popoverOptions?: PopoverInputOptions | undefined;
    isActive?: boolean;
    children?: Snippet | undefined;
    popover?: Snippet | undefined;
    onShow?: ((event: CustomEvent<void>) => void) | undefined;
    /** A boxed-style cell: as tall as its row, square corners, side borders only. */
    isCell?: boolean;
    /** Side borders of a cell: both, or only the start when it ends its row. */
    cellEdges?: "both" | "start";
    /** Width class of the whole field, such as w-72. */
    width?: string;
    /**
     * Draws the field in a plain container instead of a popover trigger, for
     * a field that opens no popover: pressing its border or padding keeps
     * the focus in the text box.
     */
    isPlainContainer?: boolean;
  } = $props();
  let popoverRef: any;
  let isOptionsVisible = $state(false);

  $effect(() => {
    isActive = isFocused || isOptionsVisible;
  });

  export function showPopover() {
    if (popoverRef) popoverRef.show();
  }
  export function hidePopover() {
    if (popoverRef) popoverRef.hide();
  }

  function onPopoverShow() {
    const showEvent = new CustomEvent<void>("show");
    onShow?.(showEvent);
  }

  function focusTextBox(event: MouseEvent & { currentTarget: HTMLElement }) {
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    event.currentTarget.querySelector("input")?.focus();
  }

  const containerClass = $derived(
    cn("flex items-center gap-1 rounded-md", classList, {
      "w-full":
        (label?.orientation === Orientation.Vertical && !label?.isShrink) ||
        !label?.label,
      "p-2": style != InputStyle.PLAIN && size === Size.md,
      "px-1.5 py-1 text-b2": style != InputStyle.PLAIN && size === Size.sm,
      "border border-brs3": style === InputStyle.BORDERED && !isActive,
      "border border-aps1":
        isActive &&
        (style === InputStyle.BORDERED || style === InputStyle.FILLED),
      [bg(parentBgIndex)]: style === InputStyle.FILLED,
      "border border-bgs2 ": style === InputStyle.FILLED && !isActive,
      "h-full !rounded-none !border-y-0": isCell,
      "!border-r-0": isCell && cellEdges === "start"
    })
  );
</script>

<FormControlLabelWrapper props={label} {size} isFill={isCell}
  {width}
  isCellEnd={isCell && cellEdges === "start"}
>
  {#if isPlainContainer}
    <div
      class={cn(containerClass, "cursor-text")}
      role="presentation"
      onmousedown={focusTextBox}
    >
      {@render children?.()}
    </div>
  {:else}
    <Popover
      bind:this={popoverRef}
      onShow={onPopoverShow}
      isPreventDefault={!popoverOptions || popoverOptions.isPreventDefault}
      options={popoverOptions}
      isPreventDefaultStyling={popoverOptions?.isPreventDefaultStyling}
      bind:isPopoverVisible={isOptionsVisible}
      {popover}
      triggerClass={containerClass}
    >
      {@render children?.()}
    </Popover>
  {/if}
</FormControlLabelWrapper>
