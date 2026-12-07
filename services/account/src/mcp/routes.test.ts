import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { interfaceContract } from '@nucleum/schema/interfaces';
import type { InterfaceApiServices } from '../api/router.js';
import * as apiRouter from '../api/router.js';
import { createAccountTestHarness } from '../testing/harness.js';
import * as tools from './tools.js';
import { registerInterfaceMcpRoutes } from './routes.js';
import { captureNoteTool } from './tools/capture-note.js';

vi.mock('../api/router.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/router.js')>();
  return {
    ...actual,
    createInterfaceApiRouter: vi.fn(actual.createInterfaceApiRouter),
    createRecordSet: vi.fn(actual.createRecordSet)
  };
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

function mcpApp(services = servicesWithKey(), allowedOrigins: readonly string[] = []): Hono {
  const app = new Hono();
  app.get('/health', (c) => c.text('ok'));
  registerInterfaceMcpRoutes({ app, services, allowedOrigins });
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

function postRequest(body: BodyInit, headers: Record<string, string>, path: string): Request {
  return new Request(`${base}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: 'Bearer test-mcp-token',
      ...headers
    },
    body,
    duplex: 'half'
  } as RequestInit);
}

function post(app: Hono, body: BodyInit, headers: Record<string, string> = {}, path = '/mcp/memotron'): Promise<Response> {
  return Promise.resolve(app.fetch(postRequest(body, headers, path)));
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
  vi.mocked(apiRouter.createRecordSet).mockReset();
});

describe('/mcp header validation', () => {
  it.each([
    { header: 'origin', value: 'https://outside.example.test', status: 403, message: 'Origin not allowed' },
    { header: 'origin', value: 'http://localhost:8787', status: 403, message: 'Origin not allowed' },
    {
      header: 'accept',
      value: 'application/json',
      status: 406,
      message: 'Not Acceptable: Client must accept both application/json and text/event-stream'
    },
    {
      header: 'content-type',
      value: 'text/plain',
      status: 415,
      message: 'Unsupported Media Type: Content-Type must be application/json'
    }
  ])(
    'returns $status without pulling the body for $header: $value',
    async ({ header, value, status, message }) => {
      const pull = vi.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
        controller.error(new Error('test body stream failed'));
      });
      const body = new ReadableStream({ pull }, { highWaterMark: 0 });
      const response = await post(mcpApp(), body, { [header]: value });
      expect(response.status).toBe(status);
      expect(response.headers.get('content-type')).toBe('application/json');
      expect(await response.json()).toEqual({ jsonrpc: '2.0', error: { code: -32_000, message }, id: null });
      expect(pull).not.toHaveBeenCalled();
      expect(mcpServersBuilt()).toEqual([]);
    }
  );

  it('checks Origin before Accept, Content-Type, and a declared oversized body', async () => {
    const response = await post(mcpApp(), toolsList(LIMIT + 1), {
      origin: 'null',
      accept: '',
      'content-type': '',
      'content-length': String(LIMIT + 1)
    });
    expect(response.status).toBe(403);
    expect(mcpServersBuilt()).toEqual([]);
  });

  it.each([
    { origin: base, host: '127.0.0.1:8787' },
    { origin: 'http://[::1]:8791', host: '[::1]:8791' },
    { origin: 'https://allowed.example.test', host: '127.0.0.1:8787' }
  ])('serves allowed origin $origin with a parameterized media type', async ({ origin, host }) => {
    const app = mcpApp(servicesWithKey(), ['https://allowed.example.test']);
    await expectToolList(await post(app, toolsList(100), { origin, host, 'content-type': 'Application/JSON; charset=utf-8' }));
  });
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

  it('decodes a single UTF-8 byte-order mark before parsing JSON', async () => {
    const app = mcpApp();
    const message = new TextDecoder().decode(toolsList(100));
    await expectToolList(await post(app, '\uFEFF' + message));
    const response = await post(app, '\uFEFF\uFEFF' + message);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      jsonrpc: '2.0', error: { code: -32_700, message: 'Parse error: Invalid JSON' }, id: null
    });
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

  it.each([
    { status: 413, makeBody: () => toolsList(LIMIT + 1) },
    {
      status: 400,
      makeBody: () => new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.error(new Error('test body stream failed'));
        }
      }, { highWaterMark: 0 })
    }
  ])('returns the same $status problem as the v1 API', async ({ status, makeBody }) => {
    const { getSyncServer } = createAccountTestHarness({ enableRateLimit: false }).services;
    const services = { ...servicesWithKey(), getSyncServer };
    const v1 = await apiRouter.createInterfaceApiRouter('memotron', services).handle(
      postRequest(makeBody(), {}, `${interfaceContract.memotron.restPath}/nodes`)
    );
    const mcp = await post(mcpApp(services), makeBody());
    expect(v1.status).toBe(status);
    expect(mcp.status).toBe(v1.status);
    expect(mcp.headers.get('content-type')).toBe(v1.headers.get('content-type'));
    expect(await mcp.json()).toEqual(await v1.json());
  });
});

describe('/mcp capture_note request budget', () => {
  const maxTextLength = 4_224;

  it('accepts a schema-maximum multibyte note close to the whole-request cap', async () => {
    const create = vi.mocked(apiRouter.createRecordSet);
    create.mockResolvedValueOnce(Response.json({ data: [{ id: 'test-note' }] }, { status: 201 }));
    const args = {
      text: '\u{1F4DD}'.repeat(maxTextLength),
      title: '\u0001'.repeat(1_024),
      idempotencyKey: '"'.repeat(255)
    };
    const body = JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'capture_note', arguments: args }
    }).replace(args.text, '\\ud83d\\udcdd'.repeat(maxTextLength - 1) + '\u{1F4DD}');
    expect(captureNoteTool('memotron').inputSchema).toMatchObject({
      properties: { text: { maxLength: maxTextLength } }
    });
    const padding = LIMIT - Buffer.byteLength(body);
    expect(padding).toBeGreaterThan(0);
    const response = await post(mcpApp(), body + ' '.repeat(padding));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ result: { structuredContent: { note: { id: 'test-note' } } } });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith(
      'memotron', expect.anything(), expect.any(Request),
      expect.objectContaining({ body: { text: args.text, title: args.title }, idempotencyKey: args.idempotencyKey })
    );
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
