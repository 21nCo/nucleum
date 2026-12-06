import type {
  IContextMenu,
  IContextMenuGroup,
  IContextMenuItem
} from "@21n/ui/elements/contextMenu/context-menu.type";

/**
 * The groups of a resource page's "…" menu, in the order every page shows
 * them, so the same action sits in the same place on each page.
 */
export type ResourceMenuSections = {
  /** Star, lock and pin: the item's own state. */
  state?: IContextMenuItem[];
  /** Shows `state` as switches, as Markdown does for star and lock. */
  isStateToggles?: boolean;
  /** Rename or edit, add to collection, link, and other changes to the item. */
  edit?: IContextMenuItem[];
  /**
   * Actions or a setting only this kind of page has, such as an objective's
   * focus actions or a space's view.
   */
  page?: IContextMenuGroup;
  /** Panes and layout: read mode, width, properties, activity. */
  view?: IContextMenuItem[];
  /** Copy link, copy contents, download. */
  share?: IContextMenuItem[];
  /** Open beside or full screen. */
  open?: IContextMenuItem[];
  /** Archive and move to trash. */
  danger?: IContextMenuItem[];
};

/** Group names of a resource page menu, in display order. */
export const RESOURCE_MENU_GROUPS = [
  "state",
  "edit",
  "page",
  "view",
  "share",
  "open",
  "more"
] as const;

/** Builds a resource page's "…" menu from its sections, leaving out empty ones. */
export function buildResourceMenu(
  sections: ResourceMenuSections
): IContextMenu {
  const groups: IContextMenu = [
    {
      group: "state",
      items: sections.state ?? [],
      ...(sections.isStateToggles ? { isToggleGroup: true } : {})
    },
    { group: "edit", items: sections.edit ?? [] },
    ...(sections.page ? [sections.page] : []),
    { group: "view", items: sections.view ?? [] },
    { group: "share", items: sections.share ?? [] },
    { group: "open", items: sections.open ?? [] },
    { group: "more", items: sections.danger ?? [] }
  ];
  return groups.filter((group) => group.items.length > 0 || group.option);
}
