import { writable, type Writable } from "svelte/store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { determineResourceType } from "@nucleum/datafn/resource.utils";
import { isHoldingSaves } from "@nucleum/features/memory/node/held-note-saves";
import { datafnRuntime } from "@nucleum/datafn/runtime-lifecycle";
import { RefusedSaveError, ReportedSaveError } from "@nucleum/features/records/reported-save-error";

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
  /** Whether the save at `sequence` is the last one submitted. */
  isLatest(sequence: number): boolean;
  /** Position of the last submitted save, or 0 before any. */
  readonly latestSequence: number;
  /** Advances when the note body holds a title outside this queue. */
  heldEditRevision: number;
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
  /** The account whose titles the queue saves. */
  readonly owner: string | undefined;
  /** The latest title once the server turned it down for good; the editor that takes it clears it. */
  readonly refusedTitle: Writable<string | undefined>;
  /** Current editing session, which `endSession` replaces. */
  readonly session: number;
  /** Ends the current editing session, when editing starts, stops or an editor is removed. */
  endSession(): void;
};

const queues = new Map<string, TitleSaveQueue>();

/** The account last open, kept while its runtime is replaced, such as when the connection changes. */
let account: string | undefined;
datafnRuntime.subscribe((runtime) => {
  account = runtime?.namespace ?? account;
});

/** Runs a save for its account only, which is still the last one while its runtime is replaced. */
async function saveForAccount(
  owner: string | undefined,
  save: () => Promise<unknown>
) {
  if (owner !== undefined && account !== owner)
    throw new ReportedSaveError("The account changed");
  return save();
}

function createTitleSaveQueue(
  owner: string | undefined,
  isNote: boolean
): TitleSaveQueue {
  let saves: Promise<unknown> = Promise.resolve();
  let queued = 0;
  let sequence = 0;
  let submitted: string | undefined;
  let latestSave: Promise<unknown> | undefined;
  let session = 0;
  const refusedTitle = writable<string | undefined>();
  return {
    owner,
    refusedTitle,
    heldEditRevision: 0,
    submit(next, save) {
      const position = ++sequence;
      const { heldEditRevision } = this;
      refusedTitle.set(undefined);
      submitted = next;
      queued += 1;
      /** Held saves keep a note's titles in order themselves, also while its runtime is replaced. */
      const earlier = isNote && isHoldingSaves() ? Promise.resolve() : saves;
      const pending = earlier.then(() => saveForAccount(owner, () => save(next)));
      latestSave = pending;
      pending.catch((error) => {
        if (position !== sequence) return;
        submitted = undefined;
        if (error instanceof RefusedSaveError && heldEditRevision === this.heldEditRevision)
          refusedTitle.set(next);
      });
      saves = pending
        .catch(() => undefined)
        .finally(() => {
          queued -= 1;
        });
      return { save: pending, sequence: position };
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
  const key = `${account}|${resourceId}`;
  let queue = queues.get(key);
  if (!queue) {
    queue = createTitleSaveQueue(
      account,
      determineResourceType(resourceId) === Resource.node
    );
    queues.set(key, queue);
  }
  return queue;
}
