import type { Adapter, WhereClause } from '@superfunctions/db';
import { LINK_TAG_NAMES } from '../db/sync-schema.js';
import { parseTags, type AppScopeWhere } from './app-scopes.js';

type Row = Record<string, unknown>;

/** In JSON text only an escape has a backslash, and it can spell any character of a name. */
const ESCAPE = '\\';

/**
 * True when Postgres `jsonb` can hold `value`: no stored array names text with a
 * NUL character or an unpaired surrogate, and the membership filter rejects it.
 */
function isStorableText(value: string): boolean {
  return !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value);
}

/**
 * Reads the rows of a namespace that match `where`, each call in one statement.
 * `scoped` limits reads to a namespace. A `names_any` condition, which only link
 * tags use, comes alone.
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
  const storable = names.filter(isStorableText);
  if (scoped.id === 'drizzle') {
    return read([{ field: LINK_TAG_NAMES, operator: 'json_array_contains_any', value: [...storable, ESCAPE] }]);
  }
  if (storable.length < names.length) {
    const wanted = new Set(names);
    return (await read([])).filter((row) => parseTags(row[field]).some((name) => wanted.has(name)));
  }
  return read([
    { field, operator: 'json_array_contains_any', value: storable },
    ...[...storable, ESCAPE].map((text) => ({ field, operator: 'contains', value: text, connector: 'OR' }) as const)
  ]);
}
