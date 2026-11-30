import type { Hono } from 'hono';
import type { Router } from '@superfunctions/http';
import { McpFnError, type McpFnRequestExtra } from '@mcpfn/core';
import { interfaceApps, type InterfaceApp } from '@nucleum/schema/interfaces';
import {
  authenticateAppToken,
  createInterfaceApiRouter,
  createRecordSet,
  toProblem,
  type InterfaceApiServices
} from '../api/router.js';
import { ApiProblem } from '../api/problem.js';
import { createInterfaceMcpServer, type McpCaller } from './tools.js';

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

/**
 * The most bytes a request body may hold, the v1 API's limit: an MCP tool
 * call carries one v1 call's arguments, and the transport would otherwise
 * buffer up to its own 4 MiB default.
 */
const MAX_BODY_BYTES = 65_536;

type McpHandler = (request: Request, options?: { authInfo?: McpAuthInfo }) => Promise<Response>;

/** What the route hands the MCP transport for an authenticated request. */
interface McpAuthInfo {
  token: string;
  clientId: string;
  scopes: string[];
  extra: { subject: string; caller: McpCaller };
}

/**
 * Serves each app's MCP server at `/mcp/<app>` over stateless Streamable
 * HTTP, answering with JSON. Every request must carry a personal access
 * token as a Bearer token that holds the app's read scope (a `nucleum`
 * token covers every app); tools/list then shows the tools the token's
 * scopes allow. Only POST is served: a stateless server never sends on a
 * standalone SSE stream and keeps no session to delete, so GET, DELETE and
 * every other method answer 405 before any token check or server is built.
 * A browser request must come from one of `allowedOrigins`. A body over
 * the v1 API's 65,536 bytes answers its 413 `body_too_large` problem before
 * the transport parses it, whether or not it declares a `Content-Length`.
 * Tools call the app's v1 API as the token, through a router built for the
 * app on its first API call and reused after. A failure outside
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
      const authInfo = await authenticate(app, c.req.raw, input.services, (request) => routerFor(app).handle(request));
      const request = await withBoundedBody(c.req.raw);
      return await (await handlerFor(app))(request, { authInfo });
    } catch (error) {
      return toProblem(error, input.services, `MCP ${app} request failed`).toResponse();
    }
  });
}

/** The 405 answer to any method but POST, naming POST in `Allow`. */
function methodNotAllowed(): Response {
  return new ApiProblem(405, 'method_not_allowed', 'Use POST for this path.', {}, { allow: 'POST' }).toResponse();
}

/**
 * The request with its body read into memory, refusing one over
 * `MAX_BODY_BYTES` with the v1 API's 413 problem: at once when its
 * `Content-Length` says so, otherwise as soon as the bytes read pass the
 * limit, which cancels the rest of the stream.
 */
async function withBoundedBody(request: Request): Promise<Request> {
  const declared = request.headers.get('content-length')?.trim();
  if (declared && /^\d+$/.test(declared) && Number(declared) > MAX_BODY_BYTES) throw bodyTooLarge();
  const headers = new Headers(request.headers);
  headers.delete('content-length');
  headers.delete('transfer-encoding');
  return new Request(request.url, {
    method: request.method,
    headers,
    signal: request.signal,
    ...(request.body ? { body: await readBounded(request.body) } : {})
  });
}

/** Reads a body stream whole, cancelling it once it passes `MAX_BODY_BYTES`. */
async function readBounded(stream: ReadableStream<Uint8Array>): Promise<ArrayBuffer> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let next = await reader.read();
  while (!next.done) {
    size += next.value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw bodyTooLarge();
    }
    chunks.push(next.value);
    next = await reader.read();
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body.buffer;
}

/** The v1 API's answer to a body over its limit. */
function bodyTooLarge(): ApiProblem {
  return new ApiProblem(413, 'body_too_large', `The body may hold at most ${MAX_BODY_BYTES} bytes.`);
}

/**
 * Authenticates the bearer token as the v1 API does and requires the app's
 * read scope. Returns the transport's auth info, which carries the scopes
 * the token holds for the app and a v1 API client acting as it, whose
 * record-set writes authenticate the same token again with the write scope.
 */
async function authenticate(
  app: InterfaceApp,
  request: Request,
  services: InterfaceApiServices,
  dispatch: (request: Request) => Promise<Response>
): Promise<McpAuthInfo> {
  const { session, scopes } = await authenticateAppToken(app, 'read', request, services);
  const authorization = request.headers.get('authorization')?.trim() ?? '';
  const origin = new URL(request.url).origin;
  const caller: McpCaller = {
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
    createRecordSet: (write) => createRecordSet(app, services, request, write)
  };
  return {
    token: authorization.replace(/^bearer\s+/i, ''),
    clientId: session.id,
    scopes,
    extra: { subject: session.actorId, caller }
  };
}

/** The caller the route authenticated, from the transport's auth info. */
function callerFromRequest(extra: McpFnRequestExtra): McpCaller {
  const caller = (extra.authInfo?.extra as { caller?: McpCaller } | undefined)?.caller;
  if (!caller) throw new McpFnError('unauthenticated', 'The request was not authenticated.');
  return caller;
}
