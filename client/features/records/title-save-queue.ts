/**
 * Ordered title saves and editing sessions of one resource, shared by every
 * title editor of it, so an editor that replaces another one, such as after a
 * split pane switch, queues behind the saves the earlier editor started and
 * ends the earlier editor's session.
 */
export type TitleSaveQueue = {
  /**
   * Queues a save of `next` after the earlier ones and returns it with its
   * position. When it is the latest save and fails, the title no longer counts
   * as submitted, so it is saved again.
   */
  submit(
    next: string,
    save: (label: string) => Promise<unknown>
  ): { save: Promise<unknown>; sequence: number };
  /** Skips the saves not started yet, for a newer title saved outside the queue. */
  skipWaiting(): void;
  /** Whether the save at `sequence` is the last one submitted. */
  isLatest(sequence: number): boolean;
  /** Position of the last submitted save, or 0 before any. */
  readonly latestSequence: number;
  /**
   * Title the saves leave behind: the last submitted one while saves are
   * queued, since the store shows an earlier one until they finish, and
   * `storedLabel` otherwise.
   */
  resolveLatestLabel(storedLabel: string): string | undefined;
  /**
   * The save of the last submitted title while it is queued or running, so
   * an editor that asks for the same title waits for that save, including
   * its failure, instead of submitting it again.
   */
  resolveLatestSave(): Promise<unknown> | undefined;
  /** Current editing session, which `endSession` replaces. */
  readonly session: number;
  /** Ends the current editing session, when editing starts, stops or an editor is removed. */
  endSession(): void;
};

const queues = new Map<string, TitleSaveQueue>();

function createTitleSaveQueue(): TitleSaveQueue {
  let saves: Promise<unknown> = Promise.resolve();
  let queued = 0;
  let sequence = 0;
  let skippedUpTo = 0;
  let submitted: string | undefined;
  let latestSave: Promise<unknown> | undefined;
  let session = 0;
  return {
    submit(next, save) {
      const position = ++sequence;
      submitted = next;
      let start: (() => void) | undefined;
      const pending = queued
        ? saves.then(() =>
            position > skippedUpTo ? save(next) : undefined
          )
        : new Promise<unknown>((resolve, reject) => {
            start = () => {
              try {
                void save(next).then(resolve, reject);
              } catch (error) {
                reject(error);
              }
            };
          });
      queued += 1;
      latestSave = pending;
      pending.catch(() => {
        if (position === sequence) submitted = undefined;
      });
      saves = pending
        .catch(() => undefined)
        .finally(() => {
          queued -= 1;
        });
      start?.();
      return { save: pending, sequence: position };
    },
    skipWaiting() {
      skippedUpTo = sequence;
      submitted = undefined;
    },
    isLatest(position) {
      return position === sequence;
    },
    get latestSequence() {
      return sequence;
    },
    resolveLatestLabel(storedLabel) {
      return queued > 0 ? submitted : storedLabel;
    },
    resolveLatestSave() {
      return queued > 0 ? latestSave : undefined;
    },
    get session() {
      return session;
    },
    endSession() {
      session += 1;
    }
  };
}

/** Returns the title save queue of a resource, shared by all its title editors. */
export function resolveTitleSaveQueue(resourceId: string) {
  let queue = queues.get(resourceId);
  if (!queue) {
    queue = createTitleSaveQueue();
    queues.set(resourceId, queue);
  }
  return queue;
}
