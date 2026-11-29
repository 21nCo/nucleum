import { parseEdgeConfig, type ResolvedEdgeConfig } from './config.js';
import { createInterfacesEdge } from './edge.js';
import { problem } from './metadata.js';
import type { RegionCache } from './region.js';

export interface Env {
  /** JSON rendered by `scripts/edge-config.mjs` for the environment. */
  INTERFACES_EDGE_CONFIG?: string;
}

/** How long a colo remembers which region accepted a token. */
export const REGION_CACHE_TTL_SECONDS = 60 * 60;

let parsed: { raw: string | undefined; config: ResolvedEdgeConfig } | null = null;

/**
 * A region cache in the colo's Cache API, under the stable host the request
 * came to (the zone the Worker serves). Entries hold only a region id.
 */
export function cacheApiRegionCache(cache: Cache, origin: string): RegionCache {
  const url = (key: string) => `${origin}/__interfaces-edge/region/${key}`;
  return {
    async get(key) {
      const response = await cache.match(url(key));
      return response ? await response.text() : null;
    },
    async put(key, regionId) {
      await cache.put(url(key), new Response(regionId, {
        headers: { 'cache-control': `max-age=${REGION_CACHE_TTL_SECONDS}` }
      }));
    },
    async delete(key) {
      await cache.delete(url(key));
    }
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!parsed || parsed.raw !== env.INTERFACES_EDGE_CONFIG) {
      try {
        parsed = { raw: env.INTERFACES_EDGE_CONFIG, config: parseEdgeConfig(env.INTERFACES_EDGE_CONFIG) };
      } catch (error) {
        parsed = null;
        console.error('Interfaces edge config is invalid', error instanceof Error ? error.message : typeof error);
        return problem(503, 'unavailable', 'This service is not configured.');
      }
    }
    return createInterfacesEdge({
      config: parsed.config,
      fetch: (regional) => fetch(regional),
      regionCache: cacheApiRegionCache(caches.default, new URL(request.url).origin),
      log: (message, details) => console.error(message, details)
    })(request);
  }
};
