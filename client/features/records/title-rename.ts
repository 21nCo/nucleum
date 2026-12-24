import { get } from "svelte/store";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { updateActiveResource } from "@nucleum/shared-state/resources/active-resource.store";
import {
  bodyTitleInView,
  bodyTitleKey,
  focusBodyTitle
} from "@nucleum/features/records/identity/body-title-visibility";

/** How each mounted editable title starts renaming, by record. */
const renamers = new Map<string, () => void>();

/**
 * Registers how an open resource's title, such as the one in the top bar,
 * opens for renaming and takes focus. Returns the release, which removes the
 * registration only while it is still this one.
 */
export function registerTitleRenamer(id: IRecordId, start: () => void) {
  const key = id.toString();
  renamers.set(key, start);
  return () => {
    if (renamers.get(key) === start) renamers.delete(key);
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
  const start = renamers.get(id.toString());
  if (start) {
    start();
    return;
  }
  if (bodyKey && focusBodyTitle(bodyKey)) return;
  updateActiveResource(id, { isInEditMode: true });
}
