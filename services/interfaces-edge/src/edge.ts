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
 * How long a region lookup waits for one region's token probe before it
 * aborts it, and for the cached region's answer before it also probes the
 * other regions in case the cache entry is stale.
 */
export const LOOKUP_PROBE_DEADLINE_MS = 5_000;

/**
 * How long the edge waits for a region's answer to a request it sent there
 * with a token. Past it, the edge answers 504, saying the request may have
 * been processed, and keeps the attempt running (never aborted or resent).
 */
export const REGION_ANSWER_DEADLINE_MS = 60_000;

/**
 * The token probe: an MCP `ping`. A region authenticates the token on a POST
 * to its MCP path before anything else (401 Bearer for an unknown token) and
 * then answers `ping` without any other work (authenticating records the
 * token's last use), so any other answer that is not a retryable failure
 * proves the token.
 */
const PROBE_MESSAGE = JSON.stringify({ jsonrpc: '2.0', id: 'interfaces-edge-probe', method: 'ping' });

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
 * - any other token goes to the region that last accepted it, else to the
 *   region whose token probe proves it. A token lives in one region only, so
 *   the request is sent once, to that region, unless the region rejects the
 *   token, which it does before any work; a token no region knows goes to the
 *   first region, which rejects it (or routes it) before any work.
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
    const dispatch = async (region: EdgeRegion, build: (signal: AbortSignal) => Request, deadlineMs?: number): Promise<Response> => {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const sent = options.fetch(region, build(controller.signal));
        if (deadlineMs === undefined) return await sent;
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(Object.assign(new Error('The region did not answer in time.'), { name: 'TimeoutError' }));
          }, deadlineMs);
        });
        return await Promise.race([sent, deadline]);
      } catch (error) {
        const name = error instanceof Error ? error.name : typeof error;
        options.log?.('Regional request failed', { region: region.id, error: name });
        return name === 'TimeoutError'
          ? problem(504, 'region_timeout', 'The region did not answer in time; retry the request.')
          : problem(502, 'region_unavailable', 'The home region did not answer; retry the request.');
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };
    const send = (region: EdgeRegion, deadlineMs?: number) =>
      dispatch(region, (signal) => regionalRequest(request, region, path + url.search, body, signal), deadlineMs);
    /** Sends a request with a token; past the answer deadline the attempt is kept running and its answer discarded. */
    const deliver = async (region: EdgeRegion): Promise<Response> => {
      const attempt = send(region);
      const response = await raceDeadline(attempt, REGION_ANSWER_DEADLINE_MS, null);
      if (response) return response;
      const late = attempt.then(discard);
      if (options.waitUntil) options.waitUntil(late);
      return problem(504, 'region_timeout', 'The home region did not answer in time; the request may have been processed.');
    };
    const challenged = !url.href.includes('?') && isResourcePath(site, url.pathname) ? url.pathname : null;
    const answer = (response: Response) => withResourceMetadata(site, challenged, response);

    const token = bearerToken(request);
    if (!token || request.method === 'OPTIONS') return answer(await sendToHealthyRegion(site, send));
    const issuerId = issuerRegion(token, options.config.issuers);
    const issuer = site.regions.find((region) => region.id === issuerId);
    if (issuer) return answer(await deliver(issuer));
    const probe = (region: EdgeRegion) =>
      dispatch(region, (signal) => probeRequest(request, site, region, signal), LOOKUP_PROBE_DEADLINE_MS);
    return answer(await sendToLookedUpRegion(site, token, { send: deliver, probe }, options));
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
 * Sends a request with an opaque token to the token's region: the cached
 * region, else the region whose probe proves the token. A token lives in one
 * region and a region rejects a token it does not hold before any work, so
 * the request only runs where the token lives:
 *
 * - the cached region's answer is returned unless it rejects the token; if it
 *   has not answered within the probe deadline, the other regions are probed
 *   meanwhile, and one that proves the token (the cached region is stale and
 *   will reject it) gets the request and replaces the cache entry;
 * - a cached region that rejects the token leads to probing the others;
 * - without a region that proves the token, the request goes to a region that
 *   rejected it, which answers before any work (a routing answer such as 404,
 *   405 or 400, or its 401), and that answer is returned unless it is a
 *   rejection and another region's probe failed (5xx, timeout or 429): the
 *   token may live there, so the first such failure is returned.
 *
 * Each request goes out under the answer deadline. Each lookup makes at most
 * one cache write, in the background through `waitUntil`, and the cache read
 * is bounded.
 */
async function sendToLookedUpRegion(
  site: EdgeSite,
  token: string,
  regional: { send: (region: EdgeRegion) => Promise<Response>; probe: (region: EdgeRegion) => Promise<Response> },
  options: InterfacesEdgeOptions
): Promise<Response> {
  const background = (work: Promise<unknown>) => (options.waitUntil ? options.waitUntil(work) : void work);
  const key = await tokenCacheKey(token);
  const cachedId = await raceDeadline(cacheCall(options, 'get', () => options.regionCache.get(key)), REGION_CACHE_READ_DEADLINE_MS, null);
  const cached = site.regions.find((region) => region.id === cachedId);
  const others = site.regions.filter((region) => region !== cached);
  const sendHome = (home: EdgeRegion) => {
    background(cacheCall(options, 'put', () => options.regionCache.put(key, home.id)));
    return regional.send(home);
  };
  let search: Promise<Search> | null = null;
  let rejection: Response | null = null;
  if (cached) {
    const attempt = regional.send(cached);
    let response = await raceDeadline(attempt, LOOKUP_PROBE_DEADLINE_MS, null);
    if (!response) {
      search = findHome(others, regional.probe, background);
      const first = await Promise.race<Response | EdgeRegion>([attempt, search.then<Response | EdgeRegion>(({ home }) => home ?? attempt)]);
      if (!(first instanceof Response)) {
        background(attempt.then(discard));
        return sendHome(first);
      }
      response = first;
    }
    if (!rejectsToken(response)) {
      if (search) background(search.then(({ answers }) => Promise.all(answers.map((probe) => discard(probe.response)))));
      return response;
    }
    rejection = response;
  }
  const { home, answers } = await (search ?? findHome(others, regional.probe, background));
  if (home) {
    void discard(rejection);
    return sendHome(home);
  }
  if (cached) background(cacheCall(options, 'delete', () => options.regionCache.delete(key)));
  return answerUnproven(answers, rejection, regional.send);
}

/** A token probe's answer from one region. */
interface Probe {
  region: EdgeRegion;
  response: Response;
}

/** The region whose probe proved the token, else every probe's answer in config order. */
interface Search {
  home: EdgeRegion | null;
  answers: Probe[];
}

/**
 * Without a region that proves the token: the answer of a region that
 * rejected it (the cached region's, else one the request is sent to now),
 * unless that is a rejection and a probe failed, as the token may live in the
 * failed region; then the first probe failure.
 */
async function answerUnproven(
  answers: Probe[],
  rejection: Response | null,
  send: (region: EdgeRegion) => Promise<Response>
): Promise<Response> {
  const failure = answers.find((probe) => isRetryableFailure(probe.response))?.response ?? null;
  const rejecting = answers.find((probe) => rejectsToken(probe.response))?.region;
  for (const { response } of answers) if (response !== failure) void discard(response);
  const routed = rejection ?? (rejecting ? await send(rejecting) : null);
  if (routed && !(failure && rejectsToken(routed))) {
    void discard(failure);
    return routed;
  }
  void discard(routed);
  return failure ?? problem(502, 'region_unavailable', 'No region answered; retry the request.');
}

/**
 * Probes every region at once and settles on the first that proves the
 * token, discarding the other probes' answers in the background; without
 * one, it waits for every probe (each bounded by the probe deadline) and
 * returns their answers in config order.
 */
async function findHome(
  regions: EdgeRegion[],
  probe: (region: EdgeRegion) => Promise<Response>,
  background: (work: Promise<unknown>) => void
): Promise<Search> {
  const probes = regions.map(probe);
  const home = await new Promise<EdgeRegion | null>((resolve) => {
    let left = probes.length;
    if (left === 0) resolve(null);
    probes.forEach((answer, index) =>
      void answer.then((response) => {
        if (provesToken(response)) resolve(regions[index]);
        else if (--left === 0) resolve(null);
      })
    );
  });
  if (home) {
    for (const answer of probes) background(answer.then(discard));
    return { home, answers: [] };
  }
  const responses = await Promise.all(probes);
  return { home: null, answers: regions.map((region, index) => ({ region, response: responses[index] })) };
}

/** The promise's value if it settles within `ms`, else `fallback`. */
async function raceDeadline<T, F>(promise: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<F>((resolve) => (timer = setTimeout(() => resolve(fallback), ms)))]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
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

/** Whether a probe shows the region authenticated the token: any answer but a rejection or a retryable failure. */
function provesToken(response: Response): boolean {
  return !rejectsToken(response) && !isRetryableFailure(response);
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

/**
 * The token probe for a region: a `ping` to the app's MCP path carrying the
 * caller's token, origin (so a probe answer the edge returns has the region's
 * CORS headers) and client address, and nothing else.
 */
function probeRequest(request: Request, site: EdgeSite, region: EdgeRegion, signal: AbortSignal): Request {
  const headers = new Headers({ 'content-type': 'application/json', accept: 'application/json, text/event-stream' });
  for (const name of ['authorization', 'origin', 'cf-connecting-ip']) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return new Request(new URL(`/mcp/${site.app}`, region.authority), {
    method: 'POST',
    headers,
    body: PROBE_MESSAGE,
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
