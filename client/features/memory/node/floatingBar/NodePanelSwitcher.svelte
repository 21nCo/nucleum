<script lang="ts">
  import {
    type AccessMode,
    ResourceAccessPoint
  } from "@nucleum/datafn/resource.type";
  import { ResourceActionType } from "@nucleum/schema/legacy/resource-action.enum";
  import {
    resolveNodeContextMenu,
    resolvePanelOptions,
    type IActiveNodeStore
  } from "../node.store";
  import ResourceViewSwitcher from "@nucleum/features/records/ResourceViewSwitcher.svelte";
  import ContextZoneEditableTitle from "@nucleum/features/records/ContextZoneEditableTitle.svelte";
  import { resolveNodeLabelString } from "@nucleum/features/memory/node/node.utils";
  import NodeIdentity from "@nucleum/features/memory/node/identity/NodeIdentity.svelte";
  import { bodyTitleInView } from "@nucleum/features/records/identity/body-title-visibility";
  import StarredMark from "@nucleum/features/records/identity/StarredMark.svelte";
  import { ResourceActions } from "@nucleum/features/records/resource.actions";
  import { derived } from "svelte/store";
  import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
  import type { IResourcePageWithPanels } from "@nucleum/datafn/resource.type";
  import type { ISelectValue } from "@21n/ui/elements/select/select.type";
  let {
    node,
    accessMode = undefined,
    isConstrainedWidth = false,
    isFloatingHidden = false
  }: {
    node: IActiveNodeStore;
    /** Mode this view of the node is open in; views share one node store. */
    accessMode?: AccessMode;
    isConstrainedWidth?: boolean;
    /** Hides the floating bar while the node content scrolls down. */
    isFloatingHidden?: boolean;
  } = $props();

  let isReadOnlyMode = $derived(
    $node.isInReadOnlyMode ||
      $node.isLocked ||
      $node.isArchived ||
      $node.trashedAt != null
  );

  const panelTypes = new Set<ResourcePanelType>([
    ResourcePanelType.METADATA,
    ResourcePanelType.ACTIVITY,
    ResourcePanelType.SIDENOTES,
    ResourcePanelType.PROPERTIES,
    ResourcePanelType.BOOKMARKS,
    ResourcePanelType.LINKS
  ]);

  const adaptedStore = derived(node, ($node): IResourcePageWithPanels => ({
    id: $node.id,
    panel: $node.panel,
    defaultPanel: $node.defaultPanel ?? ResourcePanelType.DEFAULT,
    isInFocusMode: $node.isInFocusMode,
    isInEditMode: $node.isInEditMode,
    switchPanel: (panel?: string) =>
      node.switchPanel(
        panel ?? $node.defaultPanel ?? ResourcePanelType.DEFAULT
      ),
    closeEditMode: () => node.toggleEditMode(false)
  }));

  function onContextMenuAction(detail: ISelectValue) {
    if (panelTypes.has(detail as ResourcePanelType)) {
      node.switchPanel(detail as ResourcePanelType);
    } else if (detail === ResourceActionType.STAR) {
      node.update((state) => ({
        ...state,
        isStarred: !state.isStarred
      }));
    } else if (detail === ResourceActionType.SET_COVER_PHOTO) {
      if (!isReadOnlyMode) {
        node.toggleCoverPicker(true);
      }
    }
  }

  let panels = $derived(resolvePanelOptions($node));

  /** A note's body shows its title; the top bar shows it once that scrolls away. */
  const isBodyTitleInView = $derived(bodyTitleInView($node.id.toString()));

  async function unstar() {
    await new ResourceActions($node, {
      accessPoint: ResourceAccessPoint.SELF
    })
      .star()
      .callback?.();
  }
</script>

{#snippet identity()}
  <NodeIdentity {node} isReadOnly={isReadOnlyMode} />
{/snippet}

{#snippet emptyTitle()}{/snippet}

{#snippet starred()}
  <StarredMark isStarred={!!$node.isStarred} onUnstar={unstar} />
{/snippet}

{#snippet contextTitle()}
  <ContextZoneEditableTitle
    store={node}
    label={resolveNodeLabelString($node)}
    placeholder="Enter title"
    inputLabel="Title"
    renameLabel="Rename"
    testId="node-context-title"
    leading={identity}
    trailing={starred}
    class="max-w-[20rem]"
  />
{/snippet}

<ResourceViewSwitcher
  title={$isBodyTitleInView ? emptyTitle : contextTitle}
  resourceStore={adaptedStore}
  {panels}
  {isConstrainedWidth}
  {isFloatingHidden}
  {accessMode}
  contextMenuResolver={() =>
    resolveNodeContextMenu($node, ResourceAccessPoint.SELF, {
      accessMode,
      isConstrainedWidth
    })}
  onAction={onContextMenuAction}
/>
