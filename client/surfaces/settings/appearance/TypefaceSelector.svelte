<script lang="ts">
  import { Orientation, Placement } from "@21n/ui/elements/direction.enum";
  import { Size } from "@21n/ui/elements/size.enum";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import FormControlLabel from "@21n/ui/elements/text/formLabel/FormControlLabel.svelte";
  import { popover } from "@21n/ui/actions/popover.action";
  import { bg } from "@21n/ui/environment/presentation";
  import { DEFAULT_TYPEFACE } from "@nucleum/shared-state/appearance/appearance-mode";
  import {
    isFeaturedTypeface,
    quoteTypeface,
    resolveDeviceTypefaceStack
  } from "@nucleum/shared-state/appearance/typeface";
  import TypefaceDropdown from "./TypefaceDropdown.svelte";
  import {
    deviceFontFamilies,
    isDeviceTypefaceAvailable
  } from "./device-fonts";

  let {
    value,
    label,
    parentBackgroundIndex = 1,
    size = Size.sm,
    onSelect
  }: {
    value: string;
    label: { label: string; orientation: Orientation };
    parentBackgroundIndex?: number;
    size?: Size.md | Size.sm;
    onSelect?: (event: CustomEvent<string>) => void;
  } = $props();

  let isOpen = $state(false);
  let trigger = $state<HTMLDivElement>();
  let isMissing = $state(false);
  const family = $derived(value || DEFAULT_TYPEFACE);
  const isFeatured = $derived(isFeaturedTypeface(family));
  const selectedLabel = $derived(
    isMissing ? `${family} (not on this device)` : family
  );

  $effect(() => {
    const names = $deviceFontFamilies;
    isMissing = !isFeatured && (names
      ? !names.some((name) => name.toLowerCase() === family.toLowerCase())
      : !isDeviceTypefaceAvailable(family));
  });

  function close() {
    trigger?.dispatchEvent(new CustomEvent("hide"));
    trigger?.querySelector("button")?.focus();
  }
</script>

<div class="relative flex flex-col gap-1">
  {#if label.label}
    <FormControlLabel props={label} />
  {/if}
  <div
    bind:this={trigger}
    use:popover={{
      content: TypefaceDropdown,
      placement: Placement.BottomCenter,
      isSpanToTriggerWidth: true,
      id: "typeface-selector-popover",
      componentProps: {
        selectedValue: family,
        size,
        onSelect: (name: string) =>
          onSelect?.(new CustomEvent<string>("select", { detail: name })),
        onClose: close
      }
    }}
    onchange={(event) => {
      isOpen = event instanceof CustomEvent && event.detail?.open === true;
    }}
  >
    <Button
      {size}
      parentBgIndex={parentBackgroundIndex}
      style={ButtonStyle.GHOST}
      class={`justify-between border border-brs3 px-3 ${bg(parentBackgroundIndex)}`}
      isExpandToFullWidth
      ariaLabel={`${label.label}: ${selectedLabel}`}
      ariaHaspopup="dialog"
      ariaExpanded={isOpen}
      testId="typeface-picker"
    >
      <span
        class="min-w-0 truncate"
        style:font-family={isFeatured
          ? quoteTypeface(family)
          : resolveDeviceTypefaceStack(family)}
      >
        {selectedLabel}
      </span>
      <Icon icon={isOpen ? "chevron-up" : "chevron-down"} size={Size.sm} />
    </Button>
  </div>
</div>
