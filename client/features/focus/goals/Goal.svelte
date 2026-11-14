<script lang="ts">
  import view from "@21n/ui/environment/view.store";
  import {
    contextZone,
    isResourceInContextZone
  } from "@nucleum/shell/topNav/contextZone/context-zone";
  import { isInPlaceResource } from "@nucleum/shared-state/resources/in-place-resource";
  import {
    ActiveObjectiveStore,
    resolvePanelOptions,
    type IActiveObjectiveStore
  } from "@nucleum/features/focus/goals/goal.store";
  import PageLoadingPulse from "@21n/ui/elements/feedback/animations/PageLoadingPulse.svelte";
  import {
    AccessMode,
    ResourceAccessPoint
  } from "@nucleum/datafn/resource.type";
  import ObjectiveTitleRow from "@nucleum/features/focus/goals/info/GoalTitleRow.svelte";
  import CustomColorPropagator from "@21n/ui/elements/style/CustomColorPropagator.svelte";
  import { untrack } from "svelte";
  import { page } from "$app/stores";
  import { cn } from "@21n/ui/environment/presentation";
  import appearance from "@nucleum/shared-state/appearance/appearance.store";
  import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";
  import { type IInlineStatus } from "@nucleum/shared-state/notifications/notification.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import ObjectivePanelSwitcher from "./GoalPanelSwitcher.svelte";
  import { resolvePanelParam } from "@nucleum/shared-state/resources/panelParam.mixin";
  import {
    BarStyle,
    PanelSwitcherStyle
  } from "@21n/ui/elements/switcher/switcher.enum";
  import PanelSwitcher from "@21n/ui/elements/switcher/PanelSwitcher.svelte";
  import ObjectivePanelContentResolver from "./GoalPanelContentResolver.svelte";
  import ObjectiveLeftPanel from "./GoalLeftPanel.svelte";
  import ScrollViewBottomSpacer from "@21n/ui/compositions/scrollView/ScrollViewBottomSpacer.svelte";
  import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
  import EmptyStatusView from "@21n/ui/elements/feedback/EmptyStatusView.svelte";
  import { ErrorMessage } from "@nucleum/shared-state/notifications/error.enum";
  import { getContext } from "svelte";
  import { get, readable, type Writable } from "svelte/store";
  import { Context } from "@nucleum/shared-state/app-context/app-store.type";
  import type { IContainer } from "@nucleum/shell/layout.type";
  import { resolveMinWidth } from "@nucleum/shell/layout.utils";
  import { uiState } from "@nucleum/shared-state/preferences/ui-state/uiState.store";
  import { UIState, UIStateScope } from "@nucleum/shared-state/preferences/ui-state/uiState.type";
  import { datafn } from "@nucleum/datafn/datafn.store";
  import { toSvelteStore } from "@datafn/svelte";
  import { Resource } from "@nucleum/datafn/resource.enum";

  let {
    id,
    accessPoint = ResourceAccessPoint.SELF,
    accessMode,
    status = $bindable()
  }: {
    id: string;
    accessPoint?: ResourceAccessPoint;
    accessMode?: AccessMode;
    status?: IInlineStatus | undefined;
  } = $props();

  const dev_isPanelSwitcherOnTop = false;

  const isContextZoneHosted = contextZone.isHosted;
  /** Shown inside another page, such as an item opened in a space. */
  const isInPlaceView = isInPlaceResource();
  /** The top bar holds the title row, so the constrained header has nothing to show. */
  const isTitleInContextZone = $derived(
    isResourceInContextZone(
      $isContextZoneHosted,
      $view,
      accessMode,
      isInPlaceView
    )
  );

  const container =
    getContext<Writable<IContainer | undefined>>(Context.CONTAINER) ||
    readable(undefined);
  const objective: IActiveObjectiveStore = $derived(ActiveObjectiveStore.resolve(id));
  let isReady = $state(false);

  const isConstrainedWidth = $derived(
    ($container && $container.width < resolveMinWidth(2)) ?? false
  );
  const isThreeColumned = $derived(
    ($container && $container.width >= resolveMinWidth(3)) ?? false
  );

  const tabs = $derived(
    resolvePanelOptions($objective, { isConstrainedWidth, isThreeColumned })
  );

  $effect(() => {
    if (
      tabs &&
      $objective &&
      $objective.panel &&
      !tabs.find((tab) => tab.value === $objective.panel)
    ) {
      objective.switchPanel(tabs[0].value);
    }
  });

  $effect(() => ActiveObjectiveStore.retain(id, () => accessMode));

  function resolvePreviouslySelectedView() {
    const panelState = uiState.getState(UIState.objectivePanelSelection, {
      scope: UIStateScope.DEVICE,
      subVariables: [
        isConstrainedWidth?.toString(),
        isThreeColumned?.toString()
      ]
    });
    return panelState;
  }

  async function initialize() {
    const editSearchParam = $page.url.searchParams.get(AppSearchParam.EDIT);
    const linkSearchParam = $page.url.searchParams.get(AppSearchParam.LINK);
    const panel = resolvePanelParam(id, get(page)?.url, "Goal.svelte");
    await objective.init(accessMode, {
      isInEditMode: editSearchParam === "true",
      linkSearchParam: linkSearchParam ?? undefined,
      panel:
        panel ??
        resolvePreviouslySelectedView() ??
        (isThreeColumned
          ? ResourcePanelType.OVERVIEW
          : ResourcePanelType.DEFAULT)
    });
    isReady = true;
    return objective.afterInit();
  }

  let initPromise = $state<Promise<void>>(initialize());
  let previousParentValue: string | undefined = undefined;

  /**
   * `parent` is the htree inverse relation, which the server rejects as a
   * bare select; the parent link itself is the `parentId` field.
   */
  const parentStore = toSvelteStore<Array<{ parentId?: unknown }>>(
    datafn.objective.signal({
      filters: { id },
      select: ["id", "parentId"],
      limit: 1,
      metadata: {
        includeTrashed: true,
        includeArchived: true
      }
    }),
    { initialData: [] }
  );

  $effect(() => {
    const record = $parentStore.data[0];
    const parentValue = JSON.stringify(record?.parentId ?? null);
    untrack(() => {
      if (previousParentValue === undefined) {
        previousParentValue = parentValue;
        return;
      }
      if (parentValue !== previousParentValue) {
        previousParentValue = parentValue;
        isReady = false;
        initPromise = initialize();
      }
    });
  });

  async function rearrangePanels(e: CustomEvent) {
    if (!Array.isArray(e.detail)) {
      return;
    }
    const items = e.detail;
    await objective.modify({
      uiState: {
        ...($objective.uiState ?? {}),
        tabsOrder: items
      }
    });
  }
</script>

<div class="flex w-full h-full overflow-auto">
  {#await initPromise}
    <EmptyStatusView isLoadingState={true} />
  {:then}
    <CustomColorPropagator
      class={cn("h-full w-full bg-gradient-to-br from-bgs1 via-bgs1", {
        "to-ccs5/50": $appearance?.colorScheme?.isDark,
        "to-ccs5": !$appearance?.colorScheme?.isDark
      })}
      color={$objective?.color ??
        ($objective?.parent ? $objective.parent?.[0]?.color : undefined)}
    >
      {#if !$objective || !isReady}
        <div class="w-full h-full p-4">
          <PageLoadingPulse />
        </div>
      {:else if $objective}
        <div class="flex w-full h-full overflow-auto">
          {#if !isConstrainedWidth}
            <aside
              class="flex flex-col gap-4 border-r border-brs2 w-96 2k:w-[35rem]"
            >
              <ObjectiveLeftPanel
                {objective}
                {accessMode}
                {isConstrainedWidth}
                bind:status
              />
            </aside>
          {/if}
          <ObjectivePanelSwitcher
            panels={tabs}
            {objective}
            {accessMode}
            {isConstrainedWidth}
            {isThreeColumned}
          />
          <main class="flex flex-col flex-1 overflow-auto">
            {#if isConstrainedWidth && (!isTitleInContextZone || dev_isPanelSwitcherOnTop)}
              <div
                class={cn(
                  "relative flex flex-col w-full overflow-auto gap-3 cw:bg-bgs2 otop:pt-12 shrink-0 border-b border-brs3 app-framed:border-transparent app-framed:!bg-transparent",
                  {
                    "bg-bgs2 py-2": isConstrainedWidth
                  }
                )}
              >
                <ObjectiveTitleRow
                  {objective}
                  {accessMode}
                  isConstrainedWidth={true}
                  bind:status
                />
                {#if dev_isPanelSwitcherOnTop}
                  <div class="relative">
                    <PanelSwitcher
                      items={tabs}
                      style={PanelSwitcherStyle.BAR}
                      value={$objective.panel}
                      isExpandToFullWidth={true}
                      parentBgIndex={2}
                      isBgBar={true}
                      framedBarStyle={BarStyle.DOT}
                      size={Size.sm}
                      isRearrangeableByDefault={true}
                      onRearrange={rearrangePanels}
                      onSwitch={(e) => {
                        objective.switchPanel(e.detail);
                      }}
                    ></PanelSwitcher>
                    {#if isConstrainedWidth}
                      <div
                        class="w-10 bg-gradient-to-r from-bgs2/20 to-bgs2 absolute right-0 top-0 h-full"
                      ></div>
                    {/if}
                  </div>
                {/if}
              </div>
            {/if}
            <div
              class={cn("flex-1 overflow-auto", {
                "pt-4 w-full": isConstrainedWidth
              })}
            >
              <ObjectivePanelContentResolver
                {objective}
                {isConstrainedWidth}
                {isThreeColumned}
                bind:status
              />
              {#if isConstrainedWidth}
                <ScrollViewBottomSpacer />
              {/if}
            </div>
          </main>
        </div>
      {/if}
    </CustomColorPropagator>
  {:catch}
    <EmptyStatusView mainText={ErrorMessage.DEFAULT} />
  {/await}
</div>
