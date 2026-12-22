import {
  authfn,
  AuthFnConfigError,
  type AuthFnRegionProfileRecord,
  type AuthFnRuntimeConfig,
  type AuthFnUserRecord
} from 'authfn';
import {
  authFnMultiRegionEnvironment,
  backfillAuthFnCredentialPlacements,
  type AuthFnCredentialPlacementBackfillResult
} from '@authfn/multi-region';
import {
  wrapWithSchema,
  type Adapter,
  type ConditionalKVStoreAdapter
} from '@superfunctions/db';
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
  /** AuthFn namespace the region's service runs with. */
  namespace: string;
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
 * Idempotently backfills one region's AuthFn identity placements (every user)
 * and credential placements (every personal access token) into the shared
 * lookup store. Every Worker of the region must already run a release that
 * writes placements: revoking a token there leaves a retired record in the
 * index, and the index refuses a backfill write that read the token as live
 * before it was revoked.
 */
export async function backfillAccountPlacements(
  input: BackfillAccountPlacementsInput
): Promise<AccountPlacementBackfillResult> {
  const { namespace, regionId } = input;
  const pageSize = input.pageSize ?? DEFAULT_BACKFILL_PAGE_SIZE;
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    throw new AuthFnConfigError('Placement backfill pageSize must be a positive integer');
  }
  const now = input.now ?? (() => new Date());
  const plugins = createAccountAuthPlugins({ regionIds: [regionId] });
  const app = authfn({ namespace, plugins });
  const database = wrapWithSchema(input.database, app.getSchema());

  const identities = await backfillIdentityPlacements({
    database,
    namespace,
    regionId,
    placementDirectory: createAccountPlacementDirectory(input.lookupStore),
    now,
    pageSize
  });

  const runtimeConfig: AuthFnRuntimeConfig = {
    ...app.config,
    plugins: [...plugins],
    database,
    environment: authFnMultiRegionEnvironment({
      defaultRegionId: regionId,
      lookupStore: input.lookupStore,
      credentialPlacement: {
        index: createAccountCredentialPlacementIndex(input.lookupStore, { now }),
        identityKeyForUserId,
        indexId: resolveAccountCredentialPlacementIndexId(namespace)
      }
    })
  };
  const credentials = await backfillAuthFnCredentialPlacements(runtimeConfig, { now, pageSize });

  return { regionId, identities, credentials };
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
          await tombstoneAccountIdentityPlacement(input.placementDirectory, {
            userId: user.id,
            regionId: homeRegionId,
            now: input.now
          });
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
