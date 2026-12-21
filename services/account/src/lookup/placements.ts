import { AuthFnConfigError, AuthFnValidationError } from 'authfn';
import {
  createStoreBackedAuthFnCredentialPlacementIndex,
  createStoreBackedAuthFnPlacementDirectory,
  tombstoneAuthFnIdentityPlacement,
  type AuthFnCredentialPlacementIndex,
  type AuthFnCredentialPlacementIndexOptions,
  type AuthFnIdentityPlacement,
  type AuthFnIdentityPlacementDirectoryAdapter
} from '@authfn/multi-region';
import type { ConditionalKVStoreAdapter } from '@superfunctions/db';
import { ACCOUNT_AUTH_NAMESPACE } from '../auth/constants.js';

const MAX_IDENTITY_KEY_LENGTH = 512;
const MAX_INDEX_ID_LENGTH = 255;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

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
  const trimmed = userId.trim();
  if (!trimmed || trimmed.length > MAX_IDENTITY_KEY_LENGTH || trimmed !== userId) {
    throw new AuthFnValidationError('Placement identity key requires a trimmed AuthFn user ID', {
      field: 'userId'
    });
  }
  return trimmed;
}

/**
 * Resolves the stable credential placement index identifier passed to AuthFn's
 * `credentialPlacement.indexId` configuration.
 */
export function resolveAccountCredentialPlacementIndexId(
  namespace = process.env.AUTHFN_NAMESPACE ?? ACCOUNT_AUTH_NAMESPACE,
  explicitIndexId = process.env.AUTHFN_CREDENTIAL_PLACEMENT_INDEX_ID
): string {
  const candidate = explicitIndexId?.trim() || `${namespace.trim() || ACCOUNT_AUTH_NAMESPACE}:region-lookup`;
  if (
    candidate.length === 0 ||
    Array.from(candidate).length > MAX_INDEX_ID_LENGTH ||
    candidate.includes('\0') ||
    LONE_SURROGATE.test(candidate)
  ) {
    throw new AuthFnConfigError(
      'AUTHFN_CREDENTIAL_PLACEMENT_INDEX_ID must be a well-formed string of 1 to 255 characters without U+0000'
    );
  }
  return candidate;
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
  const regionId = input.regionId.trim();
  if (!regionId) {
    throw new AuthFnValidationError('Identity placement requires a non-empty regionId', {
      field: 'regionId'
    });
  }

  const claimed: AuthFnIdentityPlacement = {
    identityKey,
    regionId,
    epoch: 1,
    state: 'active',
    updatedAt: (input.now ?? (() => new Date()))().toISOString()
  };

  const result = await directory.putIfAbsent(claimed);
  if (result.inserted) {
    return {
      status: 'inserted',
      placement: claimed
    };
  }

  const existing = result.existing ?? (await directory.get(identityKey));
  if (!existing) {
    throw new Error(`Identity placement for ${identityKey} could not be read after putIfAbsent`);
  }

  if (existing.regionId === regionId && existing.state === 'active') {
    return {
      status: 'unchanged',
      placement: existing
    };
  }

  return {
    status: 'conflict',
    placement: existing
  };
}

/** Tombstones an existing identity placement when a Nucleum account is deleted. */
export async function tombstoneAccountIdentityPlacement(
  directory: AuthFnIdentityPlacementDirectoryAdapter,
  userId: string,
  now?: () => Date
): Promise<AuthFnIdentityPlacement | null> {
  return tombstoneAuthFnIdentityPlacement(directory, identityKeyForUserId(userId), now);
}
