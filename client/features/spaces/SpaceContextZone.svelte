<script lang="ts" module>
  import { SpaceView } from "@nucleum/features/spaces/space.type";

  /** Space layouts in menu order, which the view keys follow too. */
  export const SPACE_VIEW_OPTIONS = [
    { value: SpaceView.SIDENAV, label: "Side nav", icon: "sidebar" },
    { value: SpaceView.WALL, label: "Wall", icon: "widget" }
  ];
</script>

<script lang="ts">
  import type { IContextMenu } from "@21n/ui/elements/contextMenu/context-menu.type";
  import EditModeDone from "@21n/ui/elements/button/EditModeDoneButton.svelte";
  import { finishEditMode } from "@nucleum/shared-state/resources/edit-mode-finish";
  import ContextMenuAction from "@21n/ui/elements/contextMenu/ContextMenuAction.svelte";
  import { Size } from "@21n/ui/elements/size.enum";
  import type { ISelectValue } from "@21n/ui/elements/select/select.type";
  import type { ActiveSpaceStore } from "@nucleum/features/spaces/space.store";
  import { resolveSpacePageMenu } from "@nucleum/features/spaces/space-page-menu";
  import { withResourceActionKeys } from "@nucleum/features/records/resource-action-keys";

  let {
    store,
    view,
    isPinned = false,
    onTogglePin,
    onViewChange,
    isKeyed = true,
    isCompact = false
  }: {
    store: ActiveSpaceStore;
    view: SpaceView;
    isPinned?: boolean;
    onTogglePin: () => void;
    onViewChange: (view: SpaceView) => void;
    /** Whether the space's single-key letters apply, shown in its menu. */
    isKeyed?: boolean;
    /** A small menu button, for the row above an item opened in the space. */
    isCompact?: boolean;
  } = $props();

  const views = [
    { value: SpaceView.SIDENAV, label: "Side nav", icon: "sidebar" },
    { value: SpaceView.WALL, label: "Wall", icon: "widget" }
  ];

  /** Shows the single-key letters only where they run (not in a split). */
  function withKeys(menu: IContextMenu) {
    return isKeyed ? withResourceActionKeys(menu) : menu;
  }

  function resolveMenu() {
    if (!$store) return [];
    return withKeys([
      {
        group: "view",
        items: [],
        option: {
          label: "View",
          options: SPACE_VIEW_OPTIONS,
          value: view,
          onChange: (value: ISelectValue) => onViewChange(value as SpaceView)
        }
      },
      ...resolveSpacePageMenu($store, {
        isPinned,
        onRename: () => store.setTitleEditing(true),
        onTogglePin,
        onChanged: () => store.init(undefined, { isRecordedInRecents: false })
      })
    ]);
  }
</script>

<div class="flex items-center h-full min-w-0" data-testid="space-context-zone">
  {#if $store?.isTitleEditing}
    <div class="flex items-center h-full pr-2">
      <EditModeDone
        onDone={() =>
          finishEditMode(store.id.toString(), () =>
            store.setTitleEditing(false)
          )}
      />
    </div>
  {/if}
  <div class="flex items-center h-full shrink-0">
    <ContextMenuAction
      id="spaceContextZoneMenu"
      testId="space-actions-menu"
      menuResolver={resolveMenu}
      size={isCompact ? Size.sm : Size.md}
      isBoxed={true}
      parentBgIndex={1}
      class={isCompact
        ? "h-5 w-6 rounded"
        : "h-full w-10 app-framed:h-10 app-framed:rounded-[var(--app-control-radius)]"}
      icon="more-outline-vertical"
      heading="Space"
      tooltip="Space actions"
    />
  </div>
</div>
