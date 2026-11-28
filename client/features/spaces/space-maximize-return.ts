import { AccessMode } from "@nucleum/datafn/resource.type";
import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";
import type { Resource } from "@nucleum/datafn/resource.enum";

/** What a space showed when its item was maximized (Z). */
export type SpaceReturn = {
  spaceId: string;
  itemId: string;
  /** A record opened from inside the item, such as a sub objective. */
  drilled?: { resourceId: string; resourceType: Resource };
};

/** SvelteKit's key for a history entry's index in `history.state`. */
const HISTORY_INDEX_KEY = "sveltekit:history";

let pending: (SpaceReturn & { historyIndex?: number }) | undefined;

function historyIndex() {
  const value = (window.history.state as Record<string, unknown> | null)?.[
    HISTORY_INDEX_KEY
  ];
  return typeof value === "number" ? value : undefined;
}

/**
 * Remembers what a space showed as its item was maximized out of it, tied to
 * the maximized page's history entry. A space otherwise opens on its start
 * view; this hand-back is only for minimizing back to it.
 */
export function holdSpaceReturn(spaceReturn: SpaceReturn) {
  pending = { ...spaceReturn, historyIndex: historyIndex() };
}

/**
 * What `spaceId` showed before its item was maximized, once, when the space
 * is shown again on the history entry just before the maximized page, as
 * minimizing goes back to it. Any other view of a space drops it.
 */
export function takeSpaceReturn(spaceId: string): SpaceReturn | undefined {
  const held = pending;
  pending = undefined;
  if (!held || held.spaceId !== spaceId) return undefined;
  const now = historyIndex();
  if (
    held.historyIndex !== undefined &&
    now !== undefined &&
    now !== held.historyIndex - 1
  ) {
    return undefined;
  }
  const { historyIndex: _index, ...spaceReturn } = held;
  return spaceReturn;
}

/** Whether the page now open is `recordId`, maximized. */
export function isMaximizedNow(recordId: string) {
  const params = new URLSearchParams(window.location.search);
  return (
    !!params.get(AppSearchParam.MAX) &&
    params.get(AccessMode.PAGE) === recordId
  );
}
