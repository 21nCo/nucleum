import type {
  IContextMenu,
  IContextMenuGroup,
  IContextMenuItem
} from "@21n/ui/elements/contextMenu/context-menu.type";
import { buildResourceMenu } from "@nucleum/features/records/resource-menu";
import { ResourceAccessPoint } from "@nucleum/datafn/resource.type";
import { ResourceActions } from "@nucleum/features/records/resource.actions";
import type { ISpace } from "@nucleum/features/spaces/space.type";

function thenRefresh(
  item: IContextMenuItem,
  onChanged: () => Promise<unknown> | unknown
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
 * Menu of an open space page, in the shared resource menu order: star and
 * pin, rename, view, copy link, full screen, archive and move to trash. The open space's store caches its record, so `onChanged`
 * reloads it after star, archive or trash so the menu offers the reverse.
 */
export function resolveSpacePageMenu(
  space: ISpace,
  params: {
    isPinned: boolean;
    onRename: () => void;
    onTogglePin: () => void;
    onChanged: () => Promise<unknown> | unknown;
    /** The space's view setting, shown after its edit actions. */
    viewGroup?: IContextMenuGroup;
    /** Offers full screen, where the space opens as a page. */
    isMaximizeShown?: boolean;
  }
): IContextMenu {
  const resourceActions = new ResourceActions(space, {
    accessPoint: ResourceAccessPoint.SELF
  });
  return buildResourceMenu({
    state: [
      thenRefresh(resourceActions.star(), params.onChanged),
      {
        value: "pin",
        label: params.isPinned ? "Unpin from app menu" : "Pin to app menu",
        icon: params.isPinned ? "unpin" : "pin",
        callback: async () => params.onTogglePin()
      }
    ],
    edit: [
      {
        value: "rename",
        label: "Rename",
        icon: "edit",
        callback: async () => params.onRename()
      }
    ],
    page: params.viewGroup,
    share: [resourceActions.copyLink()],
    open: params.isMaximizeShown ? [resourceActions.maximize()] : [],
    danger: [
      thenRefresh(resourceActions.archive(), params.onChanged),
      thenRefresh(resourceActions.trash(), params.onChanged)
    ]
  });
}
