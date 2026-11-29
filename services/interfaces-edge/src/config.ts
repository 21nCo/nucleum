/** A regional account deployment that serves an app's MCP server and API. */
export interface EdgeRegion {
  id: string;
  /** The region's account origin for the app, such as `https://account-insouth.memotron.app`. */
  authority: string;
}

/** One app's stable hosts and the regions that serve it, as `scripts/edge-config.mjs` renders them. */
export interface EdgeAppConfig {
  app: string;
  mcpHost: string;
  apiHost: string;
  /** Regions in lookup order. The first also answers CORS preflights, which carry no token. */
  regions: EdgeRegion[];
}

export interface EdgeConfig {
  apps: EdgeAppConfig[];
}

export type EdgeKind = 'mcp' | 'api';

/** What a stable host serves. */
export interface EdgeSite {
  app: string;
  kind: EdgeKind;
  /** The stable origin, such as `https://mcp.memotron.app`. */
  origin: string;
  regions: EdgeRegion[];
}

export interface ResolvedEdgeConfig {
  /** Sites by lowercase host name. */
  sites: Map<string, EdgeSite>;
  /** Region id by account origin, for reading a token's issuer. */
  issuers: Map<string, string>;
}

const NAME = /^[a-z][a-z0-9-]*$/;
const HOST = /^(?=.{1,253}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Parses and validates the edge config the Worker receives as
 * `INTERFACES_EDGE_CONFIG`. Throws on anything malformed so a bad deploy
 * fails closed instead of forwarding tokens to an unexpected origin.
 */
export function parseEdgeConfig(raw: string | undefined): ResolvedEdgeConfig {
  if (!raw) throw new Error('INTERFACES_EDGE_CONFIG is not set.');
  const config = JSON.parse(raw) as EdgeConfig;
  if (!Array.isArray(config?.apps) || config.apps.length === 0) {
    throw new Error('INTERFACES_EDGE_CONFIG lists no apps.');
  }
  const sites = new Map<string, EdgeSite>();
  const issuers = new Map<string, string>();
  for (const entry of config.apps) {
    if (!NAME.test(String(entry?.app))) throw new Error(`Invalid app id: ${String(entry?.app)}`);
    if (!Array.isArray(entry.regions) || entry.regions.length === 0) {
      throw new Error(`App ${entry.app} has no regions.`);
    }
    const seen = new Set<string>();
    const regions = entry.regions.map((region) => {
      if (!NAME.test(String(region?.id)) || seen.has(region.id)) {
        throw new Error(`App ${entry.app} has an invalid or repeated region id: ${String(region?.id)}`);
      }
      seen.add(region.id);
      const authority = parseAuthority(region.authority);
      const known = issuers.get(authority);
      if (known !== undefined && known !== region.id) {
        throw new Error(`${authority} is configured for regions ${known} and ${region.id}.`);
      }
      issuers.set(authority, region.id);
      return { id: region.id, authority };
    });
    for (const kind of ['mcp', 'api'] as const) {
      const host = String(kind === 'mcp' ? entry.mcpHost : entry.apiHost).toLowerCase();
      if (!HOST.test(host)) throw new Error(`App ${entry.app} has an invalid ${kind} host: ${host}`);
      if (sites.has(host)) throw new Error(`Host ${host} is configured twice.`);
      sites.set(host, { app: entry.app, kind, origin: `https://${host}`, regions });
    }
  }
  return { sites, issuers };
}

/** An https origin, or an http one on a loopback host for local runs. */
function parseAuthority(value: unknown): string {
  let url: URL;
  try {
    url = new URL(String(value));
  } catch {
    throw new Error(`Invalid region authority: ${String(value)}`);
  }
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
  if (!secure || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error(`Region authority must be a bare https origin: ${String(value)}`);
  }
  return url.origin;
}
