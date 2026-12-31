<script lang="ts">
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import DropDown from "@21n/ui/elements/dropdown/DropDown.svelte";
  import { TimeScaleUnit } from "@21n/shared-utils/datetime/period.type";
  import { uiState } from "@nucleum/shared-state/preferences/ui-state/uiState.store";
  import { UIState, UIStateScope } from "@nucleum/shared-state/preferences/ui-state/uiState.type";
  import OptionSelector from "@21n/ui/elements/select/OptionSelector.svelte";
  import { OptionSelectorStyle } from "@21n/ui/elements/select/select.type";
  import view from "@21n/ui/environment/view.store";
  import { appStore } from "@nucleum/shared-state/app-context/app.store";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { singleKeyShortcutsEnabled } from "@nucleum/shared-state/preferences/single-key-shortcuts";
  import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";
  import { keyboardShortcuts } from "@nucleum/shared-state/shortcuts/shortcuts.store";
  import {
    areSingleKeyShortcutsEnabled,
    isKeyTargetPane,
    isPlainPageKey
  } from "@nucleum/shell/shortcuts/page-keys";
  import {
    getContextZonePane,
    type ContextZonePane
  } from "@nucleum/shell/topNav/contextZone/context-zone";
  import type { IContextMenuGroup } from "@21n/ui/elements/contextMenu/context-menu.type";
  import type {
    ISelectItem,
    ISelectValue
  } from "@21n/ui/elements/select/select.type";
  import { CalendarLayout } from "@nucleum/features/calendar/calendar.type";
  import {
    resolveCalendarScales,
    type CalendarScale
  } from "@nucleum/features/calendar/calendar-route";
  import { useContextZoneSubViews } from "@nucleum/shell/topNav/contextZone/context-zone-sub-views.svelte";

  let {
    selectedView = $bindable(TimeScaleUnit.MONTH),
    isRefreshing = false,
    parentBgIndex = 2,
    isScopeHidden = false,
    keyPane = undefined,
    keyRoot = undefined,
    isScaleInMenu = false,
    onScaleSelection = undefined
  }: {
    selectedView?: TimeScaleUnit;
    isRefreshing?: boolean;
    parentBgIndex?: number;
    /** Hides the scope button, as when the controls are compact. */
    isScopeHidden?: boolean;
    /** Pane of the calendar page, used to decide whether scale keys apply. */
    keyPane?: ContextZonePane | undefined;
    /** Element of the calendar page, used to skip keys while it is covered. */
    keyRoot?: HTMLElement | undefined;
    /**
     * Hides the scale switcher so it fits a narrow top bar; the scale is then
     * offered through `resolveScaleMenuGroup` in the calendar menu.
     */
    isScaleInMenu?: boolean;
    onScaleSelection?:
      | ((event: CustomEvent<TimeScaleUnit>) => void)
      | undefined;
  } = $props();
  const isDev = import.meta.env?.DEV;

  const monthOption = {
    label: "Month",
    icon: "text:M",
    value: TimeScaleUnit.MONTH
  };
  const yearOption = {
    label: "Year",
    icon: "text:Y",
    value: TimeScaleUnit.YEAR
  };
  const dayOption = {
    label: "Day",
    icon: "text:D",
    value: TimeScaleUnit.DAY
  };
  const weekOption = {
    label: "Week",
    icon: "text:W",
    value: TimeScaleUnit.WEEK
  };
  const optionsByScale: Partial<
    Record<CalendarScale, { label: string; icon: string; value: string }>
  > = {
    [TimeScaleUnit.DAY]: dayOption,
    [TimeScaleUnit.WEEK]: weekOption,
    [TimeScaleUnit.MONTH]: monthOption,
    [TimeScaleUnit.YEAR]: yearOption
  };
  const switchOptions = resolveCalendarScales(
    $appStore.product,
    CalendarLayout.Classic,
    Boolean(isDev)
  )
    .map((scale) => optionsByScale[scale])
    .filter(Boolean);
  /** The scale options without their letter keys, for while single-key shortcuts are off. */
  const switchOptionsWithoutKeys = switchOptions.map((option) => ({
    ...option,
    icon: undefined
  }));
  const shownOptions = $derived(
    $singleKeyShortcutsEnabled ? switchOptions : switchOptionsWithoutKeys
  );
  /**
   * The wide switcher shows only each scale's letter key while single-key
   * shortcuts are on; while off it names each scale instead, so no key is hinted.
   */
  const switcherStyle = $derived(
    $singleKeyShortcutsEnabled
      ? OptionSelectorStyle.ICON
      : OptionSelectorStyle.TRAIN
  );

  const ownPane = getContextZonePane();
  let rootRef = $state<HTMLDivElement | undefined>();

  $effect(() => {
    const root = keyRoot;
    if (!root || !switchOptions.some((option) => option?.value === TimeScaleUnit.DAY))
      return;
    root.setAttribute("data-calendar-day-key", "");
    return () => root.removeAttribute("data-calendar-day-key");
  });

  /**
   * D, W, M and Y pick the scale whose switcher shows that letter. The
   * calendar page passes its own pane and element, since these options may
   * draw in the top bar, outside the page. D and M run during capture to
   * take precedence over resource and panel keys, unless a global shortcut
   * already binds the key.
   */
  function onScaleKey(event: KeyboardEvent, capture = false) {
    if (!isPlainPageKey(event)) return;
    if (!isKeyTargetPane(keyPane ?? ownPane, keyRoot ?? rootRef)) return;
    const key = event.key.toUpperCase();
    if (capture !== (key === "D" || key === "M")) return;
    const letter = `text:${key}`;
    const option = switchOptions.find((item) => item?.icon === letter);
    if (!option) return;
    if (capture) {
      const { shortcut } = keyboardShortcuts.resolveShortcut(event, {
        isRegistered: (action) => !!requireCommandHost().resolveAction(action)
      });
      if (shortcut) return;
    }
    event.preventDefault();
    handleScaleSelection(
      new CustomEvent("select", { detail: option.value as TimeScaleUnit })
    );
  }

  const scaleSubViews = useContextZoneSubViews(() => ({
    values: switchOptions.map((option) => String(option?.value)),
    active: selectedView,
    select: (value) =>
      handleScaleSelection(
        new CustomEvent("select", { detail: value as TimeScaleUnit })
      )
  }));

  /**
   * The scale as a calendar menu option group, for compact top bars. Each
   * option shows the letter key that picks it, unless single-key shortcuts
   * are off.
   */
  export function resolveScaleMenuGroup(): IContextMenuGroup[] {
    const options = areSingleKeyShortcutsEnabled()
      ? switchOptions
      : switchOptionsWithoutKeys;
    return [
      {
        group: "scale",
        option: {
          label: "Scale",
          options: options as ISelectItem[],
          value: selectedView,
          onChange: (value: ISelectValue) =>
            handleScaleSelection(
              new CustomEvent("select", { detail: value as TimeScaleUnit })
            )
        }
      }
    ];
  }

  function handleScaleSelection(e: CustomEvent<TimeScaleUnit>) {
    if (!e.detail) return;
    scaleSubViews.touch();
    selectedView = e.detail;
    uiState.setState(UIState.classicCalendarScale, selectedView, {
      scope: UIStateScope.DAP
    });
    onScaleSelection?.(e);
  }
</script>

<svelte:document onkeydowncapture={(event) => onScaleKey(event, true)} />
<svelte:window onkeydown={onScaleKey} />

<div bind:this={rootRef} class="flex items-center gap-2">
  {#if !isScaleInMenu}
    <div>
      {#if $view.isConstrainedWidth}
        <DropDown
          items={shownOptions}
          value={selectedView}
          isDisableSearch={true}
          width="min-w-32"
          size={Size.sm}
          isEnforceWidth={true}
          onSelect={handleScaleSelection}
        />
      {:else}
        <OptionSelector
          options={shownOptions as ISelectItem[]}
          selected={selectedView}
          size={Size.sm}
          {parentBgIndex}
          isExpandOnActiveForIcon={true}
          style={switcherStyle}
          onSelect={handleScaleSelection}
        />
      {/if}
    </div>
  {/if}
  {#if isDev && !isScopeHidden}
    <Button icon="scope" tooltip="Calendar scope" style={ButtonStyle.GHOST} />
  {/if}
</div>
