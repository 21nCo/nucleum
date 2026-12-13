import { kvId } from '@datafn/core';
import { authenticatedHttpTarget, McpFnTestClient } from '@mcpfn/testing';
import { Resource } from '@nucleum/schema/resource.enum';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appKvAuthorization, resolveAppScopeAccess } from '../../datafn/app-scopes.js';
import { resolveAccountUserNamespace } from '../../datafn/namespace.js';
import { cookiePairs, csrfFromCookies } from '../../testing/cookies.js';
import { createAccountTestHarness } from '../../testing/harness.js';

const base = 'http://127.0.0.1:8787';
const toolName = 'current_focus_session';
const sessionKey = Resource.pointSessionSnapshotv2;
const itemsKey = Resource.sessionFocusItems;
const privateKey = 'unrelated-setting';
const harness = createAccountTestHarness({ enableRateLimit: false });
const startedAt = '2026-01-01T10:00:00.000Z';
const running = { currentSessionId: 'session:test', isSessionRunning: true, start: startedAt };
type RequestHeaders = Record<string, string>;
let cookie: RequestHeaders;
let pointron: RequestHeaders;
let nucleum: RequestHeaders;
let memotron: RequestHeaders;
let writer: RequestHeaders;
let sequence = 0;

function post(path: string, headers: HeadersInit, body: unknown) {
  const requestHeaders = new Headers(headers);
  requestHeaders.set('content-type', 'application/json');
  return harness.app.request(`${base}${path}`, { method: 'POST', headers: requestHeaders, body: JSON.stringify(body) });
}

async function registerAccount(email: string): Promise<RequestHeaders> {
  const response = await post('/auth/sign-up/password', { origin: base }, {
    email, password: 'test-password-Focus-1!', sessionMode: 'hybrid'
  });
  expect(response.status).toBe(200);
  const cookies = cookiePairs(response);
  return { origin: base, cookie: cookies.join('; '), 'x-authfn-csrf': csrfFromCookies(cookies, 'nucleus')!.value };
}

async function appToken(owner: RequestHeaders, scopes: string[]): Promise<RequestHeaders> {
  const response = await post('/auth/api-keys', owner, { name: scopes.join(' '), scopes });
  expect(response.status).toBe(201);
  const { data } = await response.json() as { data: { secret: string } };
  return { authorization: `Bearer ${data.secret}` };
}

function writeKv(key: string, value: unknown) {
  return {
    resource: 'kv', version: 1, id: kvId(key), operation: 'merge', record: { value },
    clientId: 'test-focus-session', mutationId: `test-focus-${++sequence}`
  };
}

function pushKv(mutation: ReturnType<typeof writeKv>) {
  return { clientId: mutation.clientId, mutations: [mutation] };
}

async function seedKv(key: string, value: unknown) {
  const response = await post('/datafn/mutation', cookie, writeKv(key, value));
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, result: { ok: true } });
}

async function visibleKv(headers: HeadersInit) {
  const response = await post('/datafn/query', headers, { resource: 'kv', version: 1 });
  expect(response.status, await response.clone().text()).toBe(200);
  return ((await response.json()) as { result: { data: { id: string }[] } }).result.data.map(({ id }) => id).sort();
}

async function withMcpClient<T>(app: string, headers: RequestHeaders, run: (client: McpFnTestClient) => Promise<T>) {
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

beforeAll(async () => {
  cookie = await registerAccount('focus-session@example.test');
  pointron = await appToken(cookie, ['pointron:read']);
  nucleum = await appToken(cookie, ['nucleum:read']);
  memotron = await appToken(cookie, ['memotron:read']);
  writer = await appToken(cookie, ['nucleum:*']);
  await seedKv(sessionKey, { isSessionRunning: false });
  await seedKv(itemsKey, { items: [{ id: 'task:test' }], removedItems: [{ id: 'task:removed' }] });
  await seedKv(privateKey, { setting: 'private-setting-value' });
});

afterAll(() => harness.services.close());

describe('focus KV policy', () => {
  it('limits Pointron and Nucleum to both focus keys while preserving cookie access', async () => {
    const focusIds = [kvId(sessionKey), kvId(itemsKey)].sort();
    expect(await visibleKv(pointron)).toEqual(focusIds);
    expect(await visibleKv(nucleum)).toEqual(focusIds);
    expect(await visibleKv(memotron)).toEqual([]);
    expect(await visibleKv(cookie)).toEqual([...focusIds, kvId(privateKey)].sort());
  });

  it('enforces write scopes and rejects unrelated keys through mutation, transact, and push', async () => {
    const denied = writeKv(privateKey, { setting: 'changed' });
    const requestedOperations = [
      ['/datafn/mutation', denied],
      ['/datafn/transact', { steps: [{ mutation: denied }] }],
      ['/datafn/push', pushKv(denied)]
    ] as const;
    for (const [path, body] of requestedOperations) {
      expect((await post(path, writer, body)).status).toBe(403);
    }
    const focusMutation = writeKv(sessionKey, { isSessionRunning: false });
    expect((await post('/datafn/mutation', pointron, focusMutation)).status).toBe(403);
    const result = await post('/datafn/mutation', writer, focusMutation);
    expect(await result.json()).toMatchObject({ ok: true, result: { ok: true } });
  });

  it('omits unrelated KV changes from Nucleum pulls', async () => {
    const pull = { clientId: 'test-focus-reader', cursors: { kv: '0' } };
    const scoped = await post('/datafn/pull', nucleum, pull);
    const unscoped = await post('/datafn/pull', cookie, pull);
    expect(scoped.status, await scoped.clone().text()).toBe(200);
    expect(unscoped.status, await unscoped.clone().text()).toBe(200);
    const body = await scoped.text();
    expect(body).toContain(kvId(sessionKey));
    expect(body).toContain(kvId(itemsKey));
    expect(body).not.toContain(kvId(privateKey));
    expect(await unscoped.text()).toContain(kvId(privateKey));
    expect((await post('/datafn/pull', pointron, pull)).status).toBe(403);
  });

  it('supplies exact keys to the DataFn cursor notification filter', async () => {
    const server = await harness.services.getSyncServer();
    const session = await harness.services.auth.provider.authenticate(new Request(base, { headers: pointron }));
    expect(session).toBeTruthy();
    const access = appKvAuthorization(resolveAppScopeAccess(session!), 'status', undefined, server.schema);
    if (typeof access !== 'object') throw new Error('Expected a closed KV policy');
    const messages: string[] = [];
    const client = { send: (message: string) => messages.push(message) };
    const joined = server.websocketHandler.addClient(client, {
      namespace: resolveAccountUserNamespace(session!.actorId),
      kvReadKeys: access.kvKeys.read
    });
    try {
      expect(joined).toBe(true);
      const cursorCount = () => messages.filter((message) => JSON.parse(message).type === 'cursor').length;
      const before = cursorCount();
      const hidden = await post('/datafn/push', cookie, pushKv(writeKv(privateKey, { setting: 'new-value' })));
      expect(hidden.status).toBe(200);
      expect(cursorCount()).toBe(before);
      const visible = await post('/datafn/push', cookie, pushKv(writeKv(itemsKey, { items: [{ id: 'task:test' }] })));
      expect(visible.status).toBe(200);
      expect(cursorCount()).toBeGreaterThan(before);
    } finally {
      server.websocketHandler.removeClient(client);
    }
  });
});

describe(toolName, () => {
  it.each([
    { type: 'COUNTDOWN', start: startedAt, plannedDuration: 1500, expectedDuration: 1500 },
    { type: 'COUNTUP', start: Date.parse(startedAt), plannedDuration: 0, expectedDuration: null }
  ])('returns a running $type for both supported apps', async ({ expectedDuration, ...timer }) => {
    await seedKv(sessionKey, { ...running, ...timer });
    for (const [app, headers] of [['pointron', pointron], ['nucleum', nucleum]] as const) {
      await withMcpClient(app, headers, async (client) => {
        const result = await client.callTool(toolName, {});
        expect(result.structuredContent).toEqual({
          session: {
            id: running.currentSessionId, startedAt, type: timer.type,
            plannedDurationSeconds: expectedDuration, focusItemIds: ['task:test']
          }
        });
      });
    }
  });

  it('returns no session while idle or in a namespace with no snapshot', async () => {
    const anotherAccount = await registerAccount('empty-focus-session@example.test');
    const otherToken = await appToken(anotherAccount, ['pointron:read']);
    await withMcpClient('pointron', otherToken, async (client) => {
      expect((await client.callTool(toolName, {})).structuredContent).toEqual({ session: null });
    });
    await seedKv(sessionKey, { ...running, isSessionRunning: false });
    await withMcpClient('nucleum', nucleum, async (client) => {
      expect((await client.callTool(toolName, {})).structuredContent).toEqual({ session: null });
    });
  });

  it('reports an invalid running snapshot as a tool error and hides the tool from Memotron', async () => {
    await seedKv(sessionKey, { ...running, start: 'invalid-date', type: 'COUNTUP' });
    await withMcpClient('pointron', pointron, async (client) => {
      expect(await client.callTool(toolName, {})).toMatchObject({
        isError: true, structuredContent: { error: { code: 'invalid_focus_session' } }
      });
    });
    await withMcpClient('memotron', memotron, async (client) => {
      expect((await client.listTools()).some(({ name }) => name === toolName)).toBe(false);
    });
  });
});
