import { datafn } from "@nucleum/datafn/datafn.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { activeResourceFilter } from "@nucleum/datafn/resource-filters";
import type { IdentityCollection } from "@nucleum/features/records/identity/resource-identity";

/**
 * A case-insensitive LIKE pattern for names containing `search`. LIKE's own
 * wildcards and escape character in it match any one character instead,
 * which can only widen the result; callers match the names themselves.
 */
export function containsPattern(search: string) {
  return `%${search.replace(/[%_\\]/g, "_")}%`;
}

/**
 * Active collections that hold `resource` items, most recently changed
 * first. With `search`, only those whose name contains it in any letter
 * case, so a name typed in the picker finds collections beyond the most
 * recent ones.
 */
export async function queryAddableCollections(
  resource: Resource,
  search?: string
): Promise<IdentityCollection[]> {
  const result = await datafn.table(Resource.collection).query({
    select: ["*"],
    filters: {
      resource: { $in: [resource] },
      ...(search ? { label: { $ilike: containsPattern(search) } } : {})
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
