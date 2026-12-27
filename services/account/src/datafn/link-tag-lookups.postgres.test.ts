import { fileURLToPath } from 'node:url';
import { wrapWithRowLevelNamespace } from '@superfunctions/db';
import { nucleumDatafnSchema } from '@nucleum/schema/datafn';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createNodeSyncDatabase } from '../db/datafn-node.js';
import { startDisposablePostgres, type DisposablePostgres } from '../testing/disposable-postgres.js';
import { bulkLinkRows, escapedJsonText, linkRow } from '../testing/link-rows.js';
import { storedTagForms } from '../testing/stored-tag-forms.js';
import { findScopedRows } from './scope-reads.js';
import { authorizeAppScopes, filterScopedResponseBody, parseTags, type AppScopeStore } from './app-scopes.js';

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
  const scoped = wrapWithRowLevelNamespace(adapter, { enabled: true, columnName: '__ns', mandatory: true });
  const rowCounts: number[] = [];
  try {
    await check({
      sql,
      insert: async (rows, owner = namespace) => {
        for (let from = 0; from < rows.length; from += 5_000) {
          const data = rows.slice(from, from + 5_000).map((row) => ({ ...row, __ns: owner }));
          await adapter.createMany({ model: 'record_links', data });
        }
      },
      upgrade: () => apply(indexMigration),
      store: {
        findMany: async (model, where) => {
          const rows = await findScopedRows(scoped, model, where, namespace);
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
      ...Array.from({ length: 1_000 }, (_, index) => [
        linkRow(`node:untagged-${index}`, 'node:b', []),
        linkRow(`node:text-${index}`, 'node:b', `["linkTag:other-${index}", "linkTag:other"]`),
        linkRow(`node:prefix-${index}`, 'node:b', `["linkTag:memo-${index}"]`),
        linkRow(`node:escaped-${index}`, 'node:b', `[${escapedJsonText(`linkTag:other-${index}`)}, "\\"\\u0000\\ud800"]`)
      ]).flat(),
      linkRow('objective:escaped', 'objective:b', `[${escapedJsonText('linkTag:escaped')}]`),
      linkRow('objective:nul', 'objective:b', '["linkTag:nul-\\u0000"]'),
      linkRow('objective:pair', 'objective:b', '["\\ud83d\\ude00", "\\ud83d", "linkTag:\\uD83D\\uDE00"]'),
      linkRow('objective:text', 'objective:b', ' [ "linkTag:text", "linkTag:unasked" ]'),
      ...bulkLinkRows()
    ];
    await insert(links);
    await insert([linkRow('node:a', 'node:b', ['linkTag:point'])], 'user:test-other-account');
    upgrade();
    sql('ANALYZE record_links');
    expect(sql('SELECT count(*) FROM record_links')).toBe(String(links.length + 1));

    /** How often the index served a query, once the server has counted this connection's reads. */
    const scans = () => sql("SELECT idx_scan FROM pg_stat_user_indexes WHERE indexrelname = 'record_links_tags_idx'");
    expect(scans()).toBe('0');
    expect(await readableTags(store, ['memo', 'shared', 'point', 'bulk-7', 'unused', 'text']))
      .toEqual(['memo', 'shared', 'bulk-7']);
    expect(rowCounts).toEqual([4]);
    await vi.waitFor(() => expect(scans()).toBe('1'), { timeout: 15_000, interval: 250 });
    for (const tag of ['escaped', 'nul-\0', '\u{1f600}']) expect(await mayRename(store, tag), tag).toBe(false);
    expect(await mayRename(store, 'half-\ud800')).toBe(true);
    expect(rowCounts).toEqual([4, 1, 1, 1, 0]);
  }), 60_000);

it('stores long text of escapes without reading it again for each one', () =>
  withLinkDatabase('link_tag_long', async ({ sql, insert, upgrade }) => {
    upgrade();
    const long = ['\\ud800', '\\udc00', '\\ud83d\\ude00', '\\u0000', '\\"', '\\x', '[', '"'].map((part) => part.repeat(100_000));
    const texts = long.flatMap((text) => [`["${text}"]`, `"${text}"`, JSON.stringify(`["${text}"]`)]);
    await insert(texts.map((text, index) => linkRow(`node:${index}`, 'node:b', text)));
    expect(sql('SELECT count(*) FROM record_links')).toBe(String(texts.length));
  }), 30_000);

/** One link of each app per `prefix`, its tags stored as JSON text, some of which a `jsonb` array cannot hold. */
function textLinks(prefix: string) {
  return [
    linkRow(`node:${prefix}`, 'node:b', `["linkTag:${prefix}-memo"]`),
    linkRow(`objective:${prefix}`, 'objective:b', `["linkTag:${prefix}-point"]`),
    linkRow(`objective:${prefix}-escaped`, 'objective:b', `["\\"\\n", "linkTag:${prefix}-\\u0065scaped"]`),
    linkRow(`objective:${prefix}-odd`, 'objective:b', `["\\u0000", 1e999999, "\\ud800", null, "linkTag:${prefix}-odd"]`)
  ];
}

it('counts link tags stored as JSON text and leaves every stored value as it was', () =>
  withLinkDatabase('link_tag_text', async ({ sql, insert, upgrade, store }) => {
    const storedTags = () => sql('SELECT "in", tags FROM record_links ORDER BY "in"').split('\n');
    const others = ['linkTag:plain', '{"linkTag:plain":true}', '"[]"', '\\', '\t\u0001"\n', '', [], ['\\'], 7, false, null];
    await insert([
      ...textLinks('old'),
      ...others.map((tags, index) => linkRow(`objective:other-${index}`, 'objective:b', tags)),
      ...bulkLinkRows()
    ]);
    const before = storedTags();
    upgrade();
    expect(storedTags()).toEqual(before);

    await insert(textLinks('new'));
    const after = storedTags();
    expect(after).toHaveLength(before.length + 4);
    for (const { in: from, tags } of textLinks('new')) expect(after).toContain(`${from}|${JSON.stringify(tags)}`);

    const inGrant = ['old-memo', 'new-memo'];
    const outOfGrant = ['old-point', 'old-escaped', 'old-odd', 'new-point', 'new-escaped', 'new-odd'];
    expect(await readableTags(store, [...inGrant, ...outOfGrant, 'plain'])).toEqual(inGrant);
    for (const tag of [...inGrant, 'plain']) expect(await mayRename(store, tag), tag).toBe(true);
    for (const tag of outOfGrant) expect(await mayRename(store, tag), tag).toBe(false);
  }), 60_000);

it('denies a tag write when a JSON string holding the text of a list has its only use outside the grant', () =>
  withLinkDatabase('link_tag_quoted', async ({ insert, upgrade, store, rowCounts }) => {
    const quoted = {
      plain: JSON.stringify('["linkTag:plain"]'),
      spaced: ` \t\r\n${JSON.stringify(' [ "linkTag:other", "linkTag:spaced" ] ')}\n`,
      escaped: escapedJsonText(`[${escapedJsonText('linkTag:escaped')}]`),
      'pair-\u{1f600}': '"[\\"linkTag:pair-\\ud83d\\\\ude00\\"]"',
      'nul-\0': '"[\\"linkTag:nul-\\\\u0000\\"]"',
      'half-\ud800': '"[\\"linkTag:half-\\ud800\\"]"'
    };
    const tags = Object.keys(quoted);
    await insert([
      ...Object.values(quoted).map((text, index) => linkRow(`objective:${index}`, 'objective:b', text)),
      linkRow('node:memo', 'node:b', JSON.stringify('["linkTag:memo"]')),
      linkRow('objective:deeper', 'objective:b', JSON.stringify(JSON.stringify('["linkTag:deeper"]'))),
      ...Array.from({ length: 1_000 }, (_, index) =>
        linkRow(`node:quoted-${index}`, 'node:b', JSON.stringify(`["linkTag:plain-${index}", "linkTag:unrelated"]`))),
      ...bulkLinkRows()
    ]);
    upgrade();
    for (const tag of tags) expect(await mayRename(store, tag), tag).toBe(false);
    expect(rowCounts).toEqual(tags.map(() => 1));
    expect(await readableTags(store, ['memo', 'deeper', 'plain'])).toEqual(['memo']);
    expect(await mayRename(store, 'deeper')).toBe(true);
  }), 60_000);

it('finds every tag that the service reads from any stored form', () =>
  withLinkDatabase('link_tag_forms', async ({ insert, upgrade, store }) => {
    const forms = storedTagForms(4_000);
    await insert(forms.map(({ tags }, index) => linkRow(`node:${index}`, 'node:b', tags)));
    upgrade();
    const linksByTag = new Map<string, Set<unknown>>();
    const namingByDepth = [0, 0, 0, 0, 0];
    const links = await store.findMany('record_links', []);
    expect(links).toHaveLength(forms.length);
    for (const link of links) {
      const names = parseTags(link.tags);
      if (names.length > 0) namingByDepth[forms[Number(String(link.in).slice('node:'.length))].depth] += 1;
      for (const name of names) linksByTag.set(name, (linksByTag.get(name) ?? new Set()).add(link.in));
    }
    expect(namingByDepth.map((count) => count > 300)).toEqual([true, true, true, false, false]);
    expect(namingByDepth.slice(3)).toEqual([0, 0]);

    const missed: unknown[] = [];
    for (const [name, expected] of linksByTag) {
      const found = await store.findMany('record_links', [{ field: 'tags', operator: 'names_any', value: [name] }]);
      const ids = new Set(found.map((link) => link.in));
      missed.push(...[...expected].filter((id) => !ids.has(id)).map((id) => ({ name, id })));
    }
    expect(missed).toEqual([]);
  }), 60_000);
