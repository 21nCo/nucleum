import {
  bearerChallengeResponse,
  createProtectedResourceMetadata,
  protectedResourceMetadataUrl
} from '@mcpfn/auth';
import type { EdgeSite } from './config.js';

const METADATA_PATH = '/.well-known/oauth-protected-resource';

/** The path of a site's protected resource: the app's MCP endpoint or its API root. */
function rootResource(site: EdgeSite): string {
  return site.kind === 'mcp' ? `/mcp/${site.app}` : `/v1/${site.app}`;
}

/**
 * Whether a path is served by the site. A path under the API root is a
 * resource of its own, because a client checks that the metadata names the
 * URL it requested (RFC 9728 section 3.3).
 */
export function isResourcePath(site: EdgeSite, pathname: string): boolean {
  const root = rootResource(site);
  return pathname === root || (site.kind === 'api' && pathname.startsWith(`${root}/`));
}

/**
 * The resource path whose metadata a path asks for, or null when it is no
 * metadata path of the site. The bare well-known path names the site's root.
 */
export function metadataResource(site: EdgeSite, pathname: string): string | null {
  if (pathname === METADATA_PATH) return rootResource(site);
  if (!pathname.startsWith(`${METADATA_PATH}/`)) return null;
  const resource = pathname.slice(METADATA_PATH.length);
  return isResourcePath(site, resource) ? resource : null;
}

/**
 * The protected resource metadata of a site's path, naming the stable URL.
 * The package requires an authorization server and none exists until OAuth
 * for remote MCP ships (TIDY-588), so the optional member is left out rather
 * than name one that cannot issue a token.
 */
export function resourceMetadata(site: EdgeSite, resource: string): Record<string, unknown> {
  const title = site.app.charAt(0).toUpperCase() + site.app.slice(1);
  const { authorization_servers: _placeholder, ...metadata } = createProtectedResourceMetadata({
    resource: `${site.origin}${resource}`,
    authorizationServers: [site.origin],
    scopesSupported: [site.app, 'nucleum'].flatMap((app) => [`${app}:read`, `${app}:write`]),
    resourceName: `${title} ${site.kind === 'mcp' ? 'MCP server' : 'API'}`
  });
  return metadata;
}

/** The `WWW-Authenticate` value that sends a client to the stable metadata of a path. */
export function stableChallenge(
  site: EdgeSite,
  pathname: string,
  status: 401 | 403,
  regional = ''
): string {
  const params = new Map(
    Array.from(regional.matchAll(/\b(error|error_description|scope)="([^"]*)"/g), ([, name, value]) => [name, value])
  );
  const response = bearerChallengeResponse(status, protectedResourceMetadataUrl(`${site.origin}${pathname}`), {
    error: params.get('error') ?? (status === 401 ? 'invalid_token' : 'insufficient_scope'),
    description: params.get('error_description')
      ?? (status === 401 ? 'The access token is missing or not valid.' : 'The access token lacks a required scope.'),
    scope: params.get('scope')
  });
  return response.headers.get('www-authenticate') ?? 'Bearer';
}
