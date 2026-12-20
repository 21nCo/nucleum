<script lang="ts">
  import { Size } from "@21n/ui/elements/size.enum";
  import { bg, cn } from "@21n/ui/environment/presentation";
  import type {
    ISelectItem,
    ISelectValue
  } from "@21n/ui/elements/select/select.type";
  import TrainPanelSwitcherItem from "@21n/ui/elements/switcher/train/TrainPanelSwitcherItem.svelte";
  import { PanelSwitcherActiveItemStrength } from "@21n/ui/elements/switcher/switcher.enum";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";
  let {
    items,
    value = $bindable(),
    size = Size.md,
    isDisableEnabled = false,
    parentBgIndex = 1,
    activeItemStrength = PanelSwitcherActiveItemStrength.DEFAULT,
    onSwitch = undefined
  }: {
    items: ISelectItem[];
    value?: ISelectValue | undefined;
    size?: Size.xs | Size.sm | Size.md | Size.lg;
    isDisableEnabled?: boolean;
    parentBgIndex?: number;
    activeItemStrength?: PanelSwitcherActiveItemStrength;
    onSwitch?: ((event: CustomEvent<ISelectValue>) => void) | undefined;
  } = $props();
  const effectiveParentBgIndex = $derived(
    activeItemStrength === PanelSwitcherActiveItemStrength.STRONG
      ? parentBgIndex
      : activeItemStrength === PanelSwitcherActiveItemStrength.SUBTLE
        ? parentBgIndex + 1
        : parentBgIndex - 1
  );

  const isFramed = $derived($shape.isFramed);
  /**
   * Framed styles drop the track border, so a default track sits one shade
   * up from its surface to stay visible.
   */
  const trackBgIndex = $derived(
    isFramed && activeItemStrength === PanelSwitcherActiveItemStrength.DEFAULT
      ? parentBgIndex
      : effectiveParentBgIndex
  );

  function emitSwitch(nextValue: ISelectValue) {
    const switchEvent = new CustomEvent<ISelectValue>("switch", {
      detail: nextValue
    });
    onSwitch?.(switchEvent);
  }
</script>

<div
  class={cn(
    "relative panel-switcher flex items-center shrink-0 overflow-x-auto"
  )}
>
  <div
    data-ui-track={isFramed &&
    activeItemStrength === PanelSwitcherActiveItemStrength.DEFAULT
      ? ""
      : undefined}
    class={cn(
      "flex items-center min-w-fit",
      bg(trackBgIndex),
      size === Size.lg ? "rounded-full" : $shape.radiusClass,
      {
        "border border-brs3 p-0.5":
          activeItemStrength !== PanelSwitcherActiveItemStrength.SUBTLE,
        "!border-transparent gap-1": isFramed,
        "p-1": activeItemStrength === PanelSwitcherActiveItemStrength.SUBTLE
      }
    )}
  >
    {#each items as item, index (item.value)}
      <TrainPanelSwitcherItem
        {item}
        {size}
        parentBgIndex={trackBgIndex}
        {index}
        {activeItemStrength}
        isActive={value === item.value}
        isDisabled={isDisableEnabled && value !== item.value}
        onClick={() => {
          value = item.value;
          emitSwitch(item.value);
        }}
      />
    {/each}
  </div>
</div>
