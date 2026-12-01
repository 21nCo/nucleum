import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { InterfaceApiServices } from '../api/router.js';
import * as apiRouter from '../api/router.js';
import * as tools from './tools.js';
import { registerInterfaceMcpRoutes } from './routes.js';

// Counting wrappers around the real factories: the v1 router the route
// dispatches tool calls to, and the MCP server that parses the body.
vi.mock('../api/router.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/router.js')>();
  return { ...actual, createInterfaceApiRouter: vi.fn(actual.createInterfaceApiRouter) };
});
vi.mock('./tools.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./tools.js')>();
  return { ...actual, createInterfaceMcpServer: vi.fn(actual.createInterfaceMcpServer) };
});

const base = 'http://127.0.0.1:8787';
const LIMIT = 65_536;
const CHUNK = 4_096;

/** Services whose token check accepts any Bearer token as a memotron/pointron key. */
function servicesWithKey(): InterfaceApiServices {
  return {
    authenticate: async () => ({
      id: 'test-session',
      actorId: 'test-user',
      actorType: 'user',
      type: 'api-key',
      scopes: ['memotron:read', 'memotron:write', 'pointron:read', 'pointron:write']
    }),
    getSyncServer: () => Promise.reject(new Error('The test sync server is not available.')),
    logError: vi.fn()
  } as unknown as InterfaceApiServices;
}

function mcpApp(services = servicesWithKey()): Hono {
  const app = new Hono();
  app.get('/health', (c) => c.text('ok'));
  registerInterfaceMcpRoutes({ app, services });
  return app;
}

/** Interface routers the route built with services, which tools call; the manifest's describe-only routers are not counted. */
const routersBuilt = () => vi.mocked(apiRouter.createInterfaceApiRouter).mock.calls
  .filter(([, services]) => services !== undefined)
  .map(([app]) => app);

const mcpServersBuilt = () => vi.mocked(tools.createInterfaceMcpServer).mock.calls.map(([app]) => app);

/** A tools/list message padded with trailing whitespace (still valid JSON) to exactly `size` bytes. */
function toolsList(size: number): Uint8Array<ArrayBuffer> {
  const message = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const bytes = new Uint8Array(size);
  bytes.set(new TextEncoder().encode(message + ' '.repeat(size - message.length)));
  return bytes;
}

/** The bytes as a stream of 4 KiB chunks with no declared length, counting the bytes the reader pulled. */
function chunked(bytes: Uint8Array): { stream: ReadableStream<Uint8Array>; pulled: () => number } {
  let offset = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.slice(offset, offset + CHUNK));
      offset += CHUNK;
    }
  }, { highWaterMark: 0 });
  return { stream, pulled: () => Math.min(offset, bytes.byteLength) };
}

function post(app: Hono, body: BodyInit, headers: Record<string, string> = {}, path = '/mcp/memotron'): Promise<Response> {
  return Promise.resolve(app.fetch(new Request(`${base}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: 'Bearer test-mcp-token',
      ...headers
    },
    body,
    duplex: 'half'
  } as RequestInit)));
}

async function expectTooLarge(response: Response): Promise<void> {
  expect(response.status).toBe(413);
  expect(response.headers.get('content-type')).toContain('application/problem+json');
  expect(await response.json()).toMatchObject({
    status: 413,
    code: 'body_too_large',
    detail: `The body may hold at most ${LIMIT} bytes.`
  });
}

async function expectToolList(response: Response): Promise<void> {
  expect(response.status).toBe(200);
  const message = await response.json() as { result?: { tools?: unknown[] } };
  expect(message.result?.tools?.length).toBeGreaterThan(0);
}

beforeEach(() => {
  vi.mocked(apiRouter.createInterfaceApiRouter).mockClear();
  vi.mocked(tools.createInterfaceMcpServer).mockClear();
});

describe('/mcp body limit', () => {
  it('answers 413 to a body one byte over the limit with Content-Length, before building the MCP server', async () => {
    const app = mcpApp();
    await expectTooLarge(await post(app, toolsList(LIMIT + 1), { 'content-length': String(LIMIT + 1) }));
    expect(mcpServersBuilt()).toEqual([]);
  });

  it('answers 413 to the same body sent chunked without Content-Length, before building the MCP server', async () => {
    const app = mcpApp();
    const body = chunked(toolsList(LIMIT + 1));
    await expectTooLarge(await post(app, body.stream));
    expect(mcpServersBuilt()).toEqual([]);
  });

  it('answers 413 to a body longer than its Content-Length says', async () => {
    const app = mcpApp();
    await expectTooLarge(await post(app, toolsList(LIMIT + 1), { 'content-length': '100' }));
    expect(mcpServersBuilt()).toEqual([]);
  });

  it('stops reading a chunked body once it passes the limit', async () => {
    const app = mcpApp();
    const body = chunked(toolsList(16 * LIMIT));
    await expectTooLarge(await post(app, body.stream));
    expect(body.pulled()).toBeLessThanOrEqual(LIMIT + CHUNK);
  });

  it('serves a body of exactly the limit, with Content-Length or chunked', async () => {
    const app = mcpApp();
    await expectToolList(await post(app, toolsList(LIMIT), { 'content-length': String(LIMIT) }));
    await expectToolList(await post(app, chunked(toolsList(LIMIT)).stream));
    expect(mcpServersBuilt()).toEqual(['memotron']);
  });

  it('answers the v1 400 invalid_json, unlogged, to a body that fails while it is read', async () => {
    const services = servicesWithKey();
    const app = mcpApp(services);
    let sent = false;
    const failing = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) {
          controller.error(new Error('test body stream failed'));
          return;
        }
        sent = true;
        controller.enqueue(toolsList(CHUNK));
      }
    }, { highWaterMark: 0 });
    const response = await post(app, failing);
    expect(response.status).toBe(400);
    expect(response.headers.get('content-type')).toContain('application/problem+json');
    expect(await response.json()).toMatchObject({ status: 400, code: 'invalid_json', detail: 'The body must be JSON.' });
    expect(services.logError).not.toHaveBeenCalled();
    expect(mcpServersBuilt()).toEqual([]);
  });

  it('checks the token before the body, as the v1 API does', async () => {
    const app = mcpApp();
    const response = await post(app, toolsList(LIMIT + 1), { authorization: '', 'content-length': String(LIMIT + 1) });
    expect(response.status).toBe(401);
  });
});

describe('/mcp interface routers', () => {
  const getNode = (id: number) => JSON.stringify({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name: 'get_node', arguments: { id: 'test-node' } }
  });
  const getTask = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'get_task', arguments: { id: 'test-task' } }
  });

  it('builds none for requests that call no v1 route', async () => {
    const app = mcpApp();
    expect(routersBuilt()).toEqual([]);
    expect((await app.fetch(new Request(`${base}/health`))).status).toBe(200);
    expect((await app.fetch(new Request(`${base}/mcp/memotron`))).status).toBe(405);
    expect((await post(app, toolsList(100), {}, '/mcp/timear')).status).toBe(404);
    await expectToolList(await post(app, toolsList(100)));
    expect(routersBuilt()).toEqual([]);
  });

  it('builds one router per app on its first tool call and reuses it', async () => {
    const app = mcpApp();
    for (const id of [1, 2]) expect((await post(app, getNode(id))).status).toBe(200);
    expect((await post(app, getTask, {}, '/mcp/pointron')).status).toBe(200);
    expect((await post(app, getNode(3))).status).toBe(200);
    expect(routersBuilt()).toEqual(['memotron', 'pointron']);
  });
});
