import { get } from "svelte/store";
import { generateSimpleRandomId } from "@21n/shared-utils/crypto.utils";
import { isValidString } from "@21n/shared-utils/text.utils";
import type { IAvatar } from "@21n/ui/elements/avatarPicker/avatar.type";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { datafn, datafnRuntime } from "@nucleum/datafn/datafn.store";
import {
  addDatafnRecordToCollection,
  hasDatafnRelation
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
import { removeFromCollection } from "@nucleum/features/records/resource.actions";
import {
  ActiveSpaceStore,
  appendSpaceItems
} from "@nucleum/features/spaces/space.store";
import {
  SpaceNavItemType,
  type ISpaceNavItem
} from "@nucleum/features/spaces/space.type";
import { resolveSpaceItemResources } from "@nucleum/features/spaces/space.utils";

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

/** Adds the item to a space and returns how to take that addition back. */
async function addToSpace(item: ResourceMoveRequest["item"], id: IRecordId) {
  const added: ISpaceNavItem = {
    id: generateSimpleRandomId(),
    type: SpaceNavItemType.RESOURCE,
    label: item.label ?? "",
    avatar: item.avatar as IAvatar | undefined,
    resourceId: item.id,
    resourceType: determineResourceType(item.id)
  };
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
    context: collectionId.toString(),
    localFirst: true
  });
  if (addedCount === 0) return;
  return async () => {
    assertDatafnMutationSucceeded(await removeFromCollection(id, collectionId));
  };
}

/** A lost remote response can leave a write running even while a read succeeds. */
function isDirectRemovalRejection(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    error.code.startsWith("DFQL_")
  );
}

/**
 * Moves an item from the collection it is shown in to another collection or a
 * space. It joins the target first, then undoes a new addition only after
 * confirming the item is still in the source and the unlink cannot commit later.
 */
export async function moveOutOfCollection(
  { item, collectionId }: ResourceMoveRequest,
  targetId: IRecordId
) {
  const namespace = datafn.currentNamespace();
  const isDirect = get(datafnRuntime)?.mode === "sync-direct";
  const targetResource = determineResourceType(targetId);
  const target = await datafn.table(targetResource).select(targetId.toString());
  if (
    !target ||
    !activeResourceFilter(target) ||
    datafn.currentNamespace() !== namespace
  ) {
    throw new Error("The target is no longer available");
  }
  const undo =
    targetResource === Resource.space
      ? await addToSpace(item, targetId)
      : await addToCollection(item.id, targetId);
  if (datafn.currentNamespace() !== namespace) {
    throw new Error("The active account changed during the move");
  }
  let sourceResponded = false;
  try {
    const result = await removeFromCollection(item.id, collectionId);
    sourceResponded = true;
    assertDatafnMutationSucceeded(result);
  } catch (error) {
    if (!undo || datafn.currentNamespace() !== namespace) throw error;
    if (isDirect && !sourceResponded && !isDirectRemovalRejection(error)) {
      throw error;
    }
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
