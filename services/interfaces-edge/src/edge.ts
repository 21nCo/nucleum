import type { EdgeRegion, EdgeSite, ResolvedEdgeConfig } from './config.js';
import {
  isResourcePath,
  metadataResource,
  problem,
  protectedResourceMetadata,
  withResourceMetadata
} from './metadata.js';
import { bearerToken, issuerRegion, tokenCacheKey, type RegionCache } from './region.js';

/** What the edge needs from its Worker: its config, regional transport, region cache and logging. */
export interface InterfacesEdgeOptions {
  config: ResolvedEdgeConfig;
  /** Sends a request, already addressed to the region's account origin, to that region's account Worker. */
  fetch: (region: EdgeRegion, request: Request) => Promise<Response>;
  regionCache: RegionCache;
  /** Receives failures to log. Never given a token, header or body. */
  log?: (message: string, details: Record<string, unknown>) => void;
  /** Keeps work running after the response (the Worker's `ctx.waitUntil`): pending regional attempts and cache writes. */
  waitUntil?: (work: Promise<unknown>) => void;
}

/**
 * The largest body the edge holds to resend in another region while it looks
 * up a token's region. Both regional limits are lower: 64 KiB for the API and
 * 4 MB for an MCP message.
 */
export const MAX_FORWARDED_BODY_BYTES = 4 * 1024 * 1024;

/**
 * How long a preflight or a request without a token waits for one region
 * before it is abandoned and the next region is tried, so a stalled region
 * cannot keep a healthy one from answering.
 */
export const UNAUTHENTICATED_REGION_DEADLINE_MS = 5_000;

/**
 * How long a region lookup waits for one region's answer before it also asks
 * the next region. The slow attempt is kept, never resent and never aborted,
 * because the region may hold the token and already be serving the request.
 */
export const LOOKUP_REGION_DEADLINE_MS = 5_000;

/**
 * How long a region lookup waits in all. Past it, a lookup that still has a
 * region pending answers with a retryable failure from another region, else
 * 504, and never claims the token is unknown, since the pending region may
 * hold it and may have served the request.
 */
export const LOOKUP_TOTAL_DEADLINE_MS = 30_000;

/** How long a lookup waits for the region cache; a slow cache only costs a lookup. */
export const REGION_CACHE_READ_DEADLINE_MS = 1_000;

/**
 * Serves an app's stable MCP and API hosts. Metadata is answered here without
 * a token. Every other request on a served path goes to a region with its
 * headers (cookies aside), and regional Bearer challenges name the stable
 * metadata:
 *
 * - a CORS preflight or a request without a Bearer token goes to the first
 *   region that answers it without a server error, as every region answers
 *   it the same way (CORS, 401 challenge, 405);
 * - a JWT token goes to the region that issued it;
 * - any other token goes to the region that last accepted it, else to each
 *   region in turn until one does not reject it. A token lives in one region
 *   only, and a region rejects an unknown token before any work, so trying it
 *   elsewhere has no side effects.
 *
 * A challenge names stable metadata only when a document names the exact
 * requested URL as its resource, so a URL with a query or a malformed path
 * gets no `resource_metadata`.
 */
export function createInterfacesEdge(options: InterfacesEdgeOptions): (request: Request) => Promise<Response> {
  return async (request) => {
    const url = new URL(request.url);
    const site = options.config.sites.get(url.hostname.toLowerCase());
    if (!site) return problem(404, 'not_found', 'No interface is served at this host.');
    const metadata = metadataResource(site, url.pathname);
    if (metadata) return metadataResponse(site, metadata, request.method);
    const path = regionalPath(site, url.pathname);
    if (!path) return problem(404, 'not_found', `Nothing is served at this path; use ${site.origin}${site.kind === 'mcp' ? '/mcp' : `/v1/${site.app}`}.`);

    const body = await readBody(request);
    if (body === 'too_large') {
      return problem(413, 'body_too_large', `The body may hold at most ${MAX_FORWARDED_BODY_BYTES} bytes.`);
    }
    const send = async (region: EdgeRegion, deadlineMs?: number): Promise<Response> => {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const sent = options.fetch(region, regionalRequest(request, region, path + url.search, body, controller.signal));
        if (deadlineMs === undefined) return await sent;
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(Object.assign(new Error('The region did not answer in time.'), { name: 'TimeoutError' }));
          }, deadlineMs);
        });
        return await Promise.race([sent, deadline]);
      } catch (error) {
        options.log?.('Regional request failed', { region: region.id, error: error instanceof Error ? error.name : typeof error });
        return problem(502, 'region_unavailable', 'The home region did not answer; retry the request.');
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };
    const challenged = !url.href.includes('?') && isResourcePath(site, url.pathname) ? url.pathname : null;
    const answer = (response: Response) => withResourceMetadata(site, challenged, response);

    const token = bearerToken(request);
    if (!token || request.method === 'OPTIONS') return answer(await sendToHealthyRegion(site, send));
    const issuerId = issuerRegion(token, options.config.issuers);
    const issuer = site.regions.find((region) => region.id === issuerId);
    if (issuer) return answer(await send(issuer));
    return answer(await sendToLookedUpRegion(site, token, send, options));
  };
}

/**
 * Sends a request that any region answers alike (a preflight, a request
 * without a token) to each region in turn, abandoning a region that does not
 * answer within the deadline, and returns the first answer that is not a
 * server error, else the first failure. Failed answers are discarded without
 * waiting, and the token cache is never used.
 */
async function sendToHealthyRegion(
  site: EdgeSite,
  send: (region: EdgeRegion, deadlineMs?: number) => Promise<Response>
): Promise<Response> {
  let failure: Response | null = null;
  for (const region of site.regions) {
    const response = await send(region, UNAUTHENTICATED_REGION_DEADLINE_MS);
    if (response.status < 500) {
      void discard(failure);
      return response;
    }
    if (failure) void discard(response);
    else failure = response;
  }
  return failure ?? problem(502, 'region_unavailable', 'No region answered; retry the request.');
}

/**
 * Tries the cached region, then every other region, in that order, and
 * returns the first answer in that order that neither rejects the token nor
 * is a retryable failure (a server error or a rate limit, which may come from
 * the token's own region), else the first retryable failure, else the last
 * rejection. The cached region's answer is returned unless it rejects the
 * token, so a rate limit there passes through, and the cached region is
 * forgotten only when it rejects the token, never when it is slow.
 *
 * A region that has not answered within the probe deadline is left pending
 * while the next one is asked, so one stalled region cannot hold back the
 * token's home; each region gets the request once. An answer that proves the
 * token is returned as soon as it arrives, as only the token's region can
 * give one; any other answer waits for the regions before it. The lookup is
 * bounded by the total deadline, and attempts still pending when it ends are
 * kept running (through `waitUntil`) and their answers discarded. Cache
 * writes run in the background and the cache read is bounded.
 */
async function sendToLookedUpRegion(
  site: EdgeSite,
  token: string,
  send: (region: EdgeRegion) => Promise<Response>,
  options: InterfacesEdgeOptions
): Promise<Response> {
  const background = (work: Promise<unknown>) => (options.waitUntil ? options.waitUntil(work) : void work);
  const key = await tokenCacheKey(token);
  const cachedId = await raceDeadline(cacheCall(options, 'get', () => options.regionCache.get(key)), REGION_CACHE_READ_DEADLINE_MS, null);
  const cached = site.regions.find((region) => region.id === cachedId);
  const order = cached ? [cached, ...site.regions.filter((region) => region !== cached)] : site.regions;
  const answers = new Map<EdgeRegion, Response>();
  const inFlight: Attempt[] = [];
  const total = delay(LOOKUP_TOTAL_DEADLINE_MS);
  let probe = delay(null);
  let next = 0;
  let fresh: Attempt | null = null;
  const launch = () => {
    probe.cancel();
    const region = order[next++];
    fresh = { region, answer: send(region) };
    inFlight.push(fresh);
    probe = delay(next < order.length ? LOOKUP_REGION_DEADLINE_MS : null);
  };
  /** The first conclusive answer in order, once every region before it has answered. */
  const conclusive = (): Response | null => {
    for (const region of order.slice(0, next)) {
      const response = answers.get(region);
      if (!response) return null;
      if (!rejectsToken(response) && (region === cached || !isRetryableFailure(response))) return response;
    }
    return null;
  };

  let chosen: Response | null = null;
  try {
    launch();
    while (inFlight.length > 0 && !chosen) {
      const event = await Promise.race<{ attempt: Attempt; response: Response } | 'probe' | 'total'>([
        ...inFlight.map((attempt) => attempt.answer.then((response) => ({ attempt, response }))),
        probe.promise.then(() => 'probe' as const),
        total.promise.then(() => 'total' as const)
      ]);
      if (event === 'total') break;
      if (event === 'probe') {
        launch();
        continue;
      }
      const { attempt, response } = event;
      const { region } = attempt;
      inFlight.splice(inFlight.indexOf(attempt), 1);
      answers.set(region, response);
      if (region === cached && rejectsToken(response)) background(cacheCall(options, 'delete', () => options.regionCache.delete(key)));
      if (region !== cached && provesToken(response)) {
        background(cacheCall(options, 'put', () => options.regionCache.put(key, region.id)));
        chosen = response;
      } else {
        chosen = conclusive();
      }
      if (!chosen && attempt === fresh && next < order.length) launch();
    }
  } finally {
    probe.cancel();
    total.cancel();
    for (const attempt of inFlight) background(attempt.answer.then(discard));
  }
  chosen ??= inFlight.length > 0
    ? problem(504, 'region_timeout', 'The home region did not answer in time; the request may have been processed.')
    : fallbackAnswer(order, answers);
  for (const response of answers.values()) if (response !== chosen) void discard(response);
  return chosen;
}

/** Without a conclusive answer: the first retryable failure in order, else the last rejection. */
function fallbackAnswer(order: EdgeRegion[], answers: Map<EdgeRegion, Response>): Response {
  const settled = order.map((region) => answers.get(region)).filter((response): response is Response => response !== undefined);
  return (
    settled.find(isRetryableFailure) ??
    settled.filter(rejectsToken).at(-1) ??
    problem(502, 'region_unavailable', 'No region answered; retry the request.')
  );
}

/** A region's answer the lookup is waiting for. */
interface Attempt {
  region: EdgeRegion;
  answer: Promise<Response>;
}

/** A timer that resolves after `ms` (never, for null) and can be cancelled. */
function delay(ms: number | null): { promise: Promise<void>; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<void>((resolve) => {
    if (ms !== null) timer = setTimeout(resolve, ms);
  });
  return { promise, cancel: () => timer !== undefined && clearTimeout(timer) };
}

/** The promise's value if it settles within `ms`, else `fallback`. */
async function raceDeadline<T, F>(promise: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  const timer = delay(ms);
  try {
    return await Promise.race([promise, timer.promise.then(() => fallback)]);
  } finally {
    timer.cancel();
  }
}

/** A server error or rate limit: the region may hold the token but could not serve it now. */
function isRetryableFailure(response: Response): boolean {
  return response.status >= 500 || response.status === 429;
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

/**
 * The request to send a region: the same method, headers, query and body,
 * addressed to the region's account origin. Cookies are dropped because the
 * stable hosts share the product's cookie domain and the API and MCP never
 * read cookies.
 */
function regionalRequest(
  request: Request,
  region: EdgeRegion,
  pathAndQuery: string,
  body: ArrayBuffer | null,
  signal: AbortSignal
): Request {
  const headers = new Headers(request.headers);
  headers.delete('cookie');
  headers.delete('host');
  return new Request(new URL(pathAndQuery, region.authority), {
    method: request.method,
    headers,
    body,
    redirect: 'manual',
    signal
  });
}

/** The RFC 9728 metadata of one of the site's resources, readable from any origin. */
function metadataResponse(site: EdgeSite, resource: string, method: string): Response {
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
  const response = Response.json(protectedResourceMetadata(site, resource), {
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
