import type { EdgeSite } from './config.js';

/** Where OAuth protected resource metadata (RFC 9728) is served. */
export const METADATA_PATH = '/.well-known/oauth-protected-resource';

const TITLES: Record<number, string> = {
  404: 'Not Found',
  405: 'Method Not Allowed',
  413: 'Content Too Large',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout'
};

/** The resource paths a site serves: `/mcp` and `/mcp/<app>` on the MCP host, the app's API root on the API host. */
export function resourcePaths(site: EdgeSite): string[] {
  return site.kind === 'mcp' ? ['/mcp', `/mcp/${site.app}`] : [`/v1/${site.app}`];
}

/**
 * Whether a path is a protected resource of the site: one of its resource
 * paths, or a well-formed path under the app's API root (no empty or dot
 * segment), which is its own resource so that its metadata `resource` is the
 * URL the client requested (RFC 9728 §3.3).
 */
export function isResourcePath(site: EdgeSite, pathname: string): boolean {
  if (resourcePaths(site).includes(pathname)) return true;
  const root = `/v1/${site.app}/`;
  return site.kind === 'api' && pathname.startsWith(root) && pathname.slice(root.length).split('/').every(isPlainSegment);
}

/** A path segment that is neither empty nor a dot segment, plain or percent-encoded, and decodes as UTF-8. */
function isPlainSegment(segment: string): boolean {
  if (segment === '' || /^(?:\.|%2e){1,2}$/i.test(segment)) return false;
  try {
    decodeURIComponent(segment);
    return true;
  } catch {
    return false;
  }
}

/**
 * The resource whose metadata a path asks for: the RFC 9728 path of a served
 * resource, or the site's first resource for the bare path clients fall back
 * to. Null for any other path.
 */
export function metadataResource(site: EdgeSite, pathname: string): string | null {
  if (pathname === METADATA_PATH) return resourcePaths(site)[0];
  if (!pathname.startsWith(`${METADATA_PATH}/`)) return null;
  const resource = pathname.slice(METADATA_PATH.length);
  return isResourcePath(site, resource) ? resource : null;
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
 * than the region; a regional `resource_metadata` is replaced. A null
 * resource (a URL no metadata document names exactly) only removes the
 * regional parameter. Any other response is returned unchanged.
 */
export function withResourceMetadata(site: EdgeSite, resource: string | null, response: Response): Response {
  const challenge = response.headers.get('www-authenticate');
  if ((response.status !== 401 && response.status !== 403) || !challenge || !/^bearer\b/i.test(challenge)) {
    return response;
  }
  const params = (challenge.slice('bearer'.length).match(/[\w-]+=(?:"[^"]*"|[^,\s]*)/g) ?? [])
    .filter((param) => !/^resource_metadata=/i.test(param));
  if (resource !== null) params.push(`resource_metadata="${metadataUrl(site, resource)}"`);
  const headers = new Headers(response.headers);
  headers.set('www-authenticate', params.length ? `Bearer ${params.join(', ')}` : 'Bearer');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
