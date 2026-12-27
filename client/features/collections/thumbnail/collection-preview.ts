import { derived, readable, type Readable } from "svelte/store";
import { toSvelteStore } from "@datafn/svelte";
import { Resource } from "@nucleum/datafn/resource.enum";
import { datafn } from "@nucleum/datafn/datafn.store";
import { datafnHeavyComputedSignalOptions } from "@nucleum/datafn/signalCache";
import { signalWhileVisible } from "@nucleum/shell/topNav/contextZone/visible-signal";
import {
  previewItemFromRecord,
  resolvePreviewImage,
  type PreviewImages,
  type PreviewItem
} from "@nucleum/features/records/preview/record-preview.utils";

/** What a collection thumbnail shows of the collection's items. */
export type CollectionPreview = {
  items: PreviewItem[];
  images: PreviewImages;
  /** The items are still loading; nothing is known about them yet. */
  isLoading: boolean;
  /** The last load failed, so an empty list says nothing about the items. */
  isFailed: boolean;
};

const empty: Readable<CollectionPreview> = readable({
  items: [],
  images: {},
  isLoading: false,
  isFailed: false
});

const selectByResource: Partial<Record<Resource, string[]>> = {
  [Resource.node]: ["*", "file.*"],
  [Resource.objective]: ["*"]
};

const readResourcesByResource: Partial<Record<Resource, Resource[]>> = {
  [Resource.node]: [Resource.node, Resource.file],
  [Resource.objective]: [Resource.objective]
};

/**
 * The most recently changed items of a collection, at most `limit`, with
 * their images. Collections of other resources preview nothing. The items are
 * not re-read while `isVisible` is false.
 */
export function collectionPreview(
  collectionId: string | undefined,
  isVisible: Readable<boolean>,
  resource: Resource = Resource.node,
  limit = 4
): Readable<CollectionPreview> {
  const select = selectByResource[resource];
  if (!collectionId || !select) return empty;
  const query = {
    filters: {
      collections: { $any: { id: collectionId } },
      isArchived: { $ne: true },
      trashedAt: { $is_null: true },
      isAncestorInactive: { $ne: true }
    },
    sort: ["-updatedAt"],
    limit,
    select
  };
  const signal = signalWhileVisible<any>(
    () =>
      resource === Resource.objective
        ? datafn.objective.signal(query, datafnHeavyComputedSignalOptions)
        : datafn.node.signal(query, datafnHeavyComputedSignalOptions),
    { isVisible, resources: readResourcesByResource[resource] ?? [resource] }
  );
  const store = toSvelteStore(signal, { initialData: [] });
  return derived(store, (value) => {
    const records = ((value.data ?? []) as unknown as Record<string, unknown>[]).slice(0, limit);
    const items = records.map((record) => previewItemFromRecord(record, resource));
    const images: PreviewImages = {};
    records.forEach((record, index) => {
      images[items[index].id] = resolvePreviewImage(record);
    });
    return {
      items,
      images,
      isLoading: Boolean(value.loading),
      isFailed: Boolean(value.error)
    };
  });
}
