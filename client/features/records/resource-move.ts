import { get } from "svelte/store";
import { generateSimpleRandomId } from "@21n/shared-utils/crypto.utils";
import { isValidString } from "@21n/shared-utils/text.utils";
import type { IAvatar } from "@21n/ui/elements/avatarPicker/avatar.type";
import type { IRecordId } from "@nucleum/schema/legacy/data.type";
import { datafn } from "@nucleum/datafn/datafn.store";
import { addDatafnRecordToCollection } from "@nucleum/datafn/datafn-linking.store";
import { assertDatafnMutationSucceeded } from "@nucleum/datafn/mutation.utils";
import { Resource } from "@nucleum/datafn/resource.enum";
import { activeResourceFilter } from "@nucleum/datafn/resource-filters";
import { determineResourceType } from "@nucleum/datafn/resource.utils";
import { appStore } from "@nucleum/shared-state/app-context/app.store";
import { recentsStore } from "@nucleum/shared-state/resources/recent.store";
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
import {
  findItem,
  resolveSpaceItemResources
} from "@nucleum/features/spaces/space.utils";

async function querySpaces(search: string) {
  if (!isValidString(search)) {
    return recentsStore.resolve({ type: Resource.space });
  }
  const result = await datafn.search({
    query: search,
    resources: [Resource.space],
    limit: 20,
    limitPerResource: 20,
    source: "auto",
    prefix: true,
    fuzzy: 0.2
  });
  return (result.results ?? []).map((entry: any) => entry.data);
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
  if (!(await appendSpaceItems(id, [added]))) {
    throw new Error("The item was not added to the space");
  }
  return async () => {
    const space = ActiveSpaceStore.resolve(id);
    if (!space.hasLoadedItems()) {
      await space.init(undefined, { isRecordedInRecents: false });
    }
    if (!space.hasLoadedItems()) throw new Error("The space was not loaded");
    if (!findItem(space.readItems(), added.id)) return;
    if (!(await space.deleteNavItem(added.id))) {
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
  return async () => {
    if (addedCount === 0) return;
    assertDatafnMutationSucceeded(await removeFromCollection(id, collectionId));
  };
}

/**
 * Moves an item from the collection it is shown in to another collection or a
 * space. It joins the target first, so a failure never loses it: when leaving
 * the collection fails, a new addition is taken back, and one that was there
 * before stays. Rejects when the item did not move.
 */
export async function moveOutOfCollection(
  { item, collectionId }: ResourceMoveRequest,
  targetId: IRecordId
) {
  const targetResource = determineResourceType(targetId);
  const target = await datafn.table(targetResource).select(targetId.toString());
  if (!target || !activeResourceFilter(target)) {
    throw new Error("The target is no longer available");
  }
  const undo =
    targetResource === Resource.space
      ? await addToSpace(item, targetId)
      : await addToCollection(item.id, targetId);
  try {
    assertDatafnMutationSucceeded(
      await removeFromCollection(item.id, collectionId)
    );
  } catch (error) {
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
