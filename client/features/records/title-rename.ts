import { get } from "svelte/store";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { isTrashedResource } from "@nucleum/datafn/resource.utils";
import { updateActiveResource } from "@nucleum/shared-state/resources/active-resource.store";
import {
  bodyTitleInView,
  bodyTitleKey,
  focusBodyTitle
} from "@nucleum/features/records/identity/body-title-visibility";

/** Whether an open resource, its title included, takes no edits: in read mode, locked, archived or in trash. */
export function isTitleReadOnly(resource: object | null | undefined) {
  const state = resource as
    | {
        isInReadOnlyMode?: boolean;
        isLocked?: boolean;
        isArchived?: boolean;
        trashedAt?: unknown;
      }
    | null
    | undefined;
  return (
    !!state?.isInReadOnlyMode ||
    !!state?.isLocked ||
    !!state?.isArchived ||
    isTrashedResource(state)
  );
}

/**
 * Tells an Enter pressed in a title field from the release of the Enter that
 * picked Rename in the menu, which lands in the field Rename just focused.
 */
export function createEnterPress() {
  let isPressed = false;
  return {
    press(event: { key: string; repeat: boolean }) {
      if (event.key === "Enter" && !event.repeat) isPressed = true;
    },
    /** Whether the Enter being released was pressed in the field. */
    release() {
      const wasPressed = isPressed;
      isPressed = false;
      return wasPressed;
    }
  };
}

/** How the mounted editable titles start renaming, by record, newest last. */
const renamers = new Map<string, (() => void)[]>();

/**
 * Registers how an open resource's title, such as the one in the top bar,
 * opens for renaming and takes focus. The newest registration is used; its
 * release gives the one before it back.
 */
export function registerTitleRenamer(id: IRecordId, start: () => void) {
  const key = id.toString();
  renamers.set(key, [...(renamers.get(key) ?? []), start]);
  return () => {
    const remaining = (renamers.get(key) ?? []).filter(
      (item) => item !== start
    );
    if (remaining.length > 0) renamers.set(key, remaining);
    else renamers.delete(key);
  };
}

/**
 * Starts renaming an open resource in the title the user can see: the body
 * title of its pane while that is in view, otherwise the registered title,
 * such as the top bar's. Without one, as on a phone, it uses the body title
 * out of view, or else edit mode, whose title field takes focus.
 */
export function startTitleRename(id: IRecordId, paneId?: string) {
  const bodyKey =
    paneId === undefined ? undefined : bodyTitleKey(paneId, id.toString());
  if (bodyKey && get(bodyTitleInView(bodyKey)) && focusBodyTitle(bodyKey))
    return;
  const start = renamers.get(id.toString())?.at(-1);
  if (start) {
    start();
    return;
  }
  if (bodyKey && focusBodyTitle(bodyKey)) return;
  updateActiveResource(id, { isInEditMode: true });
}
