<script lang="ts">
  import type { InputLabel } from "@21n/ui/elements/input/input.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import Badge from "@21n/ui/elements/text/Badge.svelte";
  import FormLabelTooltip from "@21n/ui/elements/text/formLabel/FormLabelTooltip.svelte";
  let {
    props,
    forId = "",
    isCursorPointer = false,
    isWrapText = false,
    isTextOnly = false
  }: {
    props: InputLabel;
    forId?: string;
    isCursorPointer?: boolean;
    isWrapText?: boolean;
    /** Shows the text without a label element, for a control that has its own. */
    isTextOnly?: boolean;
  } = $props();
  const shouldWrapText = $derived(isWrapText || props.isWrapText);
</script>

<svelte:element
  this={isTextOnly ? "div" : "label"}
  class={cn("flex gap-2 items-center max-w-full", {
    "cursor-pointer": isCursorPointer,
    "min-w-0": shouldWrapText
  })}
  for={isTextOnly ? undefined : forId}
>
  <div
    class={cn("text-fgs2 text-b2 text-left", {
      "min-w-fit whitespace-nowrap": !shouldWrapText,
      "min-w-0 whitespace-normal wrap-break-word": shouldWrapText
    })}
  >
    {props.label}
  </div>
  {#if props.tooltip && props.tooltip.body}
    <FormLabelTooltip info={props.tooltip} />
  {/if}
  {#if props.isMarkRequired}
    <div class="text-ars1">*</div>
  {/if}
  {#if props.badge}
    <Badge text={props.badge} size={Size.sm} />
  {/if}
</svelte:element>
