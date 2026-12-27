import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { nucleumDatafnSchema } from '@nucleum/schema/datafn';
import { createAccountTestHarness } from '../testing/harness.js';
import { ACCOUNT_TEST_ORIGIN, createAppKey, expectPostOk, postJson, signUpAccount } from '../testing/interface-requests.js';
import { bulkLinkRows, escapedJsonText, linkRow } from '../testing/link-rows.js';
import { authorizeAppScopes, filterScopedResponseBody, parseTags, type AppScopeStore, type AppScopeWhere } from './app-scopes.js';
import { findScopedRows } from './scope-reads.js';

type Row = Record<string, unknown>;

const memotron = new Set(['memotron'] as const);
const seededLinks = [
  linkRow('node:a', 'node:b', ['linkTag:memo', 'linkTag:shared']),
  linkRow('objective:a', 'objective:b', ['linkTag:point', 'linkTag:shared']),
  linkRow('node:a', 'objective:a', ['linkTag:cross'])
];

/** Links that name no tag any test asks for: untagged, holding no list, or tagged in JSON text or with characters `jsonb` lacks. */
const unrelatedLinks = Array.from({ length: 1_000 }, (_, index) => [
  linkRow(`node:untagged-${index}`, 'node:b', []),
  linkRow(`node:text-${index}`, 'node:b', `["linkTag:other-${index}", "linkTag:other"]`),
  linkRow(`node:prefix-${index}`, 'node:b', `["linkTag:memo-${index}", "linkTag:text-${index}"]`),
  linkRow(`node:escaped-${index}`, 'node:b', `[${escapedJsonText(`linkTag:other-${index}`)}, "\\"\\u0000\\ud800"]`),
  linkRow(`node:memory-${index}`, 'node:b', [`linkTag:nul-\0${index}`, `linkTag:half-\ud800${index}`]),
  linkRow(`node:none-${index}`, 'node:b', null)
]).flat();

function matches(row: Row, clause: AppScopeWhere): boolean {
  const stored = row[clause.field];
  if (clause.operator !== 'names_any') {
    return clause.operator === 'eq' ? stored === clause.value : (clause.value as unknown[]).includes(stored);
  }
  return parseTags(stored).some((name) => clause.value.includes(name));
}

/** A store over the seeded, bulk, unrelated and `extra` links that records every read and the rows it returned. */
function countingStore(...extra: Row[]) {
  const links: Row[] = [...seededLinks, ...bulkLinkRows(), ...unrelatedLinks, ...extra];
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
  return [{ field: 'tags', operator: 'names_any', value: tags }];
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
    expect(reads).toEqual([
      { model: 'record_links', where: tagLookup(...tags), rows: seededLinks }
    ]);
  });

  it('checks the tags of every link in a relation with one lookup', async () => {
    const { store, reads } = countingStore();
    expect(await push(store, relateTags(['linkTag:memo'], undefined, ['linkTag:shared', 'linkTag:new']))).toBe(true);
    expect(reads.map(({ where }) => where)).toEqual([
      tagLookup('linkTag:memo', 'linkTag:shared', 'linkTag:new')
    ]);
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
    expect(reads.map(({ where }) => where)).toEqual([tagLookup('linkTag:memo', 'linkTag:new')]);
  });

  it.each([
    ['push of two tag writes', 'push', { mutations: [renameTag('linkTag:one'), renameTag('linkTag:two')] }],
    ['list of two tag writes', 'mutation', [renameTag('linkTag:one'), renameTag('linkTag:two')]],
    ['transaction of a link and a tag write', 'transact', {
      steps: [{ mutation: relateTags(['linkTag:one']) }, { mutation: renameTag('linkTag:two') }]
    }],
    ['push of a space item and a tag write', 'push', {
      mutations: [
        { resource: 'space', operation: 'insert', id: 'space:s', record: {
          items: [{ id: 'item', type: 'resource', resourceType: 'linkTag', resourceId: 'linkTag:one' }]
        } },
        renameTag('linkTag:two')
      ]
    }]
  ] as const)('denies a %s while a link of another app moves between their tags', async (_, action, payload) => {
    const lookups: AppScopeWhere[] = [];
    const store: AppScopeStore = {
      findMany: async (model, where) => {
        if (model !== 'record_links') return [];
        lookups.push(...where);
        const moving = linkRow('objective:a', 'objective:b', [lookups.length === 1 ? 'linkTag:two' : 'linkTag:one']);
        return [moving].filter((row) => where.every((clause) => matches(row, clause)));
      }
    };
    const access = { read: memotron, write: memotron };
    expect(await authorizeAppScopes({ access, action, payload, schema: nucleumDatafnSchema, store })).toBe(false);
    expect(lookups).toEqual(tagLookup('linkTag:one', 'linkTag:two'));
  });

  it('counts tags stored as JSON text, also those an array cannot hold', async () => {
    const deep = `${'['.repeat(5_000)}${']'.repeat(5_000)}`;
    const { store, reads } = countingStore(
      linkRow('node:text', 'node:b', ' ["linkTag:text-memo"]'),
      linkRow('objective:text', 'objective:b', `["\\u0000", 1e999999, ${deep}, "linkTag:text-point", "linkTag:\\ud800"]`),
      linkRow('objective:plain', 'objective:b', 'linkTag:plain'),
      linkRow('objective:object', 'objective:b', { 'linkTag:plain': true }),
      linkRow('objective:none', 'objective:b', null)
    );
    expect(await filterTags(store, ['linkTag:text-memo', 'linkTag:text-point', 'linkTag:plain'])).toEqual({
      ok: true, result: { data: [{ id: 'linkTag:text-memo' }] }
    });
    expect(reads.map(({ rows }) => rows.map((row) => row.in))).toEqual([['node:text', 'objective:text']]);
    for (const [id, allowed] of [
      ['linkTag:text-memo', true], ['linkTag:plain', true], ['linkTag:text-point', false], ['linkTag:\ud800', false]
    ] as const) {
      expect(await push(store, renameTag(id)), id).toBe(allowed);
    }
  });

  it('reads no links when nothing names a tag', async () => {
    const { store, reads } = countingStore();
    expect(await push(store, relateTags(undefined, null, []))).toBe(true);
    expect(await filterTags(store, [])).toEqual({ ok: true, result: { data: [] } });
    expect(reads).toEqual([]);
  });

  it('refuses a tag write in a store whose tag filter is not known', async () => {
    const findMany = vi.fn(async () => []);
    const store: AppScopeStore = {
      findMany: (model, where) => findScopedRows({ id: 'unknown', findMany }, model, where, 'test-namespace')
    };
    await expect(push(store, renameTag('linkTag:point'))).rejects.toThrow('cannot be looked up in the store unknown');
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe('link tag lookups through the account routes', () => {
  const harness = createAccountTestHarness({ enableRateLimit: false });
  const handle = (request: Request) => harness.app.fetch(request);
  const spyOnReads = () => vi.spyOn(harness.datafnDatabase, 'findMany');
  const spaceId = 'space:tags';
  let sequence = 0;
  let owner: Awaited<ReturnType<typeof signUpAccount>>;
  let writer: { authorization: string };
  let findMany: ReturnType<typeof spyOnReads>;

  const mutation = (resource: string, operation: string, id: string, extra: Row) => ({
    resource, version: 1, operation, id, ...extra, clientId: 'link-tag-test', mutationId: `link-tag-test-${sequence += 1}`
  });

  /** The link reads by tag since the test began, with the tags each asked for and the rows it got. */
  async function linkReads() {
    const calls = findMany.mock.calls
      .map(([params], index) => ({ params, result: findMany.mock.results[index].value as Promise<Row[]> }))
      .filter(({ params }) => params.model === 'record_links');
    const reads = await Promise.all(calls.map(async ({ params, result }) => ({
      filter: params.where?.find(({ field }) => field === 'tags'),
      ids: (await result).map((row) => row.id)
    })));
    return reads.map(({ filter, ids }) => ({ tags: filter ? Array.from(filter.value as string[]) : undefined, ids }));
  }

  beforeAll(async () => {
    owner = await signUpAccount(handle, 'link-tags@example.test');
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
      data: [...bulkLinkRows(), ...unrelatedLinks].map((row) => ({ ...row, __ns: link.__ns }))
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

  it('protects a tag that a full-access caller stored on a link as JSON text', async () => {
    await expectPostOk(await postJson(handle, '/datafn/mutation', owner, [
      mutation('linkTag', 'insert', 'linkTag:text', { record: { label: 'Text' } }),
      mutation('objective', 'relate', 'objective:b', {
        relations: { links: [{ $ref: 'objective:a', linkType: 'direct', tags: '["linkTag:text"]' }] }
      })
    ]));
    const stored = await harness.datafnDatabase.findMany<Row>({
      model: 'record_links', where: [{ field: 'in', operator: 'eq', value: 'objective:b' }]
    });
    expect(stored.map(({ tags }) => tags)).toEqual(['["linkTag:text"]']);
    const denied = await postJson(handle, '/datafn/mutation', writer,
      mutation('linkTag', 'merge', 'linkTag:text', { record: { label: 'Hijacked' } }));
    expect(denied.status).toBe(403);
    expect((await linkReads()).at(-1)).toEqual({ tags: ['linkTag:text'], ids: ['objective:b:objective:a:linkType=direct'] });
  });

  it.each([
    ['a NUL character', 'linkTag:nul-\0'],
    ['an unpaired surrogate', 'linkTag:half-\ud800']
  ])('protects a tag whose id has %s, which only the memory store can hold in an array', async (_, tag) => {
    const [link] = await harness.datafnDatabase.findMany<Row>({ model: 'record_links', where: [] });
    await harness.datafnDatabase.createMany({
      model: 'record_links',
      data: [{ ...linkRow(`objective:${tag}`, 'objective:b', [tag]), __ns: link.__ns }]
    });
    const denied = await postJson(handle, '/datafn/mutation', writer,
      mutation('linkTag', 'merge', tag, { record: { label: 'Hijacked' } }));
    expect(denied.status).toBe(403);
    expect((await linkReads()).at(-1)).toEqual({ tags: [tag], ids: [`objective:${tag}:objective:b:linkType=direct`] });
  });
});
