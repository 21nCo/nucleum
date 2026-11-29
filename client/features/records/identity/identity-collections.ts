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

/** Most pages of names the exact-name lookup reads before it gives up. */
export const NAMED_LOOKUP_PAGE_LIMIT = 5;

/** Thrown when too many names contain the one looked up to tell if it is taken. */
export class CollectionNameUndecidedError extends Error {
  constructor() {
    super("Too many collection names contain this one to check it");
    this.name = "CollectionNameUndecidedError";
  }
}

/**
 * Active collections that hold `resource` items named `name`, in any letter
 * case and ignoring spaces around the saved name. The lookup pages through
 * the names containing it (LIKE's own characters in `name` widen that) until
 * a name that is `name` turns up or none are left. It reads at most
 * NAMED_LOOKUP_PAGE_LIMIT pages and then throws CollectionNameUndecidedError,
 * as a short name can be part of very many others.
 */
export async function queryCollectionsNamed(
  resource: Resource,
  name: string
): Promise<IdentityCollection[]> {
  const wanted = name.trim().toLowerCase();
  const label = { $ilike: containsPattern(name.trim()) };
  for (let pageIndex = 0; pageIndex < NAMED_LOOKUP_PAGE_LIMIT; pageIndex++) {
    const page = await queryPage(resource, label, pageIndex * PAGE_SIZE);
    const named = page
      .filter(activeResourceFilter)
      .filter((record) => (record.label ?? "").trim().toLowerCase() === wanted)
      .map(toIdentityCollection);
    if (named.length > 0 || page.length < PAGE_SIZE) return named;
  }
  throw new CollectionNameUndecidedError();
}
