<script lang="ts">
  import { Size } from "@21n/ui/elements/size.enum";
  import { trackPosition } from "@21n/ui/actions/observe.action";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import Tooltip from "@21n/ui/elements/text/Tooltip.svelte";
  import type { InputLabelInfoToolTip } from "@21n/ui/elements/input/input.type";
  import { popover } from "@21n/ui/actions/popover.action";
  import { PopoverTriggerMethod } from "@21n/ui/actions/popover.type";
  import view from "@21n/ui/environment/view.store";
    let {
    info,
    icon = "info",
    label = "More information"
  }: {
    info: InputLabelInfoToolTip;
    icon?: string;
    /** Accessible name of the icon-only button, such as "About Quick Focus". */
    label?: string;
  } = $props();

  
  let ref: HTMLElement;

  function resolveIconSize(size: Size | undefined): Size.sm | Size.md | Size.lg {
    if (size === Size.lg) return Size.lg;
    if (size === Size.md) return Size.md;
    return Size.sm;
  }

  function closeTooltip() {
    ref?.dispatchEvent(new CustomEvent("hide"));
  }
</script>

<button
  aria-label={label}
  class="relative rounded-full w-fit h-fit flex justify-center items-center text-b3 text-fgs3 cursor-pointer active:bg-bgs2 notouch:hover:bg-bgs2"
  use:trackPosition={{
    callback: closeTooltip
  }}
  bind:this={ref}
  onclick={(event) => event.stopPropagation()}
  use:popover={{
    content: Tooltip,
    triggerMethod: $view.isConstrainedWidth
      ? [PopoverTriggerMethod.CLICK]
      : [PopoverTriggerMethod.CLICK, PopoverTriggerMethod.HOVER],
    placement: info.placement ?? Placement.Right,
    isRenderAsModalForCW: true,
    id: "form-label-tooltip-popover",
    componentProps: {
      info,
      onClose: closeTooltip
    }
  }}
>
  <Icon {icon} size={resolveIconSize(info.size)} class="text-fgs3" />
</button>
