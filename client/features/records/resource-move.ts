import { get } from "svelte/store";
import { generateSimpleRandomId } from "@21n/shared-utils/crypto.utils";
import { isValidString } from "@21n/shared-utils/text.utils";
import type { IAvatar } from "@21n/ui/elements/avatarPicker/avatar.type";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import {
  datafn,
  datafnRuntime,
  pullDatafnNow,
  type NucleumDatafnRuntime
} from "@nucleum/datafn/datafn.store";
import {
  addDatafnRecordToCollection,
  hasDatafnRelation,
  refreshDatafnSpacesForMove,
  resolveRelationMutation
} from "@nucleum/datafn/datafn-linking.store";
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";
import { Resource } from "@nucleum/datafn/resource.enum";
import { activeResourceFilter } from "@nucleum/datafn/resource-filters";
import { determineResourceType } from "@nucleum/datafn/resource.utils";
import { appStore } from "@nucleum/shared-state/app-context/app.store";
import { recentsStore } from "@nucleum/shared-state/resources/recent.store";
import { searchResources } from "@nucleum/shared-state/resources/resource-search";
import type { ResourceMoveRequest } from "@nucleum/shared-state/resources/resource-action-host";
import { queryLinkingSearchResults } from "@nucleum/features/memory/linking/link-search";
import { collectionItemsSignal } from "@nucleum/features/collections/collection.store";
import {
  collectionUnlinkMutation,
  removeFromCollection
} from "@nucleum/features/records/resource.actions";
import {
  ActiveSpaceStore,
  appendSpaceItems
} from "@nucleum/features/spaces/space.store";
import {
  SpaceNavItemType,
  type ISpaceNavItem
} from "@nucleum/features/spaces/space.type";
import { resolveSpaceItemResources } from "@nucleum/features/spaces/space.utils";
import account from "@nucleum/client/runtime/account/account.store";
import { UserDataMode } from "@nucleum/client/runtime/account/account.type";
import context from "@nucleum/client/runtime/context.store";
import { logger } from "@nucleum/client/runtime/logging/logger";

async function querySpaces(search: string) {
  if (!isValidString(search)) {
    return recentsStore.resolve({ type: Resource.space });
  }
  const hits = await searchResources({
    query: search,
    resources: [Resource.space]
  });
  return hits.map((hit) => hit.record);
}

/**
 * Finds where an item can move to: collections of its kind except the one it
 * is shown in, then spaces when the product's spaces hold its kind. Without
 * search text it lists the recent ones.
 */
export async function queryMoveTargets(
  search: string,
  { item, collectionId }: ResourceMoveRequest
) {
  const resource = determineResourceType(item.id);
  const isSpaceTarget = resolveSpaceItemResources(
    get(appStore).product
  ).includes(resource);
  const [collections, spaces] = await Promise.all([
    queryLinkingSearchResults(search, {
      resource: Resource.collection,
      collectionResource: [resource],
      exclude: [collectionId]
    }),
    isSpaceTarget ? querySpaces(search) : []
  ]);
  return [...collections, ...spaces].filter(activeResourceFilter);
}

/** Builds the same space entry for local and synced moves. */
function toSpaceNavItem(item: ResourceMoveRequest["item"]): ISpaceNavItem {
  return {
    id: generateSimpleRandomId(),
    type: SpaceNavItemType.RESOURCE,
    label: item.label ?? "",
    avatar: item.avatar as IAvatar | undefined,
    resourceId: item.id,
    resourceType: determineResourceType(item.id)
  };
}

/** Adds the item to a space and returns how to take that addition back. */
async function addToSpace(added: ISpaceNavItem, id: IRecordId) {
  if (!(await appendSpaceItems(id, [added], { skipIfPresent: true }))) {
    throw new Error("The item was not added to the space");
  }
  return async () => {
    if (!(await ActiveSpaceStore.resolve(id).removeAppendedItem(added.id))) {
      throw new Error("The item was not taken out of the space");
    }
  };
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
 * Waits for older local edits that could replay over this move. A held edit or
 * an unavailable server leaves the move unstarted.
 */
async function settleMoveEdits(
  runtime: NucleumDatafnRuntime,
  ids: string[],
  refreshesSpaces = false
) {
  const storage = runtime.storage;
  if (!storage) return;
  const deadline = Date.now() + 2500;
  await datafn.flushAll();
  for (;;) {
    assertMoveConnection(runtime);
    const entries = await storage.changelogList({ includeDeferred: true });
    const hasPendingEdits = entries.some(({ mutation, settled }) => {
      const mutationIds = Array.isArray(mutation.id) ? mutation.id : [mutation.id];
      return !settled && (
        (refreshesSpaces && mutation.resource === Resource.space) ||
        ids.some((id) => mutationIds.includes(id))
      );
    });
    if (!hasPendingEdits) return;
    if (Date.now() >= deadline) {
      throw new Error("Earlier edits have not been saved to the server");
    }
    await datafn.sync.schedulePush();
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Publishes committed memberships without turning refresh errors into move errors. */
async function refreshSyncedMove(
  runtime: NucleumDatafnRuntime,
  resource: Resource,
  collections: IRecordId[]
) {
  if (get(datafnRuntime) !== runtime) return;
  try {
    await pullDatafnNow();
    if (get(datafnRuntime) === runtime && runtime.mode === "sync-direct") {
      await Promise.all(collections.map((id) =>
        collectionItemsSignal(id.toString(), resource)?.refresh()
      ));
    }
  } catch (error) {
    logger.error({ at: "moveOutOfCollection.refresh", error });
  }
}

/** Moves both memberships on the server without staging a local mutation. */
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
  if (determineResourceType(targetId) === Resource.space) {
    const editIds = [source.id, id];
    await ActiveSpaceStore.resolve(targetId).appendForMove(
      toSpaceNavItem(item),
      async () => {
        await settleMoveEdits(runtime, editIds, true);
        await pullDatafnNow();
        assertMoveConnection(runtime);
        if (runtime.storage) {
          await settleMoveEdits(runtime, editIds, true);
          await refreshDatafnSpacesForMove(runtime, id);
        }
      },
      async (mutation) => {
        assertMoveConnection(runtime);
        const result = await datafn.transact({
          atomic: true,
          steps: mutation ? [{ mutation }, unlink] : [unlink]
        });
        if (
          mutation &&
          typeof result === "object" && result !== null &&
          "results" in result && Array.isArray(result.results) &&
          result.results[0]?.error?.code === "CONFLICT"
        ) return false;
        assertDatafnMutationSucceeded(result);
        await refreshSyncedMove(runtime, source.resource, [collectionId]);
        return true;
      }
    );
    return;
  }
  await settleMoveEdits(runtime, [source.id, id]);
  await pullDatafnNow();
  await requireMoveTarget(targetId, runtime.namespace);
  const existing = await hasDatafnRelation(source, "collections", id);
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
    steps: existing ? [unlink] : [add, unlink]
  }));
  await refreshSyncedMove(runtime, source.resource, [collectionId, targetId]);
}

/** Verifies that a picked destination is still active in the same account. */
async function requireMoveTarget(targetId: IRecordId, namespace: string | undefined) {
  const targetResource = determineResourceType(targetId);
  const target = await datafn.table(targetResource).select(targetId.toString());
  if (
    !target ||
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
  const runtime = get(datafnRuntime);
  if (!runtime) throw new Error("DataFn runtime is not initialized");
  if (account.get()?.dataMode === UserDataMode.CLOUD || runtime.mode !== "local-only") {
    return moveSyncedItem(request, targetId, runtime);
  }
  const namespace = datafn.currentNamespace();
  await requireMoveTarget(targetId, namespace);
  const undo =
    determineResourceType(targetId) === Resource.space
      ? await addToSpace(toSpaceNavItem(item), targetId)
      : await addToCollection(item.id, targetId);
  if (datafn.currentNamespace() !== namespace) {
    throw new Error("The active account changed during the move");
  }
  try {
    const result = await removeFromCollection(item.id, collectionId);
    assertDatafnMutationSucceeded(result);
  } catch (error) {
    if (!undo || datafn.currentNamespace() !== namespace) throw error;
    const stillInSource = await hasDatafnRelation(
      { id: item.id.toString(), resource: determineResourceType(item.id) },
      "collections",
      collectionId.toString()
    ).catch(() => false);
    if (!stillInSource || datafn.currentNamespace() !== namespace) throw error;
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
