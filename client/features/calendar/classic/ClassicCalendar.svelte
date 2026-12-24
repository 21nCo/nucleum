<script lang="ts">
  import { setControlScaleStep } from "@21n/ui/environment/control-scale";
  import { elementControlShape as shape } from "@21n/ui/environment/control-shape";
  import {
    TINTED_CONTEXT_ZONE_SURFACE,
    getContextZonePane
  } from "@nucleum/shell/topNav/contextZone/context-zone";
  import CalendarHeader from "@nucleum/features/calendar/classic/CalendarHeader.svelte";
  import MonthView from "@nucleum/features/calendar/classic/MonthView.svelte";
  import WeekView from "@nucleum/features/calendar/classic/WeekView.svelte";
  import CalendarLayoutView from "@nucleum/features/calendar/CalendarLayout.svelte";
  import view from "@21n/ui/environment/view.store";
  import CalendarColumn from "@nucleum/features/calendar/column/CalendarColumn.svelte";
  import { TimeScaleUnit } from "@21n/shared-utils/datetime/period.type";
  import { uiState } from "@nucleum/shared-state/preferences/ui-state/uiState.store";
  import { UIState, UIStateScope } from "@nucleum/shared-state/preferences/ui-state/uiState.type";
  import { CalendarLayout } from "@nucleum/features/calendar/calendar.type";
  import { resizable } from "@21n/ui/actions/resize.action";
  import { debouncer } from "@21n/shared-utils/debounce";
  import { cn } from "@21n/ui/environment/presentation";
  import { appStore } from "@nucleum/shared-state/app-context/app.store";
  import { Product } from "@nucleum/client/config/product.type";
  import MemotronTempCalendarColumn from "@nucleum/features/calendar/column/MemotronTempCalendarColumn.svelte";
  import ClassicCalendarHeaderLeftOptions from "@nucleum/features/calendar/classic/ClassicCalendarHeaderLeftOptions.svelte";
  import { Display } from "@21n/ui/elements/display.enum";
  import YearView from "@nucleum/features/calendar/classic/YearView.svelte";
  import { toSvelteStore } from "@datafn/svelte";
  import { untrack } from "svelte";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import { resolveHostVisibility } from "@nucleum/shell/rightPanel/right-panel-visibility";
  import { signalWhileVisible } from "@nucleum/shell/topNav/contextZone/visible-signal";
  import {
    areIndicatorDataEqual,
    createClassicCalendarIndicatorSignal,
    resolveIndicatorPeriodKey
  } from "@nucleum/features/calendar/classic/indicator/classicCalendarIndicator.signal";
  import { resolveIndicatorResources } from "@nucleum/features/calendar/classic/indicator/classicCalendarIndicator.utils";
  let {
    panel = $bindable(CalendarLayout.Classic),
    selectedView = $bindable(TimeScaleUnit.YEAR)
  }: {
    panel?: CalendarLayout;
    selectedView?: TimeScaleUnit;
  } = $props();

  const isVisible = resolveHostVisibility();
  let selectedDate = $state(new Date());
  setControlScaleStep(1);
  let selectedScale = $state<TimeScaleUnit>(TimeScaleUnit.DAY);
  /**
   * Month and year in semi and rounded styles: the whole page on a tinted
   * ground, month tiles and the side panel as white cards.
   */
  const isPageInverse = $derived(
    $shape.isFramed &&
      (selectedView === TimeScaleUnit.MONTH ||
        selectedView === TimeScaleUnit.YEAR)
  );
  /** The day view's column draws on the tinted ground with white cards. */
  let isDayOnCards = $state(false);
  /** The side panel shows the calendar column rather than the notes column. */
  const isCalendarColumnShown = $derived(
    !(
      $appStore.product === Product.MEMOTRON ||
      (selectedScale !== TimeScaleUnit.DAY &&
        $appStore.product === Product.NUCLEUM)
    )
  );
  /** The top bar tab shares the page's tinted ground. */
  const isTintedTab = $derived(
    (selectedView === TimeScaleUnit.DAY &&
      isCalendarColumnShown &&
      isDayOnCards) ||
      isPageInverse
  );
  const keyPane = getContextZonePane();
  let viewRef = $state<HTMLDivElement | undefined>();
  let yearViewRef = $state<YearView>();
  let scaleOptionsRef = $state<ClassicCalendarHeaderLeftOptions>();
  let weekViewRef = $state<WeekView>();
  let visibleWeekDates = $state<Date[] | undefined>(undefined);
  let width = $derived(resolveSavedWidthSelection(selectedView));
  let yearViewRefreshId = $state(new Date().getTime());
  /**
   * Same array for the same product, so app store changes that leave the
   * product alone do not rebuild the indicator queries.
   */
  const resourcesForIndicators = $derived(
    resolveIndicatorResources($appStore.product)
  );
  /**
   * Rebuilt only when the visible period changes, not on every date change
   * inside it (each rebuild re-queries a whole period per resource).
   */
  const indicatorPeriodKey = $derived(
    resolveIndicatorPeriodKey(selectedDate, selectedView)
  );
  const indicatorStore = $derived.by(() => {
    if (
      selectedView === TimeScaleUnit.DAY ||
      selectedView === TimeScaleUnit.WEEK
    )
      return undefined;
    indicatorPeriodKey;
    const date = untrack(() => selectedDate);
    const scale = selectedView;
    const resources = resourcesForIndicators;
    return toSvelteStore(
      () =>
        signalWhileVisible(
          () =>
            createClassicCalendarIndicatorSignal({
              resources,
              date,
              scale
            }),
          {
            isVisible,
            resources: [Resource.task, Resource.session, Resource.node]
          }
        ),
      {
        initialData: [],
        defer: { strategy: "idle", delayMs: 500 },
        equals: areIndicatorDataEqual
      }
    );
  });
  const indicatorData = $derived(indicatorStore ? $indicatorStore!.data : []);
  const isRefreshing = $derived(
    Boolean(
      indicatorStore &&
      ($indicatorStore!.loading || $indicatorStore!.refreshing)
    )
  );

  function resolveSavedWidthSelection(view: TimeScaleUnit) {
    const widthState = uiState.getState(UIState.classicCalendarColumnWidth, {
      scope: UIStateScope.DAP,
      subVariables: [view.toString()]
    });
    const defaultVal = $appStore.product === Product.MEMOTRON ? 650 : 450;
    return widthState ?? defaultVal;
  }

  function handleYearChange(payload?: { year: number }) {
    if (!payload) return;
    setDate(
      new Date(payload.year, selectedDate.getMonth(), selectedDate.getDate())
    );
  }

  function handleMonthChange(date?: Date) {
    if (!date) return;
    setDate(date);
  }

  function handleMonthSelect(payload?: { date: Date }) {
    if (!payload || $appStore.product === Product.POINTRON) return;
    selectedScale = TimeScaleUnit.MONTH;
    setDate(payload.date);
  }

  function handleYearSelect(payload?: { date: Date }) {
    if (!payload || $appStore.product === Product.POINTRON) return;
    selectedScale = TimeScaleUnit.YEAR;
    setDate(payload.date);
  }

  function handleWeekSelect(payload?: { date: Date }) {
    if (!payload || $appStore.product === Product.POINTRON) return;
    selectedScale = TimeScaleUnit.WEEK;
    setDate(payload.date);
  }

  function handleVisibleDatesChange(payload?: { dates: Date[] }) {
    visibleWeekDates = payload?.dates;
  }

  function onResize(e: any) {
    width = e.width;
    debouncedResizePersist(width);
  }

  const debouncedResizePersist = debouncer((width: number) => {
    uiState.setState(UIState.classicCalendarColumnWidth, width, {
      scope: UIStateScope.DAP,
      subVariables: [selectedView.toString()]
    });
  }, 1000);

  function handleScaleSelection(event: CustomEvent) {
    selectedView = event.detail;
  }

  function setDate(date: Date) {
    selectedDate = date;
  }

  function onDateChange() {}

  function onWindowResize() {
    if (selectedView !== TimeScaleUnit.YEAR) return;
    debouncedYearViewRefresh();
  }
  const debouncedYearViewRefresh = debouncer(() => {
    yearViewRefreshId = new Date().getTime();
  }, 500);
</script>

<CalendarLayoutView
  overflowMenu={() => scaleOptionsRef?.resolveScaleMenuGroup() ?? []}
  contextZoneSurface={isTintedTab ? TINTED_CONTEXT_ZONE_SURFACE : undefined}
  contentKey={[
    selectedView,
    selectedDate.toDateString(),
    visibleWeekDates?.[0]?.toDateString(),
    visibleWeekDates?.[6]?.toDateString()
  ].join("|")}
  bind:panel
  onGoToToday={() => {
    if (
      selectedView === TimeScaleUnit.YEAR ||
      selectedView === TimeScaleUnit.WEEK
    ) {
      if (selectedView === TimeScaleUnit.YEAR) {
        yearViewRef?.scrollToToday();
      } else if (selectedView === TimeScaleUnit.WEEK) {
        weekViewRef?.scrollToToday();
      }
      selectedDate = new Date();
    } else {
      selectedDate = new Date();
      onDateChange();
    }
  }}
>
  {#snippet headerLeftOptions(
    isCompact: boolean,
    isTight: boolean,
    isOnTintedTab: boolean
  )}
    <ClassicCalendarHeaderLeftOptions
      {keyPane}
      keyRoot={viewRef}
      bind:this={scaleOptionsRef}
      bind:selectedView
      {isRefreshing}
      isScopeHidden={isCompact}
      isScaleInMenu={isTight}
      parentBgIndex={isOnTintedTab ? 2 : 1}
      onScaleSelection={handleScaleSelection}
    />
  {/snippet}
  {#snippet header(isShortDate: boolean, isDateHidden: boolean)}
    <CalendarHeader
      {isShortDate}
      {isDateHidden}
      bind:selectedDate
      bind:selectedView
      {visibleWeekDates}
      {onDateChange}
      onGoToPrevious={() => {
        if (selectedView === TimeScaleUnit.YEAR) {
          yearViewRef?.navigatePrevYear();
        } else if (selectedView === TimeScaleUnit.WEEK) {
          weekViewRef?.scrollToPrevWeek();
        }
      }}
      onGoToNext={() => {
        if (selectedView === TimeScaleUnit.YEAR) {
          yearViewRef?.navigateNextYear();
        } else if (selectedView === TimeScaleUnit.WEEK) {
          weekViewRef?.scrollToNextWeek();
        }
      }}
    />
  {/snippet}

  <div
    bind:this={viewRef}
    class={cn("flex h-full", isPageInverse && "bg-bgs2")}
    data-testid={`calendar-view-${selectedView.toLowerCase()}`}
  >
    <div
      class={cn("flex-1 overflow-auto", {
        "min-w-60": selectedView !== TimeScaleUnit.DAY
      })}
    >
      {#if selectedView === TimeScaleUnit.MONTH}
        <MonthView
          bind:selectedDate
          {selectedScale}
          {indicatorData}
          onMonthChange={handleMonthChange}
          onDateChange={() => {
            selectedScale = TimeScaleUnit.DAY;
            onDateChange();
          }}
          onWeekSelect={handleWeekSelect}
        />
      {:else if selectedView === TimeScaleUnit.WEEK}
        <WeekView
          bind:this={weekViewRef}
          bind:selectedDate
          onMonthChange={handleMonthChange}
          onVisibleDatesChange={handleVisibleDatesChange}
        />
      {:else if selectedView === TimeScaleUnit.YEAR}
        {#key yearViewRefreshId}
          <YearView
            isInverse={isPageInverse}
            bind:this={yearViewRef}
            bind:selectedDate
            {selectedScale}
            {indicatorData}
            onYearChange={handleYearChange}
            onDateChange={() => {
              selectedScale = TimeScaleUnit.DAY;
              onDateChange();
            }}
            onMonthSelect={handleMonthSelect}
            onYearSelect={handleYearSelect}
          />
        {/key}
      {/if}
    </div>
    {#if (selectedView !== TimeScaleUnit.WEEK && !$view.isConstrainedWidth) || selectedView === TimeScaleUnit.DAY}
      <div
        class={cn("relative", {
          "w-[28rem] border-l border-brs3":
            selectedView !== TimeScaleUnit.DAY && !isPageInverse,
          "w-[28rem]": isPageInverse,
          "w-full": selectedView === TimeScaleUnit.DAY,
          "bg-bgs2 py-2 pr-2": isPageInverse
        })}
        style={selectedView !== TimeScaleUnit.DAY &&
        $view.display !== Display.TP
          ? `min-width: ${width}px; width: ${width}px; max-width: ${width}px;`
          : ""}
        use:resizable={{
          // enabled: !$context.isTouchDevice,
          enabled:
            selectedView === TimeScaleUnit.MONTH ||
            selectedView === TimeScaleUnit.YEAR,
          minWidth: 430,
          maxWidth: $view.display === Display.TK ? 1400 : 1000,
          edges: ["left"],
          onResize: onResize
        }}
      >
        <div
          class={cn(
            "h-full",
            isPageInverse &&
              "bg-bgs1 rounded-lg app-rounded:rounded-xl overflow-hidden"
          )}
        >
        {#key selectedDate.toISOString()}
          {#if !isCalendarColumnShown}
            <MemotronTempCalendarColumn
              date={selectedDate}
              scale={selectedScale}
            />
          {:else}
            <CalendarColumn
              bind:isOnCards={isDayOnCards}
              scale={selectedScale}
              viewScale={selectedView}
              date={selectedDate}
              onDateChange={(e) => {
                if (e.detail) {
                  if (selectedView === TimeScaleUnit.YEAR) {
                    yearViewRef?.scrollToDate(e.detail);
                  } else if (selectedView === TimeScaleUnit.MONTH) {
                    setDate(e.detail);
                  } else if (selectedView === TimeScaleUnit.WEEK) {
                    //TODO
                    // weekViewRef?.scrollToToday();
                  }
                }
              }}
            />
          {/if}
        {/key}
        </div>
      </div>
    {/if}
  </div>
</CalendarLayoutView>
<svelte:window onresize={onWindowResize} />
