import { memoryAdapter } from '@superfunctions/db/adapters/memory';
import type { AuthFnSession } from 'authfn';
import { afterEach, expect, it, vi } from 'vitest';
import { createSyncServer, type SyncServer } from './server.js';

const subject = { actorType: 'user', actorId: 'user:late-change' } as const;
const session: AuthFnSession = {
  ...subject, subject, id: 'late-change', type: 'session', methods: [], scopes: ['*']
};
const change = (mutationId: string, label: string) => ({
  resource: 'linkTag', version: 1, operation: 'merge', id: 'linkTag:late',
  clientId: 'late-device', mutationId, record: { label }
});

let server: SyncServer;

const start = (database: ReturnType<typeof memoryAdapter>) => createSyncServer({
  database,
  auth: { authenticate: () => session, authorizeMutation: async () => session },
  rateLimit: false
});

async function push(mutation: ReturnType<typeof change>) {
  const response = await server.router.handle(new Request('http://localhost/datafn/push', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clientId: mutation.clientId, mutations: [mutation] })
  }));
  expect(await response.json()).toMatchObject({ result: { applied: [mutation.mutationId] } });
}

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await server.close();
});

it.each([
  { again: 'a day later', at: '2027-01-11T12:00:00Z' },
  { again: 'after January 15, 2027', at: '2027-01-15T00:00:01Z' },
  { again: 'almost 30 days later', at: '2027-02-09T11:59:00Z' }
])('stores a change once when it is sent again $again', async ({ at }) => {
  vi.stubEnv('DATAFN_LEGACY_RECEIPT_TRANSITION_UNTIL', '');
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-10T12:00:00Z') });
  const database = memoryAdapter({ debug: false });
  const first = change('late-first', 'First');
  server = await start(database);
  await push(first);
  await push(change('late-second', 'Second'));
  const stored = () => Promise.all(
    ['__datafn_changes', '__datafn_idempotency', 'linkTag'].map((table) => database.internal.findMany(table, []))
  );
  const before = await stored();
  expect(before[0]).toHaveLength(2);
  await server.close();

  vi.setSystemTime(new Date(at));
  server = await start(database);
  await push(first);
  expect(await stored()).toEqual(before);

  await push(change('late-third', 'Third'));
  expect((await stored())[0]).toHaveLength(3);
});
