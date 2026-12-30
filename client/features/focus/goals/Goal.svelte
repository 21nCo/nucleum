<script lang="ts">
  import { providePanelHeaderHost } from "@nucleum/features/records/panel-header-host.svelte";
  import ResourcePageSkeleton from "@21n/ui/elements/feedback/animations/ResourcePageSkeleton.svelte";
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
  import ObjectivePanelContentResolver from "./GoalPanelContentResolver.svelte";
  import ObjectiveLeftPanel from "./GoalLeftPanel.svelte";
  import ScrollViewBottomSpacer from "@21n/ui/compositions/scrollView/ScrollViewBottomSpacer.svelte";
  import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
  import EmptyStatusView from "@21n/ui/elements/feedback/EmptyStatusView.svelte";
  import { getContext } from "svelte";
  import { get, readable, type Writable } from "svelte/store";
  import { Context } from "@nucleum/shared-state/app-context/app-store.type";
  import type { IContainer } from "@nucleum/shell/layout.type";
  import { resolveMinWidth } from "@nucleum/shell/layout.utils";
  import { uiState } from "@nucleum/shared-state/preferences/ui-state/uiState.store";
  import {
    UIState,
    UIStateScope
  } from "@nucleum/shared-state/preferences/ui-state/uiState.type";
  import { datafn } from "@nucleum/datafn/datafn.store";
  import { toSvelteStore } from "@datafn/svelte";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import { createSubObjectivePeek } from "@nucleum/features/focus/goals/sub/sub-objective-peek";

  /** Narrowest page that keeps the sub-objectives panel beside the body: the 24rem panel and a 24rem body. */
  const OBJECTIVE_LEFT_PANEL_MIN_WIDTH = 768;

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

  const panelHeaderHost = providePanelHeaderHost();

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
  const objective: IActiveObjectiveStore = $derived(
    ActiveObjectiveStore.resolve(id)
  );
  let isReady = $state(false);

  /**
   * The phone layout: a portrait window, or a page too narrow for the
   * sub-objectives panel beside the body. The objective then shows one view
   * at a time, without the sub-objectives panel.
   */
  const isConstrainedWidth = $derived(
    $view.isPortrait ||
      (($container && $container.width < OBJECTIVE_LEFT_PANEL_MIN_WIDTH) ??
        false)
  );
  /**
   * The wide layout, measured on this page's own container so split views
   * follow it too: the right panel fits beside the sub-objectives panel and
   * the tasks. Between this and the phone layout the objective keeps its
   * sub-objectives panel and switches its views from the top bar.
   */
  const isThreeColumned = $derived(
    !isConstrainedWidth &&
      (($container && $container.width >= resolveMinWidth(3)) ?? false)
  );
  /**
   * The view switcher on top of the right panel: at the wide width, all the
   * space beside the sub-objectives panel.
   */
  const panelHeader = $derived(
    isThreeColumned ? panelHeaderHost.header : undefined
  );
  /** The info column beside the tasks in the Overview view, always shown at the wide width. */
  const isRightPanelShown = $derived(isThreeColumned);

  const tabs = $derived(
    resolvePanelOptions($objective, { isConstrainedWidth, isThreeColumned })
  );

  /**
   * On the three-column overview a sub-objective click peeks it in the side
   * panel; its own page is a step further, from the peek's "Open page".
   */
  const isPeekEnabled = $derived(
    isRightPanelShown &&
      ($objective?.panel === ResourcePanelType.OVERVIEW ||
        $objective?.panel === ResourcePanelType.PROPERTIES)
  );
  const subObjectivePeek = createSubObjectivePeek(() => isPeekEnabled);
  $effect(() => {
    void id;
    if (!isPeekEnabled) subObjectivePeek.close();
    return () => subObjectivePeek.close();
  });

  /** Panels opened from the "…" menu rather than a tab. */
  const menuPanels: string[] = [ResourcePanelType.PROPERTIES];

  $effect(() => {
    if (
      tabs &&
      $objective &&
      $objective.panel &&
      !menuPanels.includes($objective.panel) &&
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
        (isConstrainedWidth
          ? ResourcePanelType.DEFAULT
          : isThreeColumned
            ? ResourcePanelType.OVERVIEW
            : ResourcePanelType.TASKS)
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
</script>

<div class="flex w-full h-full overflow-auto">
  {#await initPromise}
    <ResourcePageSkeleton shape="columns" />
  {:then}
    <CustomColorPropagator
      class="h-full w-full"
      style={`background-image: linear-gradient(
        to bottom right,
        rgb(var(--colors-bgs1)),
        rgb(var(--colors-bgs1)),
        ${$appearance?.colorScheme?.isDark
          ? "rgb(var(--colors-bgs1) / 0)"
          : "var(--customcolorshadefive, rgb(var(--colors-aps4)))"}
      )`}
      color={$objective?.color ??
        ($objective?.parent ? $objective.parent?.[0]?.color : undefined)}
    >
      {#if !$objective || !isReady}
        <ResourcePageSkeleton shape="columns" />
      {:else if $objective}
        <div class="relative flex w-full h-full overflow-auto">
          {#if !isConstrainedWidth}
            <aside
              class="flex flex-col gap-4 w-96 2k:w-140 border-r border-brs2"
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
            {#if panelHeader}
              {@render panelHeader()}
            {/if}
            {#if isConstrainedWidth && !isTitleInContextZone}
              <div
                class={cn(
                  "relative flex flex-col w-full overflow-auto gap-3 cw:bg-bgs2 otop:pt-12 shrink-0 border-b border-brs3 app-framed:border-transparent app-framed:bg-transparent!",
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
                {isRightPanelShown}
                hasPanelHeader={!!panelHeader}
                isCollectionsInTopBar={isTitleInContextZone}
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
    <EmptyStatusView
      mainText="Could not load this objective"
      subText="Reopen it to try again"
      isSearchContext={false}
    />
  {/await}
</div>
