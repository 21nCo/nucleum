import type { Adapter, WhereClause } from '@superfunctions/db';
import { LINK_TAG_NAMES } from '../db/sync-schema.js';
import { parseTags, type AppScopeWhere } from './app-scopes.js';

type Row = Record<string, unknown>;

/**
 * A name as the tag index holds it: Postgres `jsonb` has no NUL character and no
 * unpaired surrogate, so U+FFFD stands for both.
 */
function indexedName(name: string): string {
  return name.replace(/\0|[\uD800-\uDFFF]/gu, '\uFFFD');
}

/**
 * Value of an `in` filter on a stored list. The memory store asks the value
 * itself whether it includes what a row holds, so rows that name none of
 * `names` are never returned.
 */
function listsNaming(names: readonly string[]): string[] {
  const wanted = new Set(names);
  return Object.assign([...names], {
    includes: (stored: unknown) => parseTags(stored).some((name) => wanted.has(name))
  });
}

/**
 * Reads the rows of a namespace that match `where`, each call in one statement.
 * `scoped` limits reads to a namespace. A `names_any` condition, which only link
 * tags use, comes alone and throws for a store other than Drizzle and memory:
 * a filter that finds no links there would make a tag look unused.
 */
export async function findScopedRows(
  scoped: Pick<Adapter, 'id' | 'findMany'>,
  model: string,
  where: readonly AppScopeWhere[],
  namespace: string
): Promise<Row[]> {
  const read = (clauses: WhereClause[]) => scoped.findMany<Row>({ model, where: clauses, namespace });
  const [clause] = where;
  if (clause?.operator !== 'names_any') {
    return read(where.map(({ field, operator, value }) => ({ field, operator, value }) as WhereClause));
  }
  if (where.length > 1) throw new Error('A names_any condition cannot be combined with others');
  const { field, value: names } = clause;
  switch (scoped.id) {
    case 'drizzle':
      return read([{ field: LINK_TAG_NAMES, operator: 'json_array_contains_any', value: names.map(indexedName) }]);
    case 'memory':
      return read([{ field, operator: 'in', value: listsNaming(names) }]);
    default:
      throw new Error(`Link tags cannot be looked up in the store ${scoped.id}`);
  }
}
