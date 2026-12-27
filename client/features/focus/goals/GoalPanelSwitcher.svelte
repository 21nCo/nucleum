<script lang="ts">
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import ResourceViewSwitcher from "@nucleum/features/records/ResourceViewSwitcher.svelte";
  import { createTypedCollection } from "@nucleum/features/collections/collection.utils";
  import ContextZoneEditableTitle from "@nucleum/features/records/ContextZoneEditableTitle.svelte";
  import { Resource } from "@nucleum/datafn/resource.enum";
  import { toSvelteDataStore } from "@datafn/svelte";
  import { datafn } from "@nucleum/datafn/datafn.store";
  import ResourceIdentity from "@nucleum/features/records/identity/ResourceIdentity.svelte";
  import StarredMark from "@nucleum/features/records/identity/StarredMark.svelte";
  import { openIdentityCollection } from "@nucleum/features/records/identity/identity-navigation";
  import { ResourceActions } from "@nucleum/features/records/resource.actions";
  import { resolveObjectiveTypeIcon } from "@nucleum/features/focus/goals/goal.utils";
  import { enumToString } from "@21n/shared-utils/text.utils";
  import { navigation } from "@nucleum/shell/navigation/navigation";
  import { resolveInPlaceResourceOpen } from "@nucleum/shared-state/resources/in-place-resource";
  import { Action } from "@nucleum/client/config/action.enum";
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
  import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
  import { getSubObjectivePeek } from "@nucleum/features/focus/goals/sub/sub-objective-peek";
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

  /** Every ancestor, root first, from the stored path of parent ids. */
  const ancestorIds = $derived(
    ($objective.parentPath ?? "").split("-").filter(Boolean)
  );
  const ancestorsStore = $derived.by(() =>
    toSvelteDataStore(
      datafn.recordsByIdsSignal({
        ids: ancestorIds,
        selectByResource: { [Resource.objective]: ["id", "label"] }
      }),
      { initialData: {} }
    )
  );
  const parentBreadcrumbs = $derived(
    ancestorIds.length > 0
      ? ancestorIds.map((id) => ({
          label:
            ($ancestorsStore as Record<string, { label?: string }>)?.[id]
              ?.label || "Untitled",
          resourceId: id
        }))
      : ($objective.parent ?? []).map((parent) => ({
          label: parent.label ?? "",
          resourceId: parent.id?.toString()
        }))
  );

  const subObjectivePeek = getSubObjectivePeek();

  /** Set when the objective shows inside a space, which opens records in place. */
  const openInPlace = resolveInPlaceResourceOpen();

  /** Opens a parent: in place inside a space, otherwise where this one is open. */
  function openParent(event: MouseEvent, id: string | undefined) {
    if (!id) return;
    if (openInPlace && !navigation.determineClickAccessMode(event)) {
      openInPlace(id);
      return;
    }
    navigation.resourceClickHandler(event, id as never, {
      replaceId: $objective.id
    });
  }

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
    onCreateCollection={createTypedCollection}
    isReadOnly={isReadOnlyMode}
  />
{/snippet}

{#snippet starred()}
  <StarredMark isStarred={!!$objective.isStarred} onUnstar={unstar} />
{/snippet}

{#snippet parents()}
  {@const shown = parentBreadcrumbs.slice(-3)}
  <div
    class="flex shrink min-w-0 items-center gap-0.5 font-normal text-b3 text-fgs2"
    data-testid="objective-context-breadcrumbs"
  >
    {#if parentBreadcrumbs.length > shown.length}
      <span class="shrink-0 px-1 text-fgs3" aria-hidden="true">…</span>
      <span class="shrink-0 text-fgs3" aria-hidden="true">/</span>
    {/if}
    {#each shown as parent, index (parent.resourceId ?? index)}
      {#if index > 0}
        <span class="shrink-0 text-fgs3" aria-hidden="true">/</span>
      {/if}
      <UnstyledButton
        type="button"
        class="min-w-0 max-w-[12rem] truncate h-4 leading-4 px-1 rounded text-b3 text-fgs2 hover:bg-bgs3 hover:text-fgs1"
        data-testid="objective-context-parent"
        onclick={(event) => openParent(event, parent.resourceId)}
      >
        {parent.label || "Untitled"}
      </UnstyledButton>
    {/each}
  </div>
{/snippet}

{#snippet contextTitle()}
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
  isEditBarShown={true}
  aboveTitle={parentBreadcrumbs.length > 0 && !$objective.isInEditMode
    ? parents
    : undefined}
  resourceStore={adaptedStore}
  {panels}
  {accessMode}
  {isConstrainedWidth}
  hasRightPanel={isThreeColumned}
  isRightPanelCollapsible={false}
  contextMenuResolver={() =>
    resolveObjectiveContextMenu(
      resolveObjectiveThumb(),
      ResourceAccessPoint.SELF
    )}
  onAction={(value) => {
    if (value === ResourcePanelType.PROPERTIES) {
      subObjectivePeek?.close();
      objective.switchPanel(ResourcePanelType.PROPERTIES);
    }
  }}
/>
