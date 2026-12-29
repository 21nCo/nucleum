import { memoryAdapter } from '@superfunctions/db/adapters/memory';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DISCOUNT_TIER_MODEL } from '../billing/eligibility/discount-tiers.schema.js';
import { createAccountOwnedFiles } from '../files/server.js';
import { createAccountTestHarness } from '../testing/harness.js';
import { ACCOUNT_PURGES_MODEL, createAccountPurges } from './account-purges.js';
import type { SyncServer } from './server.js';

const SETTLE_MS = 16 * 60 * 1000;

it.each(['completing', 'publishing'])('keeps a purge queued while an upload is %s', async (status) => {
  const { datafnDatabase, services } = createAccountTestHarness();
  const filesDatabase = memoryAdapter({ debug: false });
  const session = {
    model: 'uploadSessions',
    namespace: 'filefn',
    where: [{ field: 'uploadSessionId', operator: 'eq' as const, value: 'test-session' }]
  };
  await filesDatabase.create({
    model: session.model,
    namespace: session.namespace,
    data: { uploadSessionId: 'test-session', ownerId: 'user_gone', status }
  });
  let time = Date.parse('2026-12-20T12:00:00.000Z');
  const purges = createAccountPurges({
    database: async () => datafnDatabase,
    regionId: services.regionId,
    getSyncServer: services.getSyncServer,
    getFiles: async () => ({ owned: createAccountOwnedFiles(filesDatabase), fileFn: null }),
    accountExists: async () => false,
    now: () => time
  });

  await purges.enqueue('user_gone');
  expect((await purges.runDue()).waiting).toBe(1);
  time += SETTLE_MS;
  expect((await purges.runDue()).continuing).toBe(1);
  await filesDatabase.update({ ...session, data: { status: 'completed' } });
  expect((await purges.runDue()).purged).toBe(1);
  expect(await filesDatabase.findOne(session)).toBeNull();
});

describe('identity placement retirement in the account purge', () => {
  it('tombstones the placement even while the data cleanup keeps failing', async () => {
    let time = Date.parse('2026-12-20T12:00:00.000Z');
    const database = memoryAdapter({ debug: false });
    const retireIdentityPlacement = vi.fn(async () => {});
    const purges = createAccountPurges({
      database: async () => database,
      regionId: 'insouth',
      getSyncServer: async () => {
        throw new Error('sync server unavailable');
      },
      getFiles: async () => null,
      accountExists: async () => false,
      retireIdentityPlacement,
      now: () => time
    });

    await purges.enqueue('user_gone');
    expect((await purges.runDue()).waiting).toBe(1);
    expect(retireIdentityPlacement).not.toHaveBeenCalled();

    time += SETTLE_MS;
    expect((await purges.runDue()).retrying).toBe(1);
    expect(retireIdentityPlacement).toHaveBeenCalledExactlyOnceWith('user_gone');
  });
});

describe('discount tier deletion in the account purge', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** A purge queue without DataFn data or files, over an account database with two discount tiers. */
  async function createFixture(accountExists = false) {
    const clock = { time: Date.parse('2026-12-20T12:00:00.000Z') };
    const queue = memoryAdapter({ debug: false });
    const accountDatabase = memoryAdapter({ debug: false });
    const onError = vi.fn();
    for (const [userId, tier] of [['user_gone', 35], ['user_other', 50]] as const) {
      await accountDatabase.create({ model: DISCOUNT_TIER_MODEL, data: { userId, tier } });
    }
    const purges = createAccountPurges({
      database: async () => queue,
      accountDatabase,
      regionId: 'insouth',
      getSyncServer: async () => ({
        eraseNamespace: async () => ({ total: 0, pendingPlanParts: 0, pendingDirectoryTasks: 0 })
      }) as unknown as SyncServer,
      getFiles: async () => null,
      accountExists: async () => accountExists,
      onError,
      now: () => clock.time
    });
    const purge = async () => {
      await purges.enqueue('user_gone');
      expect((await purges.runDue()).waiting).toBe(1);
      clock.time += SETTLE_MS;
      return purges.runDue();
    };
    const tierHolders = async () =>
      (await accountDatabase.findMany<{ userId: string }>({ model: DISCOUNT_TIER_MODEL, where: [] }))
        .map(({ userId }) => userId);
    return { clock, queue, accountDatabase, onError, purges, purge, tierHolders };
  }

  /** A failed statement as Drizzle reports it: its parameters in the message, PostgreSQL's error as its cause. */
  function queryError(code: string): Error {
    return new Error('Failed query: delete\nparams: user_gone', { cause: Object.assign(new Error('test database error'), { code }) });
  }

  it('deletes only the row of the deleted account, and succeeds again without one', async () => {
    const { purge, tierHolders } = await createFixture();

    expect((await purge()).purged).toBe(1);
    expect(await tierHolders()).toEqual(['user_other']);

    expect((await purge()).purged).toBe(1);
    expect(await tierHolders()).toEqual(['user_other']);
  });

  it('stays queued when the delete fails and removes the row on the next run', async () => {
    const { clock, accountDatabase, purges, purge, tierHolders } = await createFixture();
    vi.spyOn(accountDatabase, 'deleteMany').mockRejectedValueOnce(queryError('42501'));

    expect((await purge()).retrying).toBe(1);
    expect(await tierHolders()).toContain('user_gone');

    clock.time += 60 * 60 * 1000;
    expect((await purges.runDue()).purged).toBe(1);
    expect(await tierHolders()).toEqual(['user_other']);
  });

  it('reports and stores a failed delete without the account', async () => {
    const { queue, accountDatabase, onError, purge } = await createFixture();
    vi.spyOn(accountDatabase, 'deleteMany').mockRejectedValueOnce(queryError('42501'));

    expect((await purge()).retrying).toBe(1);
    expect(onError).toHaveBeenCalledOnce();
    const reported = onError.mock.calls[0][0] as Error;
    expect(reported.message).toBe('The discount tier could not be deleted');
    expect(reported.cause).toBeUndefined();
    expect(reported.stack).not.toContain('user_gone');
    const [row] = await queue.findMany<{ lastError: string }>({ model: ACCOUNT_PURGES_MODEL, where: [] });
    expect(row.lastError).toBe('Error: The discount tier could not be deleted');
  });

  it.each([
    { name: 'finishes without the table', missing: true, purged: 1, locks: 0, holders: ['user_gone', 'user_other'] },
    { name: 'locks the table before it deletes the row', missing: false, purged: 1, locks: 1, holders: ['user_other'] },
    { name: 'stays queued while an import holds the table', missing: false, lockError: '55P03', purged: 0, locks: 1, holders: ['user_gone', 'user_other'] }
  ])('on PostgreSQL $name', async ({ missing, lockError, purged, locks, holders }) => {
    const { accountDatabase, purge, tierHolders } = await createFixture();
    const locked: string[] = [];
    const { transaction } = accountDatabase;
    vi.spyOn(accountDatabase, 'transaction').mockImplementation((callback) => transaction((trx) => callback({
      ...trx,
      rawSql: {
        dialect: 'postgres',
        query: async () => [{ missing }],
        execute: async (statement) => {
          if (!statement.startsWith('LOCK TABLE')) return;
          expect(await trx.findMany({ model: DISCOUNT_TIER_MODEL, where: [] })).toHaveLength(2);
          locked.push(statement);
          if (lockError) throw queryError(lockError);
        }
      }
    })));

    expect((await purge()).purged).toBe(purged);
    expect(locked).toHaveLength(locks);
    expect(await tierHolders()).toEqual(holders);
  });

  it('deletes with read committed isolation, whatever the default of the database', async () => {
    const { accountDatabase, purge } = await createFixture();
    const { capabilities, transaction: run } = accountDatabase;
    Object.assign(accountDatabase, {
      capabilities: { ...capabilities, transactions: { ...capabilities.transactions, configurableIsolation: true } }
    });
    const transaction = vi.spyOn(accountDatabase, 'transaction').mockImplementation((callback) => run(callback));

    expect((await purge()).purged).toBe(1);
    expect(transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { isolationLevel: 'read_committed' });
  });

  it('keeps the row of an account whose deletion did not go through', async () => {
    const { clock, purges, purge, tierHolders } = await createFixture(true);

    expect((await purge()).purged).toBe(0);
    clock.time += 24 * 60 * 60 * 1000;
    expect((await purges.runDue()).dropped).toBe(1);
    expect(await tierHolders()).toEqual(['user_gone', 'user_other']);
  });

  it('deletes the row from the account database of the service', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { database, datafnDatabase, services } = createAccountTestHarness();
    await database.create({ model: DISCOUNT_TIER_MODEL, data: { userId: 'user_gone', tier: 35 } });
    await createAccountPurges({
      database: async () => datafnDatabase,
      regionId: services.regionId,
      getSyncServer: services.getSyncServer,
      getFiles: async () => null,
      accountExists: async () => false
    }).enqueue('user_gone');

    expect((await services.runAccountPurges()).waiting).toBe(1);
    vi.setSystemTime(Date.now() + SETTLE_MS);
    expect((await services.runAccountPurges()).purged).toBe(1);
    expect(await database.findMany({ model: DISCOUNT_TIER_MODEL, where: [] })).toEqual([]);
  });
});
