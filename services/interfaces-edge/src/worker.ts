import { parseEdgeConfig, type ResolvedEdgeConfig } from './config.js';
import { createInterfacesEdge } from './edge.js';
import { problem } from './metadata.js';
import type { RegionCache } from './region.js';

/**
 * The Worker's bindings: its config and one service binding per region's
 * account Worker, named by the config (such as `ACCOUNT_INSOUTH`).
 */
export interface Env {
  /** JSON rendered by `scripts/edge-config.mjs` for the environment. */
  INTERFACES_EDGE_CONFIG?: string;
  [binding: string]: Fetcher | string | undefined;
}

/** How long a colo remembers which region accepted a token. */
export const REGION_CACHE_TTL_SECONDS = 60 * 60;

let parsed: { raw: string | undefined; config: ResolvedEdgeConfig } | null = null;

/** The service binding a config names, or null when the environment lacks it. */
function serviceBinding(env: Env, name: string): Fetcher | null {
  const binding = env[name];
  return typeof binding === 'object' && typeof binding?.fetch === 'function' ? binding : null;
}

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
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    if (!parsed || parsed.raw !== env.INTERFACES_EDGE_CONFIG) {
      try {
        parsed = { raw: env.INTERFACES_EDGE_CONFIG, config: parseEdgeConfig(env.INTERFACES_EDGE_CONFIG) };
      } catch (error) {
        parsed = null;
        console.error('Interfaces edge config is invalid', error instanceof Error ? error.message : typeof error);
        return problem(503, 'unavailable', 'This service is not configured.');
      }
    }
    const config = parsed.config;
    const fetchers = new Map<string, Fetcher>();
    for (const name of config.bindings) {
      const binding = serviceBinding(env, name);
      if (binding) fetchers.set(name, binding);
    }
    if (fetchers.size !== config.bindings.size) {
      console.error('Interfaces edge service bindings are missing', [...config.bindings].filter((name) => !fetchers.has(name)));
      return problem(503, 'unavailable', 'This service is not configured.');
    }
    return createInterfacesEdge({
      config,
      fetch: async (region, regional) => {
        const binding = fetchers.get(region.binding);
        if (!binding) throw new Error(`Service binding ${region.binding} is missing.`);
        return binding.fetch(regional);
      },
      regionCache: cacheApiRegionCache(caches.default, new URL(request.url).origin),
      log: (message, details) => console.error(message, details),
      waitUntil: ctx ? (work) => ctx.waitUntil(work) : undefined
    })(request);
  }
};
