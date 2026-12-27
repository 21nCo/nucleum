import {
  bearerChallengeResponse,
  createProtectedResourceMetadata,
  protectedResourceMetadataUrl
} from '@mcpfn/auth';
import { extractWWWAuthenticateParams } from '@modelcontextprotocol/sdk/client/auth.js';
import { interfaceContract } from '@nucleum/schema/interfaces';
import type { EdgeSite } from './config.js';

const METADATA_PATH = '/.well-known/oauth-protected-resource';

/** The path of a site's protected resource: the app's MCP endpoint or its API root. */
function rootResource(site: EdgeSite): string {
  const { mcpPath, restPath } = interfaceContract[site.app];
  return site.kind === 'mcp' ? mcpPath : restPath;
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

/** A URL's query with its `?`, also when nothing follows it, which `URL.search` leaves out. */
function querySuffix({ href }: URL): string {
  const [url] = href.split('#', 1);
  const start = url.indexOf('?');
  return start < 0 ? '' : url.slice(start);
}

/**
 * The resource, a path and query, whose metadata a URL asks for, or null when
 * it is no metadata URL of the site. The bare well-known path names the site's
 * root, whatever its query.
 */
export function metadataResource(site: EdgeSite, url: URL): string | null {
  const { pathname } = url;
  if (pathname === METADATA_PATH) return rootResource(site);
  if (!pathname.startsWith(`${METADATA_PATH}/`)) return null;
  const resource = pathname.slice(METADATA_PATH.length);
  return isResourcePath(site, resource) ? `${resource}${querySuffix(url)}` : null;
}

/**
 * The protected resource metadata of a site's resource, naming the stable URL.
 * The package requires an authorization server and none exists until OAuth
 * for remote MCP ships (TIDY-588), so the optional member is left out rather
 * than name one that cannot issue a token.
 */
export function resourceMetadata(site: EdgeSite, resource: string): Record<string, unknown> {
  const title = site.app.charAt(0).toUpperCase() + site.app.slice(1);
  const { authorization_servers: _placeholder, ...metadata } = createProtectedResourceMetadata({
    resource: `${site.origin}${resource}`,
    authorizationServers: [site.origin],
    scopesSupported: ([site.app, 'nucleum'] as const).flatMap((app) => Object.values(interfaceContract[app].scopes)),
    resourceName: `${title} ${site.kind === 'mcp' ? 'MCP server' : 'API'}`
  });
  return metadata;
}

const CHALLENGE_DESCRIPTIONS: Record<string, string> = {
  invalid_token: 'The access token is missing or not valid.',
  insufficient_scope: 'The access token lacks a required scope.'
};

/**
 * The `WWW-Authenticate` value that sends a client to the metadata of the
 * stable URL it requested, query included. It keeps the error and scope of the
 * region's challenge. A 403 without an error is no scope problem, such as a
 * record the token may not reach, so it is `access_denied`: a client would
 * answer `insufficient_scope` by asking for more scopes.
 */
export function stableChallenge(
  site: EdgeSite,
  url: URL,
  status: 401 | 403,
  regional?: Response
): string {
  const { error = status === 401 ? 'invalid_token' : 'access_denied', scope } =
    regional ? extractWWWAuthenticateParams(regional) : {};
  const metadataUrl = protectedResourceMetadataUrl(`${site.origin}${url.pathname}`);
  metadataUrl.search = querySuffix(url);
  const response = bearerChallengeResponse(status, metadataUrl, {
    error,
    description: CHALLENGE_DESCRIPTIONS[error]
      ?? 'The request was refused. The response body gives the reason.',
    scope
  });
  return response.headers.get('www-authenticate') ?? 'Bearer';
}
