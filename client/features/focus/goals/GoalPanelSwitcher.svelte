<script lang="ts">
  import ResourceViewSwitcher from "@nucleum/features/records/ResourceViewSwitcher.svelte";
  import ContextZoneEditableTitle from "@nucleum/features/records/ContextZoneEditableTitle.svelte";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import ResourceIdentity from "@nucleum/features/records/identity/ResourceIdentity.svelte";
  import StarredMark from "@nucleum/features/records/identity/StarredMark.svelte";
  import { openIdentityCollection } from "@nucleum/features/records/identity/identity-navigation";
  import { ResourceActions } from "@nucleum/features/records/resource.actions";
  import { resolveObjectiveTypeIcon } from "@nucleum/features/focus/goals/goal.utils";
  import { enumToString } from "@21n/shared-utils/text.utils";
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import { Action } from "@nucleum/client/config/action.enum";
  import AppBreadcrumbs from "@nucleum/shell/navigation/components/AppBreadcrumbs.svelte";
  import {
    resolveObjectiveContextMenu,
    type IActiveObjectiveStore
  } from "@nucleum/features/focus/goals/goal.store";
  import { derived } from "svelte/store";
  import type { IToggleItem } from "@21n/ui/elements/toggle/toggle.type";
  import type { IObjectiveThumb } from "@nucleum/features/focus/goals/goal.type";
  import {
    type AccessMode,
    type IResourcePageWithPanels,
    ResourceAccessPoint
  } from "@nucleum/datafn/resource.type";
  import type { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
  import { uiState } from "@nucleum/shared-state/preferences/ui-state/uiState.store";
  import {
    UIState,
    UIStateScope
  } from "@nucleum/shared-state/preferences/ui-state/uiState.type";

  let {
    objective,
    panels,
    accessMode = undefined,
    isConstrainedWidth = false,
    isThreeColumned = false
  }: {
    objective: IActiveObjectiveStore;
    panels: IToggleItem[];
    /** Mode this view of the goal is open in; views share one goal store. */
    accessMode?: AccessMode;
    isConstrainedWidth?: boolean;
    isThreeColumned?: boolean;
  } = $props();

  const adaptedStore = derived(
    objective,
    ($objective): IResourcePageWithPanels => ({
      id: $objective.id,
      panel: $objective.panel,
      defaultPanel: $objective.defaultPanel ?? $objective.panel,
      isInFocusMode: $objective.isInFocusMode,
      isInEditMode: $objective.isInEditMode,
      switchPanel: (panel?: string) => {
        if (!panel) return;
        uiState.setState(UIState.objectivePanelSelection, panel, {
          scope: UIStateScope.DEVICE,
          subVariables: [
            isConstrainedWidth.toString(),
            isThreeColumned.toString()
          ]
        });
        objective.switchPanel(panel);
      },
      closeEditMode: () => objective.toggleEditMode(false)
    })
  );

  const parentBreadcrumbs = $derived(
    ($objective.parent ?? []).map((parent) => ({
      label: parent.label ?? "",
      resourceId: parent.id?.toString()
    }))
  );

  const isReadOnlyMode = $derived(
    !!$objective.isArchived || $objective.trashedAt != null
  );

  /** Opens Library filtered to this objective's type. */
  function browseObjectiveType() {
    navigation.closeResource();
    navigation.gotoPath(
      `/${Action.LIBRARY}/${Resource.objective}/${$objective.type?.toLowerCase() ?? "all"}`
    );
  }

  async function unstar() {
    await new ResourceActions($objective, {
      accessPoint: ResourceAccessPoint.SELF
    })
      .star()
      .callback?.();
  }

  function resolveObjectiveThumb() {
    return $objective as unknown as IObjectiveThumb;
  }
</script>

{#snippet identity()}
  <ResourceIdentity
    collectionIds={$objective.collections ?? []}
    typeIcon={resolveObjectiveTypeIcon($objective.type) ?? "objective"}
    typeLabel={`${enumToString($objective.type)} objective`}
    collectionResource={Resource.objective}
    onBrowseType={browseObjectiveType}
    onOpenCollection={openIdentityCollection}
    onLink={(id) => objective.linkCollection(id)}
    onUnlink={(id) => objective.unlinkCollection(id)}
    isReadOnly={isReadOnlyMode}
  />
{/snippet}

{#snippet starred()}
  <StarredMark isStarred={!!$objective.isStarred} onUnstar={unstar} />
{/snippet}

{#snippet contextTitle()}
  {#if parentBreadcrumbs.length > 0 && !$objective.isInEditMode}
    <div
      class="flex shrink items-center font-normal text-fgs2 app-framed:text-base app-framed:[&_button]:text-base"
      data-testid="objective-context-breadcrumbs"
    >
      <AppBreadcrumbs
        items={parentBreadcrumbs}
        limit={1}
        isLeading={true}
        replaceId={$objective.id}
      />
    </div>
  {/if}
  <ContextZoneEditableTitle
    store={objective}
    label={$objective.label || "Untitled"}
    placeholder="Enter objective name"
    inputLabel="Objective name"
    renameLabel="Rename objective"
    testId="objective-context-title"
    leading={identity}
    trailing={starred}
  />
{/snippet}

<ResourceViewSwitcher
  title={contextTitle}
  resourceStore={adaptedStore}
  {panels}
  {accessMode}
  {isConstrainedWidth}
  contextMenuResolver={() =>
    resolveObjectiveContextMenu(
      resolveObjectiveThumb(),
      ResourceAccessPoint.SELF
    )}
/>
