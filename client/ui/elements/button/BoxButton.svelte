<script lang="ts">
  import type { MouseEventHandler } from "svelte/elements";
  import { Size } from "@21n/ui/elements/size.enum";
  import { bg, cn } from "@21n/ui/environment/presentation";
  import Icon from "../Icon.svelte";
  import { popover } from "@21n/ui/actions/popover.action";
  import { ButtonVariant } from "@21n/ui/elements/button/button.type";
  import type { IKeyboardShortcut } from "@21n/ui/elements/keyboard/shortcut.type";
  import ButtonTooltip from "@21n/ui/elements/button/ButtonTooltip.svelte";
  import ShortcutText from "../text/ShortcutText.svelte";
  import { PopoverTriggerMethod } from "@21n/ui/actions/popover.type";
  import { generateSimpleRandomId } from "@21n/shared-utils/crypto.utils";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";

  let {
    icon = undefined,
    tooltip = undefined,
    label = undefined,
    size = Size.md,
    parentBgIndex = 1,
    width = "",
    type = ButtonVariant.SECONDARY,
    shortcut = undefined,
    testId = undefined,
    ariaLabel = undefined,
    onclick = undefined
  }: {
    icon?: string | undefined;
    tooltip?: string | undefined;
    label?: string | undefined;
    size?: Size.xs | Size.sm | Size.md | Size.lg;
    parentBgIndex?: number;
    width?: string;
    type?: ButtonVariant;
    shortcut?: string | IKeyboardShortcut | undefined;
    testId?: string | undefined;
    ariaLabel?: string | undefined;
    onclick?: MouseEventHandler<HTMLButtonElement> | undefined;
  } = $props();

  const id = generateSimpleRandomId();
</script>

<button
  data-ui-control
  aria-label={ariaLabel ?? tooltip}
  data-testid={testId}
  class={cn(
    "flex gap-1 justify-center items-center",
    width,
    `hover:${bg(parentBgIndex)}-striped`,
    {
      "h-full w-full": !$shape.isFramed,
      [`max-h-full shrink-0 ${$shape.radiusClass}`]: $shape.isFramed,
      "h-6": $shape.isFramed && size === Size.xs,
      "h-8": $shape.isFramed && size === Size.sm,
      "h-10": $shape.isFramed && (size === Size.md || size === Size.lg),
      "w-6": $shape.isFramed && !label && size === Size.xs,
      "w-8": $shape.isFramed && !label && size === Size.sm,
      "w-10": $shape.isFramed && !label && (size === Size.md || size === Size.lg),
      "px-3": $shape.isFramed && !!label,
      "text-b2": size === Size.md,
      "text-b3": size === Size.sm,
      "text-ars1": type === ButtonVariant.DANGER
    }
  )}
  onclick={(event) => {
    event.stopPropagation();
    onclick?.(event);
  }}
  use:popover={{
    content: tooltip ? ButtonTooltip : "",
    triggerMethod: tooltip ? [PopoverTriggerMethod.HOVER] : [],
    // placement: tooltipOptions.placement,
    isSecondary: true,
    id: `button-tooltip-popover-${id}`,
    componentProps: tooltip
      ? {
          tooltip,
          shortcut,
          parentBgIndex,
          size: Size.sm
        }
      : {}
  }}
>
  {#if icon}
    <Icon
      {icon}
      size={size ?? Size.md}
      class={cn({
        "text-ars1": type === ButtonVariant.DANGER
      })}
    />
  {/if}
  {#if label}
    {label}
  {/if}
  {#if label && shortcut}
    <ShortcutText {shortcut} size={Size.sm} parentBgIndex={parentBgIndex + 1} />
  {/if}
</button>
