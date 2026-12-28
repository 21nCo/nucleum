import { get } from "svelte/store";
import { isValidString } from "@21n/shared-utils/text.utils";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import {
  datafn,
  datafnRuntime,
  type NucleumDatafnRuntime
} from "@nucleum/datafn/datafn.store";
import {
  addDatafnRecordToCollection,
  resolveRelationMutation
} from "@nucleum/datafn/datafn-linking.store";
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";
import { Resource } from "@nucleum/datafn/resource.enum";
import { activeResourceFilter } from "@nucleum/datafn/resource-filters";
import { determineResourceType } from "@nucleum/datafn/resource.utils";
import type { ResourceMoveRequest } from "@nucleum/shared-state/resources/resource-action-host";
import { queryLinkingSearchResults } from "@nucleum/features/memory/linking/link-search";
import { refreshCollectionItemLists } from "@nucleum/features/collections/collection.store";
import {
  collectionUnlinkMutation,
  removeFromCollection
} from "@nucleum/features/records/resource.actions";
import account from "@nucleum/client/runtime/account/account.store";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import context from "@nucleum/client/runtime/context.store";
import { logger } from "@nucleum/client/runtime/logging/logger";

/** Finds active destination collections that accept this item. */
export async function queryMoveTargets(
  search: string,
  { item, collectionId }: ResourceMoveRequest
) {
  const resource = determineResourceType(item.id);
  if (isValidString(search)) {
    const results = await queryLinkingSearchResults(search, {
      resource: Resource.collection,
      collectionResource: [resource],
      exclude: [collectionId]
    });
    return results.filter(activeResourceFilter);
  }
  const { data } = await datafn.collection.query({
    filters: { resource, id: { $ne: collectionId.toString() } },
    sort: ["-updatedAt"]
  });
  return data.filter(activeResourceFilter);
}

/** Adds the item to a collection and returns how to take that addition back. */
async function addToCollection(id: IRecordId, collectionId: IRecordId) {
  const addedCount = await addDatafnRecordToCollection({
    sourceId: id,
    collectionId,
    context: collectionId.toString()
  });
  if (addedCount === 0) return;
  return async () => {
    assertDatafnMutationSucceeded(await removeFromCollection(id, collectionId));
  };
}

/** Rejects a move before sending if the account or connection has changed. */
function assertMoveConnection(runtime: NucleumDatafnRuntime) {
  if (
    get(datafnRuntime) !== runtime ||
    datafn.currentNamespace() !== runtime.namespace ||
    runtime.mode === "local-only" ||
    get(context).isInOfflineMode ||
    !datafn.sync.getStatus().online
  ) {
    throw new Error("The move requires a connection to the active account");
  }
}

/**
 * Settles older edits that could replay over the move and refreshes the local
 * copy before validating the picked collection.
 */
async function settleMoveEdits(
  runtime: NucleumDatafnRuntime,
  ids: string[]
) {
  const storage = runtime.storage;
  if (!storage) return;
  const deadline = Date.now() + 2500;
  await datafn.flushAll();
  for (;;) {
    assertMoveConnection(runtime);
    const entries = await storage.changelogList({
      includeDeferred: true,
      limit: 0xffff_ffff
    });
    const hasPendingEdits = entries.some(({ mutation, settled }) => {
      const mutationIds = Array.isArray(mutation.id) ? mutation.id : [mutation.id];
      return !settled && ids.some((id) => mutationIds.includes(id));
    });
    if (!hasPendingEdits && await pullMoveChanges(runtime)) return;
    if (Date.now() >= deadline) {
      throw new Error("Could not synchronize the latest changes before moving");
    }
    if (hasPendingEdits) await datafn.sync.schedulePush();
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Confirms that this call started and applied a pull, even if an older pull is in progress. */
async function pullMoveChanges(runtime: NucleumDatafnRuntime) {
  if (runtime.mode !== "sync") return true;
  let started = false;
  let applied = false;
  const unsubscribe = datafn.subscribe((event) => {
    if ((event.context as { phase?: string } | undefined)?.phase !== "pull") return;
    if (event.type === "sync_started") started = true;
    if (event.type === "sync_applied") applied = true;
  });
  try {
    const pull = datafn.sync.pullNow();
    const ownsPull = started;
    await pull;
    return ownsPull && applied;
  } finally {
    unsubscribe();
  }
}

/** Retries the post-commit refresh while the same runtime owns the open lists. */
async function refreshSyncedMove(
  runtime: NucleumDatafnRuntime,
  collections: IRecordId[],
  retryDelay = 100
) {
  if (get(datafnRuntime) !== runtime) return;
  try {
    if (await pullMoveChanges(runtime)) {
      if (get(datafnRuntime) === runtime) await refreshCollectionItemLists(collections);
      return;
    }
  } catch (error) {
    if (retryDelay === 100) logger.error({ at: "moveOutOfCollection.refresh", error });
  }
  setTimeout(() => {
    void refreshSyncedMove(runtime, collections, Math.min(retryDelay * 2, 2000));
  }, retryDelay);
}

/**
 * Moves both memberships on the server without staging a local mutation. The
 * destination is always written in the same transaction as the removal, so an
 * item that has just left it cannot end up in neither place.
 */
async function moveSyncedItem(
  request: ResourceMoveRequest,
  targetId: IRecordId,
  runtime: NucleumDatafnRuntime
) {
  const { item, collectionId } = request;
  const id = targetId.toString();
  const source = { id: item.id.toString(), resource: determineResourceType(item.id) };
  const unlink = {
    mutation: {
      resource: source.resource,
      version: 1,
      ...collectionUnlinkMutation(item.id, collectionId)
    }
  };
  assertMoveConnection(runtime);
  await settleMoveEdits(runtime, [source.id, id]);
  await requireMoveTarget(targetId, source.resource, runtime.namespace);
  assertMoveConnection(runtime);
  const add = {
    mutation: resolveRelationMutation({
      source,
      targetId: id,
      targetResource: Resource.collection,
      context: id
    })
  };
  assertDatafnMutationSucceeded(await datafn.transact({
    atomic: true,
    steps: [add, unlink]
  }));
  await refreshSyncedMove(runtime, [collectionId, targetId]);
}

/** Verifies that a picked destination is still active in the same account. */
async function requireMoveTarget(
  targetId: IRecordId,
  resource: Resource,
  namespace: string
) {
  const target = await datafn.collection.select(targetId.toString());
  if (
    !target ||
    target.resource !== resource ||
    !activeResourceFilter(target) ||
    datafn.currentNamespace() !== namespace
  ) {
    throw new Error("The target is no longer available");
  }
}

/** Moves both memberships atomically for synced accounts, or locally on this device. */
export async function moveOutOfCollection(
  request: ResourceMoveRequest,
  targetId: IRecordId
) {
  const { item, collectionId } = request;
  if (
    determineResourceType(targetId) !== Resource.collection ||
    collectionId.toString() === targetId.toString()
  ) {
    throw new Error("Choose another collection");
  }
  const runtime = get(datafnRuntime);
  if (!runtime) throw new Error("DataFn runtime is not initialized");
  if (account.get()?.dataMode === UserDataMode.CLOUD || runtime.mode !== "local-only") {
    return moveSyncedItem(request, targetId, runtime);
  }
  const locks = globalThis.navigator?.locks;
  if (!locks?.request) throw new Error("Moving items requires Web Locks on this device");
  await locks.request(`item-move:${runtime.namespace}:${item.id}`, () =>
    moveLocalItem(request, targetId, runtime)
  );
}

/**
 * Moves an item of a device-only account: added first, then taken out, and the
 * addition undone when that fails. Moves of one item run one at a time, so an
 * undo cannot take away what another move relies on.
 */
async function moveLocalItem(
  { item, collectionId }: ResourceMoveRequest,
  targetId: IRecordId,
  runtime: NucleumDatafnRuntime
) {
  const resource = determineResourceType(item.id);
  if (get(datafnRuntime) !== runtime) throw new Error("The active account changed");
  await requireMoveTarget(targetId, resource, runtime.namespace);
  if (get(datafnRuntime) !== runtime) throw new Error("The active account changed");
  const undo = await addToCollection(item.id, targetId);
  if (get(datafnRuntime) !== runtime) {
    throw new Error("The active account changed during the move");
  }
  try {
    const result = await removeFromCollection(item.id, collectionId);
    assertDatafnMutationSucceeded(result);
  } catch (error) {
    if (!undo || get(datafnRuntime) !== runtime) throw error;
    const memberships = await datafn
      .table(resource)
      .relation("collections")
      .query(item.id.toString(), { select: ["id"] })
      .catch(() => undefined);
    if (
      get(datafnRuntime) !== runtime ||
      !memberships?.data.some((record) => record.id === collectionId.toString())
    ) throw error;
    try {
      await undo();
    } catch (undoError) {
      throw new AggregateError(
        [error, undoError],
        "The item could not be moved and is still in the target"
      );
    }
    throw error;
  }
}
