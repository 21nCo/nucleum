<script lang="ts">
  import type { Snippet } from "svelte";
  import type { MouseEventHandler } from "svelte/elements";
  import { Size } from "@21n/ui/elements/size.enum";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { ButtonStyle, ButtonVariant } from "@21n/ui/elements/button/button.type";
  import { Placement } from "@21n/ui/elements/direction.enum";
  import { bg, cn } from "@21n/ui/environment/presentation";
  import type { IPopoverRenderBaseParams } from "@21n/ui/actions/popover.type";
  import Badge from "@21n/ui/elements/text/Badge.svelte";
  import { hoverable } from "@21n/ui/actions/hover.action";
  import { popover } from "@21n/ui/actions/popover.action";
  import ShortcutText from "@21n/ui/elements/text/ShortcutText.svelte";
  import type { IKeyboardShortcut } from "@21n/ui/elements/keyboard/shortcut.type";
  import { PopoverTriggerMethod } from "@21n/ui/actions/popover.type";
  import ButtonTooltip from "@21n/ui/elements/button/ButtonTooltip.svelte";
  import {
    elementControlShape as shape,
    isBoxedCell
  } from "@21n/ui/environment/control-shape";

  let {
    parentBgIndex = 1,
    label = undefined,
    class: className = "",
    justifyContent = "center",
    variant = ButtonVariant.SECONDARY,
    type: buttonType = undefined,
    size: requestedSize = Size.md,
    isExpandToFullWidth = false,
    style = ButtonStyle.DEFAULT,
    icon = undefined,
    isDisabled = false,
    tooltip = undefined,
    isPreventMinWidth = false,
    isFixedHeight = false,
    tooltipOptions = {
      placement: Placement.BottomCenter,
      offsetInPx: 4,
      isSpanToTriggerWidth: false,
      isUseAbsolutePositioning: false
    },
    isLoading = false,
    isUnderlined = false,
    id = "",
    ariaLabel = undefined,
    ariaExpanded = undefined,
    ariaHaspopup = undefined,
    ariaPressed = undefined,
    isHiddenFromAssistiveTech = false,
    testId = undefined,
    isHovering = $bindable(false),
    shortcut = undefined,
    badge = undefined,
    isBoxed = false,
    isSquare = false,
    isRound = false,
    isInset = false,
    onclick = undefined,
    onmousedown = undefined,
    children = undefined
  }: {
    parentBgIndex?: number;
    label?: string | undefined;
    class?: string;
    justifyContent?: "center" | "between";
    variant?: ButtonVariant;
    type?: "primary" | "secondary" | "danger" | ButtonVariant | undefined;
    size?: Size.xs | Size.sm | Size.md | Size.lg;
    isExpandToFullWidth?: boolean;
    style?: ButtonStyle;
    icon?: string | undefined;
    isDisabled?: boolean;
    tooltip?: string | undefined;
    isPreventMinWidth?: boolean;
    /** Gives a plain text button the row height and padding for its size. */
    isFixedHeight?: boolean;
    tooltipOptions?: IPopoverRenderBaseParams;
    isLoading?: boolean;
    isUnderlined?: boolean;
    id?: string;
    ariaLabel?: string | undefined;
    /** Whether the section or popup this button controls is open. */
    ariaExpanded?: boolean | undefined;
    /**
     * The kind of popup this button opens. Only a popup trigger shows the
     * ghost style's open fill while `ariaExpanded`; a button that shows or
     * hides a section keeps its resting look.
     */
    ariaHaspopup?: "menu" | "listbox" | "dialog" | "tree" | "grid" | true | undefined;
    /** Whether the state this button turns on and off is on. */
    ariaPressed?: boolean | undefined;
    /**
     * Leaves the button out of the accessibility tree and the tab order, for
     * a pointer shortcut whose action the keyboard reaches another way.
     */
    isHiddenFromAssistiveTech?: boolean;
    testId?: string | undefined;
    isHovering?: boolean;
    shortcut?: string | IKeyboardShortcut | undefined;
    badge?: string | undefined;
    /**
     * In the boxed app style, fills its cell edge to edge with square
     * corners; elsewhere a square control of `size` when icon-only or square.
     */
    isBoxed?: boolean;
    /** As wide as tall, such as for an avatar or a single icon with content. */
    isSquare?: boolean;
    /** A circle or pill in every app style, such as a floating control. */
    isRound?: boolean;
    /**
     * Sits inside another control, such as the close button of a search field.
     * The boxed style draws a circle that fills on hover; framed styles draw
     * the control shape on its own fill, an extra small button one size larger.
     */
    isInset?: boolean;
    onclick?: MouseEventHandler<HTMLButtonElement> | undefined;
    onmousedown?: MouseEventHandler<HTMLButtonElement> | undefined;
    children?: Snippet | undefined;
  } = $props();

  let buttonRef: any;
  const isCell = $derived(isBoxedCell(isBoxed, $shape));
  const size = $derived(
    isInset && $shape.isFramed && requestedSize === Size.xs
      ? Size.sm
      : requestedSize
  );
  const radiusClass = $derived(
    isRound || (isInset && !$shape.isFramed)
      ? "rounded-full"
      : !isCell && $shape.radiusClass
  );
  const hasDefaultContent = $derived(!!children);
  const type = $derived(
    (buttonType ?? variant) as
      | "primary"
      | "secondary"
      | "danger"
      | ButtonVariant
  );
  const isIconOnlyButton = $derived(!label && !hasDefaultContent);
  const shortcutSize = $derived(size === Size.xs ? Size.sm : Size.md);
  const iconSize = $derived(size === Size.xs ? Size.sm : size);
  const iconClass = $derived({
    "text-aps1":
      (style === ButtonStyle.OUTLINED && type === ButtonVariant.PRIMARY) ||
      (isHovering &&
        style === ButtonStyle.PLAIN &&
        type === ButtonVariant.SECONDARY) ||
      (isHovering &&
        style === ButtonStyle.GHOST &&
        type === ButtonVariant.PRIMARY),
    "text-ars1":
      (style === ButtonStyle.OUTLINED ||
        style === ButtonStyle.PLAIN ||
        (isIconOnlyButton && style === ButtonStyle.DEFAULT)) &&
      type === ButtonVariant.DANGER,
    "text-fgs2": type === ButtonVariant.SECONDARY,
    "text-abg":
      style === ButtonStyle.DEFAULT &&
      (type === ButtonVariant.PRIMARY || type === ButtonVariant.DANGER),
    "text-fgs1":
      style === ButtonStyle.DEFAULT &&
      type === ButtonVariant.SECONDARY &&
      isHovering
  });

  /**
   * The ghost style hovers with the accent, as links do, when its variant is
   * primary; otherwise with the neutral stripes below.
   *
   * Striped hover and open state of the ghost style: the stripes `bg()`
   * gives for `index`, as a toggle's hover does, written out so the
   * stylesheet keeps each class. The open state needs both `aria-haspopup`
   * and `aria-expanded`, so only an open popup trigger takes it.
   */
  function ghostHoverClass(index: number) {
    if (index <= 0)
      return "hover:bg-bgs1-striped [&[aria-haspopup][aria-expanded=true]]:bg-bgs1-striped";
    if (index === 1)
      return "hover:bg-bgs2-striped [&[aria-haspopup][aria-expanded=true]]:bg-bgs2-striped";
    return "hover:bg-bgs3-striped [&[aria-haspopup][aria-expanded=true]]:bg-bgs3-striped";
  }

  function invokeMouseHandler(
    handler: MouseEventHandler<HTMLButtonElement> | undefined,
    event: Parameters<NonNullable<MouseEventHandler<HTMLButtonElement>>>[0]
  ) {
    if (typeof handler === "function") {
      handler(event);
    }
  }
</script>

<button
  {id}
  data-ui-control
  aria-label={ariaLabel}
  aria-expanded={ariaExpanded}
  aria-haspopup={ariaHaspopup}
  aria-pressed={ariaPressed}
  aria-hidden={isHiddenFromAssistiveTech ? "true" : undefined}
  tabindex={isHiddenFromAssistiveTech ? -1 : undefined}
  data-testid={testId}
  use:hoverable={{
    onHover: (val) => {
      queueMicrotask(() => {
        isHovering = val;
      });
    }
  }}
  type="button"
  class={cn(
    "relative flex flex-row items-center",
    justifyContent === "between" ? "justify-between" : "justify-center",
    {
      "opacity-70 cursor-not-allowed hover:opacity-50": isDisabled || isLoading,
      "gap-4": size === Size.lg,
      "gap-2": size === Size.md || size === Size.sm,
      "gap-1": size === Size.xs,
      "text-base": size === Size.lg && style !== ButtonStyle.GHOST,
      "text-b2 dp:text-base": size === Size.md && style !== ButtonStyle.GHOST,
      "text-b3 dp:text-b2": size === Size.sm && style !== ButtonStyle.GHOST,
      "text-b4 dp:text-b3": size === Size.xs && style !== ButtonStyle.GHOST,
      "p-1.5": isIconOnlyButton && !isCell && !isBoxed && !isSquare,
      "h-full": isCell,
      "w-full": isExpandToFullWidth,
      "aspect-square shrink-0":
        isCell && !isExpandToFullWidth && (isIconOnlyButton || isSquare),
      "shrink-0": (isBoxed || isSquare) && !isCell && (isIconOnlyButton || isSquare),
      "h-6 w-6": (isBoxed || isSquare) && !isCell && (isIconOnlyButton || isSquare) && size === Size.xs,
      "h-8 w-8": (isBoxed || isSquare) && !isCell && (isIconOnlyButton || isSquare) && size === Size.sm,
      "h-10 w-10": (isBoxed || isSquare) && !isCell && (isIconOnlyButton || isSquare) && (size === Size.md || size === Size.lg),
      "hover:bg-bgs3 app-framed:bg-bgs1 hover:app-framed:bg-bgs2": isInset,
      [bg(parentBgIndex)]:
        isHovering &&
        isIconOnlyButton &&
        style !== ButtonStyle.PLAIN &&
        style !== ButtonStyle.GHOST,
      "underline-dotted hover:underline-dotted-primary":
        style === ButtonStyle.PLAIN && isUnderlined
    },
    radiusClass,
    style === ButtonStyle.GHOST && {
      "text-fgs1": type !== ButtonVariant.PRIMARY,
      [ghostHoverClass(parentBgIndex + 1)]: type !== ButtonVariant.PRIMARY,
      "text-fgs2 hover:text-aps1 hover:bg-aps2-striped [&[aria-haspopup][aria-expanded=true]]:bg-aps2-striped":
        type === ButtonVariant.PRIMARY,
      "h-6 px-1.5": !isCell && !isSquare && !isIconOnlyButton && size === Size.xs,
      "h-8 px-2": !isCell && !isSquare && !isIconOnlyButton && size === Size.sm,
      "h-10 px-3": !isCell && !isSquare && !isIconOnlyButton && size === Size.md,
      "px-3": isCell && !isSquare && !isIconOnlyButton
    },
    style === ButtonStyle.PLAIN && {
      "text-fgs2 hover:text-aps1": type === ButtonVariant.SECONDARY,
      "text-aps1 hover:brightness-110": type === ButtonVariant.PRIMARY,
      "text-ars1 hover:brightness-110": type === ButtonVariant.DANGER
    },
    style === ButtonStyle.PLAIN &&
      isFixedHeight &&
      !isCell &&
      !isSquare &&
      !isIconOnlyButton && {
        "h-6 px-1.5": size === Size.xs,
        "h-8 px-2": size === Size.sm,
        "h-10 px-3": size === Size.md || size === Size.lg
      },
    style !== ButtonStyle.PLAIN &&
      style !== ButtonStyle.GHOST &&
      !isPreventMinWidth &&
      !isIconOnlyButton && {
        "min-w-32": size === Size.lg || size === Size.md || size === Size.sm,
        "min-w-fit": size === Size.xs
      },
    style !== ButtonStyle.PLAIN &&
      style !== ButtonStyle.GHOST &&
      !isCell &&
      !isIconOnlyButton && {
        "shadow--md": true,
        "h-12 py-4 px-6": size === Size.lg,
        "h-10 py-3 px-5": size === Size.md,
        "h-8 py-2 px-4": size === Size.sm,
        "h-6 py-1 px-2": size === Size.xs
      },
    style === ButtonStyle.DEFAULT &&
      !isIconOnlyButton && [
        {
          "hover:brightness-110 text-abg":
            type === ButtonVariant.PRIMARY || type === ButtonVariant.DANGER,
          "bg-aps1": type === ButtonVariant.PRIMARY,
          "bg-ars1": type === ButtonVariant.DANGER,
          "border border-transparent hover:border-brs3":
            type === ButtonVariant.SECONDARY && !isCell,
          [bg(parentBgIndex + 1)]: type === ButtonVariant.SECONDARY,
          [`hover:${bg(parentBgIndex + 2)}-striped`]:
            type === ButtonVariant.SECONDARY
        }
      ],
    style === ButtonStyle.OUTLINED && [
      {
        border: !isCell,
        "border-aps2 bg-aps3 text-aps1 hover:bg-aps2-striped hover:border-aps1":
          type === ButtonVariant.PRIMARY,
        "border-brs3 text-fgs2 hover:text-fgs1":
          type === ButtonVariant.SECONDARY,
        [`${bg(parentBgIndex)}-striped`]:
          type === ButtonVariant.SECONDARY && isHovering,
        "border-ars1 text-ars1": type === ButtonVariant.DANGER
      }
    ],
    className
  )}
  onclick={(event) => {
    invokeMouseHandler(onclick, event);
  }}
  onmousedown={(event) => {
    invokeMouseHandler(onmousedown, event);
  }}
  bind:this={buttonRef}
  use:popover={{
    content: tooltip ? ButtonTooltip : "",
    triggerMethod: tooltip ? [PopoverTriggerMethod.HOVER] : [],
    placement: tooltipOptions.placement,
    offsetInPx: tooltipOptions.offsetInPx,
    isSecondary: true,
    id: `button-tooltip-popover-${id || "default"}`,
    componentProps: tooltip
      ? {
          tooltip,
          shortcut,
          size: shortcutSize,
          parentBgIndex
        }
      : {}
  }}
  disabled={isDisabled || isLoading}
>
  {#if isLoading}
    <Icon
      icon="svg-spinners:bars-scale-fade"
      class={cn(iconClass)}
      size={iconSize}
    />
  {:else}
    {#if icon}
      <Icon {icon} size={iconSize} class={cn(iconClass)} />
    {/if}
    {#if label}
      <div class="min-w-fit whitespace-nowrap">
        {label}
      </div>
      <ShortcutText
        {shortcut}
        size={shortcutSize}
        parentBgIndex={style === ButtonStyle.PLAIN
          ? parentBgIndex
          : style === ButtonStyle.OUTLINED && type !== ButtonVariant.PRIMARY
            ? parentBgIndex + 1
            : undefined}
        isAccentOutlined={style === ButtonStyle.OUTLINED &&
          type === ButtonVariant.PRIMARY}
      />
      {#if badge}
        <Badge text={badge} />
      {/if}
    {:else}
      {@render children?.()}
    {/if}
  {/if}
</button>
