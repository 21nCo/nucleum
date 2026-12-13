import { kvId } from '@datafn/core';
import { Resource } from '@nucleum/schema/resource.enum';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { appKvAuthorization, resolveAppScopeAccess } from '../../datafn/app-scopes.js';
import { resolveAccountUserNamespace } from '../../datafn/namespace.js';
import { createAccountTestHarness } from '../../testing/harness.js';
import {
  ACCOUNT_TEST_ORIGIN, createAppKey, kvMergeMutation, mcpClientFor, postJson, signUpAccount
} from '../../testing/interface-requests.js';

const toolName = 'current_focus_session';
const sessionKey = Resource.pointSessionSnapshotv2;
const itemsKey = Resource.sessionFocusItems;
const privateKey = 'unrelated-setting';
const harness = createAccountTestHarness({ enableRateLimit: false });
const fetchApp = (request: Request) => harness.app.fetch(request);
const post = (path: string, headers: HeadersInit, body: unknown) => postJson(fetchApp, path, headers, body);
const withClient = mcpClientFor(fetchApp);
const startedAt = '2026-01-01T10:00:00.000Z';
const running = { currentSessionId: 'session:test', isSessionRunning: true, start: startedAt };
type RequestHeaders = Record<string, string>;
let cookie: RequestHeaders;
let pointron: RequestHeaders;
let nucleum: RequestHeaders;
let memotron: RequestHeaders;
let writer: RequestHeaders;
let sequence = 0;

function writeKv(key: string, value: unknown) {
  return kvMergeMutation(key, value, 'test-focus-session', `test-focus-${++sequence}`);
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

beforeAll(async () => {
  cookie = await signUpAccount(fetchApp, 'focus-session@example.test');
  pointron = await createAppKey(fetchApp, cookie, ['pointron:read']);
  nucleum = await createAppKey(fetchApp, cookie, ['nucleum:read']);
  memotron = await createAppKey(fetchApp, cookie, ['memotron:read']);
  writer = await createAppKey(fetchApp, cookie, ['nucleum:*']);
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

  it.each([
    { action: 'pull', payload: { cursors: { kv: '0' } } },
    { action: 'clone', payload: { tables: ['kv'] } }
  ])('omits unrelated KV data from Nucleum $action responses', async ({ action, payload }) => {
    const path = `/datafn/${action}`;
    const request = { clientId: 'test-focus-reader', ...payload };
    for (const headers of [nucleum, writer]) {
      const scoped = await post(path, headers, request);
      expect(scoped.status, await scoped.clone().text()).toBe(200);
      const body = await scoped.text();
      expect(body).toContain(kvId(sessionKey));
      expect(body).toContain(kvId(itemsKey));
      expect(body).not.toContain(kvId(privateKey));
    }
    const unscoped = await post(path, cookie, request);
    expect(unscoped.status, await unscoped.clone().text()).toBe(200);
    expect(await unscoped.text()).toContain(kvId(privateKey));
    expect((await post(path, pointron, request)).status).toBe(403);
  });

  it('counts only focus KV rows in a Nucleum reconcile response', async () => {
    const request = { clientId: 'test-focus-reader', resources: ['kv'] };
    const scoped = await post('/datafn/reconcile', writer, request);
    expect(scoped.status, await scoped.clone().text()).toBe(200);
    expect(await scoped.json()).toMatchObject({ result: { counts: { kv: 2 } } });
    const unscoped = await post('/datafn/reconcile', cookie, request);
    expect(unscoped.status, await unscoped.clone().text()).toBe(200);
    expect(await unscoped.json()).toMatchObject({ result: { counts: { kv: 3 } } });
    expect((await post('/datafn/reconcile', nucleum, request)).status).toBe(403);
  });

  it('supplies exact keys to the DataFn cursor notification filter', async () => {
    const server = await harness.services.getSyncServer();
    const session = await harness.services.auth.provider.authenticate(new Request(ACCOUNT_TEST_ORIGIN, { headers: pointron }));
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
      await withClient(app, headers, async (client) => {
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
    const anotherAccount = await signUpAccount(fetchApp, 'empty-focus-session@example.test');
    const otherToken = await createAppKey(fetchApp, anotherAccount, ['pointron:read']);
    await withClient('pointron', otherToken, async (client) => {
      expect((await client.callTool(toolName, {})).structuredContent).toEqual({ session: null });
    });
    await seedKv(sessionKey, { ...running, isSessionRunning: false });
    await withClient('nucleum', nucleum, async (client) => {
      expect((await client.callTool(toolName, {})).structuredContent).toEqual({ session: null });
    });
  });

  it('returns no session when the running flag is set without an active session ID', async () => {
    await seedKv(sessionKey, { isSessionRunning: true, currentSessionId: null, start: startedAt, type: 'COUNTUP' });
    await withClient('nucleum', nucleum, async (client) => {
      expect((await client.callTool(toolName, {})).structuredContent).toEqual({ session: null });
    });
  });

  it('preserves the DataFn status and retry delay in a tool error', async () => {
    const server = await harness.services.getSyncServer();
    const handle = vi.spyOn(server.router, 'handle').mockResolvedValueOnce(new Response(null, {
      status: 429,
      headers: { 'retry-after': '15' }
    }));
    try {
      await withClient('pointron', pointron, async (client) => {
        expect(await client.callTool(toolName, {})).toMatchObject({
          isError: true,
          structuredContent: {
            error: { code: 'focus_session_unavailable', details: { status: 429, retryAfter: '15' } }
          }
        });
      });
    } finally {
      handle.mockRestore();
    }
  });

  it('reports an invalid running snapshot as a tool error and hides the tool from Memotron', async () => {
    await seedKv(sessionKey, { ...running, start: 'invalid-date', type: 'COUNTUP' });
    await withClient('pointron', pointron, async (client) => {
      expect(await client.callTool(toolName, {})).toMatchObject({
        isError: true, structuredContent: { error: { code: 'invalid_focus_session' } }
      });
    });
    await withClient('memotron', memotron, async (client) => {
      expect((await client.listTools()).some(({ name }) => name === toolName)).toBe(false);
    });
  });
});
