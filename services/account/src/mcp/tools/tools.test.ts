import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { McpFnTestClient, authenticatedHttpTarget } from '@mcpfn/testing';
import { interfaceApps, interfaceContract, type InterfaceApp } from '@nucleum/schema/interfaces';
import { createAccountTestHarness, type AccountTestHarness } from '../../testing/harness.js';

const base = 'http://127.0.0.1:8787';

type Headers = Record<string, string>;
type Body = Record<string, unknown>;

interface ToolResult {
  isError?: boolean;
  structuredContent?: Body;
  content?: { type: string; text?: string }[];
}

let harness: AccountTestHarness;
let cookie: Headers;
let sequence = 0;

async function call(path: string, headers: Headers, body: unknown): Promise<Response> {
  return harness.app.fetch(new Request(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body)
  }));
}

/** Builds a throwaway sign-up credential at runtime that meets the password policy. */
function generateCredential(): string {
  return [randomUUID().toUpperCase(), randomUUID(), '!'].join('');
}

async function signUp(email: string): Promise<Headers> {
  const response = await call('/auth/sign-up/password', { origin: base }, {
    email, password: generateCredential(), sessionMode: 'hybrid'
  });
  expect(response.status).toBe(200);
  const cookies = response.headers.getSetCookie().map((entry) => entry.split(';')[0]);
  const csrf = cookies.find((entry) => entry.startsWith('nucleus.csrf='))?.split('=')[1] ?? '';
  expect(csrf).toBeTruthy();
  return { cookie: cookies.join('; '), 'x-authfn-csrf': csrf, origin: base };
}

async function createKey(scopes: string[], owner: Headers = cookie): Promise<Headers> {
  const response = await call('/auth/api-keys', owner, { name: scopes.join(' '), scopes });
  expect(response.status).toBe(201);
  const { data } = await response.json() as { data: { secret: string } };
  return { authorization: `Bearer ${data.secret}` };
}

/** Seeds records straight through DataFn as the account `owner`, as the apps' sync does. */
async function seed(owner: Headers, records: [resource: string, id: string, record: Body][]): Promise<void> {
  const response = await call('/datafn/mutation', owner, records.map(([resource, id, record]) => {
    sequence += 1;
    return { resource, version: 1, operation: 'insert', id, record, clientId: 'mcp-tools-test', mutationId: `mcp-tools-${sequence}` };
  }));
  expect(response.status).toBe(200);
}

async function withClient<T>(app: InterfaceApp, headers: Headers, run: (client: McpFnTestClient) => Promise<T>): Promise<T> {
  const client = await McpFnTestClient.connectTarget(authenticatedHttpTarget(`${base}/mcp/${app}`, {
    credential: { kind: 'api-key', headers },
    fetch: (input, init) => Promise.resolve(harness.app.fetch(new Request(input, init)))
  }));
  try {
    return await run(client);
  } finally {
    await client.close();
  }
}

async function ok(client: McpFnTestClient, tool: string, args: Body): Promise<Body> {
  const result = await client.callTool(tool, args) as ToolResult;
  expect(result.isError, JSON.stringify(result)).not.toBe(true);
  return result.structuredContent ?? {};
}

async function failure(client: McpFnTestClient, tool: string, args: Body): Promise<Body> {
  const result = await client.callTool(tool, args) as ToolResult;
  expect(result.isError, JSON.stringify(result)).toBe(true);
  const error = JSON.parse(result.content?.find((block) => block.type === 'text')?.text ?? '{}').error as Body;
  // Every tool error carries the same error as structured content, not only as text.
  expect(result.structuredContent, JSON.stringify(result)).toEqual({ ok: false, error });
  return error;
}

const hitIds = (result: Body) => (result.data as Body[]).map((hit) => String(hit.id)).sort();
const webPages = async (client: McpFnTestClient) =>
  ((await ok(client, 'list_nodes', { contentType: 'WEB_PAGE', limit: 100 })).data as Body[]).map((row) => row.id);

const appToken = (app: InterfaceApp, access: 'read' | 'write') => {
  const { read, write } = interfaceContract[app].scopes;
  return createKey(access === 'read' ? [read] : [read, write]);
};

beforeAll(async () => {
  harness = createAccountTestHarness({ enableRateLimit: false });
  cookie = await signUp('mcp-tools@example.test');
  await seed(cookie, [
    ['node', 'node:quasar', { label: 'Quasar note', contentType: 'SIMPLE_TEXT' }],
    ['objective', 'objective:quasar', { label: 'Quasar goal', type: 'goal', status: 'active' }],
    ['task', 'task:quasar', { label: 'Quasar task', dateUnix: 1_700_000_000_000 }],
    ['collection', 'collection:quasar', { label: 'Quasar notes', type: 'list', resource: 'node' }]
  ]);
  await seed(await signUp('mcp-tools-other@example.test'), [
    ['node', 'node:quasar-other', { label: 'Quasar elsewhere', contentType: 'SIMPLE_TEXT' }]
  ]);
});

describe('hand-written MCP tools per app and token', () => {
  const captures: Record<InterfaceApp, boolean> = { memotron: true, pointron: false, nucleum: true };

  it.each(interfaceApps)('lists search to %s read tokens and capture_link only to write tokens of apps with nodes', async (app) => {
    const names = async (headers: Headers) =>
      withClient(app, headers, async (client) => (await client.listTools()).map((tool) => tool.name));
    const read = await names(await appToken(app, 'read'));
    expect(read).toContain('search');
    expect(read).not.toContain('capture_link');
    for (const headers of [await appToken(app, 'write'), await createKey(['nucleum:*'])]) {
      const tools = await names(headers);
      expect(tools).toContain('search');
      expect(tools.includes('capture_link')).toBe(captures[app]);
    }
  });

  it('serves neither tool to a token of another app', async () => {
    for (const [app, other] of [['memotron', 'pointron'], ['pointron', 'memotron'], ['nucleum', 'memotron']] as const) {
      const response = await call(`/mcp/${app}`, {
        accept: 'application/json, text/event-stream',
        ...await createKey([`${other}:read`, `${other}:write`])
      }, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
      expect(response.status).toBe(403);
    }
  });
});

describe('search', () => {
  const expected: Record<InterfaceApp, string[]> = {
    memotron: ['node:quasar'],
    pointron: ['objective:quasar', 'task:quasar'],
    nucleum: ['collection:quasar', 'node:quasar', 'objective:quasar', 'task:quasar']
  };

  it.each(interfaceApps)('finds only the %s records of the caller, with an app token or a nucleum token', async (app) => {
    for (const headers of [await appToken(app, 'read'), await createKey(['nucleum:*'])]) {
      const result = await withClient(app, headers, (client) => ok(client, 'search', { q: 'Quasar' }));
      expect(hitIds(result)).toEqual(expected[app]);
      expect((result.data as Body[]).find((hit) => hit.id === expected[app][0])).toMatchObject({
        resource: expected[app][0].split(':')[0],
        score: expect.any(Number),
        record: { id: expected[app][0], label: expect.stringContaining('Quasar') }
      });
    }
  });

  it('describes its result shape, the resources it covers and their get tools', async () => {
    await withClient('pointron', await appToken('pointron', 'read'), async (client) => {
      const search = (await client.listTools()).find((tool) => tool.name === 'search') as Body;
      expect(search.outputSchema).toBeUndefined();
      expect(search.inputSchema).toMatchObject({
        required: ['q'],
        properties: { resource: { enum: ['objective', 'task', 'event'] } }
      });
      expect(String(search.description)).toContain('`{ data: [{ resource, id, score, record }] }`');
      expect(String(search.description)).toContain('`task` (Dated tasks, optionally under an objective; read with `get_task`)');
    });
    await withClient('nucleum', await createKey(['nucleum:*']), async (client) => {
      const tools = await client.listTools();
      const description = String(tools.find((tool) => tool.name === 'search')?.description);
      expect(description).toContain('`linkTag` (');
      expect(description).toContain('read with `get_link_tag`');
      for (const [, name] of description.matchAll(/read with `(get_\w+)`/g)) {
        expect(tools.map((tool) => tool.name), name).toContain(name);
      }
    });
  });

  it.each(interfaceApps)('returns %s search errors as structured content', async (app) => {
    await withClient(app, await appToken(app, 'read'), async (client) => {
      expect(await failure(client, 'search', { q: '   ' }))
        .toMatchObject({ code: 'invalid_parameter', details: { status: 400, parameter: 'q' } });
    });
  });

  it('narrows to one resource and a limit, and refuses a resource the app does not search', async () => {
    await withClient('pointron', await appToken('pointron', 'read'), async (client) => {
      expect(hitIds(await ok(client, 'search', { q: 'Quasar', resource: 'task' }))).toEqual(['task:quasar']);
      expect((await ok(client, 'search', { q: 'Quasar', limit: 1 })).data).toHaveLength(1);
      expect(await failure(client, 'search', { q: 'Quasar', resource: 'node' }))
        .toMatchObject({ code: 'MCPFN_INVALID_ARGUMENTS' });
      expect(await failure(client, 'search', { q: '   ' }))
        .toMatchObject({ code: 'invalid_parameter', details: { status: 400, parameter: 'q' } });
    });
  });
});

describe('capture_link', () => {
  it.each(['memotron', 'nucleum'] as const)('saves one WEB_PAGE node on %s with an app write token and a nucleum token', async (app) => {
    for (const [index, headers] of [await appToken(app, 'write'), await createKey(['nucleum:*'])].entries()) {
      await withClient(app, headers, async (client) => {
        const before = await webPages(client);
        const created = await ok(client, 'capture_link', { url: `https://www.example.test/${app}/${index}?ref=mcp#intro` });
        expect(created).toMatchObject({
          contentType: 'WEB_PAGE',
          url: `https://www.example.test/${app}/${index}?ref=mcp`,
          label: `example.test/${app}/${index}`
        });
        expect(String(created.id).startsWith('node:')).toBe(true);
        expect(await webPages(client)).toEqual(expect.arrayContaining([...before, created.id]));
        expect(await ok(client, 'get_node', { id: created.id })).toMatchObject({ id: created.id, contentType: 'WEB_PAGE' });
      });
    }
  });

  it('keeps a given label, notes and star, and indexes the node for search', async () => {
    await withClient('memotron', await appToken('memotron', 'write'), async (client) => {
      const created = await ok(client, 'capture_link', {
        url: 'https://example.test/',
        label: 'Pulsarpage reading',
        notes: 'Read later',
        isStarred: true
      });
      expect(created).toMatchObject({ url: 'https://example.test/', label: 'Pulsarpage reading', notes: 'Read later', isStarred: true });
      expect(hitIds(await ok(client, 'search', { q: 'Pulsarpage' }))).toEqual([created.id]);
    });
  });

  it('labels a URL whose host and path leave nothing with the whole URL', async () => {
    await withClient('memotron', await appToken('memotron', 'write'), async (client) => {
      expect(await ok(client, 'capture_link', { url: 'https://www./' }))
        .toMatchObject({ url: 'https://www./', label: 'https://www./' });
    });
  });

  it('returns the first node for a repeat with the same idempotencyKey without writing again', async () => {
    await withClient('memotron', await appToken('memotron', 'write'), async (client) => {
      const idempotencyKey = `capture-link-${randomUUID()}`;
      const args = { url: 'https://example.test/replayed', idempotencyKey };
      const first = await ok(client, 'capture_link', args);
      const pages = await webPages(client);
      expect(await ok(client, 'capture_link', args)).toMatchObject({ id: first.id, url: first.url, label: first.label });
      expect(await failure(client, 'capture_link', { ...args, url: 'https://example.test/other' }))
        .toMatchObject({ code: 'idempotency_key_reused', details: { status: 422 } });
      expect(await webPages(client)).toEqual(pages);
    });
  });

  it('refuses a read token with insufficient_scope and writes nothing', async () => {
    const { read, write } = interfaceContract.memotron.scopes;
    await withClient('memotron', await appToken('memotron', 'read'), async (client) => {
      const before = await webPages(client);
      expect(await failure(client, 'capture_link', { url: 'https://example.test/denied' })).toMatchObject({
        code: 'insufficient_scope',
        details: { requiredScopes: [read, write], missingScopes: [write] }
      });
      expect(await webPages(client)).toEqual(before);
    });
  });

  it('refuses a URL that is not an absolute http or https URL and writes nothing', async () => {
    await withClient('memotron', await appToken('memotron', 'write'), async (client) => {
      const before = await webPages(client);
      for (const url of ['example.test/page', '/relative', 'ftp://example.test/file', 'javascript:alert(1)', 'mailto:a@example.test']) {
        expect(await failure(client, 'capture_link', { url }), url).toEqual({
          code: 'validation_failed',
          message: 'The request body is invalid.',
          details: { status: 422, errors: [{ pointer: '/url', detail: 'url must be an absolute http or https URL.' }] }
        });
      }
      expect(await webPages(client)).toEqual(before);
    });
  });

  it('refuses a URL the parser would repair into another destination and writes nothing', async () => {
    await withClient('memotron', await appToken('memotron', 'write'), async (client) => {
      const before = await webPages(client);
      for (const url of [
        'https:///reports', 'https:/example.test/path', 'https:\\\\example.test/path', 'https://\\example.test/path',
        'https://example.test/a\\b', 'https://exa\nmple.test/page', 'https://example.test/pa\tge', 'https://exa mple.test/page'
      ]) {
        expect(await failure(client, 'capture_link', { url }), url).toEqual({
          code: 'validation_failed',
          message: 'The request body is invalid.',
          details: { status: 422, errors: [{ pointer: '/url', detail: 'url must be an absolute http or https URL.' }] }
        });
      }
      expect(await webPages(client)).toEqual(before);
    });
  });

  it('keeps encoded backslashes and percent-encodes spaces and Unicode in the path and query', async () => {
    await withClient('memotron', await appToken('memotron', 'write'), async (client) => {
      expect(await ok(client, 'capture_link', { url: 'https://example.test/a%5Cb' }))
        .toMatchObject({ url: 'https://example.test/a%5Cb' });
      expect(await ok(client, 'capture_link', { url: 'https://example.test/a b\u202Fc?q=d\u202Fe#f\u202Fg' }))
        .toMatchObject({ url: 'https://example.test/a%20b%E2%80%AFc?q=d%E2%80%AFe' });
    });
  });

  it('accepts a backslash in the query or the fragment', async () => {
    await withClient('memotron', await appToken('memotron', 'write'), async (client) => {
      expect(await ok(client, 'capture_link', { url: 'https://example.test/search?q=C:\\docs' }))
        .toMatchObject({ url: 'https://example.test/search?q=C:\\docs' });
      expect(await ok(client, 'capture_link', { url: 'https://example.test?q=a\\b' }))
        .toMatchObject({ url: 'https://example.test/?q=a\\b' });
      expect(await ok(client, 'capture_link', { url: 'https://example.test/manual#C:\\docs' }))
        .toMatchObject({ url: 'https://example.test/manual' });
      expect(await ok(client, 'capture_link', { url: 'https://example.test/manual?q=a#b\\c' }))
        .toMatchObject({ url: 'https://example.test/manual?q=a' });
    });
  });
});
