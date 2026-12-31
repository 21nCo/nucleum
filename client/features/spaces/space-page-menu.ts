import type {
  IContextMenu,
  IContextMenuGroup,
  IContextMenuItem
} from "@21n/ui/elements/contextMenu/context-menu.type";
import { buildResourceMenu } from "@nucleum/features/records/resource-menu";
import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { ResourceActions } from "@nucleum/features/records/resource.actions";
import { withResourceActionKeys } from "@nucleum/features/records/resource-action-keys";
import type { IActiveSpace, ISpace } from "@nucleum/features/spaces/space.type";

/** Reloads the open space's record after an action changed it. */
type SpaceRefresh = () => Promise<unknown> | void;

/** Callbacks and state the open space's menu needs. */
export type SpacePageMenuParams = {
  isPinned: boolean;
  onRename: () => void;
  onTogglePin: () => void;
  onChanged: SpaceRefresh;
  /** The space's view setting, shown after its edit actions. */
  viewGroup?: IContextMenuGroup;
  /** Offers full screen, where the space opens as a page. */
  isMaximizeShown?: boolean;
};

function thenRefresh(
  item: IContextMenuItem,
  onChanged: SpaceRefresh
): IContextMenuItem {
  return {
    ...item,
    callback: async (props?: unknown) => {
      await item.callback?.(props);
      await onChanged();
    }
  };
}

/**
 * Whether an open space's record loaded: it has an id and its last load
 * neither failed nor found it missing. A failed reload keeps the earlier
 * snapshot, so the id alone does not tell.
 */
export function isSpaceLoaded(
  space: Partial<IActiveSpace> | undefined
): boolean {
  return !!space?.id && !space.isMissing && !space.isLoadFailed;
}

/**
 * Menu of an open space page, in the shared resource menu order: star and
 * pin, rename, view, copy link, full screen, archive and move to trash. The
 * open space's store caches its record, so `onChanged` reloads it after
 * star, archive or trash so the menu offers the reverse. Star, copy link,
 * archive and trash are left out until the record loads.
 */
export function resolveSpacePageMenu(
  space: ISpace | IActiveSpace,
  params: SpacePageMenuParams
): IContextMenu {
  const pinItem: IContextMenuItem = {
    value: "pin",
    label: params.isPinned ? "Unpin from app menu" : "Pin to app menu",
    icon: params.isPinned ? "unpin" : "pin",
    callback: async () => params.onTogglePin()
  };
  const renameItem: IContextMenuItem = {
    value: "rename",
    label: "Rename",
    icon: "edit",
    hotKey: undefined,
    callback: async () => params.onRename()
  };
  if (!isSpaceLoaded(space)) {
    return buildResourceMenu({
      state: [pinItem],
      edit: [renameItem],
      page: params.viewGroup
    });
  }
  const resourceActions = new ResourceActions(space, {
    accessPoint: ResourceAccessPoint.SELF
  });
  return buildResourceMenu({
    state: [thenRefresh(resourceActions.star(), params.onChanged), pinItem],
    edit: [renameItem],
    page: params.viewGroup,
    share: [resourceActions.copyLink()],
    open: params.isMaximizeShown ? [resourceActions.maximize()] : [],
    danger: [
      thenRefresh(resourceActions.archive(), params.onChanged),
      thenRefresh(resourceActions.trash(), params.onChanged)
    ]
  });
}

/**
 * The open space's menu, with its single-key letters added as hints when
 * `isKeyed` is true. The callers decide when that is.
 */
export function resolveKeyedSpacePageMenu(
  space: ISpace | IActiveSpace,
  params: SpacePageMenuParams & { isKeyed: boolean }
): IContextMenu {
  const menu = resolveSpacePageMenu(space, params);
  return params.isKeyed ? withResourceActionKeys(menu) : menu;
}
