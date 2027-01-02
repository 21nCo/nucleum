import { memoryAdapter } from '@superfunctions/db/adapters/memory';
import type { AuthFnSession } from 'authfn';
import { afterEach, expect, it } from 'vitest';
import { createSyncServer, type SyncServer } from './server.js';

const subject = { actorType: 'user', actorId: 'user:refused-paste' } as const;
const session: AuthFnSession = {
  ...subject, subject, id: 'refused-paste', type: 'session', methods: [], scopes: ['*']
};
const change = (name: string, value: object) => ({
  resource: 'linkTag', version: 1, operation: 'insert', id: `linkTag:${name}`,
  clientId: 'nucleum-held-note', mutationId: `paste-${name}`, record: { label: name }, ...value
});

let server: SyncServer;

async function post(endpoint: string, body: unknown) {
  const response = await server.router.handle(new Request(`http://localhost/datafn/${endpoint}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  }));
  return (await response.json() as { result: any }).result;
}

afterEach(() => server.close());

it('judges the steps of a refused paste again when they are sent on their own with the same ids', async () => {
  server = await createSyncServer({
    database: memoryAdapter({ debug: false }),
    auth: { authenticate: () => session, authorizeMutation: async () => session },
    rateLimit: false
  });
  const labels = async () => (await post('query', { resource: 'linkTag', version: 1, select: ['id', 'label'] }))
    .data.map(({ label }: { label: string }) => label).sort();
  expect(await post('mutation', [change('order', { mutationId: 'before' })])).toMatchObject([{ ok: true }]);

  const lines = [change('first', {}), change('second', {})];
  const order = change('order', { operation: 'merge', record: { label: 'new' }, if: { label: 'other' } });
  const refused = await post('transact', { atomic: true, steps: [...lines, order].map((mutation) => ({ mutation })) });
  expect(refused.ok).toBe(false);
  expect(refused.results.at(-1).errors[0]).toMatchObject({ code: 'CONFLICT', path: 'if' });
  expect(await labels()).toEqual(['order']);

  const separate = await post('mutation', [...lines, order]);
  expect(separate.map(({ ok }: { ok: boolean }) => ok)).toEqual([true, true, false]);
  expect(await labels()).toEqual(['first', 'order', 'second']);

  const again = await post('mutation', lines);
  expect(again.map(({ ok, deduped }: { ok: boolean; deduped: boolean }) => [ok, deduped])).toEqual([[true, true], [true, true]]);
});

it('names a resource without returning its records when it is pulled after the last change', async () => {
  server = await createSyncServer({
    database: memoryAdapter({ debug: false }),
    auth: { authenticate: () => session, authorizeMutation: async () => session },
    rateLimit: false
  });
  expect(await post('mutation', [change('first', {})])).toMatchObject([{ ok: true }]);
  const pull = (linkTag: string) => post('pull', { clientId: 'nucleum-held-note', cursors: { linkTag }, limit: 1 });
  expect((await pull('0')).records.linkTag).toHaveLength(1);
  expect((await pull('2147483647')).records).toEqual({ linkTag: [] });
});
