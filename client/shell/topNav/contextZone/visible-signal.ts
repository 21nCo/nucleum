import type { DatafnSignal } from "@datafn/client";
import type { Readable, Writable } from "svelte/store";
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
 * this waits just as long and then for the next task.
 */
function afterDatafnFrame(run: () => void) {
  let cancel = () => {};
  const next = () => {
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

function changedResources(event: {
  type: string;
  resource?: string;
  context?: unknown;
}) {
  if (event.type === "mutation_applied") return [event.resource];
  if (event.type !== "sync_applied") return [];
  const context = event.context as
    { resources?: string[]; reclonedResources?: string[] } | undefined;
  return [...(context?.resources ?? []), ...(context?.reclonedResources ?? [])];
}

/**
 * A signal that does not re-read while its view is hidden. The hidden view
 * keeps its last value, and shows a newer one once it is visible again.
 *
 * DataFn re-reads a signal whenever its first reader returns, changed or not,
 * so a hidden view stays subscribed until one of `resources` changes and
 * only then lets go, before DataFn re-runs the query a frame later. Returning
 * then reads once, and returning with nothing changed reads nothing. DataFn
 * finishes a first read in flight without a reader. A view that let go
 * follows again only after DataFn has handled the changes made so far, or
 * those would cause a second read. `createSignal` is called again then,
 * because DataFn disposes signals that stay without a reader.
 */
export function signalWhileVisible<T>(
  createSignal: () => DatafnSignal<T>,
  { isVisible, resources, isCatchingUp: catchUpStore }: VisibleSignalOptions
): DatafnSignal<T> {
  const handlers = new Set<(value: T) => void>();
  let source = createSignal();
  let value = source.get();
  let isSettled = value !== undefined && !source.loading;
  let isShown = true;
  let isCatchingUp = false;
  let isHeld = false;
  let reported = resolveReportedState();
  let unfollow: (() => void) | undefined;
  let cancelReturn: (() => void) | undefined;
  let stop: (() => void) | undefined;

  function resolveReportedState() {
    return {
      refreshing: !isCatchingUp && source.refreshing,
      error: source.error
    };
  }

  function setCatchingUp(next: boolean) {
    if (isCatchingUp === next) return;
    isCatchingUp = next;
    catchUpStore?.set(next);
  }

  function publish(next: T) {
    isHeld = false;
    value = next ?? value;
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

  function receive(next: T) {
    if (!isShown && isSettled) {
      isHeld = true;
      return;
    }
    if (isCatchingUp) {
      if (source.loading) return;
      if (!source.refreshing) setCatchingUp(false);
      if (next === value && !isStateOutdated()) return;
    }
    if (!source.loading) isSettled = true;
    publish(next);
  }

  function follow() {
    source = createSignal();
    unfollow = source.subscribe(receive);
  }

  function letGo() {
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

  /**
   * Follows the query and returns how to stop. Stopping reports the end of a
   * catch-up a microtask later, because a view that swaps its query stops the
   * old one while Svelte evaluates, when no state may change.
   */
  function start() {
    follow();
    const stopEvents = datafn.subscribe((event) => {
      if (isShown && !cancelReturn) return;
      if (!changedResources(event).some((x) => x && resources.includes(x))) {
        return;
      }
      if (cancelReturn) followAfterChanges();
      else if (unfollow) letGo();
    });
    const stopVisibility = isVisible.subscribe((next) => {
      if (next === isShown) return;
      isShown = next;
      if (!next) {
        cancelFollowing();
      } else if (!unfollow) {
        setCatchingUp(true);
        followAfterChanges();
      } else if (isHeld) {
        receive(source.get());
      }
    });
    return () => {
      stopVisibility();
      stopEvents();
      cancelFollowing();
      letGo();
      isShown = true;
      if (!isCatchingUp) return;
      isCatchingUp = false;
      queueMicrotask(() => catchUpStore?.set(false));
    };
  }

  return {
    get: () => value,
    subscribe(handler) {
      handlers.add(handler);
      if (!stop) stop = start();
      else if (value !== undefined) handler(value);
      return () => {
        handlers.delete(handler);
        if (handlers.size > 0) return;
        stop?.();
        stop = undefined;
      };
    },
    get loading() {
      return isCatchingUp && value !== undefined ? false : source.loading;
    },
    get error() {
      return source.error;
    },
    get refreshing() {
      return !isCatchingUp && source.refreshing;
    },
    get nextCursor() {
      return source.nextCursor;
    },
    dispose() {
      stop?.();
      stop = undefined;
      handlers.clear();
      source.dispose();
    }
  };
}
