import { registerEditModeFinisher } from "@nucleum/shared-state/resources/edit-mode-finish";
import {
  resolveTitleSaveQueue,
  type TitleSaveQueue
} from "@nucleum/features/records/title-save-queue";

/** What a collection body title draft needs from the open collection. */
export type CollectionTitleDraftHost = {
  readStoredLabel: () => string;
  isInEditMode: () => boolean;
  /** Saves a title; the collection store applies it first and rolls it back on failure. */
  modify: (label: string) => Promise<unknown>;
  /** Reports a failed save of this draft, once per save. */
  reportFailure: (error: unknown) => void;
};

/**
 * A collection body title's draft in edit mode, kept apart from the
 * collection store so a failed save, which rolls the store back, cannot drop
 * what the user typed. It outlives the editor, so an editor that is removed
 * and shown again, such as around the cover picker, keeps the draft.
 */
export type CollectionTitleDraft = {
  readonly value: string;
  readonly isEdited: boolean;
  /** Records what the user typed. */
  edit(value: string): void;
  /**
   * Returns the text the editor shows for a stored title: the edited draft,
   * or the stored title while the draft is unedited. A title submitted from
   * another editor after the last edit, such as the top bar's, replaces the
   * draft.
   */
  follow(storedLabel: string): string;
  /** Saves the edited draft, as when typing pauses. */
  save(): Promise<void>;
  /**
   * Saves the edited draft and waits for it before edit mode closes, along
   * with text typed meanwhile. It first waits for title saves already queued,
   * so text typed during another editor's save is seen. Resolves `false`,
   * keeping edit mode open, when a save of this draft fails.
   */
  finish(): Promise<boolean>;
  /** Edit mode ended: saves a draft still edited, then starts unedited. */
  endEditing(): void;
  /** Starts unedited, dropping any draft left from an earlier session. */
  reset(): void;
};

function createCollectionTitleDraft(
  queue: TitleSaveQueue,
  readHost: () => CollectionTitleDraftHost
): CollectionTitleDraft {
  let value = "";
  let isEdited = false;
  let editedAt = 0;
  const ownSequences = new Set<number>();
  const ownSaves = new WeakSet<Promise<unknown>>();

  function submit(label: string): Promise<unknown> {
    const host = readHost();
    if (!label) return Promise.resolve();
    if (label === queue.resolveLatestLabel(host.readStoredLabel())) {
      return queue.resolveLatestSave() ?? Promise.resolve();
    }
    const { save, sequence } = queue.submit(label, host.modify);
    ownSequences.add(sequence);
    ownSaves.add(save);
    save.then(() => {
      if (isEdited && value.trim() === label) isEdited = false;
    }, host.reportFailure);
    return save;
  }

  function isSuperseded() {
    const latest = queue.latestSequence;
    return latest > editedAt && !ownSequences.has(latest);
  }

  return {
    get value() {
      return value;
    },
    get isEdited() {
      return isEdited;
    },
    edit(next) {
      value = next;
      isEdited = true;
      editedAt = queue.latestSequence;
    },
    follow(storedLabel) {
      if (isEdited && isSuperseded()) isEdited = false;
      if (!isEdited) value = storedLabel;
      return value;
    },
    async save() {
      if (!isEdited) return;
      await submit(value.trim()).catch(() => undefined);
    },
    async finish() {
      if (!readHost().isInEditMode()) return true;
      const pending = queue.resolveLatestSave();
      if (pending) {
        try {
          await pending;
        } catch {
          if (ownSaves.has(pending)) return false;
        }
      }
      for (;;) {
        if (!isEdited) return true;
        const label = value.trim();
        try {
          await submit(label);
        } catch {
          return false;
        }
        if (!readHost().isInEditMode()) return false;
        if (!isEdited || value.trim() === label) return true;
      }
    },
    endEditing() {
      if (!isEdited) return;
      isEdited = false;
      submit(value.trim()).catch(() => undefined);
    },
    reset() {
      isEdited = false;
    }
  };
}

const drafts = new Map<
  TitleSaveQueue,
  { draft: CollectionTitleDraft; host: CollectionTitleDraftHost }
>();

/**
 * Returns a collection's body title draft, shared by its body title editors
 * and saved through the title save queue its top bar title uses. The latest
 * host given is the one it saves through.
 */
export function resolveCollectionTitleDraft(
  collectionId: string,
  host: CollectionTitleDraftHost
) {
  const queue = resolveTitleSaveQueue(collectionId);
  const existing = drafts.get(queue);
  if (existing) {
    existing.host = host;
    return existing.draft;
  }
  const entry = {
    host,
    draft: undefined as unknown as CollectionTitleDraft
  };
  entry.draft = createCollectionTitleDraft(queue, () => entry.host);
  drafts.set(queue, entry);
  return entry.draft;
}

/**
 * Registers a body title draft's edit mode finisher ahead of the others: the
 * top bar title's finisher closes edit mode itself, so the body title saves
 * first. Returns the release function.
 */
export function registerCollectionTitleFinisher(
  collectionId: string,
  draft: CollectionTitleDraft
) {
  return registerEditModeFinisher(collectionId, () => draft.finish(), {
    isFirst: true
  });
}
