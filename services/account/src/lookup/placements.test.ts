import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInMemoryRegionLookupStore } from '../testing/memory-lookup.js';
import { createAccountLookupStore } from './dynamodb.js';
import {
  createAccountPlacementDirectory,
  ensureAccountIdentityPlacement,
  identityKeyForUserId,
  resolveAccountCredentialPlacementIndexId,
  tombstoneAccountIdentityPlacement
} from './placements.js';

const dynamoMocks = vi.hoisted(() => ({
  createDynamoDbRegionLookupStore: vi.fn(() => ({
    get: vi.fn(),
    set: vi.fn(),
    setIfAbsent: vi.fn(),
    compareAndSet: vi.fn(),
    delete: vi.fn()
  }))
}));

vi.mock('@authfn/lookup-dynamodb', () => ({
  createDynamoDbRegionLookupStore: dynamoMocks.createDynamoDbRegionLookupStore
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  dynamoMocks.createDynamoDbRegionLookupStore.mockClear();
});

describe('account placement helpers', () => {
  it('uses the AuthFn user ID directly as the identity key and rejects malformed inputs', () => {
    expect(identityKeyForUserId('user_123')).toBe('user_123');
    expect(() => identityKeyForUserId('')).toThrow();
    expect(() => identityKeyForUserId(' user_123 ')).toThrow();
    expect(() => identityKeyForUserId('u'.repeat(513))).toThrow();
  });

  it('names the credential placement index after the namespace unless one is configured', () => {
    vi.stubEnv('AUTHFN_CREDENTIAL_PLACEMENT_INDEX_ID', '');
    expect(resolveAccountCredentialPlacementIndexId('nucleus_account')).toBe(
      'nucleus_account:region-lookup'
    );
    vi.stubEnv('AUTHFN_CREDENTIAL_PLACEMENT_INDEX_ID', 'custom-index-v2');
    expect(resolveAccountCredentialPlacementIndexId('nucleus_account')).toBe('custom-index-v2');
  });

  it('tombstones only the region that holds the placement, also when two runs race', async () => {
    const directory = createAccountPlacementDirectory(createInMemoryRegionLookupStore());
    await ensureAccountIdentityPlacement(directory, { userId: 'user_gone', regionId: 'us' });

    await tombstoneAccountIdentityPlacement(directory, { userId: 'user_gone', regionId: 'eu' });
    expect(await directory.get('user_gone')).toMatchObject({ state: 'active', epoch: 1 });

    await Promise.all([
      tombstoneAccountIdentityPlacement(directory, { userId: 'user_gone', regionId: 'us' }),
      tombstoneAccountIdentityPlacement(directory, { userId: 'user_gone', regionId: 'us' })
    ]);
    expect(await directory.get('user_gone')).toMatchObject({ state: 'tombstoned', epoch: 2 });

    await tombstoneAccountIdentityPlacement(directory, { userId: 'user_never_placed', regionId: 'us' });
    expect(await directory.get('user_never_placed')).toBeNull();
  });

  it('gives up on a stalled lookup store instead of holding up the caller', async () => {
    vi.useFakeTimers();
    const directory = createAccountPlacementDirectory(createInMemoryRegionLookupStore());
    vi.spyOn(directory, 'get').mockReturnValue(new Promise(() => {}));
    const outcome = expect(
      tombstoneAccountIdentityPlacement(directory, { userId: 'user_gone', regionId: 'us' })
    ).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(3_000);
    await outcome;
  });

  it('throws the error the lookup store returned', async () => {
    const directory = createAccountPlacementDirectory(createInMemoryRegionLookupStore());
    const denied = new Error('lookup store access denied');
    vi.spyOn(directory, 'get').mockRejectedValue(denied);
    await expect(
      tombstoneAccountIdentityPlacement(directory, { userId: 'user_gone', regionId: 'us' })
    ).rejects.toBe(denied);
  });

  it('writes one active placement per user and lets a concurrent losing region read back the winner', async () => {
    const store = createInMemoryRegionLookupStore();
    const directory = createAccountPlacementDirectory(store);
    const fixedNow = () => new Date('2026-12-20T00:00:00.000Z');

    const [usResult, euResult] = await Promise.all([
      ensureAccountIdentityPlacement(directory, {
        userId: 'user_race_1',
        regionId: 'us',
        now: fixedNow
      }),
      ensureAccountIdentityPlacement(directory, {
        userId: 'user_race_1',
        regionId: 'eu',
        now: fixedNow
      })
    ]);

    const outcomes = [usResult, euResult];
    const winner = outcomes.find((entry) => entry.status === 'inserted');
    const loser = outcomes.find((entry) => entry.status === 'conflict');

    expect(winner).toBeDefined();
    expect(loser).toBeDefined();
    expect(loser?.placement).toEqual(winner?.placement);
    expect(winner?.placement).toMatchObject({
      identityKey: 'user_race_1',
      epoch: 1,
      state: 'active'
    });

    const repeat = await ensureAccountIdentityPlacement(directory, {
      userId: 'user_race_1',
      regionId: winner!.placement.regionId,
      now: () => new Date('2026-12-21T00:00:00.000Z')
    });
    expect(repeat).toEqual({
      status: 'unchanged',
      placement: winner?.placement
    });
    expect(await directory.get('user_race_1')).toEqual(winner?.placement);
  });

  it('enables strongly consistent reads on the DynamoDB account lookup store', () => {
    vi.stubEnv('AUTHFN_REGION_LOOKUP_TABLE', '');
    expect(createAccountLookupStore()).toBeUndefined();

    vi.stubEnv('AUTHFN_REGION_LOOKUP_TABLE', 'nucleus-auth-region-lookup');
    vi.stubEnv('AWS_REGION', 'ap-south-1');
    const adapter = createAccountLookupStore();
    expect(adapter).toBeDefined();
    expect(dynamoMocks.createDynamoDbRegionLookupStore).toHaveBeenCalledWith({
      tableName: 'nucleus-auth-region-lookup',
      region: 'ap-south-1',
      endpoint: undefined,
      consistentRead: true
    });
  });
});
