import { createHash } from 'node:crypto';
import type { ConditionalKVStoreAdapter } from '@superfunctions/db';
import { retireAuthFnCredentialPlacement } from 'authfn/core/credential-placement-lifecycle';
import { memoryAdapter } from '@superfunctions/db/adapters/memory';
import { describe, expect, it } from 'vitest';
import { ACCOUNT_AUTH_NAMESPACE } from '../auth/constants.js';
import { createInMemoryRegionLookupStore } from '../testing/memory-lookup.js';
import { backfillAccountPlacements } from './backfill.js';
import {
  createAccountCredentialPlacementIndex,
  createAccountPlacementDirectory,
  identityKeyForUserId
} from './placements.js';

function sha256Hex(label: string): string {
  return createHash('sha256').update(label).digest('hex');
}

/** The shared in-memory lookup store, with write counting, key snapshots and hooks around `setIfAbsent`. */
function createInspectableLookupStore(
  onBeforeSetIfAbsent?: (key: string) => Promise<void> | void
) {
  const inner = createInMemoryRegionLookupStore();
  const keys = new Set<string>();
  let writeCount = 0;
  const recordWrite = (key: string) => {
    writeCount += 1;
    keys.add(key);
  };
  const store: ConditionalKVStoreAdapter = {
    get: (key) => inner.get(key),
    async set(input) {
      recordWrite(input.key);
      await inner.set(input);
    },
    async setIfAbsent(input) {
      await onBeforeSetIfAbsent?.(input.key);
      const result = await inner.setIfAbsent(input);
      if (result.inserted) recordWrite(input.key);
      return result;
    },
    async compareAndSet(input) {
      const result = await inner.compareAndSet!(input);
      if (result.updated) recordWrite(input.key);
      return result;
    },
    async delete(key) {
      recordWrite(key);
      await inner.delete(key);
    }
  };
  return {
    store,
    snapshot: async () =>
      Object.fromEntries(
        await Promise.all([...keys].sort().map(async (key) => [key, await inner.get(key)] as const))
      ),
    writes: () => writeCount,
    resetWrites: () => {
      writeCount = 0;
    }
  };
}

async function seedRegionDatabase(
  database: ReturnType<typeof memoryAdapter>,
  now: Date
) {
  const futureExpiry = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  const pastExpiry = new Date(now.getTime() - 60 * 60 * 1000);

  await database.create({
    model: 'users',
    namespace: ACCOUNT_AUTH_NAMESPACE,
    data: {
      id: 'user_a',
      primaryEmail: 'alice@example.test',
      emailVerifiedAt: now,
      metadata: null,
      createdAt: now,
      updatedAt: now
    }
  });
  await database.create({
    model: 'region_profiles',
    namespace: ACCOUNT_AUTH_NAMESPACE,
    data: {
      id: 'region_a',
      userId: 'user_a',
      regionId: 'useast',
      authority: 'https://account-useast.example.test',
      domain: '.example.test',
      createdAt: now,
      updatedAt: now
    }
  });
  await database.create({
    model: 'users',
    namespace: ACCOUNT_AUTH_NAMESPACE,
    data: {
      id: 'user_b',
      primaryEmail: 'bob@example.test',
      emailVerifiedAt: now,
      metadata: null,
      createdAt: now,
      updatedAt: now
    }
  });

  const liveHash = sha256Hex('fixture-live-token-hash-seed');
  const nonExpiringHash = sha256Hex('fixture-non-expiring-token-hash-seed');
  const revokedHash = sha256Hex('fixture-revoked-token-hash-seed');
  const expiredHash = sha256Hex('fixture-expired-token-hash-seed');

  await database.create({
    model: 'api_keys',
    namespace: ACCOUNT_AUTH_NAMESPACE,
    data: {
      id: 'key_1_live',
      userId: 'user_a',
      name: 'live-key',
      secretHash: liveHash,
      scopes: ['nucleum:read'],
      metadata: null,
      expiresAt: futureExpiry,
      revokedAt: null,
      lastUsedAt: null,
      createdAt: now,
      updatedAt: now
    }
  });
  await database.create({
    model: 'api_keys',
    namespace: ACCOUNT_AUTH_NAMESPACE,
    data: {
      id: 'key_2_no_expiry',
      userId: 'user_b',
      name: 'legacy-key',
      secretHash: nonExpiringHash,
      scopes: ['nucleum:read'],
      metadata: null,
      expiresAt: null,
      revokedAt: null,
      lastUsedAt: null,
      createdAt: now,
      updatedAt: now
    }
  });
  await database.create({
    model: 'api_keys',
    namespace: ACCOUNT_AUTH_NAMESPACE,
    data: {
      id: 'key_3_revoked',
      userId: 'user_a',
      name: 'revoked-key',
      secretHash: revokedHash,
      scopes: ['nucleum:read'],
      metadata: null,
      expiresAt: futureExpiry,
      revokedAt: now,
      lastUsedAt: null,
      createdAt: now,
      updatedAt: now
    }
  });
  await database.create({
    model: 'api_keys',
    namespace: ACCOUNT_AUTH_NAMESPACE,
    data: {
      id: 'key_4_expired',
      userId: 'user_b',
      name: 'expired-key',
      secretHash: expiredHash,
      scopes: ['nucleum:read'],
      metadata: null,
      expiresAt: pastExpiry,
      revokedAt: null,
      lastUsedAt: null,
      createdAt: now,
      updatedAt: now
    }
  });

  return {
    futureExpiry,
    liveHash,
    nonExpiringHash,
    revokedHash,
    expiredHash
  };
}

describe('backfillAccountPlacements', () => {
  it('writes placements for users and live tokens, fences revoked tokens, skips expired tokens, and changes nothing on rerun', async () => {
    const fixedNow = new Date('2026-12-20T12:00:00.000Z');
    const database = memoryAdapter({ debug: false });
    const fixture = await seedRegionDatabase(database, fixedNow);
    const lookup = createInspectableLookupStore();

    const first = await backfillAccountPlacements({
      database,
      lookupStore: lookup.store,
      regionId: 'insouth',
      namespace: ACCOUNT_AUTH_NAMESPACE,
      now: () => fixedNow,
      pageSize: 1
    });

    expect(first).toEqual({
      regionId: 'insouth',
      identities: {
        inserted: 2,
        unchanged: 0,
        conflicts: 0,
        retired: 0
      },
      credentials: {
        indexed: 2,
        unchanged: 0,
        retired: 1,
        conflicts: 0,
        removed: 0,
        skipped: {
          'expired:api_key': 1
        }
      },
      credentialRecheck: {
        indexed: 0,
        unchanged: 2,
        retired: 0,
        conflicts: 0,
        removed: 0,
        skipped: {
          'revoked:api_key': 1,
          'expired:api_key': 1
        }
      }
    });

    const directory = createAccountPlacementDirectory(lookup.store);
    const index = createAccountCredentialPlacementIndex(lookup.store, {
      now: () => fixedNow
    });

    expect(await directory.get('user_a')).toEqual({
      identityKey: 'user_a',
      regionId: 'insouth',
      epoch: 1,
      state: 'active',
      updatedAt: fixedNow.toISOString()
    });
    expect(await directory.get('user_b')).toEqual({
      identityKey: 'user_b',
      regionId: 'insouth',
      epoch: 1,
      state: 'active',
      updatedAt: fixedNow.toISOString()
    });
    expect(await directory.get('alice@example.test')).toBeNull();
    expect(await index.resolve(fixture.liveHash)).toEqual({
      credentialHash: fixture.liveHash,
      identityKey: 'user_a',
      expiresAt: fixture.futureExpiry.toISOString()
    });
    expect(await index.resolve(fixture.nonExpiringHash)).toEqual({
      credentialHash: fixture.nonExpiringHash,
      identityKey: 'user_b',
      expiresAt: '9999-12-31T23:59:59.999Z'
    });
    expect(await index.resolve(fixture.revokedHash)).toBeNull();
    expect(await index.resolve(fixture.expiredHash)).toBeNull();
    expect(
      await lookup.store.get(`authfn:credential-placement:${fixture.expiredHash}`)
    ).toBeNull();

    const snapshotAfterFirst = await lookup.snapshot();
    lookup.resetWrites();

    const second = await backfillAccountPlacements({
      database,
      lookupStore: lookup.store,
      regionId: 'insouth',
      namespace: ACCOUNT_AUTH_NAMESPACE,
      now: () => new Date('2026-12-21T00:00:00.000Z'),
      pageSize: 1
    });

    expect(second).toMatchObject({
      regionId: 'insouth',
      identities: {
        inserted: 0,
        unchanged: 2,
        conflicts: 0,
        retired: 0
      },
      credentials: {
        indexed: 0,
        unchanged: 2,
        retired: 0,
        conflicts: 0,
        removed: 0,
        skipped: {
          'revoked:api_key': 1,
          'expired:api_key': 1
        }
      }
    });
    expect(lookup.writes()).toBe(0);
    expect(await lookup.snapshot()).toEqual(snapshotAfterFirst);
  });

  it.each([
    ['reaches', true],
    ['does not reach', false]
  ])('leaves no routable placement when a token is revoked mid-run and its retirement %s the store', async (_case, retires) => {
    const fixedNow = new Date('2026-12-20T12:00:00.000Z');
    const database = memoryAdapter({ debug: false });
    const fixture = await seedRegionDatabase(database, fixedNow);
    let revoked = false;
    const lookup = createInspectableLookupStore(async (key) => {
      if (revoked || key !== `authfn:credential-placement:${fixture.liveHash}`) return;
      revoked = true;
      await database.update({
        model: 'api_keys',
        namespace: ACCOUNT_AUTH_NAMESPACE,
        where: [{ field: 'id', operator: 'eq', value: 'key_1_live' }],
        data: { revokedAt: fixedNow, updatedAt: fixedNow }
      });
      if (!retires) return;
      await retireAuthFnCredentialPlacement(
        {
          index: createAccountCredentialPlacementIndex(lookup.store, { now: () => fixedNow }),
          identityKeyForUserId
        },
        {
          credentialHash: fixture.liveHash,
          userId: 'user_a',
          expiresAt: fixture.futureExpiry
        },
        () => fixedNow
      );
    });
    const run = () =>
      backfillAccountPlacements({
        database,
        lookupStore: lookup.store,
        regionId: 'insouth',
        namespace: ACCOUNT_AUTH_NAMESPACE,
        now: () => fixedNow
      });

    const first = await run();
    expect(revoked).toBe(true);
    expect(first.credentialRecheck.retired).toBe(retires ? 0 : 1);

    const index = createAccountCredentialPlacementIndex(lookup.store, { now: () => fixedNow });
    expect(await index.resolve(fixture.liveHash)).toBeNull();
    expect(await index.resolve(fixture.nonExpiringHash)).toMatchObject({ identityKey: 'user_b' });

    await run();
    expect(await index.resolve(fixture.liveHash)).toBeNull();
  });

  it('resolves two regions backfilling the same user without overwriting or bumping epoch', async () => {
    const fixedNow = new Date('2026-12-20T12:00:00.000Z');
    const usDb = memoryAdapter({ debug: false });
    const euDb = memoryAdapter({ debug: false });
    const sharedUser = {
      id: 'user_contended',
      primaryEmail: 'contended@example.test',
      emailVerifiedAt: fixedNow,
      metadata: null,
      createdAt: fixedNow,
      updatedAt: fixedNow
    };
    await usDb.create({ model: 'users', namespace: ACCOUNT_AUTH_NAMESPACE, data: sharedUser });
    await euDb.create({ model: 'users', namespace: ACCOUNT_AUTH_NAMESPACE, data: sharedUser });

    const lookup = createInspectableLookupStore();
    const [usResult, euResult] = await Promise.all([
      backfillAccountPlacements({
        database: usDb,
        lookupStore: lookup.store,
        regionId: 'useast',
        namespace: ACCOUNT_AUTH_NAMESPACE,
        now: () => fixedNow
      }),
      backfillAccountPlacements({
        database: euDb,
        lookupStore: lookup.store,
        regionId: 'euwest',
        namespace: ACCOUNT_AUTH_NAMESPACE,
        now: () => fixedNow
      })
    ]);

    expect(usResult.identities.inserted + euResult.identities.inserted).toBe(1);
    expect(usResult.identities.conflicts + euResult.identities.conflicts).toBe(1);

    const directory = createAccountPlacementDirectory(lookup.store);
    const winning = await directory.get('user_contended');
    expect(winning).toMatchObject({
      identityKey: 'user_contended',
      epoch: 1,
      state: 'active'
    });
    expect(['useast', 'euwest']).toContain(winning?.regionId);
  });

  it('leaves no active identity placement when an account is deleted while the backfill runs', async () => {
    const fixedNow = new Date('2026-12-20T12:00:00.000Z');
    const database = memoryAdapter({ debug: false });
    await seedRegionDatabase(database, fixedNow);
    const lookup = createInspectableLookupStore(async (key) => {
      if (key === 'authfn:placement:user_a') {
        await database.delete({
          model: 'users',
          namespace: ACCOUNT_AUTH_NAMESPACE,
          where: [{ field: 'id', operator: 'eq', value: 'user_a' }]
        });
      }
    });

    const result = await backfillAccountPlacements({
      database,
      lookupStore: lookup.store,
      regionId: 'insouth',
      namespace: ACCOUNT_AUTH_NAMESPACE,
      now: () => fixedNow
    });

    expect(result.identities).toEqual({ inserted: 1, unchanged: 0, conflicts: 0, retired: 1 });
    const directory = createAccountPlacementDirectory(lookup.store);
    expect(await directory.get('user_a')).toMatchObject({ state: 'tombstoned' });
    expect(await directory.get('user_b')).toMatchObject({ state: 'active' });
  });
});
