import { datafn } from "@nucleum/datafn/datafn.store";
import { Resource } from "@nucleum/datafn/resource.enum";
import { activeResourceFilter } from "@nucleum/datafn/resource-filters";
import type { IdentityCollection } from "@nucleum/features/records/identity/resource-identity";

/**
 * A LIKE pattern for `search` itself. LIKE's own wildcards and escape
 * character in it match any one character instead, which can only widen the
 * result; callers match the names themselves.
 */
function literalPattern(search: string) {
  return search.replace(/[%_\\]/g, "_");
}

/** A case-insensitive LIKE pattern for names containing `search`. */
export function containsPattern(search: string) {
  return `%${literalPattern(search)}%`;
}

/** A case-insensitive LIKE pattern for names that are `name`. */
export function namePattern(name: string) {
  return literalPattern(name);
}

/**
 * Active collections that hold `resource` items, most recently changed
 * first. With `search`, only those whose name contains it in any letter
 * case, so a name typed in the picker finds collections beyond the most
 * recent ones; with `name`, only those named it, to tell whether a name is
 * taken.
 */
export async function queryAddableCollections(
  resource: Resource,
  options: { search?: string; name?: string } = {}
): Promise<IdentityCollection[]> {
  const label = options.name
    ? { $ilike: namePattern(options.name) }
    : options.search
      ? { $ilike: containsPattern(options.search) }
      : undefined;
  const result = await datafn.table(Resource.collection).query({
    select: ["*"],
    filters: {
      resource: { $in: [resource] },
      ...(label ? { label } : {})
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
