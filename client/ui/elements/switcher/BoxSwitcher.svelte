<script lang="ts">
  import type {
    ISelectItem,
    ISelectValue
  } from "@21n/ui/elements/select/select.type";
  import Icon from "../Icon.svelte";
  import { bg, cn } from "@21n/ui/environment/presentation";
  import { Size } from "@21n/ui/elements/size.enum";
  import {
    getControlScaleStep,
    stepDownSize
  } from "@21n/ui/environment/control-scale";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import { tick } from "svelte";
  import ContextMenuAction from "@21n/ui/elements/contextMenu/ContextMenuAction.svelte";
  import type {
    IContextMenuGroup,
    IContextMenuItem
  } from "@21n/ui/elements/contextMenu/context-menu.type";
  import { resolveSwitcherRow } from "@21n/ui/elements/switcher/switcher-overflow";
  import { tooltip } from "@21n/ui/actions/popover.action";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";

  let {
    options,
    selected = $bindable<ISelectValue | undefined>(undefined),
    isTablist = false,
    isIconOnlyMode = false,
    isExpandOnActiveForIcon = false,
    parentBgIndex = 1,
    isTrackFilled = true,
    isAccentColor = false,
    size = Size.sm,
    isActiveIndicatorOnTop = false,
    isOverflowToMenu = false,
    overflowWidth = undefined,
    overflowTrailing = undefined,
    isTrailingInMenu = $bindable(false),
    trackSize: trackSizeProp = undefined,
    isSegmented = false,
    ariaLabel = undefined,
    closable = undefined,
    onSelect = undefined
  }: {
    options: ISelectItem[];
    selected?: ISelectValue | undefined;
    isTablist?: boolean;
    /**
     * Names the options as a group for assistive technology, outside a
     * tablist, such as "Theme" for Light and Dark.
     */
    ariaLabel?: string;
    isIconOnlyMode?: boolean;
    isExpandOnActiveForIcon?: boolean;
    parentBgIndex?: number;
    isTrackFilled?: boolean;
    isAccentColor?: boolean;
    size?: Size.sm | Size.md;
    isActiveIndicatorOnTop?: boolean;
    /**
     * Moves the options that do not fit the available width into a "More"
     * menu, keeping the selected option in the row.
     */
    isOverflowToMenu?: boolean;
    /**
     * Width the switcher may use, when the surrounding layout knows it. The
     * switcher then takes only the width its shown options need; without it
     * the switcher measures the room it is given.
     */
    overflowWidth?: number | undefined;
    /**
     * Controls the surrounding layout shows after the switcher that move into
     * the "More" menu as the last step, when even the selected option without
     * its label and More do not fit beside them: their width with the gap
     * before them, and the menu entry that stands for them, which ends the
     * menu. Only used with `overflowWidth`, which then includes the room they
     * take while they show. Without it the switcher measures the room its
     * own root is given, which already leaves their width out, so they stay
     * shown and nothing is taken off that room twice.
     */
    overflowTrailing?:
      { width: number; menuItem: IContextMenuItem } | undefined;
    /**
     * Whether the trailing controls are in the "More" menu; the surrounding
     * layout hides them while it is true.
     */
    isTrailingInMenu?: boolean;
    /**
     * Height of the framed track: small is 32px, like a small control such
     * as a top bar menu, with 28px options; medium is 40px.
     */
    /** Defaults to md, one size down per step a page sets (docs/design/ui-hierarchy.md). */
    trackSize?: Size.sm | Size.md | undefined;
    /**
     * Renders a compact segmented control in every app style, for forms and
     * settings rows; otherwise boxed styles draw a full-height bar cell.
     */
    isSegmented?: boolean;
    /**
     * Draws a close button inside one option's cell, after its label, such
     * as for a view opened from a menu that the switcher shows only while it
     * is open.
     */
    closable?:
      | {
          value: ISelectValue;
          label: string;
          testId?: string;
          onClose: () => void;
        }
      | undefined;
    onSelect?: ((event: CustomEvent<any>) => void) | undefined;
  } = $props();
  const controlScaleStep = getControlScaleStep();
  const trackSize = $derived<Size.sm | Size.md>(
    trackSizeProp ??
      (stepDownSize(Size.md, controlScaleStep, Size.sm) === Size.sm
        ? Size.sm
        : Size.md)
  );
  /** Whether the options sit in a track: framed styles, or a segmented control. */
  const isTrack = $derived($shape.isFramed || isSegmented);
  /**
   * Filled framed tracks follow the one-shade-per-step rule and are marked
   * for the hierarchy check; boxed segmented tracks keep their older shade.
   */
  const isCheckedTrack = $derived(isTrack && $shape.isFramed && isTrackFilled);
  $effect(() => {
    if (selected === undefined) selected = options[0]?.value;
  });

  let containerWidth = $state(0);
  /** Width the close button adds to its option's cell: 24px and its gap. */
  const CLOSE_WIDTH = 28;
  const framedTrackWidth = $derived(
    isTrack ? 8 + 4 * Math.max(options.length - 1, 0) : 0
  );

  function emitSelect(nextSelected: ISelectValue) {
    const selectEvent = new CustomEvent<any>("select", {
      detail: nextSelected
    });
    onSelect?.(selectEvent);
  }

  let overflowRootEl = $state<HTMLDivElement | undefined>();
  let measureEl = $state<HTMLDivElement | undefined>();
  let availableWidth = $state(0);
  let fullWidth = $state(0);
  let optionWidths = $state<number[]>([]);
  let moreWidth = $state(0);
  let activeCompactWidth = $state<number | undefined>(undefined);
  let trackGap = $state(0);
  let trackPadding = $state(0);

  /** Whether an option shows an icon, so it can show without its label. */
  function hasRenderedIcon(option: ISelectItem | undefined) {
    return typeof option?.icon === "string" && option.icon !== "";
  }

  const activeOption = $derived(
    options.find((option) => option.value === selected)
  );
  const budgetWidth = $derived(overflowWidth ?? availableWidth);
  const overflow = $derived.by(() => {
    const all = {
      visible: options.map((_, index) => index),
      isActiveCompact: false,
      isTrailingInMenu: false
    };
    if (!isOverflowToMenu || optionWidths.length !== options.length) return all;
    if (overflowWidth === undefined && availableWidth <= 0) return all;
    return resolveSwitcherRow({
      widths: optionWidths,
      activeIndex: options.findIndex((option) => option.value === selected),
      available: budgetWidth,
      moreWidth,
      gap: trackGap,
      padding: trackPadding,
      activeCompactWidth: hasRenderedIcon(activeOption)
        ? activeCompactWidth
        : undefined,
      trailingWidth:
        overflowWidth === undefined ? undefined : overflowTrailing?.width
    });
  });
  $effect(() => {
    isTrailingInMenu = overflow.isTrailingInMenu;
  });
  const visibleIndexes = $derived(overflow.visible);
  const isActiveLabelHidden = $derived(overflow.isActiveCompact);
  const visibleOptions = $derived(
    visibleIndexes.map((index) => options[index])
  );
  const hiddenOptions = $derived(
    options.filter((_, index) => !visibleIndexes.includes(index))
  );
  const trailingMenuItem = $derived(
    overflow.isTrailingInMenu ? overflowTrailing?.menuItem : undefined
  );
  /** Entries of the More menu: the hidden options and the trailing entry. */
  const moreCount = $derived(hiddenOptions.length + (trailingMenuItem ? 1 : 0));
  /**
   * The most entries More can take: every option, since with no selected
   * option all of them can be hidden, and the trailing entry. The measuring
   * copy shows this count, so More's measured width does not depend on the
   * row it helps to decide.
   */
  const maxMoreCount = $derived(options.length + (overflowTrailing ? 1 : 0));

  function measureOptions() {
    if (!measureEl) return;
    const track = measureEl.querySelector<HTMLElement>("[data-switcher-track]");
    if (!track) return;
    const style = getComputedStyle(track);
    trackGap = parseFloat(style.columnGap) || 0;
    trackPadding =
      (parseFloat(style.paddingLeft) || 0) +
      (parseFloat(style.paddingRight) || 0);
    optionWidths = Array.from(
      track.querySelectorAll<HTMLElement>("[data-switcher-option]")
    ).map((element) => element.getBoundingClientRect().width);
    moreWidth =
      track
        .querySelector<HTMLElement>("[data-switcher-more]")
        ?.getBoundingClientRect().width ?? 0;
    activeCompactWidth = track
      .querySelector<HTMLElement>("[data-switcher-compact]")
      ?.getBoundingClientRect().width;
    fullWidth = Math.ceil(
      trackPadding +
        optionWidths.reduce((sum, width) => sum + width, 0) +
        trackGap * Math.max(0, optionWidths.length - 1)
    );
  }

  $effect(() => {
    if (!isOverflowToMenu || !overflowRootEl) return;
    const root = overflowRootEl;
    const observer = new ResizeObserver(() => {
      availableWidth = root.clientWidth;
    });
    observer.observe(root);
    availableWidth = root.clientWidth;
    return () => observer.disconnect();
  });

  /**
   * Measures the options once the measuring copy for these values has
   * rendered. Taking them as arguments makes the calling effect re-run when
   * they change; a bare read such as `void options` is dropped when the
   * TypeScript is compiled, so the effect would never re-run.
   */
  function measureOptionsAfterRender(..._changed: unknown[]) {
    void tick().then(measureOptions);
  }

  $effect(() => {
    if (!isOverflowToMenu) return;
    measureOptionsAfterRender(options, selected, $shape, size);
  });

  $effect(() => {
    if (!isOverflowToMenu || !measureEl) return;
    const observer = new ResizeObserver(() => measureOptions());
    observer.observe(measureEl);
    return () => observer.disconnect();
  });

  function resolveMoreMenu(): IContextMenuGroup[] {
    const groups: IContextMenuGroup[] = [];
    if (hiddenOptions.length > 0)
      groups.push({
        group: "more",
        items: hiddenOptions.map((option) => ({
          ...option,
          callback: async () => {
            selected = option.value;
            emitSelect(option.value);
          }
        }))
      });
    if (trailingMenuItem)
      groups.push({ group: "trailing", items: [trailingMenuItem] });
    return groups;
  }

  /**
   * Sizes the expand-on-active track for its current options. It re-runs
   * when the options change, so an option added later, such as a view opened
   * from a menu, still fits inside the track.
   */
  $effect(() => {
    if (isOverflowToMenu || !isExpandOnActiveForIcon) return;
    const tempDiv = document.createElement("div");
    tempDiv.style.cssText =
      "position:absolute;visibility:hidden;white-space:nowrap";
    tempDiv.className = "text-b2";
    document.body.appendChild(tempDiv);

    const iconWidth = size === Size.sm ? 20 : 24;
    const padding = size === Size.sm ? 24 : 32;
    const iconOnlyWidth = iconWidth + padding;
    const inactiveCount = options.length - 1;

    let maxLabelWidth = 0;
    for (const opt of options) {
      if (!opt.label) continue;
      tempDiv.textContent = opt.label;
      maxLabelWidth = Math.max(maxLabelWidth, tempDiv.offsetWidth);
    }

    containerWidth =
      inactiveCount * iconOnlyWidth +
      (iconWidth + maxLabelWidth + padding + 4) +
      (closable ? CLOSE_WIDTH : 0);
    document.body.removeChild(tempDiv);
  });
  /**
   * Classes of an option's cell: the option button, or the box holding it
   * and its close button.
   */
  function cellClass(isSelected: boolean, isClosable: boolean) {
    return cn(
      "flex items-center text-b2 transition-all duration-300",
      isClosable
        ? "justify-between"
        : {
            "justify-center gap-1": true,
            "px-3": size === Size.sm,
            "px-4": size === Size.md
          },
      !isTrack && {
        "h-full": true,
        "border-t": isActiveIndicatorOnTop,
        "border-b": !isActiveIndicatorOnTop,
        "border-transparent hover:border-brs3 text-fgs3": !isSelected,
        "border-fgs2": isSelected && !isAccentColor,
        "border-aps1 text-aps1": isSelected && isAccentColor,
        [`${bg(parentBgIndex)}`]: isSelected,
        [`hover:${bg(parentBgIndex)}-striped`]: !isSelected
      },
      isTrack && {
        [$shape.radiusClass]: true,
        "h-7": trackSize === Size.sm,
        "h-8": trackSize === Size.md,
        "text-fgs3 hover:text-fgs1 hover:bg-bgs3-striped": !isSelected,
        "bg-bgs1 shadow-sm": isSelected,
        "text-fgs1": isSelected && !isAccentColor,
        "text-aps1": isSelected && isAccentColor
      }
    );
  }

  /**
   * Closes the closable view and moves focus to the tab selected after it,
   * so focus stays in the switcher whether a key or a click closed it.
   */
  function closeAndRefocus(from: Element) {
    const tablist = from.closest('[role="tablist"]');
    closable?.onClose();
    tick().then(() =>
      tablist?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus()
    );
  }
</script>

{#snippet moreContent(count: number)}
  <span class="flex items-center gap-1 text-b2 whitespace-nowrap">
    <span>+{Math.max(count, 1)}</span>
    <Icon icon="chevron-down" size={Size.xs} />
  </span>
{/snippet}

{#snippet optionButtons(
  items: ISelectItem[],
  isMeasure: boolean,
  isCompactMeasure = false
)}
  {#each items as option (option.value)}
    {@const isSelected = selected === option.value}
    {@const isClosable = !isMeasure && closable?.value === option.value}
    {#if isClosable && closable}
      <div class={cn(cellClass(isSelected, true), "gap-1 pr-1")}>
        {@render optionButton(option, isSelected, isMeasure, isCompactMeasure, true)}
        <Button
          icon="cross"
          style={ButtonStyle.GHOST}
          size={Size.xs}
          isSquare={true}
          isHiddenFromAssistiveTech={true}
          {parentBgIndex}
          tooltip={`Close ${closable.label}`}
          ariaLabel={`Close ${closable.label}`}
          testId={closable.testId}
          onclick={(event) => {
            event.stopPropagation();
            closeAndRefocus(event.currentTarget);
          }}
        />
      </div>
    {:else}
      {@render optionButton(option, isSelected, isMeasure, isCompactMeasure, false)}
    {/if}
  {/each}
{/snippet}

{#snippet optionButton(
  option: ISelectItem,
  isSelected: boolean,
  isMeasure: boolean,
  isCompactMeasure: boolean,
  isClosable: boolean
)}
  <button
    type="button"
    tabindex={isMeasure ? -1 : undefined}
    data-switcher-option={isMeasure && !isCompactMeasure ? "" : undefined}
    data-switcher-compact={isCompactMeasure ? "" : undefined}
    role={isTablist && !isMeasure ? "tab" : undefined}
    aria-selected={isTablist ? isSelected : undefined}
    aria-pressed={!isTablist && !isMeasure ? isSelected : undefined}
    aria-label={option.label}
    aria-keyshortcuts={isClosable ? "Delete" : undefined}
    onkeydown={(event) => {
      if (isClosable && closable && (event.key === "Delete" || event.key === "Backspace")) {
        event.preventDefault();
        closeAndRefocus(event.currentTarget);
      }
    }}
    class={isClosable
      ? cn("flex items-center gap-1 h-full text-b2", {
          "pl-3": size === Size.sm,
          "pl-4": size === Size.md,
          "text-fgs3": !isSelected,
          "text-fgs1": isSelected && !isAccentColor,
          "text-aps1": isSelected && isAccentColor
        })
      : cellClass(isSelected, false)}
    onclick={() => {
      selected = option.value;
      emitSelect(option.value);
    }}
    use:tooltip={{
      text: option.label,
      delay: isSelected || !isExpandOnActiveForIcon ? 1000 : 200
    }}
  >
    {#if option.icon && typeof option.icon === "string"}
      <Icon
        icon={option.icon}
        {size}
        isFilled={isSelected}
        class={cn({
          "text-fgs1": isSelected && !isAccentColor,
          "text-aps1": isSelected && isAccentColor,
          "text-fgs2": !isSelected
        })}
      />
    {/if}
    {#if !isIconOnlyMode && option.label && (!isExpandOnActiveForIcon || selected === option.value) && !(hasRenderedIcon(option) && (isCompactMeasure || (isSelected && isActiveLabelHidden && !isMeasure)))}
      <span class="whitespace-nowrap">
        {option.label}
      </span>
    {/if}
  </button>
{/snippet}

{#snippet track(items: ISelectItem[], isMeasure: boolean)}
  {@const trackClass = cn("grid grid-flow-col", {
    "h-full": !isTrack,
    "auto-cols-max w-full":
      !isTrack && (!isExpandOnActiveForIcon || isIconOnlyMode),
    "auto-cols-max": isTrack && (!isExpandOnActiveForIcon || isIconOnlyMode),
    "items-center gap-1": isTrack,
    "p-0.5": isTrack && trackSize === Size.sm,
    "p-1": isTrack && trackSize === Size.md,
    [bg(parentBgIndex)]: isTrack && isTrackFilled && $shape.isFramed,
    [bg(parentBgIndex + 1)]: isTrack && isTrackFilled && !$shape.isFramed,
    "rounded-full": $shape.isRounded,
    "rounded-lg": isTrack && !$shape.isRounded
  })}
  {#if isOverflowToMenu && !isMeasure}
    <!--
      More sits beside the tablist, not inside it, so the tablist owns only
      tabs and the arrow keys reach the More menu once it is open.
    -->
    <div class={trackClass} data-ui-track={isCheckedTrack ? "" : undefined}>
      <div
        role={isTablist ? "tablist" : undefined}
        class={cn("grid grid-flow-col auto-cols-max", {
          "h-full": !isTrack,
          "items-center gap-1": isTrack
        })}
      >
        {@render optionButtons(items, false)}
      </div>
      {#if moreCount > 0}
        <ContextMenuAction
          id="switcherMore"
          testId="switcher-more"
          tooltip={`+${moreCount} more`}
          menuResolver={resolveMoreMenu}
          {size}
          actionSize={size}
          {parentBgIndex}
          class={cn(
            "flex items-center justify-center text-fgs2 hover:text-fgs1",
            {
              "px-3": size === Size.sm,
              "px-4": size === Size.md,
              "h-full": !isTrack,
              [`${$shape.radiusClass} hover:bg-bgs3-striped`]: isTrack,
              "h-7": isTrack && trackSize === Size.sm,
              "h-8": isTrack && trackSize === Size.md
            }
          )}
        >
          {#snippet children()}
            {@render moreContent(moreCount)}
          {/snippet}
        </ContextMenuAction>
      {/if}
    </div>
  {:else}
    <div
      role={isMeasure
        ? undefined
        : isTablist
          ? "tablist"
          : ariaLabel
            ? "group"
            : undefined}
      aria-label={isMeasure ? undefined : ariaLabel}
      data-switcher-track={isMeasure ? "" : undefined}
      data-ui-track={!isMeasure && isCheckedTrack ? "" : undefined}
      class={trackClass}
      style:width={!isOverflowToMenu &&
      !isIconOnlyMode &&
      isExpandOnActiveForIcon &&
      containerWidth > 0
        ? `${containerWidth + framedTrackWidth}px`
        : undefined}
      style:grid-template-columns={isExpandOnActiveForIcon && !isOverflowToMenu
        ? items
            .map((opt) => (opt.value === selected ? "1fr" : "auto"))
            .join(" ")
        : undefined}
    >
      {@render optionButtons(items, isMeasure)}
      {#if isMeasure && activeOption && hasRenderedIcon(activeOption)}
        {@render optionButtons([activeOption], true, true)}
      {/if}
      {#if isMeasure}
        <span
          data-switcher-more
          class={cn("flex items-center justify-center", {
            "px-3": size === Size.sm,
            "px-4": size === Size.md,
            "h-7": isTrack && trackSize === Size.sm,
            "h-8": isTrack && trackSize === Size.md
          })}
        >
          {@render moreContent(maxMoreCount)}
        </span>
      {/if}
    </div>
  {/if}
{/snippet}

{#if isOverflowToMenu}
  <div
    bind:this={overflowRootEl}
    class={cn("relative flex items-center h-full", {
      "min-w-0 shrink": overflowWidth === undefined,
      "shrink-0": overflowWidth !== undefined
    })}
    style:width={overflowWidth === undefined && fullWidth > 0
      ? `${fullWidth}px`
      : undefined}
  >
    <div
      aria-hidden="true"
      class="absolute left-0 top-0 w-0 h-full overflow-hidden invisible pointer-events-none"
    >
      <div bind:this={measureEl} class="flex items-center h-full w-max">
        {@render track(options, true)}
      </div>
    </div>
    {@render track(visibleOptions, false)}
  </div>
{:else if isTrack}
  <div class={cn("flex items-center shrink-0", !isSegmented && "h-full")}>
    {@render track(options, false)}
  </div>
{:else}
  {@render track(options, false)}
{/if}
