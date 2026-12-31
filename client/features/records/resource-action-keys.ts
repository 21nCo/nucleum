import { derived } from "svelte/store";
import type {
  IContextMenu,
  IContextMenuItem
} from "@21n/ui/elements/contextMenu/context-menu.type";
import { KeyboardKey } from "@21n/ui/elements/keyboard/keyboard.type";
import { resolveHighlightedItem } from "@21n/ui/actions/itemNavigation.action";
import { logger } from "@nucleum/client/runtime/logging/logger";
import { ResourceActionType } from "@nucleum/schema/legacy/resource-action.enum";
import { GlobalEvent } from "@nucleum/shared-state/events/event.enum";
import {
  areSingleKeyShortcutsEnabled,
  isKeyTargetPane
} from "@nucleum/shell/shortcuts/page-keys";
import { singleKeyShortcutsEnabled } from "@nucleum/shared-state/preferences/single-key-shortcuts";
import {
  contextActions,
  type ContextActionsRegistration
} from "@nucleum/shell/topNav/contextZone/context-actions";
import { contextZone } from "@nucleum/shell/topNav/contextZone/context-zone";

const reservedHighlightedItemKeys = {
  star: "s",
  [ResourceActionType.EDIT]: "e",
  [ResourceActionType.TOGGLE_READ_MODE]: "r",
  [GlobalEvent.FOCUS_MODE]: "f",
  [ResourceActionType.LINK]: "l",
  addToCollection: "c",
  "open-in-full-screen": "z",
  "open-as-split": "b",
  [ResourceActionType.ARCHIVE]: "a",
  [ResourceActionType.UNARCHIVE]: "a",
  [ResourceActionType.DELETE]: KeyboardKey.BACKSPACE,
  [ResourceActionType.RESTORE]: KeyboardKey.BACKSPACE,
  [ResourceActionType.UNLINK]: "u"
};

/**
 * Menu item values that run with a single key while a resource is open or its
 * list item is highlighted.
 */
export const RESOURCE_ACTION_KEYS: Readonly<Record<string, string>> = {
  ...reservedHighlightedItemKeys,
  rename: "i",
  moveTo: "m",
  duplicate: "d"
};

/** Menu item values whose key asks for confirmation before running. */
export const CONFIRMED_RESOURCE_ACTIONS: ReadonlySet<string> = new Set([
  ResourceActionType.DELETE
]);

/**
 * Returns the single key for a resource menu item value, if it has one. Only
 * the map's own entries count, so a value such as "toString" has no key.
 */
export function resolveResourceActionKey(
  value: IContextMenuItem["value"] | undefined
): string | undefined {
  if (value == null) return undefined;
  const name = String(value);
  return Object.hasOwn(RESOURCE_ACTION_KEYS, name)
    ? RESOURCE_ACTION_KEYS[name]
    : undefined;
}

/** Whether a highlight reserves this key even when its menu has no matching action. */
export function isReservedHighlightedItemKey(key: string) {
  return Object.values(reservedHighlightedItemKeys).some(
    (actionKey) => actionKey.toLowerCase() === key.toLowerCase()
  );
}

/** The menu actions a list item supplies for its single keys. */
export type ItemActions = Pick<
  ContextActionsRegistration,
  "id" | "resource" | "resolve" | "onAction"
>;

/** Detail of the item actions event, which the item fills in. */
export type ItemActionsRequest = { actions?: ItemActions };

/** Event dispatched on a list item to ask for its menu actions. */
export const itemActionsEvent = "itemactions";

/** Carries Focus's M key to the highlighted-item dispatcher before it bubbles. */
export const highlightedMoveKeyEvent = "highlightedmovekey";

/** Asks a list item for its menu actions; undefined when it has no menu. */
export function requestItemActions(
  element: HTMLElement
): ItemActions | undefined {
  const detail: ItemActionsRequest = {};
  element.dispatchEvent(new CustomEvent(itemActionsEvent, { detail }));
  return detail.actions;
}

/** Whether the highlighted item offers a runnable Move to action on M. */
export function hasHighlightedMoveAction() {
  const highlighted = resolveHighlightedItem();
  if (!highlighted) return false;
  try {
    const entry = requestItemActions(highlighted);
    return Boolean(
      entry
        ?.resolve()
        .some((group) =>
          group.items?.some(
            (item) =>
              item.value === "moveTo" &&
              item.hotKey?.toLowerCase() === RESOURCE_ACTION_KEYS.moveTo &&
              !item.isDisabled &&
              !item.secondStepComponent &&
              (item.callback || item.action || entry.onAction)
          )
        )
    );
  } catch (error) {
    logger.error({ at: "hasHighlightedMoveAction", error });
    return false;
  }
}

/**
 * Adds the default single-key hints to a resource menu, preserving explicit
 * hints and opt-outs. An omitted key belongs to the surrounding page. While
 * single-key shortcuts are off it returns the menu as is.
 */
export function withResourceActionKeys(
  menu: IContextMenu,
  omittedKey?: string
): IContextMenu {
  if (!areSingleKeyShortcutsEnabled()) return menu;
  return menu.map((group) =>
    group.option
      ? group
      : {
          ...group,
          items: group.items.map((item) => {
            if (Object.hasOwn(item, "hotKey")) return item;
            const hotKey = resolveResourceActionKey(item.value);
            return hotKey && hotKey !== omittedKey ? { ...item, hotKey } : item;
          })
        }
  );
}

/**
 * The registered resource actions whose single keys run now: the super bar's
 * active registration while its pane is the key target. Letter hints follow
 * it, so a hint never shows for a key that will not run, such as the actions
 * of a split resource while the user works in Calendar beside it. None
 * while single-key shortcuts are off.
 */
export const keyedContextActions = derived(
  [
    singleKeyShortcutsEnabled,
    contextActions.activeMenu,
    contextZone.activePaneId,
    contextZone.pane,
    contextZone.visibleLayers
  ],
  ([isEnabled, entry]) =>
    isEnabled && entry && isKeyTargetPane(entry.pane) ? entry : undefined
);
