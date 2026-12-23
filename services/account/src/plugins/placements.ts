import {
  AuthFnConfigError,
  AuthFnRegionMismatchError,
  type AuthFnPlugin
} from 'authfn';
import { readPluginRuntimeConfig } from 'authfn/core/plugin-runtime';
import type { AuthFnIdentityPlacementDirectoryAdapter } from '@authfn/multi-region';
import {
  ensureAccountIdentityPlacement,
  tombstoneAccountIdentityPlacement
} from '../lookup/placements.js';

/** Runtime dependencies of the Nucleus placements plugin. */
export interface NucleusPlacementsRuntimeConfig {
  /** Identity placement directory over the account lookup store; without one, no placement is written. */
  directory?: AuthFnIdentityPlacementDirectoryAdapter;
  /** Region of the service, whose database holds the users; never taken from the request host. */
  regionId?: string;
}

/**
 * Writes the AuthFn identity placement of each new user in the service's
 * region, and tombstones it when the account is deleted. It must be registered before AuthFn's multi-region plugin:
 * hooks run in plugin order, so a failed placement write rolls the sign-up
 * back before the user's email is registered to a region, and the email can
 * sign up again. A failed tombstone does not fail the deletion, which has
 * already happened; the durable account purge repeats it.
 */
export function nucleusPlacementsPlugin(): AuthFnPlugin<
  'nucleusPlacements',
  NucleusPlacementsRuntimeConfig
> {
  return {
    name: 'nucleusPlacements',
    hookFailurePolicy: { afterUserCreate: 'fail' },
    hooks: {
      afterUserCreate: async (ctx, user) => {
        if (!ctx.config || typeof user.id !== 'string') return;
        const { directory, regionId } = readPluginRuntimeConfig<NucleusPlacementsRuntimeConfig>(
          ctx.config,
          'nucleusPlacements'
        );
        if (!directory) return;
        if (!regionId) {
          throw new AuthFnConfigError('An identity placement needs the region of the service');
        }
        const outcome = await ensureAccountIdentityPlacement(directory, {
          userId: user.id,
          regionId
        });
        if (outcome.status === 'conflict') {
          throw new AuthFnRegionMismatchError('Another region already holds this identity placement', {
            regionId: outcome.placement.regionId
          });
        }
      },
      afterAccountDelete: async (ctx, result) => {
        if (!ctx.config || typeof result.userId !== 'string') return;
        const { directory, regionId } = readPluginRuntimeConfig<NucleusPlacementsRuntimeConfig>(
          ctx.config,
          'nucleusPlacements'
        );
        if (!directory || !regionId) return;
        await tombstoneAccountIdentityPlacement(directory, { userId: result.userId, regionId });
      }
    }
  };
}
