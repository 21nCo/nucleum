import { registerEditModeFinisher } from "@nucleum/shared-state/resources/edit-mode-finish";

/**
 * Registers a collection's edit mode finisher: while the collection is in
 * edit mode, leaving it (Done, or the edit mode shortcut) saves the typed
 * title first, and a failed save keeps edit mode open. Returns the release
 * function.
 */
export function registerCollectionEditFinisher(
  collectionId: string,
  collection: { isInEditMode: () => boolean; saveTitle: () => Promise<void> }
) {
  return registerEditModeFinisher(collectionId, async () => {
    if (collection.isInEditMode()) await collection.saveTitle();
    return true;
  });
}
