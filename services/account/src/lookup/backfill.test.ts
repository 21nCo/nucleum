import { createHash } from 'node:crypto';
import type { ConditionalKVStoreAdapter } from '@superfunctions/db';
import { memoryAdapter } from '@superfunctions/db/adapters/memory';
import { describe, expect, it } from 'vitest';
import { ACCOUNT_AUTH_NAMESPACE } from '../auth/constants.js';
import { backfillAccountPlacements } from './backfill.js';
import {
  createAccountCredentialPlacementIndex,
  createAccountPlacementDirectory
} from './placements.js';

interface InspectableLookupStore {
  store: ConditionalKVStoreAdapter;
  snapshot(): Record<string, string>;
  writes(): number;
  resetWrites(): void;
}

function sha256Hex(label: string): string {
  return createHash('sha256').update(label).digest('hex');
}

function createInspectableLookupStore(
  onBeforeSetIfAbsent?: (key: string) => Promise<void> | void,
  onAfterSetIfAbsent?: (key: string) => Promise<void> | void
): InspectableLookupStore {
  const entries = new Map<string, string>();
  let writeCount = 0;

  const store: ConditionalKVStoreAdapter = {
    async get(key) {
      return entries.get(key) ?? null;
    },
    async set(input) {
      writeCount += 1;
      entries.set(input.key, input.value);
    },
    async setIfAbsent(input) {
      await onBeforeSetIfAbsent?.(input.key);
      const existing = entries.get(input.key);
      if (existing !== undefined) {
        return { inserted: false, existing };
      }
      writeCount += 1;
      entries.set(input.key, input.value);
      await onAfterSetIfAbsent?.(input.key);
      return { inserted: true };
    },
    async compareAndSet(input) {
      const existing = entries.get(input.key) ?? null;
      if (existing !== input.expected) {
        return {
          updated: false,
          ...(existing === null ? {} : { existing })
        };
      }
      writeCount += 1;
      entries.set(input.key, input.value);
      return { updated: true };
    },
    async delete(key) {
      writeCount += 1;
      entries.delete(key);
    }
  };

  return {
    store,
    snapshot: () =>
      Object.fromEntries(Array.from(entries.entries()).sort(([a], [b]) => a.localeCompare(b))),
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
      regionId: 'insouth',
      authority: 'https://account-insouth.example.test',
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

    const snapshotAfterFirst = lookup.snapshot();
    lookup.resetWrites();

    const second = await backfillAccountPlacements({
      database,
      lookupStore: lookup.store,
      regionId: 'insouth',
      now: () => new Date('2026-12-21T00:00:00.000Z'),
      pageSize: 1
    });

    expect(second).toEqual({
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
    expect(lookup.snapshot()).toEqual(snapshotAfterFirst);
  });

  it('leaves no routable placement when a token is revoked while the backfill runs', async () => {
    const fixedNow = new Date('2026-12-20T12:00:00.000Z');
    const database = memoryAdapter({ debug: false });
    const fixture = await seedRegionDatabase(database, fixedNow);

    let revokedBeforeYield = false;
    let revokedDuringPut = false;
    const lookup = createInspectableLookupStore(
      async (key) => {
        if (!revokedBeforeYield && key === `authfn:credential-placement:${fixture.liveHash}`) {
          revokedBeforeYield = true;
          await database.update({
            model: 'api_keys',
            namespace: ACCOUNT_AUTH_NAMESPACE,
            where: [{ field: 'id', operator: 'eq', value: 'key_2_no_expiry' }],
            data: { revokedAt: fixedNow, updatedAt: fixedNow }
          });
        }
      },
      async (key) => {
        if (!revokedDuringPut && key === `authfn:credential-placement:${fixture.liveHash}`) {
          revokedDuringPut = true;
          await database.update({
            model: 'api_keys',
            namespace: ACCOUNT_AUTH_NAMESPACE,
            where: [{ field: 'id', operator: 'eq', value: 'key_1_live' }],
            data: { revokedAt: fixedNow, updatedAt: fixedNow }
          });
        }
      }
    );

    const result = await backfillAccountPlacements({
      database,
      lookupStore: lookup.store,
      regionId: 'insouth',
      now: () => fixedNow,
      pageSize: 10
    });

    expect(revokedBeforeYield).toBe(true);
    expect(revokedDuringPut).toBe(true);
    expect(result.credentials.indexed).toBe(0);
    expect(result.credentials.retired).toBe(3);

    const index = createAccountCredentialPlacementIndex(lookup.store, {
      now: () => fixedNow
    });
    expect(await index.resolve(fixture.liveHash)).toBeNull();
    expect(await index.resolve(fixture.nonExpiringHash)).toBeNull();
    expect(await index.resolve(fixture.revokedHash)).toBeNull();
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
        now: () => fixedNow
      }),
      backfillAccountPlacements({
        database: euDb,
        lookupStore: lookup.store,
        regionId: 'euwest',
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
      now: () => fixedNow
    });

    expect(result.identities).toEqual({ inserted: 1, unchanged: 0, conflicts: 0, retired: 1 });
    const directory = createAccountPlacementDirectory(lookup.store);
    expect(await directory.get('user_a')).toMatchObject({ state: 'tombstoned' });
    expect(await directory.get('user_b')).toMatchObject({ state: 'active' });
  });
});
