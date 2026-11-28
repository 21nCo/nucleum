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

const PAGE_SIZE = 200;

function toIdentityCollection(record: any): IdentityCollection {
  return { id: record.id, label: record.label ?? "", avatar: record.avatar };
}

async function queryPage(
  resource: Resource,
  label: Record<string, string> | undefined,
  offset: number
) {
  const result = await datafn.table(Resource.collection).query({
    select: ["*"],
    filters: {
      resource: { $in: [resource] },
      ...(label ? { label } : {})
    },
    sort: ["-updatedAt", "id"],
    offset,
    limit: PAGE_SIZE
  });
  return (result.data ?? []) as any[];
}

/**
 * Active collections that hold `resource` items, most recently changed
 * first. With `search`, only those whose name contains it in any letter
 * case, so a name typed in the picker finds collections beyond the most
 * recent ones.
 */
export async function queryAddableCollections(
  resource: Resource,
  options: { search?: string } = {}
): Promise<IdentityCollection[]> {
  const label = options.search
    ? { $ilike: containsPattern(options.search) }
    : undefined;
  return (await queryPage(resource, label, 0))
    .filter(activeResourceFilter)
    .map(toIdentityCollection);
}

/**
 * Active collections that hold `resource` items named `name`, in any letter
 * case. The lookup pages through every name the pattern matches, since
 * LIKE's own characters in `name` widen it, until a name that is `name`
 * turns up or none are left.
 */
export async function queryCollectionsNamed(
  resource: Resource,
  name: string
): Promise<IdentityCollection[]> {
  const wanted = name.trim().toLowerCase();
  const label = { $ilike: namePattern(name) };
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await queryPage(resource, label, offset);
    const named = page
      .filter(activeResourceFilter)
      .filter((record) => (record.label ?? "").trim().toLowerCase() === wanted)
      .map(toIdentityCollection);
    if (named.length > 0 || page.length < PAGE_SIZE) return named;
  }
}
