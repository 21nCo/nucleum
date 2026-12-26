import { fileURLToPath } from 'node:url';
import { nucleumDatafnSchema } from '@nucleum/schema/datafn';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createNodeSyncDatabase } from '../db/datafn-node.js';
import { startDisposablePostgres, type DisposablePostgres } from '../testing/disposable-postgres.js';
import { bulkLinkRows, linkRow } from '../testing/link-rows.js';
import { filterScopedResponseBody } from './app-scopes.js';

const namespace = 'user:test-link-tags';
const migrations = readMigrationFiles({
  migrationsFolder: fileURLToPath(new URL('../../drizzle/datafn', import.meta.url))
});
const indexMigration = migrations.findIndex(({ sql }) => sql.join('\n').includes('"record_links_tags_idx"'));
let postgres: DisposablePostgres;

beforeAll(async () => {
  postgres = await startDisposablePostgres();
}, 60_000);

afterAll(() => postgres?.stop());

it('serves link tag lookups from the tag index after an upgrade that keeps existing links', async () => {
  const name = 'link_tags';
  const apply = (from: number, to?: number) => {
    for (const migration of migrations.slice(from, to)) postgres.sql(name, migration.sql.join('\n'));
  };
  postgres.sql('postgres', `CREATE DATABASE ${name}`);
  expect(indexMigration).toBeGreaterThan(0);
  apply(0, indexMigration);
  const database = createNodeSyncDatabase(postgres.url(name));
  try {
    const links = [
      linkRow('node:a', 'node:b', ['linkTag:memo', 'linkTag:shared']),
      linkRow('objective:a', 'objective:b', ['linkTag:point', 'linkTag:shared']),
      linkRow('node:c', 'node:d', { 'linkTag:point': true }),
      linkRow('node:e', 'node:f', null),
      ...bulkLinkRows()
    ];
    await database.adapter.createMany({
      model: 'record_links', data: links.map((row) => ({ ...row, __ns: namespace }))
    });
    await database.adapter.createMany({
      model: 'record_links',
      data: [{ ...linkRow('node:a', 'node:b', ['linkTag:point']), __ns: 'user:test-other-account' }]
    });
    apply(indexMigration);
    postgres.sql(name, 'ANALYZE record_links');
    expect(postgres.sql(name, 'SELECT count(*) FROM record_links')).toBe(String(links.length + 1));

    const plan = postgres.sql(name, `EXPLAIN SELECT * FROM record_links WHERE __ns = '${namespace}'
      AND (jsonb_typeof(tags) = 'array' AND tags ?| '{"linkTag:memo","linkTag:point"}'::text[])`);
    expect(plan).toContain('record_links_tags_idx');

    const rowCounts: number[] = [];
    const filtered = await filterScopedResponseBody(
      'query',
      { resource: 'linkTag', version: 1 },
      { ok: true, result: { data: ['memo', 'shared', 'point', 'bulk-7', 'unused'].map((tag) => ({ id: `linkTag:${tag}` })) } },
      new Set(['memotron'] as const),
      {
        findMany: async (model, where) => {
          const rows = await database.adapter.findMany<Record<string, unknown>>({
            model, where: [{ field: '__ns', operator: 'eq', value: namespace }, ...where]
          });
          rowCounts.push(rows.length);
          return rows;
        }
      },
      nucleumDatafnSchema
    );
    expect(filtered).toEqual({
      ok: true,
      result: { data: ['memo', 'shared', 'bulk-7'].map((tag) => ({ id: `linkTag:${tag}` })) }
    });
    expect(rowCounts).toEqual([3]);
  } finally {
    await database.close();
  }
}, 60_000);
