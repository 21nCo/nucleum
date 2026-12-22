import {
  authfn,
  AuthFnConfigError,
  type AuthFnApiKeyRecord,
  type AuthFnRegionProfileRecord,
  type AuthFnRuntimeConfig,
  type AuthFnUserRecord
} from 'authfn';
import {
  authFnMultiRegionEnvironment,
  backfillAuthFnCredentialPlacements,
  type AuthFnCredentialPlacementBackfillResult,
  type AuthFnCredentialPlacementIndex,
  type AuthFnCredentialPlacementSource,
  type AuthFnStoredCredentialState
} from '@authfn/multi-region';
import {
  wrapWithSchema,
  type Adapter,
  type ConditionalKVStoreAdapter
} from '@superfunctions/db';
import { ACCOUNT_AUTH_NAMESPACE } from '../auth/constants.js';
import { createAccountAuthPlugins } from '../auth/plugins.js';
import {
  createAccountCredentialPlacementIndex,
  createAccountPlacementDirectory,
  ensureAccountIdentityPlacement,
  identityKeyForUserId,
  resolveAccountCredentialPlacementIndexId,
  tombstoneAccountIdentityPlacement
} from './placements.js';

const DEFAULT_BACKFILL_PAGE_SIZE = 200;

/** Input options for backfilling AuthFn identity and credential placements for one region. */
export interface BackfillAccountPlacementsInput {
  database: Adapter;
  lookupStore: ConditionalKVStoreAdapter;
  regionId: string;
  namespace?: string;
  indexId?: string;
  now?: () => Date;
  pageSize?: number;
}

/** Non-secret counts reported by a placement backfill run. */
export interface AccountPlacementBackfillResult {
  regionId: string;
  identities: {
    inserted: number;
    unchanged: number;
    conflicts: number;
    /** Placements tombstoned because the account was deleted while the backfill ran. */
    retired: number;
  };
  credentials: AuthFnCredentialPlacementBackfillResult;
}

/**
 * Idempotently backfills AuthFn identity placements (for all users in one
 * regional account database) and personal access token credential placements
 * (via `backfillAuthFnCredentialPlacements`) into the shared lookup store.
 * Re-checking each live API key before and after indexing ensures a token
 * revoked while the backfill is running never retains a routable placement.
 */
export async function backfillAccountPlacements(
  input: BackfillAccountPlacementsInput
): Promise<AccountPlacementBackfillResult> {
  const regionId = input.regionId.trim();
  if (!regionId) {
    throw new AuthFnConfigError('Placement backfill requires a non-empty regionId');
  }
  const pageSize = input.pageSize ?? DEFAULT_BACKFILL_PAGE_SIZE;
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new AuthFnConfigError('Placement backfill pageSize must be a positive integer');
  }

  const namespace = input.namespace ?? process.env.AUTHFN_NAMESPACE ?? ACCOUNT_AUTH_NAMESPACE;
  const indexId = resolveAccountCredentialPlacementIndexId(namespace, input.indexId);
  const now = input.now ?? (() => new Date());

  const plugins = createAccountAuthPlugins({ regionIds: [regionId] });
  const app = authfn({ namespace, plugins });
  const database = wrapWithSchema(input.database, app.getSchema());

  const placementDirectory = createAccountPlacementDirectory(input.lookupStore);
  const identities = await backfillIdentityPlacements({
    database,
    namespace,
    regionId,
    placementDirectory,
    now,
    pageSize
  });

  const innerIndex = createAccountCredentialPlacementIndex(input.lookupStore, { now });
  let activeLiveCredentialHash: string | null = null;
  const racedRevocations: Array<'inserted' | 'unchanged'> = [];

  const guardedIndex: AuthFnCredentialPlacementIndex = {
    resolve: (credentialHash) => innerIndex.resolve(credentialHash),
    retire: (retireInput) => innerIndex.retire(retireInput),
    put: async (writeInput) => {
      const tracked = activeLiveCredentialHash === writeInput.credentialHash;
      try {
        const written = await innerIndex.put(writeInput);
        if (tracked) {
          const revokedOrRemoved = await wasApiKeyRevokedOrRemoved(
            database,
            namespace,
            writeInput.credentialHash
          );
          if (revokedOrRemoved) {
            await innerIndex.retire({
              credentialHash: writeInput.credentialHash,
              identityKey: writeInput.identityKey
            });
            racedRevocations.push(written.status);
          }
        }
        return written;
      } finally {
        if (tracked) {
          activeLiveCredentialHash = null;
        }
      }
    }
  };

  const runtimeConfig: AuthFnRuntimeConfig = {
    ...app.config,
    plugins: [...plugins],
    database,
    environment: authFnMultiRegionEnvironment({
      defaultRegionId: regionId,
      lookupStore: input.lookupStore,
      credentialPlacement: {
        index: guardedIndex,
        identityKeyForUserId,
        indexId
      }
    })
  };

  const baseSources = runtimeConfig.plugins.flatMap((plugin) =>
    plugin.credentialPlacementSource ? [plugin.credentialPlacementSource(runtimeConfig)] : []
  );
  const verifiedSources = baseSources.map((source) =>
    wrapSourceWithLiveRecheck(source, database, namespace, now, (credentialHash) => {
      activeLiveCredentialHash = credentialHash;
    })
  );

  const credentials = await backfillAuthFnCredentialPlacements(runtimeConfig, {
    sources: verifiedSources,
    now,
    pageSize
  });

  for (const priorStatus of racedRevocations) {
    if (priorStatus === 'inserted' && credentials.indexed > 0) {
      credentials.indexed -= 1;
    } else if (priorStatus === 'unchanged' && credentials.unchanged > 0) {
      credentials.unchanged -= 1;
    }
    credentials.retired += 1;
  }

  return {
    regionId,
    identities,
    credentials
  };
}

async function backfillIdentityPlacements(input: {
  database: Adapter;
  namespace: string;
  regionId: string;
  placementDirectory: ReturnType<typeof createAccountPlacementDirectory>;
  now: () => Date;
  pageSize: number;
}): Promise<AccountPlacementBackfillResult['identities']> {
  const counts = { inserted: 0, unchanged: 0, conflicts: 0, retired: 0 };
  let after: string | undefined;

  for (;;) {
    const users = await input.database.findMany<AuthFnUserRecord>({
      model: 'users',
      where: after === undefined ? [] : [{ field: 'id', operator: 'gt', value: after }],
      orderBy: [{ field: 'id', direction: 'asc' }],
      limit: input.pageSize,
      namespace: input.namespace
    });

    if (users.length === 0) {
      return counts;
    }

    const profiles = await input.database.findMany<AuthFnRegionProfileRecord>({
      model: 'region_profiles',
      where: [{ field: 'userId', operator: 'in', value: users.map((user) => user.id) }],
      namespace: input.namespace
    });
    const regionByUserId = new Map(profiles.map((profile) => [profile.userId, profile.regionId]));

    for (const user of users) {
      const homeRegionId = regionByUserId.get(user.id)?.trim() || input.regionId;
      const outcome = await ensureAccountIdentityPlacement(input.placementDirectory, {
        userId: user.id,
        regionId: homeRegionId,
        now: input.now
      });
      if (outcome.status === 'inserted') {
        const current = await input.database.findOne<AuthFnUserRecord>({
          model: 'users',
          where: [{ field: 'id', operator: 'eq', value: user.id }],
          namespace: input.namespace
        });
        if (!current) {
          await tombstoneAccountIdentityPlacement(input.placementDirectory, user.id, input.now);
          counts.retired += 1;
          continue;
        }
        counts.inserted += 1;
      } else if (outcome.status === 'unchanged') {
        counts.unchanged += 1;
      } else {
        counts.conflicts += 1;
      }
    }

    if (users.length < input.pageSize) {
      return counts;
    }
    after = users[users.length - 1]!.id;
  }
}

function wrapSourceWithLiveRecheck(
  source: AuthFnCredentialPlacementSource,
  database: Adapter,
  namespace: string,
  now: () => Date,
  setActiveLiveHash: (credentialHash: string | null) => void
): AuthFnCredentialPlacementSource {
  return {
    removeOrphaned: source.removeOrphaned?.bind(source),
    recordRetired: source.recordRetired?.bind(source),
    async *scan(options) {
      for await (const credential of source.scan(options)) {
        if (credential.kind !== 'api_key' || credential.status !== 'live') {
          setActiveLiveHash(null);
          yield credential;
          continue;
        }
        const rechecked = await recheckLiveApiKey(database, namespace, credential, now);
        setActiveLiveHash(rechecked.status === 'live' ? rechecked.credentialHash : null);
        yield rechecked;
      }
      setActiveLiveHash(null);
    }
  };
}

async function recheckLiveApiKey(
  database: Adapter,
  namespace: string,
  credential: AuthFnStoredCredentialState,
  now: () => Date
): Promise<AuthFnStoredCredentialState> {
  const row = await database.findOne<AuthFnApiKeyRecord>({
    model: 'api_keys',
    where: [{ field: 'secretHash', operator: 'eq', value: credential.credentialHash }],
    namespace
  });
  if (!row) {
    return {
      ...credential,
      status: credential.userId === null ? 'unowned' : 'orphaned'
    };
  }
  if (row.revokedAt) {
    return {
      ...credential,
      status: 'revoked'
    };
  }
  if (row.expiresAt && row.expiresAt.getTime() <= now().getTime()) {
    return {
      ...credential,
      expiresAt: row.expiresAt,
      status: 'expired'
    };
  }
  if (row.userId == null) {
    return {
      ...credential,
      userId: null,
      status: 'unowned'
    };
  }
  const owner = await database.findOne<AuthFnUserRecord>({
    model: 'users',
    where: [{ field: 'id', operator: 'eq', value: row.userId }],
    namespace
  });
  if (!owner) {
    return {
      ...credential,
      status: 'orphaned'
    };
  }
  return {
    ...credential,
    userId: row.userId,
    expiresAt: row.expiresAt ?? null,
    status: 'live'
  };
}

async function wasApiKeyRevokedOrRemoved(
  database: Adapter,
  namespace: string,
  credentialHash: string
): Promise<boolean> {
  const row = await database.findOne<AuthFnApiKeyRecord>({
    model: 'api_keys',
    where: [{ field: 'secretHash', operator: 'eq', value: credentialHash }],
    namespace
  });
  if (!row || row.revokedAt || row.userId == null) {
    return true;
  }
  const owner = await database.findOne<AuthFnUserRecord>({
    model: 'users',
    where: [{ field: 'id', operator: 'eq', value: row.userId }],
    namespace
  });
  return owner === null;
}
