import {
  AuthFnConfigError,
  AuthFnRegionMismatchError,
  type AuthFnPlugin
} from 'authfn';
import { readPluginRuntimeConfig } from 'authfn/core/plugin-runtime';
import type { AuthFnIdentityPlacementDirectoryAdapter } from '@authfn/multi-region';
import { ensureAccountIdentityPlacement } from '../lookup/placements.js';

/** Runtime dependencies of the Nucleus placements plugin. */
export interface NucleusPlacementsRuntimeConfig {
  /** Identity placement directory over the account lookup store; without one, no placement is written. */
  directory?: AuthFnIdentityPlacementDirectoryAdapter;
}

/**
 * Writes the AuthFn identity placement of each new user in the region that
 * creates it. It must be registered before AuthFn's multi-region plugin:
 * hooks run in plugin order, so a failed placement write rolls the sign-up
 * back before the user's email is registered to a region, and the email can
 * sign up again. A deleted account's placement is tombstoned by the durable
 * account purge, not here.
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
        const { directory } = readPluginRuntimeConfig<NucleusPlacementsRuntimeConfig>(
          ctx.config,
          'nucleusPlacements'
        );
        if (!directory) return;
        const regionId = ctx.environment?.regionId;
        if (!regionId) {
          throw new AuthFnConfigError('An identity placement needs the region that creates the user');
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
      }
    }
  };
}
