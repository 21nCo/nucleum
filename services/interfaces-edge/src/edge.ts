import { Hono } from 'hono';
import type { AuthFnError } from 'authfn';
import {
  createAuthFnBearerIdentityResolver,
  createAuthFnCanonicalGateway,
  type AuthFnCanonicalGateway,
  type AuthFnCredentialPlacementIndex,
  type AuthFnIdentityPlacementDirectoryAdapter
} from '@authfn/multi-region';
import { MAX_BODY_BYTES as API_MAX_BODY_BYTES } from '../../account/src/api/limits.js';
import { ApiProblem } from '../../account/src/api/problem.js';
import { registerAccountCors } from '../../account/src/http/cors.js';
import { interfaceRoutingAudience, parseInterfaceRoutingKeyring } from '../../account/src/interfaces/routing.js';
import { edgeSites, type EdgeConfig, type EdgeSite } from './config.js';
import { isResourcePath, metadataResource, resourceMetadata, stableChallenge } from './metadata.js';

/** The largest body forwarded to each kind of site: the v1 API's own limit, and McpFn's for a message. */
export const MAX_BODY_BYTES = { api: API_MAX_BODY_BYTES, mcp: 4 * 1024 * 1024 } as const;

/** How long the edge waits for a region's answer before it answers 504. */
export const REGION_TIMEOUT_MS = 60_000;

const RETRY_AFTER = { 'retry-after': '5' };

/** What the edge needs from its Worker. */
export interface InterfacesEdgeOptions {
  config: EdgeConfig;
  /** The regions' identity placements. */
  placementDirectory: AuthFnIdentityPlacementDirectoryAdapter;
  /** The regions' personal access token placements. */
  credentialIndex: AuthFnCredentialPlacementIndex;
  /** Reads the JSON keyring that signs routing assertions, so a rotated one is picked up. */
  readKeyring: () => Promise<string | undefined>;
  /** Sends a request, addressed to the region's account origin, to its account Worker. */
  fetch: (regionId: string, request: Request) => Promise<Response>;
  /** Receives failures to log, never with a token, header or body. */
  log?: (message: string, details: Record<string, unknown>) => void;
}

/**
 * Serves the stable MCP and API hosts. Preflights and protected resource
 * metadata are answered here. Any other request on a served path goes through
 * AuthFn's canonical gateway, which finds the home region of its bearer token
 * in the placement stores, signs a routing assertion and sends it to that
 * region only. The region verifies both; the edge never decodes a token.
 */
export function createInterfacesEdge(options: InterfacesEdgeOptions): (request: Request) => Promise<Response> {
  const sites = edgeSites(options.config);
  const loadGateways = createGatewayLoader(sites, options);
  const app = new Hono();
  registerAccountCors(app, options.config.corsOrigins);
  app.onError((error) => {
    options.log?.('Interfaces edge request failed', { error: error.name });
    return new ApiProblem(503, 'unavailable', 'The service is unavailable. Try again shortly.', {}, RETRY_AFTER)
      .toResponse();
  });
  app.all('*', async ({ req: { raw: request } }) => {
    const url = new URL(request.url);
    const { origin, pathname } = url;
    const site = sites.get(origin);
    if (!site) return notFound();
    const resource = metadataResource(site, url);
    if (resource) return answerMetadata(site, resource, request.method);
    if (!isResourcePath(site, pathname)) return notFound();
    const gateway = (await loadGateways()).get(origin);
    if (!gateway) return notFound();
    const headers = new Headers(request.headers);
    headers.delete('cookie');
    const response = await gateway.handle(new Request(request, { headers }));
    return withStableChallenge(site, url, response, options.log);
  });
  return async (request) => app.fetch(request);
}

function notFound(): Response {
  return new ApiProblem(404, 'not_found', 'Nothing is served at this path.').toResponse();
}

function answerMetadata(site: EdgeSite, resource: string, method: string): Response {
  if (method !== 'GET' && method !== 'HEAD') {
    return new ApiProblem(405, 'method_not_allowed', 'Use GET for this path.', {}, { allow: 'GET, HEAD' }).toResponse();
  }
  return Response.json(resourceMetadata(site, resource), { headers: { 'cache-control': 'public, max-age=300' } });
}

/** Builds each site's gateway once per keyring, so their placement caches outlive a request. */
function createGatewayLoader(sites: Map<string, EdgeSite>, options: InterfacesEdgeOptions) {
  let loaded: { keyring: string | undefined; gateways: Map<string, AuthFnCanonicalGateway> } | undefined;
  return async () => {
    const keyring = await options.readKeyring();
    if (loaded?.keyring !== keyring || !loaded) {
      const gateways = Array.from(sites, ([origin, site]): [string, AuthFnCanonicalGateway] =>
        [origin, createSiteGateway(site, options, keyring)]);
      loaded = { keyring, gateways: new Map(gateways) };
    }
    return loaded.gateways;
  };
}

function createSiteGateway(
  site: EdgeSite,
  { placementDirectory, credentialIndex, fetch, log }: InterfacesEdgeOptions,
  keyring: string | undefined
): AuthFnCanonicalGateway {
  const maxBodyBytes = MAX_BODY_BYTES[site.kind];
  return createAuthFnCanonicalGateway<string>({
    publicAuthority: site.origin,
    placementDirectory,
    keyring: parseInterfaceRoutingKeyring(keyring),
    resolveIdentity: () => null,
    selectInitialRegion: () => {
      throw new Error('The interfaces edge never places an identity.');
    },
    resolveCell: (regionId) => site.authorities[regionId]
      ? { regionId, audience: interfaceRoutingAudience(regionId), target: regionId }
      : null,
    dispatch: async (regionId, request) => {
      const { pathname, search } = new URL(request.url);
      const regional = new Request(`${site.authorities[regionId]}${pathname}${search}`, request);
      try {
        return await withinDeadline(fetch(regionId, regional));
      } catch (error) {
        log?.('Interfaces edge region failed', {
          region: regionId,
          error: error instanceof Error ? error.name : typeof error
        });
        throw error;
      }
    },
    resourceRoutes: {
      classify: () => site.kind,
      resolveIdentity: createAuthFnBearerIdentityResolver({ index: credentialIndex }),
      maxBodyBytes,
      challenge: (request) => new ApiProblem(
        401,
        'unauthenticated',
        'Send a valid personal access token as a Bearer token.',
        {},
        {
          'cache-control': 'no-store',
          'www-authenticate': stableChallenge(site, new URL(request.url), 401)
        }
      ).toResponse(),
      formatError: (_request, error) => gatewayProblem(error, maxBodyBytes).toResponse()
    }
  });
}

/** The problem for a request the gateway could not deliver or get answered. */
function gatewayProblem(error: AuthFnError, maxBodyBytes: number): ApiProblem {
  if (error.status === 413) {
    return new ApiProblem(413, 'body_too_large', `The body may hold at most ${maxBodyBytes} bytes.`);
  }
  if (error.status === 408) {
    return new ApiProblem(408, 'request_timeout', 'The request body did not arrive in time.');
  }
  if (error.code === 'AUTHFN_ROUTING_CELL_UNAVAILABLE') {
    return new ApiProblem(
      503,
      'region_unavailable',
      'Your home region did not answer. A write may have been applied, so check before you send it again.',
      {},
      RETRY_AFTER
    );
  }
  return new ApiProblem(503, 'unavailable', 'The request was not sent. Try again shortly.', {}, RETRY_AFTER);
}

/** The region's answer, or a 504 when it takes longer than {@link REGION_TIMEOUT_MS}. */
async function withinDeadline(answer: Promise<Response>): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<Response>((resolve) => {
    timer = setTimeout(() => resolve(new ApiProblem(
      504,
      'region_timeout',
      'Your home region took too long. A write may have been applied, so check before you send it again.'
    ).toResponse()), REGION_TIMEOUT_MS);
  });
  try {
    return await Promise.race([answer, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Gives a 401 or 403 a Bearer challenge that names the stable metadata, and
 * keeps the region's status, body and reason. Every 401 about a token carries
 * a challenge, so one without it is the region refusing the edge's routing
 * assertion: a deployment fault answered 502, as a client must not discard a
 * good token over it.
 */
function withStableChallenge(
  site: EdgeSite,
  url: URL,
  response: Response,
  log: InterfacesEdgeOptions['log']
): Response {
  const { status } = response;
  if (status !== 401 && status !== 403) return response;
  const challenge = response.headers.get('www-authenticate') ?? '';
  if (status === 403 || /^bearer\b/i.test(challenge)) {
    const headers = new Headers(response.headers);
    headers.set('www-authenticate', stableChallenge(site, url, status, challenge));
    return new Response(response.body, { status, headers });
  }
  log?.('A region refused the interfaces edge', { app: site.app, kind: site.kind });
  return new ApiProblem(502, 'region_refused', 'Your home region refused the request.').toResponse();
}
