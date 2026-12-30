import type { DatafnSignal } from "@datafn/client";
import { derived, get, type Readable, type Writable } from "svelte/store";
import { datafn } from "@nucleum/datafn/datafn.store";

type VisibleSignalOptions = {
  /** Whether the view can be seen, such as from `resolveHostVisibility`. */
  isVisible: Readable<boolean>;
  /**
   * Resources whose changes re-run the query: its own and the related ones it
   * selects. A missing one never leaves the view outdated; the query then
   * only keeps re-running while hidden when that resource changes.
   */
  resources: readonly string[];
  /**
   * Set while a returning view reads what it missed, for views that read more
   * once this query is up to date. `refreshing` stays false meanwhile, because
   * views that replace their content while refreshing would flash.
   */
  isCatchingUp?: Writable<boolean>;
};

/**
 * Runs `run` once DataFn has handled every change made before this call. It
 * handles them in the next frame, or after 16 ms in a hidden browser tab, so
 * this waits just as long and then for the next task. `onFrame` runs in that
 * frame, before a later change can be heard of.
 */
function afterDatafnFrame(run: () => void, onFrame?: () => void) {
  let cancel = () => {};
  const next = () => {
    onFrame?.();
    const timer = setTimeout(run);
    cancel = () => clearTimeout(timer);
  };
  if (document.visibilityState === "hidden") {
    const timer = setTimeout(next, 16);
    cancel = () => clearTimeout(timer);
  } else {
    const frame = requestAnimationFrame(next);
    cancel = () => cancelAnimationFrame(frame);
  }
  return () => cancel();
}

type ChangeEvent = {
  type: string;
  resource?: string;
  action?: string;
  ids?: unknown;
  context?: unknown;
};

function changedResources(event: ChangeEvent) {
  if (event.type === "mutation_applied") return [event.resource];
  if (event.type !== "sync_applied") return [];
  const context = event.context as
    { resources?: string[]; reclonedResources?: string[] } | undefined;
  return [...(context?.resources ?? []), ...(context?.reclonedResources ?? [])];
}

/**
 * Calls `onChange` for every change of `resources`, saved here or synced, and
 * returns how to stop. It listens again on every new client, because each has
 * its own events.
 */
export function subscribeToChanges(
  resources: readonly string[],
  onChange: (event: ChangeEvent) => void,
  onClient?: () => void
) {
  let stopEvents = () => {};
  const stopClient = datafn.subscribeClient((client) => {
    stopEvents();
    stopEvents = client.subscribe((event) => {
      if (changedResources(event).some((x) => x && resources.includes(x)))
        onChange(event);
    });
    onClient?.();
  });
  return () => {
    stopClient();
    stopEvents();
  };
}

/**
 * Whether DataFn may answer `event` by re-reading only the changed records of
 * `value`: a merge of records it lists, or holds by id. DataFn reports no
 * state for such a read, and changes made meanwhile wait behind it.
 */
function canReadRecordsOnly(event: ChangeEvent, value: unknown) {
  if (event.action !== "merge" || !Array.isArray(event.ids)) return false;
  if (!value || typeof value !== "object") return false;
  const shownIds = new Set(
    Array.isArray(value)
      ? value.flatMap((record) => [record?.id, record?.resourceId])
      : Object.keys(value)
  );
  return event.ids.some((id) => shownIds.has(id));
}

/**
 * Whether a paged list may read its later pages: while it is visible and its
 * first page has caught up, which decides whether they are read again.
 */
export function canReadLaterPages(
  isVisible: Readable<boolean>,
  isCatchingUp: Readable<boolean>
): Readable<boolean> {
  return derived(
    [isVisible, isCatchingUp],
    ([visible, catchingUp]) => visible && !catchingUp
  );
}

/** Resolves once the view is visible, or once `signal` is aborted. */
export function untilVisible(isVisible: Readable<boolean>, signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    let stop = () => {};
    const finish = () => {
      signal?.removeEventListener("abort", finish);
      queueMicrotask(() => stop());
      resolve();
    };
    if (signal?.aborted) return finish();
    signal?.addEventListener("abort", finish);
    stop = isVisible.subscribe((visible) => {
      if (visible) finish();
    });
  });
}

/** How often a returning view checks whether its read ended without a value. */
const CATCH_UP_CHECK_MS = 100;

/** How long changes in a row may put off the read of a returning view. */
const MAX_FOLLOW_DELAY_MS = 500;

/**
 * A signal that does not read while its view is hidden. The hidden view keeps
 * its last value, and shows a newer one once it is visible again. A view that
 * is hidden from the start reads first when it is shown.
 *
 * DataFn re-reads a signal whenever its first reader returns, changed or not,
 * so a hidden view stays subscribed until one of `resources` changes and
 * only then lets go, before DataFn re-runs the query a frame later. A change
 * DataFn has not finished reading when the view gets hidden counts too, if
 * another could wait behind it. Returning
 * then reads once, and returning with nothing changed reads nothing. DataFn
 * finishes a read in flight without a reader. A view that let go follows
 * again only after DataFn has handled the changes made so far, or those would
 * cause a second read; changes that keep coming put it off only for a moment.
 * `createSignal` starts a read, so it is called only for
 * a visible view, and again on every return, because DataFn disposes signals
 * that stay without a reader.
 */
export function signalWhileVisible<T>(
  createSignal: () => DatafnSignal<T>,
  { isVisible, resources, isCatchingUp: catchUpStore }: VisibleSignalOptions
): DatafnSignal<T> {
  const handlers = new Set<(value: T) => void>();
  let isShown = get(isVisible);
  let source = isShown ? createSignal() : undefined;
  let value = source?.get() as T;
  let namespace = datafn.currentNamespace?.();
  let isSettled = value !== undefined && !source?.loading;
  let isCatchingUp = false;
  let isHeld = false;
  let isReadDue = false;
  /** The change that is due may be read without DataFn reporting that read. */
  let isRecordReadDue = false;
  /** That read has started. Changes made meanwhile wait behind it. */
  let isRecordReadRunning = false;
  /** What waits behind it: another read of single records, or a full one. */
  let queuedRead: "records" | "full" | undefined;
  /** Set for a moment after a change, whose own value may come at once. */
  let isChangeRecent = false;
  let recordReadTimer: ReturnType<typeof setTimeout> | undefined;
  let reported = resolveReportedState();
  let unfollow: (() => void) | undefined;
  let cancelReturn: (() => void) | undefined;
  let returnedAt = 0;
  let cancelReadDue: (() => void) | undefined;
  let catchUpTimer: ReturnType<typeof setInterval> | undefined;
  let stop: (() => void) | undefined;

  function isReading() {
    return Boolean(source?.loading || source?.refreshing);
  }

  function isCurrentNamespace() {
    return namespace === datafn.currentNamespace?.();
  }

  function resolveReportedState() {
    return {
      refreshing: !isCatchingUp && Boolean(source?.refreshing),
      error: source?.error ?? null
    };
  }

  function setCatchingUp(next: boolean) {
    if (isCatchingUp === next) return;
    isCatchingUp = next;
    catchUpStore?.set(next);
  }

  function publish(next: T) {
    isHeld = false;
    value = next;
    reported = resolveReportedState();
    handlers.forEach((handler) => handler(value));
  }

  /** Whether the last read ended in a state the view has not heard of. */
  function isStateOutdated() {
    const state = resolveReportedState();
    return (
      !isCatchingUp &&
      (state.refreshing !== reported.refreshing ||
        state.error !== reported.error)
    );
  }

  function clearReadDue() {
    cancelReadDue?.();
    cancelReadDue = undefined;
    isReadDue = false;
    isRecordReadDue = false;
    isRecordReadRunning = false;
    queuedRead = undefined;
    clearTimeout(recordReadTimer);
    recordReadTimer = undefined;
    isChangeRecent = false;
  }

  /**
   * Marks a change that DataFn has yet to read. It starts that read in the
   * next frame, or after the read in flight, whose end `receive` hears of. A
   * read that DataFn does not report stays due until its value arrives, and
   * counts as running from that frame on: a change heard of right after it
   * already waits behind the read.
   */
  function expectRead(isRecordRead: boolean) {
    clearReadDue();
    isReadDue = true;
    isRecordReadDue = isRecordRead;
    if (isReading()) return;
    const markRecordRead = () => {
      if (isRecordReadDue && !isReading()) isRecordReadRunning = true;
    };
    cancelReadDue = afterDatafnFrame(() => {
      if (isRecordReadDue && !isReading()) return;
      if (queuedRead) expectRead(true);
      else clearReadDue();
    }, markRecordRead);
  }

  /** Queues a change behind the running record read. */
  function queueRead(isRecordRead: boolean) {
    if (isRecordRead) queuedRead = "records";
    else queuedRead ??= "full";
    clearTimeout(recordReadTimer);
    isChangeRecent = true;
    recordReadTimer = setTimeout(() => {
      recordReadTimer = undefined;
      isChangeRecent = false;
    });
  }

  /**
   * Ends the running record read on its value, and expects the read of what
   * waits behind it. DataFn also shows a change at once, before it reads it.
   * That value comes together with the change, before or after it is heard of
   * here, so a value ends the read only if no change comes with it. The next
   * record read counts as running at once, as DataFn may start it before the
   * frame waited for here, and a change made from then on waits behind it.
   */
  function endRecordRead() {
    if (isChangeRecent || recordReadTimer) return;
    recordReadTimer = setTimeout(() => {
      if (!queuedRead) return clearReadDue();
      const isRecordRead = queuedRead === "records";
      expectRead(isRecordRead);
      isRecordReadRunning = isRecordRead;
    });
  }

  function receive(next: T) {
    if (scopeValue() && next === undefined) return;
    if (next === undefined && source?.loading) {
      isSettled = false;
      clearReadDue();
      publish(next);
      return;
    }
    if (isReadDue && !isReading()) {
      if (isRecordReadRunning) endRecordRead();
      else expectRead(isRecordReadDue);
    }
    if (!isShown && isSettled) {
      isHeld = true;
      return;
    }
    if (isCatchingUp) {
      if (source?.loading) return;
      if (!source?.refreshing) endCatchUp();
      if (next === value && !isStateOutdated()) return;
    }
    if (!source?.loading) isSettled = true;
    publish(next ?? value);
  }

  /** Forgets the cached value even when the hidden view has no query reader. */
  function scopeValue() {
    const current = datafn.currentNamespace?.();
    if (current === namespace) return false;
    namespace = current;
    isSettled = false;
    clearReadDue();
    clearInterval(catchUpTimer);
    if (!unfollow) source = undefined;
    publish(undefined as T);
    setCatchingUp(false);
    return true;
  }

  /** Ends a catch-up. One that failed is still due the next time it is shown. */
  function endCatchUp() {
    clearInterval(catchUpTimer);
    setCatchingUp(false);
    if (!source?.error) return;
    clearReadDue();
    isReadDue = true;
  }

  /** DataFn does not report a failed re-read, so a catch-up looks for its end. */
  function watchCatchUp() {
    clearInterval(catchUpTimer);
    catchUpTimer = setInterval(() => {
      if (isReading()) return;
      clearInterval(catchUpTimer);
      if (source) receive(source.get());
    }, CATCH_UP_CHECK_MS);
  }

  function follow() {
    source = createSignal();
    unfollow = source.subscribe(receive);
    if (isCatchingUp) watchCatchUp();
  }

  function letGo() {
    clearInterval(catchUpTimer);
    clearReadDue();
    unfollow?.();
    unfollow = undefined;
    isHeld = false;
  }

  function cancelFollowing() {
    cancelReturn?.();
    cancelReturn = undefined;
  }

  function followAfterChanges() {
    cancelFollowing();
    cancelReturn = afterDatafnFrame(() => {
      cancelReturn = undefined;
      follow();
    });
  }

  function onChange(event: ChangeEvent) {
    if (cancelReturn) {
      if (performance.now() - returnedAt < MAX_FOLLOW_DELAY_MS)
        followAfterChanges();
    } else if (!unfollow) return;
    else if (!isShown) letGo();
    else {
      const isRecordRead = canReadRecordsOnly(event, source?.get());
      if (isRecordReadRunning) queueRead(isRecordRead);
      else expectRead(isRecordReadDue || isRecordRead);
    }
  }

  /**
   * Follows the query while visible and returns how to stop. Stopping reports
   * the end of a catch-up a microtask later, because a view that swaps its
   * query stops the old one while Svelte evaluates, when no state may change.
   */
  function start() {
    isShown = get(isVisible);
    scopeValue();
    if (isShown) follow();
    const stopChanges = subscribeToChanges(resources, onChange, scopeValue);
    const stopVisibility = isVisible.subscribe((next) => {
      if (next === isShown) return;
      isShown = next;
      if (catchUpStore && source?.error) letGo();
      if (!next) {
        cancelFollowing();
        if (isReadDue) letGo();
      } else if (!unfollow) {
        setCatchingUp(true);
        returnedAt = performance.now();
        followAfterChanges();
      } else if (isHeld && source) {
        receive(source.get());
      }
    });
    return () => {
      stopVisibility();
      stopChanges();
      cancelFollowing();
      letGo();
      if (!isCatchingUp) return;
      isCatchingUp = false;
      queueMicrotask(() => catchUpStore?.set(false));
    };
  }

  return {
    get: () =>
      isCurrentNamespace() ? value : (undefined as T),
    subscribe(handler) {
      handlers.add(handler);
      if (!stop) stop = start();
      else if (value !== undefined && isCurrentNamespace()) handler(value);
      return () => {
        handlers.delete(handler);
        if (handlers.size > 0) return;
        stop?.();
        stop = undefined;
      };
    },
    get loading() {
      if (!isCurrentNamespace()) return true;
      if (value === undefined && (!source || cancelReturn)) return true;
      return isCatchingUp && value !== undefined
        ? false
        : Boolean(source?.loading);
    },
    get error() {
      return isCurrentNamespace() ? source?.error ?? null : null;
    },
    get refreshing() {
      return isCurrentNamespace() && !isCatchingUp && Boolean(source?.refreshing);
    },
    get nextCursor() {
      return isCurrentNamespace() ? source?.nextCursor ?? null : null;
    },
    dispose() {
      stop?.();
      stop = undefined;
      handlers.clear();
      source?.dispose();
    }
  };
}
