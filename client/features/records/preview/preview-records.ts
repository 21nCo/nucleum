import { derived, readable, type Readable } from "svelte/store";
import { toSvelteStore } from "@datafn/svelte";
import { Resource } from "@nucleum/datafn/resource.enum";
import { datafn } from "@nucleum/datafn/datafn.store";

type PreviewRecords = Record<string, Record<string, unknown>>;

const empty: Readable<PreviewRecords> = readable({});

/**
 * The records of the items a thumbnail previews, by id, with what
 * their images need: a note's file, and every record's cover.
 */
export function previewRecords(
  ids: string[]
): Readable<PreviewRecords> {
  if (ids.length === 0) return empty;
  const store = toSvelteStore<PreviewRecords>(
    datafn.recordsByIdsSignal({
      ids,
      selectByResource: {
        [Resource.node]: ["*", "file.*"],
        [Resource.collection]: ["*"],
        [Resource.objective]: ["*"],
        [Resource.space]: ["*"]
      },
      metadata: { includeTrashed: true, includeArchived: true }
    }),
    { initialData: {} }
  );
  return derived(store, (value) => value.data ?? {});
}
