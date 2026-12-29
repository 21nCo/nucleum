import { memoryAdapter } from '@superfunctions/db/adapters/memory';
import { expect, it, vi } from 'vitest';
import { createSyncServer, type KvIdentityCheck } from './server.js';

it('repeats the KV identity check until it passes, then shares the result', async () => {
  const query = vi.fn().mockResolvedValueOnce([{ verified: 1 }]).mockResolvedValue([{ verified: 2 }]);
  const database = Object.assign(memoryAdapter({ debug: false }), {
    id: 'drizzle',
    rawSql: { dialect: 'postgres', query }
  });
  const open = async (kvIdentity?: KvIdentityCheck) => {
    const auth = { authenticate: vi.fn(), authorizeMutation: vi.fn() };
    await (await createSyncServer({ auth, database, rateLimit: false, kvIdentity })).close();
    return query.mock.calls.length;
  };
  const shared: KvIdentityCheck = {};

  expect([await open(shared), await open(shared), await open(shared)]).toEqual([1, 2, 2]);
  expect([await open(), await open()]).toEqual([3, 4]);
});
