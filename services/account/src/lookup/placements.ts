import { AuthFnRegionMismatchError, AuthFnValidationError } from 'authfn';
import {
  createStoreBackedAuthFnCredentialPlacementIndex,
  createStoreBackedAuthFnPlacementDirectory,
  tombstoneAuthFnIdentityPlacement,
  type AuthFnCredentialPlacementIndex,
  type AuthFnCredentialPlacementIndexOptions,
  type AuthFnIdentityPlacement,
  type AuthFnIdentityPlacementDirectoryAdapter
} from '@authfn/multi-region';
import { awaitAuthFnPlacementDeadline } from 'authfn/core/credential-placement-lifecycle';
import type { ConditionalKVStoreAdapter } from '@superfunctions/db';

const MAX_IDENTITY_KEY_LENGTH = 512;
const MAX_TOMBSTONE_ATTEMPTS = 3;

/** Result of ensuring an active identity placement for one Nucleum user. */
export interface EnsureAccountIdentityPlacementResult {
  status: 'inserted' | 'unchanged' | 'conflict';
  placement: AuthFnIdentityPlacement;
}

/**
 * Returns the AuthFn placement identity key for a Nucleum user ID.
 * Uses the AuthFn user ID directly (never an email or other identifier)
 * so unauthenticated callers cannot resolve a user's home region.
 */
export function identityKeyForUserId(userId: string): string {
  if (!userId || userId.length > MAX_IDENTITY_KEY_LENGTH || userId.trim() !== userId) {
    throw new AuthFnValidationError('Placement identity key requires a trimmed AuthFn user ID', {
      field: 'userId'
    });
  }
  return userId;
}

/**
 * Resolves the stable name of the credential placement index, which AuthFn
 * records on retired credentials (`credentialPlacement.indexId`). AuthFn
 * validates it. Every process of one environment must use the same value.
 */
export function resolveAccountCredentialPlacementIndexId(namespace: string): string {
  return process.env.AUTHFN_CREDENTIAL_PLACEMENT_INDEX_ID?.trim() || `${namespace}:region-lookup`;
}

/** Creates the AuthFn identity placement directory backed by the account lookup store. */
export function createAccountPlacementDirectory(
  store: ConditionalKVStoreAdapter
): AuthFnIdentityPlacementDirectoryAdapter {
  return createStoreBackedAuthFnPlacementDirectory(store);
}

/** Creates the AuthFn credential placement index backed by the account lookup store. */
export function createAccountCredentialPlacementIndex(
  store: ConditionalKVStoreAdapter,
  options?: AuthFnCredentialPlacementIndexOptions
): AuthFnCredentialPlacementIndex {
  return createStoreBackedAuthFnCredentialPlacementIndex(store, options);
}

/**
 * Atomically claims an initial active identity placement for a Nucleum user in
 * their home region using `putIfAbsent`. Re-running for the same active home
 * region is a no-op with no epoch bump; if another region won a concurrent
 * write, the winning placement is read back and returned with status `conflict`.
 */
export async function ensureAccountIdentityPlacement(
  directory: AuthFnIdentityPlacementDirectoryAdapter,
  input: {
    userId: string;
    regionId: string;
    now?: () => Date;
  }
): Promise<EnsureAccountIdentityPlacementResult> {
  const identityKey = identityKeyForUserId(input.userId);
  const claimed: AuthFnIdentityPlacement = {
    identityKey,
    regionId: input.regionId,
    epoch: 1,
    state: 'active',
    updatedAt: (input.now ?? (() => new Date()))().toISOString()
  };

  const result = await directory.putIfAbsent(claimed);
  if (result.inserted) {
    return { status: 'inserted', placement: claimed };
  }

  const existing = result.existing ?? (await directory.get(identityKey));
  if (!existing) {
    throw new Error('An identity placement could not be read back after a refused write');
  }
  const unchanged = existing.regionId === input.regionId && existing.state === 'active';
  return { status: unchanged ? 'unchanged' : 'conflict', placement: existing };
}

/** The deleted account and the region whose placement of it is tombstoned. */
export interface TombstoneAccountIdentityPlacementInput {
  userId: string;
  regionId: string;
  now?: () => Date;
}

/**
 * Tombstones the identity placement `regionId` holds for a deleted account.
 * A placement another region holds is left as it is, since the user may still
 * exist there. Safe to repeat and to race: a lost write is read again, and a
 * placement that is already tombstoned counts as done. It waits at most
 * AuthFn's placement deadline (3 s), then rejects, so a stalled lookup store
 * never holds up the caller's other cleanup. An error the store returns in
 * that time is thrown unchanged.
 */
export async function tombstoneAccountIdentityPlacement(
  directory: AuthFnIdentityPlacementDirectoryAdapter,
  input: TombstoneAccountIdentityPlacementInput
): Promise<void> {
  const failure = await awaitAuthFnPlacementDeadline(
    tombstoneOwnedPlacement(directory, input).then(
      () => null,
      (error: unknown) => ({ error })
    )
  );
  if (failure) throw failure.error;
}

async function tombstoneOwnedPlacement(
  directory: AuthFnIdentityPlacementDirectoryAdapter,
  input: TombstoneAccountIdentityPlacementInput
): Promise<void> {
  const identityKey = identityKeyForUserId(input.userId);
  for (let attempt = 1; ; attempt += 1) {
    const current = await directory.get(identityKey);
    if (!current || current.state === 'tombstoned' || current.regionId !== input.regionId) {
      return;
    }
    try {
      await tombstoneAuthFnIdentityPlacement(directory, identityKey, input.now);
      return;
    } catch (error) {
      if (!(error instanceof AuthFnRegionMismatchError) || attempt >= MAX_TOMBSTONE_ATTEMPTS) {
        throw error;
      }
    }
  }
}
