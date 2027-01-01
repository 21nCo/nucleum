import { inspect } from 'node:util';
import type { SearchProvider } from '@datafn/server';
import { memoryAdapter } from '@superfunctions/db/adapters/memory';
import type { AuthFnSession } from 'authfn';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resolveAccountUserNamespace } from './namespace.js';
import { createSyncServer, type SyncServer } from './server.js';

const subject = { actorType: 'user', actorId: 'user:transact-search' } as const;
const session: AuthFnSession = {
  ...subject, subject, id: 'transact-search', type: 'session', methods: [], scopes: ['*']
};
const change = (name: string, value: object = {}) => ({
  resource: 'linkTag', version: 1, operation: 'insert', id: `linkTag:${name}`,
  clientId: 'nucleum-held-note', mutationId: crypto.randomUUID(), record: { label: name }, ...value
});
const steps = (...changes: object[]) => ({ atomic: true, steps: changes.map((mutation) => ({ mutation })) });
const updateIndices = vi.fn<SearchProvider['updateIndices']>();
const logError = vi.fn();

let server: SyncServer;

beforeEach(async () => {
  updateIndices.mockReset().mockResolvedValue(undefined);
  logError.mockReset();
  server = await createSyncServer({
    database: memoryAdapter({ debug: false }),
    auth: { authenticate: () => session, authorizeMutation: async () => session },
    searchProvider: { name: 'test', search: async () => [], updateIndices } as SearchProvider,
    observability: { logger: { error: logError } } as never,
    rateLimit: false
  });
});

afterEach(() => server.close());

async function transact(body: object) {
  const response = await server.router.handle(new Request('http://localhost/datafn/transact', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  }));
  return (await response.json() as { result: any }).result;
}

const indexed = () => updateIndices.mock.calls.map(([{ resource, operation, records }]) =>
  [resource, operation, records.map(({ id, label, __ns }) => [id, label, __ns])]);
const namespace = resolveAccountUserNamespace(subject.actorId);

it('indexes the stored records of a transaction and removes the deleted ones', async () => {
  expect(await transact(steps(change('first'), change('second')))).toMatchObject({ ok: true });
  expect(indexed()).toEqual([['linkTag', 'upsert', [
    ['linkTag:first', 'first', namespace], ['linkTag:second', 'second', namespace]
  ]]]);
  updateIndices.mockClear();
  const edit = change('first', { operation: 'merge', record: { label: 'edited' } });
  const removal = change('second', { operation: 'delete', record: undefined });
  expect(await transact(steps(edit, removal))).toMatchObject({ ok: true });
  expect(indexed()).toEqual([
    ['linkTag', 'upsert', [['linkTag:first', 'edited', namespace]]],
    ['linkTag', 'delete', [['linkTag:second', undefined, namespace]]]
  ]);
});

it('indexes nothing when the transaction is rolled back', async () => {
  const refused = change('missing', { operation: 'merge', if: { label: 'other' } });
  expect(await transact(steps(change('first'), refused))).toMatchObject({ ok: false });
  expect(updateIndices).not.toHaveBeenCalled();
});

it('answers that a transaction is stored when the index fails', async () => {
  updateIndices.mockRejectedValue(new Error('No index'));
  expect(await transact(steps(change('first')))).toMatchObject({ ok: true });
  expect(updateIndices).toHaveBeenCalledOnce();
});

it('logs what kind of failure the index had, without the text it quotes', async () => {
  const failure = Object.assign(new TypeError('Cannot index "made-up note text"'), { code: 'INDEX_DOWN', status: 503 });
  updateIndices.mockRejectedValue(failure);
  expect(await transact(steps(change('first')))).toMatchObject({ ok: true });
  expect(logError).toHaveBeenCalledWith(expect.stringContaining('Search index update failed'), {
    failure: { name: 'TypeError', code: 'INDEX_DOWN', status: 503 }
  });
  expect(logError.mock.calls.flat().map((part) => inspect(part)).join()).not.toContain('made-up note text');
});

it('leaves a transaction sent in process to its caller, which indexes it itself', async () => {
  const context = { request: new Request('http://localhost/v1'), session, publicLink: null } as never;
  expect(await server.executor.transact(steps(change('first')), context)).toMatchObject({ ok: true });
  expect(updateIndices).not.toHaveBeenCalled();
});
