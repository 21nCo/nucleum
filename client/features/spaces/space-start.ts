import { collectResourceItems } from "@nucleum/features/spaces/space.utils";
import type {
  ISpaceItemTarget,
  ISpaceNavItem,
  ISpaceResourceNavItem
} from "@nucleum/features/spaces/space.type";

/** How many recently opened items a space keeps. */
export const SPACE_RECENT_LIMIT = 5;

/** Puts an item first in a recents list, without repeats, capped at the limit. */
export function pushSpaceRecent(
  list: string[],
  itemId: string,
  limit = SPACE_RECENT_LIMIT
) {
  return [itemId, ...list.filter((id) => id !== itemId)].slice(0, limit);
}

/**
 * What a space shows before an item is opened: recently opened items that are
 * still in it and can open, then starred ones not already listed.
 */
export function resolveSpaceStartItems(params: {
  items: ISpaceNavItem[];
  targets: Record<string, ISpaceItemTarget>;
  recentIds: string[];
  isOpenable: (item: ISpaceResourceNavItem) => boolean;
}) {
  const openable = collectResourceItems(params.items).filter(params.isOpenable);
  const byId = new Map(openable.map((item) => [item.id, item]));
  const recent = params.recentIds
    .map((id) => byId.get(id))
    .filter((item): item is ISpaceResourceNavItem => Boolean(item));
  const listed = new Set(recent.map((item) => item.id));
  const starred = openable.filter(
    (item) =>
      !listed.has(item.id) &&
      Boolean(params.targets[item.resourceId.toString()]?.isStarred)
  );
  return { recent, starred };
}
