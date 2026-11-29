import type { EdgeRegion, EdgeSite, ResolvedEdgeConfig } from './config.js';
import {
  isMetadataPath,
  problem,
  protectedResourceMetadata,
  unauthenticated,
  withResourceMetadata
} from './metadata.js';
import { bearerToken, issuerRegion, tokenCacheKey, type RegionCache } from './region.js';

export interface InterfacesEdgeOptions {
  config: ResolvedEdgeConfig;
  /** Sends a request to a region. */
  fetch: (request: Request) => Promise<Response>;
  regionCache: RegionCache;
  /** Receives failures to log. Never given a token, header or body. */
  log?: (message: string, details: Record<string, unknown>) => void;
}

/**
 * The largest body the edge holds to resend in another region while it looks
 * up a token's region. Both regional limits are lower: 64 KiB for the API and
 * 4 MB for an MCP message.
 */
export const MAX_FORWARDED_BODY_BYTES = 4 * 1024 * 1024;

/**
 * Serves an app's stable MCP and API hosts. Metadata is answered here without
 * a token. Every other request on a served path goes to the caller's home
 * region with its headers (cookies aside): the region that issued a JWT
 * token, else the region that last accepted the token, else each region in
 * turn until one does not reject it. A token lives in one region only, and a
 * region rejects an unknown token before any work, so trying it elsewhere has
 * no side effects.
 */
export function createInterfacesEdge(options: InterfacesEdgeOptions): (request: Request) => Promise<Response> {
  return async (request) => {
    const url = new URL(request.url);
    const site = options.config.sites.get(url.hostname.toLowerCase());
    if (!site) return problem(404, 'not_found', 'No interface is served at this host.');
    if (isMetadataPath(site, url.pathname)) return metadataResponse(site, request.method);
    const path = regionalPath(site, url.pathname);
    if (!path) return problem(404, 'not_found', `Nothing is served at this path; use ${site.origin}${site.kind === 'mcp' ? '/mcp' : `/v1/${site.app}`}.`);

    const body = await readBody(request);
    if (body === 'too_large') {
      return problem(413, 'body_too_large', `The body may hold at most ${MAX_FORWARDED_BODY_BYTES} bytes.`);
    }
    const send = async (region: EdgeRegion): Promise<Response> => {
      try {
        return await options.fetch(regionalRequest(request, region, path + url.search, body));
      } catch (error) {
        options.log?.('Regional request failed', { region: region.id, error: error instanceof Error ? error.name : typeof error });
        return problem(502, 'region_unavailable', 'The home region did not answer; retry the request.');
      }
    };

    const token = bearerToken(request);
    if (!token) {
      // A CORS preflight carries no token and is answered alike in every region.
      return request.method === 'OPTIONS' ? send(site.regions[0]) : unauthenticated(site);
    }
    const issuerId = issuerRegion(token, options.config.issuers);
    const issuer = site.regions.find((region) => region.id === issuerId);
    if (issuer) return withResourceMetadata(site, await send(issuer));
    return withResourceMetadata(site, await sendToLookedUpRegion(site, token, send, options));
  };
}

/** Tries the cached region, then every other region, keeping the first answer that does not reject the token. */
async function sendToLookedUpRegion(
  site: EdgeSite,
  token: string,
  send: (region: EdgeRegion) => Promise<Response>,
  options: InterfacesEdgeOptions
): Promise<Response> {
  const key = await tokenCacheKey(token);
  const cachedId = await cacheCall(options, 'get', () => options.regionCache.get(key));
  const cached = site.regions.find((region) => region.id === cachedId);
  let failure: Response | null = null;
  let rejection: Response | null = null;
  if (cached) {
    const response = await send(cached);
    if (!rejectsToken(response)) return response;
    rejection = response;
    await cacheCall(options, 'delete', () => options.regionCache.delete(key));
  }
  for (const region of site.regions) {
    if (region === cached) continue;
    const response = await send(region);
    if (rejectsToken(response)) {
      await discard(rejection);
      rejection = response;
    } else if (response.status >= 500) {
      // The token may live in this region: answer with its failure unless another region accepts the token.
      if (failure) await discard(response);
      else failure = response;
    } else {
      await Promise.all([discard(failure), discard(rejection)]);
      if (provesToken(response)) await cacheCall(options, 'put', () => options.regionCache.put(key, region.id));
      return response;
    }
  }
  if (failure) {
    await discard(rejection);
    return failure;
  }
  // Every configured region was tried, so a rejection is always held here.
  return rejection ?? unauthenticated(site);
}

/** A 401 Bearer challenge: the region does not know the token, or it expired or was revoked. */
function rejectsToken(response: Response): boolean {
  return response.status === 401 && /^bearer\b/i.test(response.headers.get('www-authenticate') ?? '');
}

/**
 * Whether the region authenticated the token: a success, or a 403 for a
 * missing scope. Other 4xx answers can come before authentication (an unknown
 * route, a wrong method), so they are returned without caching the region.
 */
function provesToken(response: Response): boolean {
  return response.ok || (response.status === 403 && /insufficient_scope/.test(response.headers.get('www-authenticate') ?? ''));
}

/** The regional path of a stable one: `/mcp` and `/mcp/<app>` on the MCP host, `/v1/<app>/...` on the API host. */
function regionalPath(site: EdgeSite, pathname: string): string | null {
  if (site.kind === 'mcp') {
    return pathname === '/mcp' || pathname === `/mcp/${site.app}` ? `/mcp/${site.app}` : null;
  }
  return pathname === `/v1/${site.app}` || pathname.startsWith(`/v1/${site.app}/`) ? pathname : null;
}

function regionalRequest(request: Request, region: EdgeRegion, pathAndQuery: string, body: ArrayBuffer | null): Request {
  const headers = new Headers(request.headers);
  // Stable hosts share the product's cookie domain; the API and MCP never read cookies.
  headers.delete('cookie');
  headers.delete('host');
  return new Request(new URL(pathAndQuery, region.authority), {
    method: request.method,
    headers,
    body,
    redirect: 'manual'
  });
}

function metadataResponse(site: EdgeSite, method: string): Response {
  const cors = { 'access-control-allow-origin': '*' };
  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: { ...cors, 'access-control-allow-methods': 'GET, HEAD, OPTIONS', 'access-control-allow-headers': '*' }
    });
  }
  if (method !== 'GET' && method !== 'HEAD') {
    return problem(405, 'method_not_allowed', 'Use GET for this path.', { allow: 'GET, HEAD, OPTIONS' });
  }
  const response = Response.json(protectedResourceMetadata(site), {
    headers: { ...cors, 'cache-control': 'public, max-age=3600' }
  });
  return method === 'HEAD' ? new Response(null, { headers: response.headers }) : response;
}

/** The request body, buffered so it can be resent, or `too_large` past the limit. */
async function readBody(request: Request): Promise<ArrayBuffer | null | 'too_large'> {
  if (request.method === 'GET' || request.method === 'HEAD' || !request.body) return null;
  if (Number(request.headers.get('content-length') ?? 0) > MAX_FORWARDED_BODY_BYTES) return 'too_large';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    size += next.value.byteLength;
    if (size > MAX_FORWARDED_BODY_BYTES) {
      await reader.cancel();
      return 'too_large';
    }
    chunks.push(next.value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body.buffer;
}

async function discard(response: Response | null): Promise<void> {
  await response?.body?.cancel().catch(() => undefined);
}

/** Runs a region cache call; a cache failure only costs a lookup, so it is logged and ignored. */
async function cacheCall<T>(options: InterfacesEdgeOptions, operation: string, call: () => Promise<T>): Promise<T | null> {
  try {
    return await call();
  } catch (error) {
    options.log?.('Region cache failed', { operation, error: error instanceof Error ? error.name : typeof error });
    return null;
  }
}
