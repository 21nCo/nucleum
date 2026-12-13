import { DATAFN_E2EE_ENVELOPE_MARKER, kvId } from '@datafn/core';
import { Resource } from '@nucleum/schema/resource.enum';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { appKvAuthorization, resolveAppScopeAccess } from '../../datafn/app-scopes.js';
import { resolveAccountUserNamespace } from '../../datafn/namespace.js';
import { createAccountTestHarness } from '../../testing/harness.js';
import {
  ACCOUNT_TEST_ORIGIN, createAppKey, expectPostOk, kvMergeMutation, mcpClientFor, postJson, signUpAccount
} from '../../testing/interface-requests.js';

const toolName = 'current_focus_session';
const sessionKey = Resource.pointSessionSnapshotv2;
const itemsKey = Resource.sessionFocusItems;
const privateKey = 'unrelated-setting';
const privateSetting = 'private-setting-value';
const harness = createAccountTestHarness({ enableRateLimit: false });
const fetchApp = (request: Request) => harness.app.fetch(request);
const post = (path: string, headers: HeadersInit, body: unknown) => postJson(fetchApp, path, headers, body);
const withClient = mcpClientFor(fetchApp);
const startedAt = '2026-01-01T10:00:00.000Z';
const running = { currentSessionId: 'session:test', isSessionRunning: true, start: startedAt };
const encryptedValue = {
  [DATAFN_E2EE_ENVELOPE_MARKER]: 1,
  alg: 'AES-GCM',
  keyRef: 'test-key-ref',
  iv: 'test-iv',
  data: 'test-ciphertext'
};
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

async function seedKv(key: string, value: unknown, owner = cookie, handle = fetchApp) {
  const response = await postJson(handle, '/datafn/mutation', owner, writeKv(key, value));
  await expectPostOk(response);
  expect(await response.json()).toMatchObject({ ok: true, result: { ok: true } });
}

async function readKv(headers: HeadersInit) {
  const response = await post('/datafn/query', headers, { resource: 'kv', version: 1 });
  await expectPostOk(response);
  const { result } = await response.json() as { result: { data: { id: string; value: unknown }[] } };
  return result.data.sort((a, b) => a.id.localeCompare(b.id));
}

async function visibleKv(headers: HeadersInit) {
  return (await readKv(headers)).map(({ id }) => id);
}

async function expectKvWriteDenied(headers: HeadersInit, mutation: ReturnType<typeof writeKv>) {
  const before = await readKv(cookie);
  const requestedOperations = [
    ['/datafn/mutation', mutation],
    ['/datafn/transact', { steps: [{ mutation }] }],
    ['/datafn/push', pushKv(mutation)]
  ] as const;
  for (const [path, body] of requestedOperations) {
    expect((await post(path, headers, body)).status, path).toBe(403);
  }
  expect(await readKv(cookie)).toEqual(before);
}

async function expectNoFocusSession(
  app: 'pointron' | 'nucleum',
  headers: RequestHeaders,
  connect = withClient
) {
  await connect(app, headers, async (client) => {
    expect((await client.callTool(toolName, {})).structuredContent).toEqual({ session: null });
  });
}

async function expectFocusError(
  headers: RequestHeaders,
  error: { code: string; details?: object },
  connect = withClient
) {
  await connect('pointron', headers, async (client) => {
    expect(await client.callTool(toolName, {})).toMatchObject({
      isError: true,
      structuredContent: { error }
    });
  });
}

beforeAll(async () => {
  cookie = await signUpAccount(fetchApp, 'focus-session@example.test');
  pointron = await createAppKey(fetchApp, cookie, ['pointron:read']);
  nucleum = await createAppKey(fetchApp, cookie, ['nucleum:read']);
  memotron = await createAppKey(fetchApp, cookie, ['memotron:read']);
  writer = await createAppKey(fetchApp, cookie, ['nucleum:*']);
  await seedKv(sessionKey, { isSessionRunning: false });
  await seedKv(itemsKey, { items: [{ id: 'task:test' }], removedItems: [{ id: 'task:removed' }] });
  await seedKv(privateKey, { setting: privateSetting });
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

  it.each([
    { app: 'pointron:read', headers: () => pointron, count: 2 },
    { app: 'nucleum:*', headers: () => writer, count: 2 },
    { app: 'memotron:read', headers: () => memotron, count: 0 }
  ])('scopes filtered KV reads and counts for $app', async ({ headers, count }) => {
    const query = { resource: 'kv', version: 1 };
    const checks = [
      { options: { filters: { id: { eq: kvId(privateKey) } } }, result: { data: [] } },
      { options: { count: true }, result: { count } }
    ];
    for (const { options, result } of checks) {
      const response = await post('/datafn/query', headers(), { ...query, ...options });
      await expectPostOk(response);
      const body = await response.text();
      expect(JSON.parse(body)).toMatchObject({ ok: true, result });
      expect(body).not.toContain(kvId(privateKey));
      expect(body).not.toContain(privateSetting);
    }
  });

  it.each([
    { app: 'nucleum', key: privateKey, scopes: ['nucleum:*'] },
    { app: 'pointron', key: privateKey, scopes: ['pointron:read', 'pointron:write'] },
    { app: 'memotron', key: sessionKey, scopes: ['memotron:read', 'memotron:write'] },
    { app: 'memotron', key: itemsKey, scopes: ['memotron:read', 'memotron:write'] },
  ])('denies $app writes to $key through mutation, transact, and push', async ({ key, scopes }) => {
    const headers = await createAppKey(fetchApp, cookie, scopes);
    await expectKvWriteDenied(headers, writeKv(key, { value: 'test-denied-write' }));
  });

  it.each([
    { app: 'pointron', scopes: ['pointron:read', 'pointron:write'] },
    { app: 'nucleum', scopes: ['nucleum:*'] },
    { app: 'memotron', scopes: ['memotron:read', 'memotron:write'] }
  ])('denies $app KV writes with mismatched record IDs', async ({ scopes }) => {
    const headers = await createAppKey(fetchApp, cookie, scopes);
    const mutation = writeKv(sessionKey, { setting: 'test-denied-write' });
    const mismatched = {
      ...mutation,
      record: { ...mutation.record, id: kvId(privateKey) }
    };
    await expectKvWriteDenied(headers, mismatched);
  });

  it('requires write scope for an allowed focus key', async () => {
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
      await expectPostOk(scoped);
      const body = await scoped.text();
      expect(body).toContain(kvId(sessionKey));
      expect(body).toContain(kvId(itemsKey));
      expect(body).not.toContain(kvId(privateKey));
    }
    const unscoped = await post(path, cookie, request);
    await expectPostOk(unscoped);
    expect(await unscoped.text()).toContain(kvId(privateKey));
    expect((await post(path, pointron, request)).status).toBe(403);
  });

  it('counts only focus KV rows in a Nucleum reconcile response', async () => {
    const request = { clientId: 'test-focus-reader', resources: ['kv'] };
    const scoped = await post('/datafn/reconcile', writer, request);
    await expectPostOk(scoped);
    expect(await scoped.json()).toMatchObject({ result: { counts: { kv: 2 } } });
    const unscoped = await post('/datafn/reconcile', cookie, request);
    await expectPostOk(unscoped);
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

  it('does not read a running snapshot from another namespace', async () => {
    await seedKv(sessionKey, { ...running, type: 'COUNTUP', plannedDuration: 0 });
    const owner = await signUpAccount(fetchApp, 'empty-focus-session@example.test');
    await expectNoFocusSession('pointron', await createAppKey(fetchApp, owner, ['pointron:read']));
  });

  describe('stored snapshot states', () => {
    let isolated: ReturnType<typeof createAccountTestHarness>;
    let owner: RequestHeaders;
    const handle = (request: Request) => isolated.app.fetch(request);
    const connect = mcpClientFor(handle);

    beforeEach(async () => {
      isolated = createAccountTestHarness();
      owner = await signUpAccount(handle, 'idle-focus@example.test');
    });

    afterEach(() => isolated.services.close());

    it.each([
      { name: 'absent', app: 'pointron', snapshot: undefined },
      { name: 'idle', app: 'nucleum', snapshot: { isSessionRunning: false } },
      { name: 'draft', app: 'nucleum', snapshot: { timeElapsed: 0 } },
      { name: 'no-id', app: 'nucleum', snapshot: { isSessionRunning: true, currentSessionId: null, start: startedAt, type: 'COUNTUP' } },
      { name: 'stopped', app: 'nucleum', snapshot: { ...running, isSessionRunning: false } }
    ] as const)('returns no session for the $name snapshot', async ({ app, snapshot }) => {
      if (snapshot !== undefined) await seedKv(sessionKey, snapshot, owner, handle);
      const token = await createAppKey(handle, owner, [`${app}:read`]);
      await expectNoFocusSession(app, token, connect);
    });

    it('returns no session for a plaintext draft with encrypted focus items', async () => {
      const token = await createAppKey(handle, owner, ['pointron:read']);
      await seedKv(sessionKey, { timeElapsed: 0 }, owner, handle);
      await seedKv(itemsKey, encryptedValue, owner, handle);
      await expectNoFocusSession('pointron', token, connect);
    });
    it.each([
      { name: 'the snapshot', snapshot: encryptedValue, items: undefined },
      { name: 'the running session focus items', snapshot: { ...running, type: 'COUNTUP' }, items: encryptedValue }
    ])('reports encryption when $name is encrypted', async ({ snapshot, items }) => {
      await seedKv(sessionKey, snapshot, owner, handle);
      if (items) await seedKv(itemsKey, items, owner, handle);
      const token = await createAppKey(handle, owner, ['pointron:read']);
      await expectFocusError(token, { code: 'end_to_end_encrypted' }, connect);
    });

    it.each([
      { name: 'non-object snapshot', snapshot: 'test-invalid-snapshot' },
      { name: 'non-boolean running flag', snapshot: { isSessionRunning: 'true' } },
      { name: 'non-string running session ID', snapshot: { ...running, currentSessionId: 5 } }
    ])('reports an invalid session for a $name', async ({ snapshot }) => {
      await seedKv(sessionKey, snapshot, owner, handle);
      const token = await createAppKey(handle, owner, ['pointron:read']);
      await expectFocusError(token, { code: 'invalid_focus_session' }, connect);
    });
  });

  it('preserves the DataFn status and retry delay in a tool error', async () => {
    const server = await harness.services.getSyncServer();
    const handle = vi.spyOn(server.router, 'handle').mockResolvedValueOnce(new Response(null, {
      status: 429,
      headers: { 'retry-after': '15' }
    }));
    try {
      await expectFocusError(pointron, {
        code: 'focus_session_unavailable', details: { status: 429, retryAfter: '15' }
      });
    } finally {
      handle.mockRestore();
    }
  });

  it('reports an invalid running snapshot as a tool error and hides the tool from Memotron', async () => {
    await seedKv(sessionKey, { ...running, start: 'invalid-date', type: 'COUNTUP' });
    await expectFocusError(pointron, { code: 'invalid_focus_session' });
    await withClient('memotron', memotron, async (client) => {
      expect((await client.listTools()).some(({ name }) => name === toolName)).toBe(false);
    });
  });
});
