import { AccessMode } from "@nucleum/datafn/resource.type";
import { AppSearchParam } from "@nucleum/shared-state/app-context/app-store.type";

/**
 * An item maximized (Z) from inside a space, kept so that minimizing back to
 * the space shows that item again. A space otherwise opens on its start
 * view; this hand-back is taken once, by the next view of that space.
 */
const returns = new Map<string, string>();

/** Remembers the item of `spaceId` that was maximized out of it. */
export function holdSpaceReturn(spaceId: string, itemId: string) {
  returns.clear();
  returns.set(spaceId, itemId);
}

/** The item to show again in `spaceId`, once; undefined when there is none. */
export function takeSpaceReturn(spaceId: string) {
  const itemId = returns.get(spaceId);
  returns.clear();
  return itemId;
}

/** Whether the page now open is `recordId`, maximized. */
export function isMaximizedNow(recordId: string) {
  const params = new URLSearchParams(window.location.search);
  return (
    !!params.get(AppSearchParam.MAX) &&
    params.get(AccessMode.PAGE) === recordId
  );
}
