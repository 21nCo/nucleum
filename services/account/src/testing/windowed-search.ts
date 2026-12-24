import assert from 'node:assert/strict';
import { kvId } from '@datafn/core';
import { createAppKey, expectPostOk, kvMergeMutation, postJson } from './interface-requests.js';

const marker = 'windowed-search';
const clientId = `test-${marker}`;
const hour = 3_600_000;
const insideAt = 1_700_000_000_000;
const outsideAt = insideAt + 24 * hour;
const ids = {
  note: `node:${marker}`,
  inside: `task:${marker}-inside`,
  outside: `task:${marker}-outside`,
  kv: kvId(marker)
};

function windowAround(at: number) {
  return { field: 'dateUnix', storage: 'unix-ms', range: { start: at - hour, end: at + hour } };
}

function sortIds(values: string[]) {
  return [...values].sort((a, b) => {
    if (a < b) return -1;
    return a > b ? 1 : 0;
  });
}

const filters = { task: { isChecked: { eq: false } } };
const cases = [
  { name: 'filtered task', search: { filters, temporal: windowAround(insideAt) }, expected: [ids.note, ids.inside] },
  {
    name: 'caller window for the task',
    search: { filters, temporal: windowAround(insideAt), temporalByResource: { task: windowAround(outsideAt) } },
    expected: [ids.note, ids.outside]
  },
  {
    name: 'caller window for another resource',
    search: { filters, temporal: windowAround(insideAt), temporalByResource: { event: windowAround(insideAt) } },
    expected: [ids.note, ids.inside]
  }
];

/**
 * Seeds matching records and a KV row, then checks that a Nucleum API key with
 * a time window and no named resources finds what the cookie session finds,
 * apart from KV. `handleAuth` issues the keys when `handle` serves only DataFn.
 */
export async function assertWindowedSearchMatchesCookie(
  handle: Parameters<typeof postJson>[0],
  owner: HeadersInit,
  handleAuth = handle
) {
  const insert = (resource: string, id: string, record: object) => ({
    resource, version: 1, operation: 'insert', id, record: { label: marker, ...record }, clientId, mutationId: `test-${id}`
  });
  await expectPostOk(await postJson(handle, '/datafn/mutation', owner, [
    insert('node', ids.note, { contentType: 'SIMPLE_TEXT' }),
    insert('task', ids.inside, { dateUnix: insideAt, isChecked: false }),
    insert('task', ids.outside, { dateUnix: outsideAt, isChecked: false }),
    kvMergeMutation(marker, { setting: marker }, clientId, 'test-windowed-kv')
  ]));
  const find = async (headers: HeadersInit, search: object) => {
    const response = await postJson(handle, '/datafn/search', headers, { query: marker, ...search });
    await expectPostOk(response);
    const { result } = await response.json() as { result: { results: { id: string }[] } };
    return sortIds(result.results.map(({ id }) => id));
  };
  for (const scope of ['nucleum:read', 'nucleum:*']) {
    const headers = await createAppKey(handleAuth, owner, [scope]);
    for (const { name, search, expected } of cases) {
      assert.deepEqual(await find(headers, search), sortIds(expected), `${scope}: ${name}`);
      assert.deepEqual(await find(owner, search), sortIds([...expected, ids.kv]), `cookie: ${name}`);
    }
  }
}
