<script lang="ts">
  import {
    isRightPanelView,
    rightPanelCollapsed,
    setRightPanelCollapsed
  } from "@nucleum/features/records/right-panel-collapse";
  import {
    headingNodeTypes,
    mediaNodeTypeList,
    webNodeTypeList
  } from "@nucleum/features/memory/node/node.type";
  import { NodeType } from "@nucleum/schema/legacy/node-type.enum";
  import {
    type AccessMode,
    ResourceAccessPoint
  } from "@nucleum/datafn/resource.type";
  import { ResourceActionType } from "@nucleum/schema/legacy/resource-action.enum";
  import {
    resolveNodeContextMenu,
    resolvePanelOptions,
    revealNoteEditor,
    type IActiveNodeStore
  } from "../node.store";
  import ResourceViewSwitcher from "@nucleum/features/records/ResourceViewSwitcher.svelte";
  import ContextZoneEditableTitle from "@nucleum/features/records/ContextZoneEditableTitle.svelte";
  import { resolveNodeLabelString } from "@nucleum/features/memory/node/node.utils";
  import NodeIdentity from "@nucleum/features/memory/node/identity/NodeIdentity.svelte";
  import {
    bodyTitleInView,
    bodyTitleKey
  } from "@nucleum/features/records/identity/body-title-visibility";
  import StarredMark from "@nucleum/features/records/identity/StarredMark.svelte";
  import { ResourceActions } from "@nucleum/features/records/resource.actions";
  import { derived, writable } from "svelte/store";
  import { page } from "$app/stores";
  import {
    isFullScreenPage,
    navigation
  } from "@nucleum/shell/navigation/navigation";
  import { getContextZonePane } from "@nucleum/shell/topNav/contextZone/context-zone";
  import { ResourcePanelType } from "@nucleum/shared-state/resources/resource-panel.type";
  import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";
  import type { IResourcePageWithPanels } from "@nucleum/datafn/resource.type";
  import type { ISelectValue } from "@21n/ui/elements/select/select.type";
  import type { NoteContentState } from "@nucleum/features/memory/markdown/note-editor-focus";
  import view from "@21n/ui/environment/view.store";
  let {
    node,
    accessMode = undefined,
    isConstrainedWidth = false,
    isContentView = true,
    contentState = undefined,
    isFloatingHidden = false
  }: {
    node: IActiveNodeStore;
    /** Mode this view of the node is open in; views share one node store. */
    accessMode?: AccessMode;
    isConstrainedWidth?: boolean;
    /** Whether the pane shows the note's content view, not its bird view. */
    isContentView?: boolean;
    /** Whether this pane's note content shows an editor that takes edits. */
    contentState?: NoteContentState;
    /** Hides the floating bar while the node content scrolls down. */
    isFloatingHidden?: boolean;
  } = $props();

  /** Pane this view of the node is open in, whose editor Edit focuses. */
  const contextZonePane = getContextZonePane();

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

  /** Maximized (Z), the content takes the page, as at a wide view. */
  const isMaximized = $derived(
    isFullScreenPage($node.id, $page.url.searchParams)
  );
  /**
   * Whether this view offers the narrow Overview tab. Views of one note share
   * its store, so a view without the tab shows that selection as the note's
   * own tab rather than changing it for the others.
   */
  const isNarrowOverviewShown = $derived(isConstrainedWidth && !isMaximized);
  const narrowOverview = writable(false);
  $effect(() => {
    narrowOverview.set(isNarrowOverviewShown);
  });
  /**
   * A maximized web or media note shows only its content: the top bar shows
   * no view tabs, and choosing a view from its menu leaves full screen to
   * open that view in the right panel.
   */
  const isPanelViewHidden = $derived(
    isMaximized &&
      [...mediaNodeTypeList, ...webNodeTypeList].includes($node.contentType)
  );
  const panelViewHidden = writable(false);
  $effect(() => {
    panelViewHidden.set(isPanelViewHidden);
  });

  /**
   * The view a wide page shows its overview under: a markdown or heading
   * note's content view, or a web or media note's overview view.
   */
  function resolveFirstView(contentType: NodeType) {
    return contentType === NodeType.NODULAR_MARKDOWN ||
      headingNodeTypes.includes(contentType)
      ? ResourcePanelType.CONTENT
      : ResourcePanelType.OVERVIEW;
  }

  const adaptedStore = derived(
    [node, narrowOverview, panelViewHidden],
    ([$node, $narrowOverview, $panelViewHidden]): IResourcePageWithPanels => ({
      id: $node.id,
      panel: $panelViewHidden
        ? ($node.defaultPanel ?? ResourcePanelType.OVERVIEW)
        : !$narrowOverview && $node.panel === ResourcePanelType.INFO
          ? resolveFirstView($node.contentType)
          : $node.panel,
      defaultPanel: $node.defaultPanel ?? ResourcePanelType.DEFAULT,
      isInFocusMode: $node.isInFocusMode,
      isInEditMode: $node.isInEditMode,
      switchPanel: (panel?: string) =>
        node.switchPanel(
          panel ?? $node.defaultPanel ?? ResourcePanelType.DEFAULT
        ),
      closeEditMode: () => node.toggleEditMode(false)
    })
  );

  /**
   * Leaves full screen and opens `panel` in the right panel, in one URL
   * change: two changes in a row would each start from the URL before the
   * other and undo it. A hidden right panel shows again, so the view appears.
   */
  function openPanelOutOfFullScreen(panel: ResourcePanelType) {
    navigation.toggleSearchParam({
      [navigation.resolveRecordSpecificSearchParam($node.id, AppSearchParam.PANEL)]:
        panel,
      [AppSearchParam.MAX]: null,
      [AppSearchParam.MAX_OPENED]: null
    });
    node.update((state) => ({ ...state, panel, isInFocusMode: false }));
    setRightPanelCollapsed(false);
  }

  function onContextMenuAction(detail: ISelectValue) {
    if (panelTypes.has(detail as ResourcePanelType)) {
      if (isPanelViewHidden) {
        openPanelOutOfFullScreen(detail as ResourcePanelType);
        return;
      }
      /** Choosing the open view while the panel is hidden shows it, rather than closing the view. */
      const isHiddenOpenView =
        $rightPanelCollapsed &&
        !isConstrainedWidth &&
        isRightPanelView(String(detail)) &&
        $node.panel === detail;
      if (isHiddenOpenView) {
        setRightPanelCollapsed(false);
        return;
      }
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

  let panels = $derived(
    resolvePanelOptions($node, {
      isConstrainedWidth: isNarrowOverviewShown,
      isOverviewViewShown: !$view.isPortrait
    }).slice(0, isPanelViewHidden ? 0 : undefined)
  );

  /** A markdown or heading note's top bar always shows its title and avatar. */
  const isTitleAlwaysShown = $derived(
    resolveFirstView($node.contentType) === ResourcePanelType.CONTENT
  );

  /** Other notes' bodies show their title; the top bar shows it once that scrolls away. */
  const isBodyTitleInView = $derived(
    bodyTitleInView(bodyTitleKey(contextZonePane.id, $node.id.toString()))
  );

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
    isReadOnly={isReadOnlyMode}
    leading={identity}
    trailing={starred}
    class="max-w-[20rem]"
  />
{/snippet}

<ResourceViewSwitcher
  title={contextTitle}
  isTitleHidden={!isTitleAlwaysShown && $isBodyTitleInView}
  resourceStore={adaptedStore}
  {panels}
  {isConstrainedWidth}
  hasRightPanel={!isConstrainedWidth && !isPanelViewHidden && isContentView}
  {isFloatingHidden}
  {accessMode}
  contextMenuResolver={() =>
    resolveNodeContextMenu($node, ResourceAccessPoint.SELF, {
      accessMode,
      isConstrainedWidth,
      isContentView,
      contentState,
      paneId: contextZonePane.id,
      revealEditor: () => revealNoteEditor(node, { isConstrainedWidth })
    })}
  onAction={onContextMenuAction}
/>
