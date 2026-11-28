import { datafn } from "@nucleum/datafn/datafn.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { activeResourceFilter } from "@nucleum/datafn/resource-filters";
import type { IdentityCollection } from "@nucleum/features/records/identity/resource-identity";

/**
 * Active collections that hold `resource` items, most recently changed
 * first. With `search`, only those whose name contains it, so a name typed
 * in the picker finds collections beyond the most recent ones.
 */
export async function queryAddableCollections(
  resource: Resource,
  search?: string
): Promise<IdentityCollection[]> {
  const result = await datafn.table(Resource.collection).query({
    select: ["*"],
    filters: {
      resource: { $in: [resource] },
      ...(search ? { label: { $contains: search } } : {})
    },
    sort: ["-updatedAt"],
    limit: 200
  });
  return (result.data ?? [])
    .filter(activeResourceFilter)
    .map((record: any) => ({
      id: record.id,
      label: record.label ?? "",
      avatar: record.avatar
    }));
}
