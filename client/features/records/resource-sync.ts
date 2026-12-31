import { get } from "svelte/store";
import { datafn, datafnRuntime, type NucleumDatafnRuntime } from "@nucleum/datafn/datafn.store";
import { logger } from "@nucleum/client/runtime/logging/logger";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";

/** Returns whether cursors advanced, or null when this call did not apply a pull. */
export async function pullResourceChanges(runtime: NucleumDatafnRuntime) {
  if (runtime.mode !== "sync") return false;
  let started = false;
  let advanced: boolean | null = null;
  const unsubscribe = datafn.subscribe((event) => {
    const context = event.context as { phase?: string; cursorDelta?: object } | undefined;
    if (context?.phase !== "pull") return;
    if (event.type === "sync_started") started = true;
    if (event.type === "sync_applied") advanced = Object.keys(context.cursorDelta ?? {}).length > 0;
  });
  try {
    const pull = datafn.sync.pullNow();
    const ownsPull = started;
    await pull;
    return ownsPull ? advanced : null;
  } finally {
    unsubscribe();
  }
}

const pendingRefreshes = new WeakMap<
  NucleumDatafnRuntime,
  { pending: Set<IRecordId>; waiting: Set<() => void>; requested: boolean }
>();

/** Longest time a committed write waits for a retry to show it, in milliseconds. */
const RESOURCE_REFRESH_WAIT_MS = 2000;

/**
 * Coalesces retries of committed writes while the runtime owns the open lists.
 * Resolves once a pull sent after this call has reached the lists. When the wait
 * runs out first, it ends after the first attempt and the retries go on alone.
 */
export async function refreshSyncedResourceLists(runtime: NucleumDatafnRuntime, ids: IRecordId[]) {
  const active = pendingRefreshes.get(runtime);
  const refreshState = active ?? {
    pending: new Set<IRecordId>(),
    waiting: new Set<() => void>(),
    requested: false
  };
  const { pending, waiting } = refreshState;
  refreshState.requested = true;
  ids.forEach((id) => pending.add(id));
  const refreshed = new Promise<void>((resolve) => {
    waiting.add(resolve);
    setTimeout(() => {
      waiting.delete(resolve);
      resolve();
    }, RESOURCE_REFRESH_WAIT_MS);
  });
  if (active) return refreshed;
  pendingRefreshes.set(runtime, refreshState);
  const refresh = async (delay: number): Promise<void> => {
    if (get(datafnRuntime) !== runtime) return;
    const batch = [...pending];
    const waiters = [...waiting];
    pending.clear();
    refreshState.requested = false;
    try {
      const advanced = await pullResourceChanges(runtime);
      if (advanced !== null && batch.length && get(datafnRuntime) === runtime) {
        const { refreshCollectionItemLists } = await import("@nucleum/features/collections/collection.store");
        if (get(datafnRuntime) === runtime) await refreshCollectionItemLists(batch);
      }
      if (advanced !== null) waiters.forEach((resolve) => {
        waiting.delete(resolve);
        resolve();
      });
      if (advanced !== false) {
        refreshState.requested = true;
        batch.forEach((id) => pending.add(id));
      }
    } catch (error) {
      if (delay === 100) logger.error({ at: "refreshSyncedResourceLists", error });
      refreshState.requested = true;
      batch.forEach((id) => pending.add(id));
    }
    if (refreshState.requested) setTimeout(() => void refresh(Math.min(delay * 2, 5000)), delay);
    else pendingRefreshes.delete(runtime);
  };
  await refresh(100);
  await refreshed;
}
