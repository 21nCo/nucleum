import type { DatafnSignal } from "@datafn/client";
import type { Readable } from "svelte/store";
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
   * Reports the read a returning view does as `refreshing`. Off by default,
   * because views that replace their content while refreshing would flash.
   */
  isCatchUpReported?: boolean;
};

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
 * then reads once, and returning with nothing changed reads nothing. A first
 * read still in flight is followed until it settles. `createSignal` is called
 * again on return, because DataFn disposes signals that stay without a reader.
 */
export function signalWhileVisible<T>(
  createSignal: () => DatafnSignal<T>,
  { isVisible, resources, isCatchUpReported = false }: VisibleSignalOptions
): DatafnSignal<T> {
  const handlers = new Set<(value: T) => void>();
  let source = createSignal();
  let value = source.get();
  let isSettled = value !== undefined && !source.loading;
  let isShown = true;
  let isCatchingUp = false;
  let isHeld = false;
  let unfollow: (() => void) | undefined;
  let stop: (() => void) | undefined;

  function publish(next: T) {
    isHeld = false;
    value = next ?? value;
    handlers.forEach((handler) => handler(value));
  }

  function receive(next: T) {
    if (!isShown && isSettled) {
      isHeld = true;
      return;
    }
    if (isCatchingUp) {
      if (source.loading) return;
      if (!source.refreshing) isCatchingUp = false;
      if (next === value) return;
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

  function start() {
    follow();
    const stopEvents = datafn.subscribe((event) => {
      if (isShown || !isSettled || !unfollow) return;
      if (changedResources(event).some((x) => x && resources.includes(x))) {
        letGo();
      }
    });
    const stopVisibility = isVisible.subscribe((next) => {
      if (next === isShown) return;
      isShown = next;
      if (!next) return;
      if (!unfollow) {
        isCatchingUp = true;
        follow();
      } else if (isHeld) {
        receive(source.get());
      }
    });
    return () => {
      stopVisibility();
      stopEvents();
      letGo();
      isShown = true;
      isCatchingUp = false;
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
      return isCatchingUp ? false : source.loading;
    },
    get error() {
      return source.error;
    },
    get refreshing() {
      return isCatchingUp && !isCatchUpReported ? false : source.refreshing;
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
