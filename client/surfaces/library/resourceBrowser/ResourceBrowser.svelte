<script lang="ts">
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";

  import { onDestroy, onMount, type Snippet } from "svelte";
  import Panel from "@nucleum/shell/paint/Panel.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import { Arrangement } from "@21n/ui/elements/direction.enum";
  import { Size } from "@21n/ui/elements/size.enum";

  import { Resource } from "@nucleum/datafn/resource.enum";
  import { page } from "$app/stores";
  import ResourceResolver from "@nucleum/shell/paint/ResourceResolver.svelte";
  import { resourceAction } from "@nucleum/datafn/resource.utils";
  import {
    ResourceAccessPoint,
    ResourceAccessPointState
  } from "@nucleum/datafn/resource.type";
  import { ResourceActionType } from "@nucleum/schema/legacy/resource-action.enum";
  import { uiState } from "@nucleum/shared-state/preferences/ui-state/uiState.store";

  import EmptyStatusView from "@21n/ui/elements/feedback/EmptyStatusView.svelte";
  import { UIState } from "@nucleum/shared-state/preferences/ui-state/uiState.type";
  import LibraryRecordsPane from "@nucleum/surfaces/library/LibraryRecordsPane.svelte";
  import {
    isHideCreateAction,
    resolveResourceTooltip
  } from "@nucleum/shared-state/resources/library.utils";
  import ComponentShortcutListener from "@21n/ui/compositions/keyboard/ComponentShortcutListener.svelte";
  import { keyboardShortcuts } from "@nucleum/shared-state/shortcuts/shortcuts.store";
  import ComponentEmbedLayer from "@nucleum/shell/layers/ComponentEmbedLayer.svelte";
  import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";
  import view from "@21n/ui/environment/view.store";
  import { Display } from "@21n/ui/elements/display.enum";
  import { bulkEditStore } from "@nucleum/shared-state/resources/bulkedit.store";
  import { PointronAction } from "@nucleum/client/config/focus-action.enum";
  import { Action } from "@nucleum/client/config/action.enum";
  import { parseLibrarySubType } from "@nucleum/surfaces/library/library-route";
  let {
    resource,
    onBack = undefined,
    isPreventCwPadding = false,
    right: rightSnippet = undefined,
    subType = undefined,
    onSubTypeChange = undefined
  }: {
    resource: Resource;
    onBack?: (() => void) | undefined;
    isPreventCwPadding?: boolean;
    right?: Snippet | undefined;
    subType?: string;
    onSubTypeChange?: (subType: string) => void;
  } = $props();
  let backPath = $derived($page.url.searchParams.get(AppSearchParam.RETURN_TO));
  let hasBack = $derived(onBack !== undefined || backPath !== null);
  let viewSubType = $derived(
    subType ??
      (onSubTypeChange
        ? undefined
        : parseLibrarySubType(
            resource,
            $page.url.searchParams.get(AppSearchParam.TYPE) ?? undefined
          ))
  );

  let id = $derived($page.url.searchParams.get(AppSearchParam.SELECTED));

  /** Keeps the subtype chosen in a standalone browser in its URL, so a reload restores it. */
  function syncSubTypeQuery(nextSubType: string) {
    navigation.toggleSearchParam(
      { [AppSearchParam.TYPE]: nextSubType },
      { replaceState: true }
    );
  }
  let arrangement: Arrangement = resolveArrangement();
  let selectionCount = 0;
  let bulkEditCountUnsub: (() => void) | undefined;

  async function addAction() {
    const action =
      resource === Resource.task
        ? PointronAction.CREATE_TASK_INLINE
        : resourceAction(resource, ResourceActionType.CREATE);
    requireCommandHost().runAction(action, {
      componentParams: {
        context: ResourceAccessPoint.BROWSER
      }
    });
  }

  let tooltip = $derived(resolveResourceTooltip(resource));
  let floatingButton = $derived(
    selectionCount > 0 || isHideCreateAction(resource)
      ? undefined
      : {
          label: "New " + resource,
          callback: addAction,
          icon: "plus",
          shortcut: Action.CREATE,
          style: ButtonStyle.OUTLINED
        }
  );

  let state: ResourceAccessPointState = ResourceAccessPointState.DEFAULT;

  function resolveArrangement() {
    return (
      uiState?.getResourceState(
        resource,
        ResourceAccessPoint.BROWSER,
        UIState.arrangement
      ) ?? Arrangement.LIST
    );
  }

  function determineExpansionType(resource: Resource) {
    if (resource === Resource.relation) return true;
    return false;
  }

  function determineSize(resource: Resource) {
    if (resource === Resource.task) return Size.xl;
    else if ($view.display === Display.TP) return Size.sm;
    return Size.md;
  }

  onMount(() => {
    bulkEditCountUnsub = bulkEditStore.count.subscribe((count) => {
      const state = bulkEditStore.getState();
      if (
        state.context &&
        state.context.resource === resource &&
        state.context.accessPoint === ResourceAccessPoint.BROWSER
      ) {
        selectionCount = count;
      } else {
        selectionCount = 0;
      }
    });
  });

  onDestroy(() => {
    if (bulkEditCountUnsub) bulkEditCountUnsub();
  });
</script>

{#key resource}
  <Panel
    floatingButton={hasBack && resource === Resource.node
      ? undefined
      : floatingButton}
    title={resource + "s"}
    isExpanded={determineExpansionType(resource)}
    onBack={() => {
      if (onBack) onBack();
      else if (backPath) navigation.gotoPath(backPath);
    }}
    info={tooltip ? { body: tooltip } : undefined}
    isShowBackButton={hasBack}
    panelSize={determineSize(resource)}
    {isPreventCwPadding}
  >
    {#snippet nonPadded()}
      <div class="relative flex flex-col gap-4 h-full overflow-auto pt-3">
        <LibraryRecordsPane
          {resource}
          {arrangement}
          accessPoint={ResourceAccessPoint.BROWSER}
          accessPointState={state}
          isConstrainedWidth={true}
          subType={viewSubType}
          onSubTypeChange={onSubTypeChange ?? syncSubTypeQuery}
        />
      </div>
    {/snippet}
    {#snippet right()}
      {#if rightSnippet}
        {@render rightSnippet?.()}
      {:else}
        {#key id}
          {#if id}
            <ResourceResolver {id} isSelectedRecord={true} />
          {:else}
            <EmptyStatusView
              size={Size.lg}
              mainText="Nothing selected."
              subText={`Please select a ${resource} to view it here.`}
            />
          {/if}
        {/key}
      {/if}
    {/snippet}
  </Panel>
{/key}
{#if resource !== Resource.task}
  <ComponentShortcutListener
    checkShortcut={keyboardShortcuts.checkPageShortcut.bind(keyboardShortcuts)}
    shortcuts={[
      {
        shortcut: Action.CREATE,
        callback: addAction
      }
    ]}
  />
{/if}
<ComponentEmbedLayer isBackNavigable={true} />
