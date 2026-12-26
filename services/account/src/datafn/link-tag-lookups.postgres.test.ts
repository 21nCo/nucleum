import { fileURLToPath } from 'node:url';
import { nucleumDatafnSchema } from '@nucleum/schema/datafn';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createNodeSyncDatabase } from '../db/datafn-node.js';
import { startDisposablePostgres, type DisposablePostgres } from '../testing/disposable-postgres.js';
import { bulkLinkRows, linkRow } from '../testing/link-rows.js';
import { authorizeAppScopes, filterScopedResponseBody, type AppScopeStore } from './app-scopes.js';

const namespace = 'user:test-link-tags';
const memotron = new Set(['memotron'] as const);
const migrations = readMigrationFiles({
  migrationsFolder: fileURLToPath(new URL('../../drizzle/datafn', import.meta.url))
});
const indexMigration = migrations.findIndex(({ sql }) => sql.join('\n').includes('"record_links_tags_idx"'));
let postgres: DisposablePostgres;

beforeAll(async () => {
  postgres = await startDisposablePostgres();
}, 60_000);

afterAll(() => postgres?.stop());

/** Runs `check` on a new database that holds every migration before the tag index one. */
async function withLinkDatabase(
  name: string,
  check: (input: {
    sql(input: string): string;
    insert(rows: Record<string, unknown>[], owner?: string): Promise<unknown>;
    upgrade(): void;
    store: AppScopeStore;
    rowCounts: number[];
  }) => Promise<void>
) {
  const sql = (input: string) => postgres.sql(name, input);
  const apply = (from: number, to?: number) => {
    for (const migration of migrations.slice(from, to)) sql(migration.sql.join('\n'));
  };
  postgres.sql('postgres', `CREATE DATABASE ${name}`);
  expect(indexMigration).toBeGreaterThan(0);
  apply(0, indexMigration);
  const { adapter, close } = createNodeSyncDatabase(postgres.url(name));
  const rowCounts: number[] = [];
  try {
    await check({
      sql,
      insert: (rows, owner = namespace) =>
        adapter.createMany({ model: 'record_links', data: rows.map((row) => ({ ...row, __ns: owner })) }),
      upgrade: () => apply(indexMigration),
      store: {
        findMany: async (model, where) => {
          const rows = await adapter.findMany<Record<string, unknown>>({
            model, where: [{ field: '__ns', operator: 'eq', value: namespace }, ...where]
          });
          rowCounts.push(rows.length);
          return rows;
        }
      },
      rowCounts
    });
  } finally {
    await close();
  }
}

/** The link tags among `tags` that a Memotron token may read. */
async function readableTags(store: AppScopeStore, tags: string[]) {
  const body = await filterScopedResponseBody(
    'query',
    { resource: 'linkTag', version: 1 },
    { ok: true, result: { data: tags.map((tag) => ({ id: `linkTag:${tag}` })) } },
    memotron,
    store,
    nucleumDatafnSchema
  ) as { result: { data: { id: string }[] } };
  return body.result.data.map(({ id }) => id.replace('linkTag:', ''));
}

/** Whether a Memotron token may rename a link tag. */
function mayRename(store: AppScopeStore, tag: string) {
  return authorizeAppScopes({
    access: { read: memotron, write: memotron },
    action: 'push',
    payload: { mutations: [{ resource: 'linkTag', operation: 'merge', id: `linkTag:${tag}`, record: { label: 'Renamed' } }] },
    schema: nucleumDatafnSchema,
    store
  });
}

it('serves link tag lookups from the tag index after an upgrade that keeps existing links', () =>
  withLinkDatabase('link_tags', async ({ sql, insert, upgrade, store, rowCounts }) => {
    const links = [
      linkRow('node:a', 'node:b', ['linkTag:memo', 'linkTag:shared']),
      linkRow('objective:a', 'objective:b', ['linkTag:point', 'linkTag:shared']),
      linkRow('node:c', 'node:d', { 'linkTag:point': true }),
      linkRow('node:e', 'node:f', null),
      ...bulkLinkRows()
    ];
    await insert(links);
    await insert([linkRow('node:a', 'node:b', ['linkTag:point'])], 'user:test-other-account');
    upgrade();
    sql('ANALYZE record_links');
    expect(sql('SELECT count(*) FROM record_links')).toBe(String(links.length + 1));

    const plan = sql(`EXPLAIN SELECT * FROM record_links WHERE __ns = '${namespace}'
      AND (jsonb_typeof(tags) = 'array' AND tags ?| '{"linkTag:memo","linkTag:point"}'::text[])`);
    expect(plan).toContain('record_links_tags_idx');

    expect(await readableTags(store, ['memo', 'shared', 'point', 'bulk-7', 'unused'])).toEqual(['memo', 'shared', 'bulk-7']);
    expect(rowCounts).toEqual([3]);
  }), 60_000);

/** One link of each app per `prefix`, its tags stored as JSON text, some of which `jsonb` cannot hold. */
function textLinks(prefix: string) {
  return [
    linkRow(`node:${prefix}`, 'node:b', `["linkTag:${prefix}-memo"]`),
    linkRow(`objective:${prefix}`, 'objective:b', `["linkTag:${prefix}-point"]`),
    linkRow(`objective:${prefix}-odd`, 'objective:b', `["\\u0000", 1e999999, "\\ud800", null, "linkTag:${prefix}-odd"]`)
  ];
}

it('counts link tags stored as JSON text, written before or after the upgrade', () =>
  withLinkDatabase('link_tag_text', async ({ sql, insert, upgrade, store }) => {
    const typesOf = (ids: string) =>
      sql(`SELECT DISTINCT jsonb_typeof(tags) FROM record_links WHERE "in" LIKE '${ids}' ORDER BY 1`);
    const opaque = ['linkTag:plain', '{"linkTag:plain":true}', '"[]"'];
    await insert([
      ...textLinks('old'),
      ...opaque.map((tags, index) => linkRow(`node:opaque-${index}`, 'node:b', tags))
    ]);
    expect(typesOf('%:old%')).toBe('string');
    upgrade();
    await insert([...textLinks('new'), linkRow('objective:later', 'objective:b', ['linkTag:before'])]);
    sql(`UPDATE record_links SET tags = to_jsonb('["linkTag:later-point"]'::text) WHERE "in" = 'objective:later'`);

    expect(typesOf('%:old%')).toBe('array');
    expect(typesOf('%:new%')).toBe('array');
    expect(typesOf('objective:later')).toBe('array');
    expect(sql(`SELECT tags #>> '{}' FROM record_links WHERE "in" LIKE 'node:opaque-%' ORDER BY "in"`).split('\n'))
      .toEqual(opaque);
    const inGrant = ['old-memo', 'new-memo'];
    const outOfGrant = ['old-point', 'old-odd', 'new-point', 'new-odd', 'later-point'];
    expect(await readableTags(store, [...inGrant, ...outOfGrant])).toEqual(inGrant);
    for (const tag of inGrant) expect(await mayRename(store, tag), tag).toBe(true);
    for (const tag of outOfGrant) expect(await mayRename(store, tag), tag).toBe(false);
  }), 60_000);
