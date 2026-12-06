<script lang="ts">
  import { Size } from "@21n/ui/elements/size.enum";
  import { cn } from "@21n/ui/environment/presentation";
  import { Arrangement, Orientation } from "@21n/ui/elements/direction.enum";
  import Toggle from "@21n/ui/elements/toggle/Toggle.svelte";
  import { popover } from "@21n/ui/actions/popover.action";
  import ArrangementSelectorPopover from "@nucleum/features/collections/arrangementSelector/ArrangementSelectorPopover.svelte";
  import { Resource } from "@nucleum/datafn/resource.enum";
  let {
    arrangement = $bindable(Arrangement.LIST),
    resource = undefined,
    density = $bindable(1),
    isHideThumbnailPreview = $bindable(false),
    isHideThumbnailTitle = $bindable(false),
    isBoardContext = false,
    onArrangementChange = undefined,
    onDensityChange = undefined,
    onPreviewSettingChange = undefined,
    onTitleSettingChange = undefined,
    isBoxed = false,
    size = Size.md
  }: {
    arrangement?: Arrangement;
    resource?: Resource | undefined;
    density?: number;
    isHideThumbnailPreview?: boolean;
    isHideThumbnailTitle?: boolean;
    isBoardContext?: boolean;
    onArrangementChange?:
      | ((event: CustomEvent<Arrangement>) => void)
      | undefined;
    onDensityChange?: ((event: CustomEvent<number>) => void) | undefined;
    onPreviewSettingChange?:
      | ((event: CustomEvent<boolean>) => void)
      | undefined;
    onTitleSettingChange?: ((event: CustomEvent<boolean>) => void) | undefined;
    /** A boxed cell in the boxed style, like the other top bar controls. */
    isBoxed?: boolean;
    size?: Size.sm | Size.md;
  } = $props();

  let isPopoverVisible = false;
  let ref: HTMLElement | null = null;

  const baseArrangements = [
    {
      value: Arrangement.LIST,
      label: "List",
      icon: "list"
    },
    {
      value: Arrangement.GRID,
      label: "Grid",
      icon: "grid"
    }
  ];
  let allArrangements = $derived.by(() => {
    const arrangements = [...baseArrangements];
    if (!isBoardContext && (!resource || resource === Resource.node)) {
      arrangements.push({
        value: Arrangement.MASONRY,
        label: "Masonry",
        icon: "ph:gradient-light"
      });
    }
    return arrangements;
  });

  function resolveIcon(arrangement: Arrangement) {
    return allArrangements.find((a) => a.value === arrangement)?.icon ?? "";
  }
  function emitDensityChange(nextDensity: number) {
    const densityChangeEvent = new CustomEvent<number>("densityChange", {
      detail: nextDensity
    });
    onDensityChange?.(densityChangeEvent);
  }
  function emitArrangementChange(event: CustomEvent) {
    onArrangementChange?.(
      new CustomEvent<Arrangement>("arrangementChange", {
        detail: event.detail
      })
    );
  }

  function emitPreviewSettingChange(e: CustomEvent) {
    onPreviewSettingChange?.(
      new CustomEvent<boolean>("previewSettingChange", {
        detail: e.detail
      })
    );
  }
  function emitTitleSettingChange(e: CustomEvent) {
    onTitleSettingChange?.(
      new CustomEvent<boolean>("titleSettingChange", {
        detail: e.detail
      })
    );
  }

  function onPopoverChange(event: Event) {
    isPopoverVisible =
      (event as CustomEvent<{ open?: boolean }>).detail?.open ?? false;
  }
</script>

<div
  class={cn("flex gap-3", isBoxed && "self-stretch items-center")}
  bind:this={ref}
  use:popover={{
    content: ArrangementSelectorPopover,
    id: "arrangement-selector-popover",
    componentProps: {
      density,
      arrangement,
      isHideThumbnailPreview,
      isHideThumbnailTitle,
      allArrangements,
      resource,
      onArrangementChange: emitArrangementChange,
      onDensityChange: emitDensityChange,
      onPreviewSettingChange: emitPreviewSettingChange,
      onTitleSettingChange: emitTitleSettingChange
    }
  }}
  onchange={onPopoverChange}
>
  <Toggle
    icon={resolveIcon(arrangement)}
    {isBoxed}
    {size}
    bgSize={size}
    parentBgIndex={isBoxed ? 2 : 1}
    bind:on={isPopoverVisible}
  />
</div>
