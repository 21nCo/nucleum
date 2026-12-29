import type { Hono } from 'hono';
import { createRouteContext, PayloadTooLargeError, type Router } from '@superfunctions/http';
import { McpFnError, type McpFnRequestExtra } from '@mcpfn/core';
import { createAuthFnTokenAuthority } from '@mcpfn/auth';
import { InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { isJsonContentType } from '@modelcontextprotocol/sdk/shared/mediaType.js';
import { interfaceApps, type InterfaceApp } from '@nucleum/schema/interfaces';
import {
  bodyTooLargeProblem,
  createInterfaceApiRouter,
  createRecordSet,
  invalidJsonProblem,
  reauthorizeAppOAuthToken,
  requireAppBearer,
  requireAppScopes,
  resolveAppToken,
  toProblem,
  updateKv,
  unauthenticatedAppToken,
  type AppToken,
  type InterfaceApiServices
} from '../api/router.js';
import { MAX_BODY_BYTES } from '../api/limits.js';
import { ApiProblem } from '../api/problem.js';
import { appOAuthResource } from '../oauth/provider.js';
import { createInterfaceMcpServer, type McpCaller } from './tools.js';
import { readCurrentFocusSession } from './tools/current-focus-session.js';

export interface RegisterInterfaceMcpRoutesInput {
  app: Hono;
  services: InterfaceApiServices;
  /**
   * Browser origins the account serves, the list its CORS layer allows. A
   * request whose `Origin` is not listed (and is not a loopback origin equal
   * to its own `Host`) answers 403; one without `Origin` is served.
   */
  allowedOrigins?: readonly string[];
}

type McpHandler = (request: Request, options: { authInfo: McpAuthInfo; parsedBody: unknown }) => Promise<Response>;

/** What the route hands the MCP transport for an authenticated request. */
interface McpAuthInfo {
  token: string;
  clientId: string;
  scopes: string[];
  extra: { subject: string; caller: McpCaller };
}

/**
 * Serves each app's MCP server at `/mcp/<app>` over stateless Streamable
 * HTTP, answering with JSON. The AuthFn token authority requires a bearer
 * credential with the app's read scope. Tools/list then shows the tools the token's
 * scopes allow. Only POST is served: a stateless server never sends on a
 * standalone SSE stream and keeps no session to delete, so GET, DELETE and
 * every other method answer 405 before any token check or server is built.
 * A browser request must come from one of `allowedOrigins`. A body over
 * the v1 API's 65,536 bytes answers its 413 `body_too_large` problem before
 * the transport parses it, whether or not it declares a `Content-Length`,
 * and a body that fails while it is read answers the v1 400 `invalid_json`.
 * Resource tools call the app's v1 API through a router reused after its
 * first call. The focus tool uses DataFn with the caller's scoped authorization.
 * A failure outside
 * a tool answers with the problem the v1 API would give, and only its class
 * is logged, never its message, which can quote stored content.
 */
export function registerInterfaceMcpRoutes(input: RegisterInterfaceMcpRoutesInput): void {
  const allowedOrigins = [...input.allowedOrigins ?? []];
  const handlers = new Map<InterfaceApp, Promise<McpHandler>>();
  const handlerFor = (app: InterfaceApp): Promise<McpHandler> => {
    let handler = handlers.get(app);
    if (!handler) {
      const { declaration, toolVisibility } = createInterfaceMcpServer(app);
      handler = declaration.createServer({
        context: callerFromRequest,
        toolVisibility,
        onError: ({ error, errorId, method, tool }) => input.services.logError?.(
          `MCP ${method}${tool ? ` ${tool}` : ''} failed (${errorId})`,
          { name: error instanceof Error ? error.name : typeof error }
        )
      }).createWebStandardHandler({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
        allowedOrigins
      }) as Promise<McpHandler>;
      handler.catch(() => handlers.delete(app));
      handlers.set(app, handler);
    }
    return handler;
  };
  const routers = new Map<InterfaceApp, Router>();
  const routerFor = (app: InterfaceApp): Router => {
    let router = routers.get(app);
    if (!router) {
      router = createInterfaceApiRouter(app, input.services);
      routers.set(app, router);
    }
    return router;
  };
  input.app.all('/mcp/:app', async (c) => {
    const app = c.req.param('app') as InterfaceApp;
    if (!interfaceApps.includes(app)) {
      return new ApiProblem(404, 'not_found', 'No MCP server is served at this path.').toResponse();
    }
    if (c.req.method !== 'POST') return methodNotAllowed();
    try {
      const request = c.req.raw;
      const bearer = requireAppBearer(app, request);
      const resource = appOAuthResource(app);
      let token!: AppToken;
      const authority = createAuthFnTokenAuthority({
        issuer: new URL(request.url).origin,
        verifyAccessToken: async (value) => {
          token = await resolveAppToken(app, value, request, input.services);
          return {
            resource,
            clientId: token.clientId,
            userId: token.session.actorId,
            scopes: requireAppScopes(app, 'read', token.session),
            expiresAt: token.session.expiresAt ?? new Date(8.64e15)
          };
        }
      });
      const verified = await authority.verifier(resource, { invalidTokenError: InvalidTokenError }).verifyAccessToken(bearer);
      const caller = buildCaller(app, token, verified.scopes, request, input.services, (apiRequest) => routerFor(app).handle(apiRequest));
      const authInfo = { ...verified, extra: { subject: token.session.actorId, caller } };
      const refusal = refuseHeaders(c.req.raw, allowedOrigins);
      if (refusal) return refusal;
      const body = await readMcpBody(c.req.raw);
      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(body);
      } catch {
        return mcpError(400, 'Parse error: Invalid JSON', -32_700);
      }
      return await (await handlerFor(app))(c.req.raw, { authInfo, parsedBody });
    } catch (error) {
      if (error instanceof InvalidTokenError) {
        return unauthenticatedAppToken(app).toResponse();
      }
      return toProblem(error, input.services, `MCP ${app} request failed`).toResponse();
    }
  });
}

/** Applies the stateless MCP transport's header checks before any body is read. */
function refuseHeaders(request: Request, allowedOrigins: readonly string[]): Response | undefined {
  const origin = request.headers.get('origin');
  if (origin !== null && !allowedOrigins.includes(origin) && !isSameLoopbackOrigin(request, origin)) {
    return mcpError(403, 'Origin not allowed');
  }
  const accept = request.headers.get('accept');
  if (!accept?.includes('application/json') || !accept.includes('text/event-stream')) {
    return mcpError(406, 'Not Acceptable: Client must accept both application/json and text/event-stream');
  }
  if (!isJsonContentType(request.headers.get('content-type'))) {
    return mcpError(415, 'Unsupported Media Type: Content-Type must be application/json');
  }
  return undefined;
}

/** Matches MCP's loopback exception, including the Host header and request scheme. */
function isSameLoopbackOrigin(request: Request, origin: string): boolean {
  try {
    const parsed = new URL(origin);
    if (parsed.origin !== origin || !/^(?:localhost|\[::1\]|127(?:\.\d{1,3}){3})$/i.test(parsed.hostname)) {
      return false;
    }
    const url = new URL(request.url);
    const host = request.headers.get('host') ?? url.host;
    if (!/^(?:\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::\d+)?$/i.test(host)) return false;
    return new URL(`${url.protocol}//${host}`).origin === origin;
  } catch {
    return false;
  }
}

function mcpError(status: number, message: string, code = -32_000): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', error: { code, message }, id: null }), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

/** The 405 answer to any method but POST, naming POST in `Allow`. */
function methodNotAllowed(): Response {
  return new ApiProblem(405, 'method_not_allowed', 'Use POST for this path.', {}, { allow: 'POST' }).toResponse();
}

/**
 * Reads the body through the shared bounded reader, refusing one over the
 * v1 API's `MAX_BODY_BYTES` with its 413
 * problem (an MCP tool call carries one v1 call's arguments, and the
 * transport would otherwise buffer up to its own 4 MiB default):
 * at once when its `Content-Length` says so, otherwise as soon as the bytes
 * read pass the limit, which cancels the rest of the stream. A body that
 * cannot be read whole answers the v1 API's 400 `invalid_json` problem.
 */
async function readMcpBody(request: Request): Promise<string> {
  try {
    return await createRouteContext(request, {}, { maxBodyBytes: MAX_BODY_BYTES }).text();
  } catch (error) {
    if (error instanceof PayloadTooLargeError) throw bodyTooLargeProblem();
    throw invalidJsonProblem();
  }
}

/**
 * Builds tool operations for the verified caller. REST and record-set calls
 * enforce their own scopes with the caller's bearer credential.
 */
function buildCaller(
  app: InterfaceApp,
  token: AppToken,
  scopes: string[],
  request: Request,
  services: InterfaceApiServices,
  dispatch: (request: Request) => Promise<Response>
): McpCaller {
  const authorization = token.tokenRequest.headers.get('authorization') ?? '';
  const origin = new URL(request.url).origin;
  return {
    app,
    scopes,
    callApi: ({ method, path, query, body, idempotencyKey }) => {
      const url = new URL(path, origin);
      if (url.pathname !== path) throw new Error('An MCP tool built an API path that URL parsing changes.');
      if (query) url.search = query.toString();
      const apiHeaders = new Headers({ authorization, accept: 'application/json' });
      if (body) apiHeaders.set('content-type', 'application/json');
      if (idempotencyKey !== undefined) apiHeaders.set('idempotency-key', idempotencyKey);
      return dispatch(new Request(url, {
        method,
        headers: apiHeaders,
        ...(body ? { body: JSON.stringify(body) } : {})
      }));
    },
    createRecordSet: (write) => createRecordSet(app, services, request, write),
    updateKv: (update) => updateKv(app, services, request, update),
    readFocusSession: () => readCurrentFocusSession(request, services, token.kind === 'oauth'
      ? {
          request: token.tokenRequest,
          session: { ...token.session, scopes },
          publicLink: null,
          regionId: services.regionId,
          authorizeQuery: async () => {
            await reauthorizeAppOAuthToken(app, 'read', token, services);
            return true;
          }
        }
      : undefined)
  };
}

/** The caller the route authenticated, from the transport's auth info. */
function callerFromRequest(extra: McpFnRequestExtra): McpCaller {
  const caller = (extra.authInfo?.extra as { caller?: McpCaller } | undefined)?.caller;
  if (!caller) throw new McpFnError('unauthenticated', 'The request was not authenticated.');
  return caller;
}
