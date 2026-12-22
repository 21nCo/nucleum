<script lang="ts">
  import { navigation } from "@nucleum/shell/navigation/navigation";

  import { resizeListener } from "@21n/ui/actions/resize.action";
  import DatePicker from "@21n/ui/elements/datetime/DatePicker.svelte";
  import Text from "@21n/ui/elements/text/Text.svelte";
  import { appStore } from "@nucleum/shared-state/app-context/app.store";
  import { uiState } from "@nucleum/shared-state/preferences/ui-state/uiState.store";
  import { UIState, UIStateScope } from "@nucleum/shared-state/preferences/ui-state/uiState.type";
  import { Product } from "@nucleum/client/config/product.type";
  import { TextStyle } from "@21n/ui/elements/text/text.enum";
  import { TimeScaleUnit } from "@21n/shared-utils/datetime/period.type";
  import { cn } from "@21n/ui/environment/presentation";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";
  import {
    CalendarColumnLayout,
    CalendarColumnPanel,
    CalendarExpansionMode
  } from "@nucleum/features/calendar/calendar.type";
  import CalendarColumnPanelResolver from "@nucleum/features/calendar/column/CalendarColumnPanelResolver.svelte";
  import CalendarColumnPanelSelector from "@nucleum/features/calendar/column/CalendarColumnPanelSelector.svelte";
  import CalendarColumnTimeline from "@nucleum/features/calendar/column/timeline/CalendarColumnTimeline.svelte";

  import { generateSimpleRandomId } from "@21n/shared-utils/crypto.utils";
  import { page } from "$app/stores";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import view from "@21n/ui/environment/view.store";
  import {
    resolveCalendarColumnPanels,
    resolveCalendarNotesId
  } from "@nucleum/features/calendar/calendar.utils";
  import { AccessMode } from "@nucleum/datafn/resource.type";
  import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";
  import DayTimeline from "./timeline/daytimeline/DayTimeline.svelte";
  import BoxButton from "@21n/ui/elements/button/BoxButton.svelte";
  import {
    isKeyTargetPane,
    isPlainPageKey
  } from "@nucleum/shell/shortcuts/page-keys";
  import { getContextZonePane } from "@nucleum/shell/topNav/contextZone/context-zone";
  import { isInRightPanel } from "@nucleum/shell/rightPanel/right-panel-visibility";

  let {
    scale,
    viewScale = TimeScaleUnit.DAY,
    date = $bindable(),
    expansionMode = CalendarExpansionMode.JOURNAL,
    isRewind = false,
    isCwContext = false,
    isOnCards = $bindable(false),
    onDateChange = undefined
  }: {
    scale: TimeScaleUnit;
    viewScale?: TimeScaleUnit;
    date?: Date;
    expansionMode?: CalendarExpansionMode;
    isRewind?: boolean;
    isCwContext?: boolean;
    /**
     * Reports whether the column draws its panels as cards on a tinted page,
     * once it has measured its width (a remounted column keeps the last value).
     */
    isOnCards?: boolean;
    onDateChange?: ((event: CustomEvent<Date>) => void) | undefined;
  } = $props();
  let mdId = generateSimpleRandomId();
  const backPath = $derived(
    $page.url?.searchParams?.get(AppSearchParam.RETURN_TO)
  );

  let selectedPanel = $state<CalendarColumnPanel>(resolvePanelSelection());

  function resolvePanelSelection() {
    const panelState = uiState.getState(UIState.calendarColumnPanel, {
      scope: UIStateScope.DEVICE
    });
    return (
      panelState ??
      ($appStore.product === Product.MEMOTRON
        ? CalendarColumnPanel.Notes
        : CalendarColumnPanel.Timeline)
    );
  }

  let containerWidth = $state(0);
  const layout = $derived(resolveLayout(containerWidth));
  const panels = $derived(
    resolveCalendarColumnPanels($appStore.product, layout)
  );

  $effect(() => {
    if (panels.length === 1) {
      selectedPanel = panels[0].value;
    }
  });

  /**
   * T shows the timeline and O the overview, or notes where the product has
   * no overview, when the day column offers them as panels. A column in the
   * right panel (Today) leaves the keys to the page's calendar.
   */
  const keyPane = getContextZonePane();
  const isPanelColumn = isInRightPanel();
  let rootRef = $state<HTMLDivElement | undefined>();
  /**
   * In semi and rounded styles the day view's split and full layouts sit on
   * a tinted page with each column as a white card; boxed keeps its
   * dividers, and a side panel column (month, year) keeps one white surface.
   */
  const isCards = $derived(
    layout !== CalendarColumnLayout.TABS &&
      $shape.isFramed &&
      viewScale === TimeScaleUnit.DAY
  );
  $effect(() => {
    if (containerWidth > 0) isOnCards = isCards;
  });
  const cardRadius = "rounded-lg app-rounded:rounded-xl overflow-hidden";
  const cardClass = $derived(isCards ? `${cardRadius} bg-bgs1` : undefined);

  function onPanelKey(event: KeyboardEvent) {
    if (isPanelColumn || !isPlainPageKey(event)) return;
    if (!isKeyTargetPane(keyPane, rootRef)) return;
    const key = event.key.toLowerCase();
    const values = panels.map((panel) => panel.value);
    const target =
      key === "t"
        ? CalendarColumnPanel.Timeline
        : key === "o"
          ? values.includes(CalendarColumnPanel.Overview)
            ? CalendarColumnPanel.Overview
            : CalendarColumnPanel.Notes
          : undefined;
    if (!target || !values.includes(target)) return;
    event.preventDefault();
    selectedPanel = target;
    uiState.setState(UIState.calendarColumnPanel, target, {
      scope: UIStateScope.DEVICE
    });
  }

  function resolveLayout(width: number) {
    if (width > 1400) {
      return CalendarColumnLayout.FULL;
    } else if (width > 900) {
      return CalendarColumnLayout.SPLIT;
    } else {
      return CalendarColumnLayout.TABS;
    }
  }

  function handleDateChange(e: CustomEvent<Date>) {
    onDateChange?.(e);
  }

  function openNotesInFullScreen() {
    const id = resolveCalendarNotesId(date, scale);
    if (!id) return;
    navigation.openResource(id, AccessMode.PAGE);
  }
</script>

<svelte:window onkeydown={onPanelKey} />

<div
  bind:this={rootRef}
  class="flex flex-col h-full w-full"
  id="mdcontainer-{mdId}"
  use:resizeListener={(e) => {
    containerWidth = e.width;
  }}
>
  {#if layout === CalendarColumnLayout.TABS}
    <div
      class="flex items-center justify-between border-b h-10 min-h-10 border-brs3 app-framed:h-16 app-framed:min-h-16 app-framed:px-2"
    >
      <div
        class="flex items-center gap-2 hover:bg-bgs2-striped h-full app-framed:hover:bg-none"
      >
        {#if isCwContext && backPath}
          <Icon
            icon="ph:caret-left"
            class="text-fgs3"
            size={Size.lg}
            onclick={() => {
              navigation.gotoPath(backPath);
            }}
          />
        {/if}
        <div class="flex items-center text-fgs2 h-full">
          <!-- {formatDate(date)} -->
          <DatePicker
            bind:date
            onChange={handleDateChange}
            variant="inline-with-icon"
            size={Size.sm}
          />
        </div>
      </div>
      <div class="flex items-center gap-2 h-full">
        {#if !$view.isPortrait && selectedPanel === CalendarColumnPanel.Notes}
          <BoxButton
            icon="expand"
            tooltip="Expand notes"
            size={Size.sm}
            onclick={openNotesInFullScreen}
          />
        {/if}
        <CalendarColumnPanelSelector bind:selectedPanel {panels} />
      </div>
    </div>
  {/if}
  <div
    class={cn("w-full flex-grow", {
      "grid grid-cols-10": layout === CalendarColumnLayout.FULL,
      flex: layout !== CalendarColumnLayout.FULL,
      "gap-2 p-2 bg-bgs2": isCards
    })}
  >
    {#key date.toISOString()}
      {#if (layout === CalendarColumnLayout.TABS && selectedPanel === CalendarColumnPanel.Timeline) || (layout !== CalendarColumnLayout.TABS && expansionMode === CalendarExpansionMode.JOURNAL)}
        {#if viewScale === TimeScaleUnit.DAY}
          <div
            class={cn(
              "flex flex-grow col-span-3",
              isCards && cardRadius
            )}
          >
            <DayTimeline {date} {layout} />
          </div>
        {/if}
        <CalendarColumnTimeline
          {date}
          scale={viewScale}
          isExpandable={layout === CalendarColumnLayout.FULL}
          {layout}
          surfaceClass={cardClass}
          onDateChange={handleDateChange}
        />
      {/if}
      {#if layout !== CalendarColumnLayout.TABS}
        {@const isShowNotesFullScreenButton =
          !$view.isPortrait && selectedPanel === CalendarColumnPanel.Notes}
        <div
          class={cn(
            "flex flex-col flex-grow col-span-4",
            cardClass ?? "border-l border-brs2"
          )}
        >
          {#if panels.length === 1}
            <Text
              content={`${viewScale} ${selectedPanel}`}
              style={TextStyle.PANEL_HEADING_SMALL}
            />
          {:else}
            <div
              class={cn(
                "flex w-full gap-2",
                cardClass
                  ? "h-12 min-h-12 items-center px-2 pt-2"
                  : "h-10 min-h-10 border-b border-brs2",
                {
                  "justify-between": isShowNotesFullScreenButton,
                  "justify-end": !isShowNotesFullScreenButton
                }
              )}
            >
              {#if isShowNotesFullScreenButton}
                <div class="flex items-center w-10">
                  <BoxButton
                    icon="expand"
                    tooltip="Expand notes"
                    size={Size.sm}
                    onclick={openNotesInFullScreen}
                  />
                </div>
              {/if}
              <CalendarColumnPanelSelector bind:selectedPanel {panels} />
            </div>
          {/if}
          <CalendarColumnPanelResolver
            {mdId}
            {selectedPanel}
            {date}
            {scale}
            {isRewind}
          />
        </div>
      {:else if selectedPanel !== CalendarColumnPanel.Timeline}
        <CalendarColumnPanelResolver
          {mdId}
          {selectedPanel}
          {date}
          {scale}
          {isRewind}
        />
      {/if}
      {#if layout !== CalendarColumnLayout.TABS && expansionMode === CalendarExpansionMode.TIMELINE}
        <CalendarColumnTimeline
          {date}
          scale={viewScale}
          isExpandable={true}
          {layout}
          onDateChange={handleDateChange}
        />
      {/if}
    {/key}
  </div>
</div>
