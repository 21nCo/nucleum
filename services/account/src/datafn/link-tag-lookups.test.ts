import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nucleumDatafnSchema } from '@nucleum/schema/datafn';
import { createAccountTestHarness } from '../testing/harness.js';
import { ACCOUNT_TEST_ORIGIN, createAppKey, expectPostOk, postJson, signUpAccount } from '../testing/interface-requests.js';
import { bulkLinkRows, linkRow } from '../testing/link-rows.js';
import { authorizeAppScopes, filterScopedResponseBody, type AppScopeStore, type AppScopeWhere } from './app-scopes.js';

type Row = Record<string, unknown>;

const memotron = new Set(['memotron'] as const);
const seededLinks = [
  linkRow('node:a', 'node:b', ['linkTag:memo', 'linkTag:shared']),
  linkRow('objective:a', 'objective:b', ['linkTag:point', 'linkTag:shared']),
  linkRow('node:a', 'objective:a', ['linkTag:cross'])
];

function matches(row: Row, { field, operator, value }: AppScopeWhere): boolean {
  const stored = row[field];
  if (operator === 'eq') return stored === value;
  const values = value as unknown[];
  return operator === 'in'
    ? values.includes(stored)
    : Array.isArray(stored) && stored.some((entry) => values.includes(entry));
}

/** A store over the seeded and bulk links that records every read and the rows it returned. */
function countingStore() {
  const links: Row[] = [...seededLinks, ...bulkLinkRows()];
  const reads: { model: string; where: readonly AppScopeWhere[]; rows: Row[] }[] = [];
  const store: AppScopeStore = {
    findMany: async (model, where) => {
      const rows = model === 'record_links'
        ? links.filter((row) => where.every((clause) => matches(row, clause)))
        : [];
      reads.push({ model, where, rows });
      return rows;
    }
  };
  return { store, reads };
}

function tagLookup(...tags: string[]) {
  return [{ field: 'tags', operator: 'json_array_contains_any', value: tags }];
}

function push(store: AppScopeStore, ...mutations: Row[]) {
  return authorizeAppScopes({
    access: { read: memotron, write: memotron },
    action: 'push',
    payload: { mutations },
    schema: nucleumDatafnSchema,
    store
  });
}

function renameTag(id: string): Row {
  return { resource: 'linkTag', operation: 'merge', id, record: { label: 'Renamed' } };
}

function relateTags(...tagLists: unknown[]): Row {
  return {
    resource: 'node',
    operation: 'relate',
    id: 'node:a',
    relations: { links: tagLists.map((tags, index) => ({ $ref: `node:to-${index}`, linkType: 'direct', tags })) }
  };
}

function filterTags(store: AppScopeStore, ids: string[]) {
  return filterScopedResponseBody(
    'query',
    { resource: 'linkTag', version: 1 },
    { ok: true, result: { data: ids.map((id) => ({ id })) } },
    memotron,
    store,
    nucleumDatafnSchema
  );
}

describe('link tag lookups in a namespace with thousands of links', () => {
  it.each([
    ['linkTag:memo', true, 1],
    ['linkTag:unused', true, 0],
    ['linkTag:shared', false, 2],
    ['linkTag:point', false, 1],
    ['linkTag:cross', false, 1]
  ])('decides a write of %s (%s) from the links that name it', async (id, allowed, rowCount) => {
    const { store, reads } = countingStore();
    expect(await push(store, renameTag(id))).toBe(allowed);
    expect(reads.map(({ model, where }) => ({ model, where }))).toEqual([
      { model: 'record_links', where: tagLookup(id) }
    ]);
    expect(reads[0].rows).toHaveLength(rowCount);
    expect(reads[0].rows.every((row) => (row.tags as string[]).includes(id))).toBe(true);
  });

  it('filters read link tags with one lookup of the tags in the answer', async () => {
    const { store, reads } = countingStore();
    const tags = ['linkTag:memo', 'linkTag:shared', 'linkTag:point', 'linkTag:cross', 'linkTag:unused'];
    expect(await filterTags(store, tags)).toEqual({
      ok: true,
      result: { data: [{ id: 'linkTag:memo' }, { id: 'linkTag:shared' }] }
    });
    expect(reads).toEqual([{ model: 'record_links', where: tagLookup(...tags), rows: seededLinks }]);
  });

  it('checks the tags of every link in a relation with one lookup', async () => {
    const { store, reads } = countingStore();
    expect(await push(store, relateTags(['linkTag:memo'], undefined, ['linkTag:shared', 'linkTag:new']))).toBe(true);
    expect(reads.map(({ where }) => where)).toEqual([tagLookup('linkTag:memo', 'linkTag:shared', 'linkTag:new')]);
  });

  it.each([
    ['a tag only another app uses', [['linkTag:memo'], ['linkTag:point']]],
    ['tags that are not a list', [['linkTag:memo'], 'linkTag:memo']],
    ['a tag that is not text', [['linkTag:memo', 3]]]
  ])('refuses a relation whose later link carries %s', async (_, tagLists) => {
    expect(await push(countingStore().store, relateTags(...tagLists))).toBe(false);
  });

  it('checks a relation whose tag list is longer than a call can take as arguments', async () => {
    const tags = Array.from({ length: 200_000 }, () => 'linkTag:new');
    const findMany = vi.fn(async () => []);
    expect(await push({ findMany }, relateTags(tags))).toBe(true);
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('looks each tag up once in a request', async () => {
    const { store, reads } = countingStore();
    expect(await push(
      store,
      renameTag('linkTag:memo'),
      relateTags(['linkTag:memo', 'linkTag:new']),
      renameTag('linkTag:new')
    )).toBe(true);
    expect(reads.map(({ where }) => where)).toEqual([tagLookup('linkTag:memo'), tagLookup('linkTag:new')]);
  });

  it('reads no links when nothing names a tag, or only text no link can store', async () => {
    const { store, reads } = countingStore();
    expect(await push(store, relateTags(undefined, null, []))).toBe(true);
    expect(await filterTags(store, [])).toEqual({ ok: true, result: { data: [] } });
    expect(await filterTags(store, ['linkTag:\0', 'linkTag:\uD800'])).toEqual({ ok: true, result: { data: [] } });
    expect(reads).toEqual([]);
  });
});

describe('link tag lookups through the account routes', () => {
  const harness = createAccountTestHarness({ enableRateLimit: false });
  const handle = (request: Request) => harness.app.fetch(request);
  const spyOnReads = () => vi.spyOn(harness.datafnDatabase, 'findMany');
  const spaceId = 'space:tags';
  let sequence = 0;
  let writer: { authorization: string };
  let findMany: ReturnType<typeof spyOnReads>;

  const mutation = (resource: string, operation: string, id: string, extra: Row) => ({
    resource, version: 1, operation, id, ...extra, clientId: 'link-tag-test', mutationId: `link-tag-test-${sequence += 1}`
  });

  /** The link reads since the test began, with the tags each asked for and the rows it got. */
  async function linkReads() {
    const calls = findMany.mock.calls
      .map(([params], index) => ({ params, result: findMany.mock.results[index].value as Promise<Row[]> }))
      .filter(({ params }) => params.model === 'record_links');
    return Promise.all(calls.map(async ({ params, result }) => ({
      tags: params.where?.find(({ field }) => field === 'tags')?.value,
      ids: (await result).map((row) => row.id)
    })));
  }

  beforeAll(async () => {
    const owner = await signUpAccount(handle, 'link-tags@example.test');
    writer = await createAppKey(handle, owner, ['memotron:read', 'memotron:write']);
    const tagItem = (name: string) => ({
      id: `item-${name}`, type: 'resource', resourceType: 'linkTag', resourceId: `linkTag:${name}`, label: name
    });
    await expectPostOk(await postJson(handle, '/datafn/mutation', owner, [
      ...['a', 'b'].map((name) => mutation('node', 'insert', `node:${name}`, { record: { label: name, contentType: 'text' } })),
      ...['a', 'b'].map((name) =>
        mutation('objective', 'insert', `objective:${name}`, { record: { label: name, type: 'goal', status: 'active' } })),
      ...['memo', 'point'].map((name) => mutation('linkTag', 'insert', `linkTag:${name}`, { record: { label: name } })),
      mutation('space', 'insert', spaceId, {
        record: { label: 'Tags', view: 'sidenav', items: [tagItem('memo'), tagItem('point')] }
      }),
      mutation('node', 'relate', 'node:a', {
        relations: { links: [{ $ref: 'node:b', linkType: 'direct', tags: ['linkTag:memo'] }] }
      }),
      mutation('objective', 'relate', 'objective:a', {
        relations: { links: [{ $ref: 'objective:b', linkType: 'direct', tags: ['linkTag:point'] }] }
      })
    ]));
    const [link] = await harness.datafnDatabase.findMany<Row>({ model: 'record_links', where: [] });
    await harness.datafnDatabase.createMany({
      model: 'record_links',
      data: bulkLinkRows().map((row) => ({ ...row, __ns: link.__ns }))
    });
  });

  beforeEach(() => {
    findMany = spyOnReads();
  });

  afterEach(() => {
    findMany.mockRestore();
  });

  afterAll(() => harness.services.close());

  it('answers a v1 space update from the links of its tags alone', async () => {
    const response = await handle(new Request(`${ACCOUNT_TEST_ORIGIN}/v1/memotron/spaces/${spaceId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', ...writer },
      body: JSON.stringify({ isStarred: true })
    }));
    expect(response.status, await response.clone().text()).toBe(200);
    const space = await response.json() as { items: Row[] };
    expect(space.items.map((item) => item.id)).toEqual(['item-memo']);
    const reads = await linkReads();
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) {
      expect(read.tags).toEqual(['linkTag:memo', 'linkTag:point']);
      expect([...read.ids].sort()).toEqual([
        'node:a:node:b:linkType=direct', 'objective:a:objective:b:linkType=direct'
      ]);
    }
  });

  it('authorizes a DataFn tag write from the links of that tag alone', async () => {
    await expectPostOk(await postJson(handle, '/datafn/mutation', writer,
      mutation('linkTag', 'merge', 'linkTag:memo', { record: { label: 'Renamed' } })));
    expect(await linkReads()).toEqual([{ tags: ['linkTag:memo'], ids: ['node:a:node:b:linkType=direct'] }]);
    const denied = await postJson(handle, '/datafn/mutation', writer,
      mutation('linkTag', 'merge', 'linkTag:point', { record: { label: 'Hijacked' } }));
    expect(denied.status).toBe(403);
  });
});
