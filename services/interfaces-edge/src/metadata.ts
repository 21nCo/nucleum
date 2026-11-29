import type { EdgeSite } from './config.js';

/** Where OAuth protected resource metadata (RFC 9728) is served. */
export const METADATA_PATH = '/.well-known/oauth-protected-resource';

const TITLES: Record<number, string> = {
  401: 'Unauthorized',
  404: 'Not Found',
  405: 'Method Not Allowed',
  413: 'Content Too Large',
  502: 'Bad Gateway',
  503: 'Service Unavailable'
};

/** The resource path of a site: the MCP endpoint, or the app's API root. */
export function resourcePath(site: EdgeSite): string {
  return site.kind === 'mcp' ? '/mcp' : `/v1/${site.app}`;
}

/** The stable metadata URL of a site, derived from its resource as RFC 9728 describes. */
export function metadataUrl(site: EdgeSite): string {
  return `${site.origin}${METADATA_PATH}${resourcePath(site)}`;
}

/** Whether a path asks for the site's metadata: the RFC 9728 path, or the root one clients fall back to. */
export function isMetadataPath(site: EdgeSite, pathname: string): boolean {
  return pathname === METADATA_PATH || pathname === `${METADATA_PATH}${resourcePath(site)}`;
}

/**
 * The site's protected resource metadata. It names the stable URL, never a
 * regional one. No authorization server is listed until OAuth for remote MCP
 * ships: personal access tokens are sent as Bearer tokens.
 */
export function protectedResourceMetadata(site: EdgeSite): Record<string, unknown> {
  const title = site.app.charAt(0).toUpperCase() + site.app.slice(1);
  return {
    resource: `${site.origin}${resourcePath(site)}`,
    bearer_methods_supported: ['header'],
    scopes_supported: [...new Set([site.app, 'nucleum'])].flatMap((app) => [`${app}:read`, `${app}:write`]),
    resource_name: site.kind === 'mcp' ? `${title} MCP server` : `${title} API`
  };
}

/** An RFC 9457 problem in the shape the regional API uses. */
export function problem(status: number, code: string, detail: string, headers: Record<string, string> = {}): Response {
  return Response.json(
    { type: 'about:blank', title: TITLES[status] ?? 'Error', status, detail, code },
    { status, headers: { 'content-type': 'application/problem+json', ...headers } }
  );
}

/** The 401 for a request without a Bearer token, pointing at the site's metadata. */
export function unauthenticated(site: EdgeSite): Response {
  return problem(401, 'unauthenticated', 'Send a personal access token as a Bearer token.', {
    'www-authenticate': `Bearer realm="${site.app}", resource_metadata="${metadataUrl(site)}"`
  });
}

/**
 * Adds the stable `resource_metadata` parameter to a regional Bearer
 * challenge (401 or 403), so clients discover the stable URL rather than the
 * region. Any other response is returned unchanged.
 */
export function withResourceMetadata(site: EdgeSite, response: Response): Response {
  const challenge = response.headers.get('www-authenticate');
  if ((response.status !== 401 && response.status !== 403) || !challenge || !/^bearer\b/i.test(challenge)) {
    return response;
  }
  if (/\bresource_metadata=/i.test(challenge)) return response;
  const headers = new Headers(response.headers);
  const separator = /^bearer\s*$/i.test(challenge) ? ' ' : ', ';
  headers.set('www-authenticate', `${challenge}${separator}resource_metadata="${metadataUrl(site)}"`);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
