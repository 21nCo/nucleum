<svelte:options runes={true} />

<script lang="ts">
  import { get } from "svelte/store";
  import { on } from "svelte/events";
  import { contextActions } from "@nucleum/shell/topNav/contextZone/context-actions";
  import {
    findContextActionByKey,
    flattenContextActions,
    runContextAction
  } from "@nucleum/surfaces/commandBar/super-bar";
  import {
    CONFIRMED_RESOURCE_ACTIONS,
    highlightedMoveKeyEvent,
    isReservedHighlightedItemKey,
    keyedContextActions,
    requestItemActions
  } from "@nucleum/features/records/resource-action-keys";
  import {
    resolveHighlightedItem,
    resolveItemKey
  } from "@21n/ui/actions/itemNavigation.action";
  import { requireCommandHost } from "@nucleum/shared-state/commands/command-host";
  import { confirmationNotification } from "@nucleum/shared-state/notifications/notification.store";
  import { ButtonVariant } from "@21n/ui/elements/button/button.type";
  import {
    areSingleKeyShortcutsEnabled,
    hasLayerInFront,
    isKeyTargetPane,
    isPlainPageKey
  } from "@nucleum/shell/shortcuts/page-keys";
  import { keyboardShortcuts } from "@nucleum/shared-state/shortcuts/shortcuts.store";
  import { Action } from "@nucleum/client/config/action.enum";
  import { finishEditMode } from "@nucleum/shared-state/resources/edit-mode-finish";
  import { ResourceActionType } from "@nucleum/schema/legacy/resource-action.enum";
  import context from "@nucleum/client/runtime/context.store";
  import { Embed } from "@nucleum/client/runtime/context.type";
  import { logger } from "@nucleum/client/runtime/logging/logger";

  /**
   * What the letters act on now: the list item highlighted with the arrow
   * keys, or else the open resource of the pane the user works in.
   * `isCurrent` tells whether it still holds the letters.
   */
  function resolveKeyTarget() {
    const highlighted = resolveHighlightedItem();
    if (highlighted) {
      const key = resolveItemKey(highlighted);
      return {
        isHighlightedItem: true,
        entry: requestItemActions(highlighted),
        isCurrent: () => {
          const current = resolveHighlightedItem();
          return current !== undefined && resolveItemKey(current) === key;
        }
      };
    }
    const entry = get(keyedContextActions);
    return {
      isHighlightedItem: false,
      entry,
      isCurrent: () =>
        !resolveHighlightedItem() && get(keyedContextActions)?.key === entry?.key
    };
  }

  function claimKey(event: KeyboardEvent) {
    event.preventDefault();
    event.stopPropagation();
  }

  $effect(() =>
    on(window, highlightedMoveKeyEvent, (event: Event) => {
      onKeydown((event as CustomEvent<KeyboardEvent>).detail, true);
    })
  );

  /**
   * Runs the menu item whose single key was pressed, such as S to star, on
   * the highlighted list item, or without one on the open resource of the
   * pane the user worked in last. A highlight reserves the original resource
   * keys and takes I, M or D only when its menu offers the action. Keys are
   * ignored while typing, with a modifier held, or with a modal, dialog or
   * popover in front.
   * A failed action or save is logged, so the next press runs again, and a
   * failed confirmed action keeps its confirmation open to retry. Edit
   * runs after the open editor saves, and only if the resource still holds
   * the letters then.
   */
  function onKeydown(event: KeyboardEvent, highlightedMoveOnly = false) {
    if ($context.embed === Embed.HANDSET || !isPlainPageKey(event)) return;
    const { entry, isHighlightedItem, isCurrent } = resolveKeyTarget();
    if (highlightedMoveOnly && !isHighlightedItem) return;
    if (isHighlightedItem && isReservedHighlightedItemKey(event.key))
      claimKey(event);
    if (!entry) return;
    let menu;
    try {
      menu = entry.resolve();
    } catch (error) {
      logger.error({ at: "ContextActionKeys", error });
      return;
    }
    const actions = flattenContextActions(menu, {
      hasActionHandler: Boolean(entry.onAction)
    });
    const action = findContextActionByKey(actions, event.key);
    if (!action || (highlightedMoveOnly && action.item.value !== "moveTo")) return;
    claimKey(event);
    const value = action.item.value;
    const report = (error: unknown) =>
      logger.error({ at: "ContextActionKeys", action: value, error });
    const run = () =>
      runContextAction(action, {
        runCommand: (command) => requireCommandHost().runAction(command),
        onAction: entry.onAction
      }).then(
        () => true,
        (error: unknown) => {
          report(error);
          return false;
        }
      );
    if (CONFIRMED_RESOURCE_ACTIONS.has(String(value))) {
      confirmationNotification.notify({
        title: `${action.label} this ${entry.resource}`,
        message: `Move this ${entry.resource} to trash? You can restore it from Trash.`,
        confirmAction: {
          label: action.label,
          variant: ButtonVariant.DANGER,
          callback: run
        }
      });
      return;
    }
    if (value === ResourceActionType.EDIT) {
      finishEditMode(entry.id, () => {
        if (
          isHighlightedItem &&
          (!areSingleKeyShortcutsEnabled() || hasLayerInFront())
        )
          return;
        if (isCurrent()) void run();
      }).catch(report);
      return;
    }
    void run();
  }

  /** The key of a held edit mode shortcut a resource took, until released. */
  let heldEditKey: string | undefined;

  /**
   * Forgets the held edit mode shortcut once its key or its Cmd/Ctrl is
   * released; macOS may send no keyup for a letter while Cmd is down.
   */
  function releaseEditKey(event: KeyboardEvent) {
    if (event.code === heldEditKey || (!event.metaKey && !event.ctrlKey))
      heldEditKey = undefined;
  }

  /**
   * The edit mode shortcut (Cmd+E) toggles the open resource's own edit mode
   * when its menu has Edit, also from inside its editor, so it can close edit
   * mode; an open editor saves its pending changes first, as Done does, and
   * the toggle runs only if that resource is still the active one, in the
   * pane keys go to, then. It
   * works with single-key shortcuts off. Without such a resource the
   * shortcut runner toggles the app menu's edit mode as before. The press is
   * resolved as the shortcut runner resolves it, so another command bound to
   * the same keys keeps it, and a held key's repeats are taken without
   * toggling again, until the key is released, even if another pane is
   * active by then.
   */
  function onEditShortcut(event: KeyboardEvent) {
    if (event.defaultPrevented) return;
    const isModified = event.metaKey || event.ctrlKey;
    if (isModified && event.repeat && event.code === heldEditKey) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!isModified) return;
    const { shortcut } = keyboardShortcuts.resolveShortcut(event, {
      isRegistered: (action) => !!requireCommandHost().resolveAction(action)
    });
    if (shortcut?.action !== Action.EDIT_MODE) return;
    if ($context.embed === Embed.HANDSET || hasLayerInFront()) return;
    const entry = get(contextActions.active);
    if (!entry || !isKeyTargetPane(entry.pane)) return;
    let menu;
    try {
      menu = entry.resolve();
    } catch (error) {
      logger.error({ at: "ContextActionKeys - edit", error });
      return;
    }
    const action = flattenContextActions(menu, {
      hasActionHandler: Boolean(entry.onAction)
    }).find((item) => item.item.value === ResourceActionType.EDIT);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    heldEditKey = event.code;
    if (event.repeat) return;
    const report = (error: unknown) =>
      logger.error({ at: "ContextActionKeys - edit", error });
    finishEditMode(entry.id, () => {
      if (get(contextActions.active)?.key !== entry.key) return;
      if (hasLayerInFront() || !isKeyTargetPane(entry.pane)) return;
      runContextAction(action, {
        runCommand: (command) => requireCommandHost().runAction(command),
        onAction: entry.onAction
      }).catch(report);
    }).catch(report);
  }
</script>

<svelte:window
  onkeydown={onKeydown}
  onkeydowncapture={onEditShortcut}
  onkeyup={releaseEditKey}
  onblur={() => (heldEditKey = undefined)}
/>
