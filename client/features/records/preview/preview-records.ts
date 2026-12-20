import { derived, readable, type Readable } from "svelte/store";
import { toSvelteStore } from "@datafn/svelte";
import { Resource } from "@nucleum/datafn/resource.enum";
import { determineResourceType } from "@nucleum/datafn/resource.utils";
import { datafn } from "@nucleum/datafn/datafn.store";

type PreviewRecords = Record<string, Record<string, unknown>>;

const empty: Readable<PreviewRecords> = readable({});

const selectByResource: Partial<Record<Resource, string[]>> = {
  [Resource.node]: ["*", "file.*"],
  [Resource.collection]: ["*"],
  [Resource.objective]: ["*"],
  [Resource.space]: ["*"]
};

/**
 * The records of the items a thumbnail previews, by id, with what
 * their images need: a note's file, and every record's cover. One table
 * query per resource, so each is released with the thumbnail.
 */
export function previewRecords(ids: string[]): Readable<PreviewRecords> {
  const idsByResource = new Map<Resource, string[]>();
  for (const id of ids) {
    const resource = determineResourceType(id);
    if (!selectByResource[resource]) continue;
    idsByResource.set(resource, [...(idsByResource.get(resource) ?? []), id]);
  }
  if (idsByResource.size === 0) return empty;
  const stores = [...idsByResource].map(([resource, resourceIds]) =>
    toSvelteStore<Record<string, unknown>[]>(
      datafn.table(resource).signal({
        filters: { id: { $in: resourceIds } },
        select: selectByResource[resource],
        limit: resourceIds.length,
        metadata: { includeTrashed: true, includeArchived: true }
      }),
      { initialData: [] }
    )
  );
  return derived(stores, (values) => {
    const records: PreviewRecords = {};
    for (const value of values) {
      for (const record of value.data ?? []) {
        if (record?.id) records[String(record.id)] = record;
      }
    }
    return records;
  });
}
