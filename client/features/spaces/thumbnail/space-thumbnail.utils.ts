import { resolveResourceIcon } from "@nucleum/datafn/resource.utils";
import {
  SpaceNavItemType,
  type ISpaceNavItem
} from "@nucleum/features/spaces/space.type";
import { flattenNavItems } from "@nucleum/features/spaces/space.utils";
import {
  pluralize,
  resolvePreviewAvatar,
  type PreviewItem
} from "@nucleum/features/records/preview/record-preview.utils";

/** What a space thumbnail shows of the space's content. */
export type SpacePreview = {
  items: PreviewItem[];
  itemCount: number;
  sectionCount: number;
};

/**
 * Summarises a space's item tree for its thumbnail: the first `limit` items
 * that open something, in tree order, and the counts of those items and of
 * sections. Dividers are neither.
 */
export function resolveSpacePreview(
  items: ISpaceNavItem[] = [],
  limit = 4
): SpacePreview {
  const preview: PreviewItem[] = [];
  let itemCount = 0;
  let sectionCount = 0;
  for (const item of flattenNavItems(items)) {
    if (item.type === SpaceNavItemType.SECTION) {
      sectionCount += 1;
      continue;
    }
    if (item.type === SpaceNavItemType.DIVIDER) continue;
    itemCount += 1;
    if (preview.length >= limit) continue;
    preview.push({
      id: item.id,
      label: item.label?.trim() || "Untitled",
      avatar: resolvePreviewAvatar(item.avatar),
      icon:
        item.type === SpaceNavItemType.RESOURCE
          ? resolveResourceIcon(item.resourceType)
          : "link",
      resourceId:
        item.type === SpaceNavItemType.RESOURCE
          ? item.resourceId.toString()
          : undefined
    });
  }
  return { items: preview, itemCount, sectionCount };
}

/** "Empty space", "3 items", "1 section" or "3 items · 1 section". */
export function describeSpacePreview(preview: SpacePreview) {
  if (preview.itemCount === 0 && preview.sectionCount === 0) {
    return "Empty space";
  }
  if (preview.itemCount === 0) {
    return pluralize(preview.sectionCount, "section");
  }
  const items = pluralize(preview.itemCount, "item");
  return preview.sectionCount > 0
    ? `${items} · ${pluralize(preview.sectionCount, "section")}`
    : items;
}
