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
 * How long a region lookup waits for one region's token probe, from sending it
 * through reading a 2xx answer's body, before it counts as a failure, and for the cached
 * region's answer before it also probes the other regions in case the cache
 * entry is stale.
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
 * to its MCP path before anything else (401 Bearer for an unknown token, 403
 * Bearer `insufficient_scope` for a token without the app's scope) and then
 * answers `ping` without any other work (authenticating records the token's
 * last use). Only that `ping` result or that 403 proves the token; see
 * {@link classifyProbe}.
 */
const PROBE_ID = 'interfaces-edge-probe';
const PROBE_MESSAGE = JSON.stringify({ jsonrpc: '2.0', id: PROBE_ID, method: 'ping' });

/** The largest probe answer body the edge reads to find the `ping` result. */
const PROBE_ANSWER_MAX_CHARS = 64 * 1024;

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
 *   region whose token probe proves it (its `ping` result or a 403
 *   `insufficient_scope`). A token lives in one region only, so the request
 *   is sent once, to that region, unless the region rejects the token, which
 *   it does before any work; without a proof the request only moves to
 *   another region after a 401 Bearer rejection.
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
    const probe = async (region: EdgeRegion): Promise<Probe> => {
      const started = Date.now();
      const response = await dispatch(region, (signal) => probeRequest(request, site, region, signal), LOOKUP_PROBE_DEADLINE_MS);
      const kind = await classifyProbe(response, LOOKUP_PROBE_DEADLINE_MS - (Date.now() - started));
      if (kind === 'failure' && isRetryableFailure(response)) return { region, kind, response };
      void discard(response);
      if (kind !== 'failure') return { region, kind, response: null };
      options.log?.('Regional request failed', { region: region.id, error: 'ProbeBodyTimeout' });
      return { region, kind, response: problem(504, 'region_timeout', 'The region did not answer in time; retry the request.') };
    };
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
 *   meanwhile, and only one that proves the token (the cached region is stale
 *   and will reject it) gets the request and replaces the cache entry; else
 *   the cached region's answer is awaited, under the answer deadline;
 * - a cached region that rejects the token leads to probing the others;
 * - without a region that proves the token, see {@link answerUnproven}.
 *
 * An inconclusive probe answer (see {@link classifyProbe}) never picks or
 * caches a region. Each request goes out under the answer deadline. Each
 * lookup makes at most one cache write, in the background through
 * `waitUntil`, and the cache read is bounded.
 */
async function sendToLookedUpRegion(
  site: EdgeSite,
  token: string,
  regional: { send: (region: EdgeRegion) => Promise<Response>; probe: (region: EdgeRegion) => Promise<Probe> },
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

/**
 * What a token probe shows about a region: `proof` that it holds the token,
 * `rejection` (a 401 Bearer: it does not), `failure` (5xx, 429 or no answer:
 * it may, but cannot serve now) or `inconclusive` (any other answer, such as a
 * routing 404, 400, 405, 406 or 415 from a region without the MCP route: it
 * may hold the token).
 */
type ProbeKind = 'proof' | 'rejection' | 'failure' | 'inconclusive';

/** A token probe's result from one region; the answer is kept for a failure only. */
interface Probe {
  region: EdgeRegion;
  kind: ProbeKind;
  response: Response | null;
}

/** The region whose probe proved the token, else every probe's answer in config order. */
interface Search {
  home: EdgeRegion | null;
  answers: Probe[];
}

/**
 * Without a region that proves the token, the request goes in config order to
 * the regions whose probe was inconclusive (one may be the home region), then
 * to the first region that rejected the token for its routing answer, unless
 * the cached region already rejected it. It moves on only after a 401 Bearer
 * rejection, which a region gives before any work, so it never runs in two
 * regions. The first other answer is returned (the home region's answer, or a
 * routing answer such as 404, 405 or 400 with its CORS headers); after only
 * rejections, the first probe failure, as the token may live in the failed
 * region, else the last rejection. Nothing is cached.
 */
async function answerUnproven(
  answers: Probe[],
  rejection: Response | null,
  send: (region: EdgeRegion) => Promise<Response>
): Promise<Response> {
  const failure = answers.find((probe) => probe.kind === 'failure')?.response ?? null;
  for (const { response } of answers) if (response !== failure) void discard(response);
  const rejecting = rejection ? undefined : answers.find((probe) => probe.kind === 'rejection')?.region;
  const targets = answers.filter((probe) => probe.kind === 'inconclusive').map((probe) => probe.region);
  if (rejecting) targets.push(rejecting);
  let rejected = rejection;
  for (const region of targets) {
    const response = await send(region);
    void discard(rejected);
    if (!rejectsToken(response)) {
      void discard(failure);
      return response;
    }
    rejected = response;
  }
  if (failure) {
    void discard(rejected);
    return failure;
  }
  return rejected ?? problem(502, 'region_unavailable', 'No region answered; retry the request.');
}

/**
 * Probes every region at once and settles on the first that proves the
 * token, discarding the other probes' answers in the background; without
 * one, it waits for every probe (each bounded by the probe deadline) and
 * returns them in config order. Only a proof ends the wait early.
 */
async function findHome(
  regions: EdgeRegion[],
  probe: (region: EdgeRegion) => Promise<Probe>,
  background: (work: Promise<unknown>) => void
): Promise<Search> {
  const probes = regions.map(probe);
  const home = await new Promise<EdgeRegion | null>((resolve) => {
    let left = probes.length;
    if (left === 0) resolve(null);
    for (const pending of probes) {
      void pending.then((result) => {
        if (result.kind === 'proof') resolve(result.region);
        else if (--left === 0) resolve(null);
      });
    }
  });
  if (home) {
    for (const pending of probes) background(pending.then((result) => discard(result.response)));
    return { home, answers: [] };
  }
  return { home: null, answers: await Promise.all(probes) };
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

/**
 * What a token probe's answer shows. Proof is positive only: a 2xx whose body
 * holds the result of the edge's `ping` (JSON, or an SSE `data:` line), or a
 * 403 Bearer `insufficient_scope`. A 2xx body is read within the rest of the
 * probe deadline (`remainingMs`) and the size limit; a body that does not
 * arrive in time or fails is a failure.
 */
async function classifyProbe(response: Response, remainingMs: number): Promise<ProbeKind> {
  if (rejectsToken(response)) return 'rejection';
  if (isRetryableFailure(response)) return 'failure';
  if (response.status === 403 && bearerError(response.headers.get('www-authenticate') ?? '') === 'insufficient_scope') return 'proof';
  if (response.status < 200 || response.status >= 300) return 'inconclusive';
  const found = await holdsPingResult(response, remainingMs);
  if (found === null) return 'failure';
  return found ? 'proof' : 'inconclusive';
}

/**
 * Whether a probe answer's body holds the `ping` result, checked as each chunk
 * arrives (an SSE stream may stay open after its event), within the size
 * limit; null if the body fails or does not arrive within `ms`. The rest of
 * the body is cancelled.
 */
async function holdsPingResult(response: Response, ms: number): Promise<boolean | null> {
  const reader = response.body?.getReader();
  if (!reader) return false;
  const read = async (): Promise<boolean> => {
    const decoder = new TextDecoder();
    let text = '';
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      text += decoder.decode(next.value, { stream: true });
      if (text.length > PROBE_ANSWER_MAX_CHARS) return false;
      if (isPingResult(text, false)) return true;
    }
    return isPingResult(text + decoder.decode(), true);
  };
  const found = await raceDeadline(read().catch(() => null), Math.max(ms, 0), null);
  void reader.cancel().catch(() => undefined);
  return found;
}

/**
 * Whether a body holds the JSON-RPC result of the edge's `ping`: in a complete
 * SSE event (ended by a blank line; an unfinished last event is dropped, as
 * SSE does), or, once the body has ended, as the whole JSON body.
 */
function isPingResult(text: string, ended: boolean): boolean {
  const events = text.split(/\r?\n\r?\n/);
  events.pop();
  const data = events.map((event) =>
    event
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5))
      .join('\n')
  );
  const messages = ended ? [text, ...data] : data;
  return messages.some((message) => {
    try {
      const parsed: unknown = JSON.parse(message);
      if (typeof parsed !== 'object' || parsed === null) return false;
      const { jsonrpc, id, result } = parsed as Record<string, unknown>;
      const success = typeof result === 'object' && result !== null && !Array.isArray(result) && !('error' in parsed);
      return jsonrpc === '2.0' && id === PROBE_ID && success;
    } catch {
      return false;
    }
  });
}

/** The `error` parameter of a Bearer challenge, read with a linear scan that keeps quoted values whole. */
function bearerError(challenge: string): string | null {
  if (!/^bearer(?: |$)/i.test(challenge)) return null;
  const params = challenge.slice('bearer'.length);
  let at = 0;
  while (at < params.length) {
    while (params[at] === ' ' || params[at] === ',') at++;
    const equals = params.indexOf('=', at);
    if (equals < 0) return null;
    const name = params.slice(at, equals).trim().toLowerCase();
    let value: string;
    if (params[equals + 1] === '"') {
      const close = params.indexOf('"', equals + 2);
      if (close < 0) return null;
      value = params.slice(equals + 2, close);
      at = close + 1;
      const next = params.slice(at).trimStart();
      if (next !== '' && !next.startsWith(',')) return null;
    } else {
      const comma = params.indexOf(',', equals + 1);
      at = comma < 0 ? params.length : comma;
      value = params.slice(equals + 1, at).trim();
    }
    if (name === 'error') return value;
  }
  return null;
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
