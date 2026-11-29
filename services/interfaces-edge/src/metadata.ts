import type { EdgeSite } from './config.js';

/** Where OAuth protected resource metadata (RFC 9728) is served. */
export const METADATA_PATH = '/.well-known/oauth-protected-resource';

const TITLES: Record<number, string> = {
  404: 'Not Found',
  405: 'Method Not Allowed',
  413: 'Content Too Large',
  502: 'Bad Gateway',
  503: 'Service Unavailable'
};

/** The resource paths a site serves: `/mcp` and `/mcp/<app>` on the MCP host, the app's API root on the API host. */
export function resourcePaths(site: EdgeSite): string[] {
  return site.kind === 'mcp' ? ['/mcp', `/mcp/${site.app}`] : [`/v1/${site.app}`];
}

/**
 * The resource a served request path belongs to: `/mcp/<app>` for itself and
 * `/mcp` for the bare MCP path, or the API root for every API path.
 */
export function resourcePathFor(site: EdgeSite, pathname: string): string {
  return resourcePaths(site).includes(pathname) ? pathname : resourcePaths(site)[0];
}

/**
 * The resource whose metadata a path asks for: the RFC 9728 path of a served
 * resource, or the site's first resource for the bare path clients fall back
 * to. Null for any other path.
 */
export function metadataResource(site: EdgeSite, pathname: string): string | null {
  if (pathname === METADATA_PATH) return resourcePaths(site)[0];
  return resourcePaths(site).find((resource) => pathname === `${METADATA_PATH}${resource}`) ?? null;
}

/** The stable metadata URL of a resource, derived from it as RFC 9728 describes. */
export function metadataUrl(site: EdgeSite, resource: string): string {
  return `${site.origin}${METADATA_PATH}${resource}`;
}

/**
 * The site's protected resource metadata. It names the stable URL, never a
 * regional one. No authorization server is listed until OAuth for remote MCP
 * ships: personal access tokens are sent as Bearer tokens.
 */
export function protectedResourceMetadata(site: EdgeSite, resource: string): Record<string, unknown> {
  const title = site.app.charAt(0).toUpperCase() + site.app.slice(1);
  return {
    resource: `${site.origin}${resource}`,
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

/**
 * Adds the stable `resource_metadata` parameter of a resource to a regional
 * Bearer challenge (401 or 403), so clients discover the stable URL rather
 * than the region; a regional `resource_metadata` is replaced. Any other
 * response is returned unchanged.
 */
export function withResourceMetadata(site: EdgeSite, resource: string, response: Response): Response {
  const challenge = response.headers.get('www-authenticate');
  if ((response.status !== 401 && response.status !== 403) || !challenge || !/^bearer\b/i.test(challenge)) {
    return response;
  }
  const params = (challenge.slice('bearer'.length).match(/[\w-]+=(?:"[^"]*"|[^,\s]*)/g) ?? [])
    .filter((param) => !/^resource_metadata=/i.test(param));
  params.push(`resource_metadata="${metadataUrl(site, resource)}"`);
  const headers = new Headers(response.headers);
  headers.set('www-authenticate', `Bearer ${params.join(', ')}`);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
