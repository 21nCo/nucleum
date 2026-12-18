import { registerEditModeFinisher } from "@nucleum/shared-state/resources/edit-mode-finish";
import type { TitleSaveQueue } from "@nucleum/features/records/title-save-queue";

/**
 * Saves `next` as a collection's title through the collection's title save
 * queue, after the saves already queued, and returns the save to wait for.
 * An empty title saves nothing. A title the queued or stored title already
 * matches is not saved again; the queued save of it is returned instead, so
 * a caller still sees that save fail.
 */
export function submitCollectionTitle(
  queue: TitleSaveQueue,
  next: string,
  storedLabel: string,
  save: (label: string) => Promise<unknown>
): Promise<unknown> {
  if (!next) return Promise.resolve();
  if (next === queue.resolveLatestLabel(storedLabel)) {
    return queue.resolveLatestSave() ?? Promise.resolve();
  }
  return queue.submit(next, save).save;
}

/**
 * Registers the edit mode finisher of a collection's body title, whose draft
 * the editor keeps apart from the collection store so a failed save, which
 * rolls the store back, cannot drop what the user typed. Leaving edit mode
 * (Done, or the edit mode shortcut) first waits for title saves already
 * queued, such as the top bar title's, so text typed meanwhile is seen; it
 * then saves the latest edited draft and waits for that save, and text typed
 * while it runs is saved too before edit mode closes. A failed save keeps
 * edit mode open; the editor reports the failure itself. Returns the release
 * function.
 */
export function registerCollectionTitleFinisher(
  collectionId: string,
  editor: {
    isInEditMode: () => boolean;
    /** The edited title, or `undefined` when the draft is unedited. */
    readEditedDraft: () => string | undefined;
    /** Waits for title saves already queued; never rejects. */
    settlePendingSaves: () => Promise<unknown> | undefined;
    /** Saves a title and returns the save to wait for. */
    submit: (label: string) => Promise<unknown>;
  }
) {
  return registerEditModeFinisher(collectionId, async () => {
    if (!editor.isInEditMode()) return true;
    await editor.settlePendingSaves();
    for (;;) {
      const label = editor.readEditedDraft()?.trim();
      if (label === undefined) return true;
      try {
        await editor.submit(label);
      } catch {
        return false;
      }
      if (!editor.isInEditMode()) return false;
      if (editor.readEditedDraft()?.trim() === label) return true;
    }
  });
}
