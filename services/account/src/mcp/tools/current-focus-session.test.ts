import { DATAFN_E2EE_ENVELOPE_MARKER, kvId, type DfqlQueryFragment } from '@datafn/core';
import { Resource } from '@nucleum/schema/resource.enum';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { appKvAuthorization, resolveAppScopeAccess } from '../../datafn/app-scopes.js';
import { resolveAccountUserNamespace } from '../../datafn/namespace.js';
import { createAccountTestHarness } from '../../testing/harness.js';
import {
  ACCOUNT_TEST_ORIGIN, createAppKey, expectPostOk, kvMergeMutation, mcpClientFor, postJson, signUpAccount
} from '../../testing/interface-requests.js';
import { assertWindowedSearchMatchesCookie } from '../../testing/windowed-search.js';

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

async function postOkBody(handle: typeof fetchApp, path: string, headers: HeadersInit, body: unknown) {
  const response = await postJson(handle, path, headers, body);
  await expectPostOk(response);
  return response.text();
}

async function expectPostOkJson(path: string, headers: HeadersInit, body: unknown, expected: object, handle = fetchApp) {
  expect(JSON.parse(await postOkBody(handle, path, headers, body))).toMatchObject(expected);
}

function expectHidden(body: string, ...markers: string[]) {
  for (const marker of markers) expect(body).not.toContain(marker);
}

async function seedKv(key: string, value: unknown, owner = cookie, handle = fetchApp) {
  await expectPostOkJson('/datafn/mutation', owner, writeKv(key, value), { ok: true, result: { ok: true } }, handle);
}

async function readKv(headers: HeadersInit, handle = fetchApp) {
  const response = await postJson(handle, '/datafn/query', headers, { resource: 'kv', version: 1 });
  await expectPostOk(response);
  const { result } = await response.json() as { result: { data: { id: string; value: unknown }[] } };
  return result.data.sort((a, b) => a.id.localeCompare(b.id));
}

async function visibleKv(headers: HeadersInit, handle = fetchApp) {
  return (await readKv(headers, handle)).map(({ id }) => id);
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

async function expectFocusResult(
  app: 'pointron' | 'nucleum',
  headers: RequestHeaders,
  error: { code: string; details?: object } | null,
  connect = withClient
) {
  await connect(app, headers, async (client) => {
    const result = await client.callTool(toolName, {});
    if (error) {
      expect(result).toMatchObject({ isError: true, structuredContent: { error } });
    } else {
      expect(result.structuredContent).toEqual({ session: null });
    }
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
      const body = await postOkBody(fetchApp, '/datafn/query', headers(), { ...query, ...options });
      expect(JSON.parse(body)).toMatchObject({ ok: true, result });
      expectHidden(body, kvId(privateKey), privateSetting);
    }
  });

  describe('derived KV reads', () => {
    const betweenKey = 'q-private-between';
    const betweenValue = 'test-private-between-value';
    const isolated = createAccountTestHarness({ enableRateLimit: false });
    const handle = (request: Request) => isolated.app.fetch(request);
    let owner: RequestHeaders;

    beforeAll(async () => {
      owner = await signUpAccount(handle, 'paged-focus@example.test');
      await seedKv(sessionKey, { isSessionRunning: false }, owner, handle);
      await seedKv(betweenKey, { setting: betweenValue }, owner, handle);
      await seedKv(itemsKey, { items: [] }, owner, handle);
      expect(await visibleKv(owner, handle)).toEqual([sessionKey, betweenKey, itemsKey].map(kvId));
    });

    afterAll(() => isolated.services.close());

    it.each([
      { scope: 'pointron:read', pages: [[sessionKey], [itemsKey]] },
      { scope: 'nucleum:*', pages: [[sessionKey], [itemsKey]] },
      { scope: 'memotron:read', pages: [[]] }
    ])('scopes paginated and grouped KV reads for $scope', async ({ scope, pages }) => {
      const headers = await createAppKey(handle, owner, [scope]);
      const queryKv = async (options: DfqlQueryFragment) => {
        const body = await postOkBody(handle, '/datafn/query', headers, { resource: 'kv', version: 1, ...options });
        expectHidden(body, kvId(betweenKey), betweenValue);
        const { result } = JSON.parse(body) as {
          result: { data?: { id: string }[]; groups?: { id: string }[]; nextCursor?: Record<string, unknown> | null }
        };
        return result;
      };

      let cursor: Record<string, unknown> | null = null;
      for (const [index, keys] of pages.entries()) {
        const page = await queryKv({ sort: ['id'], limit: 1, ...(cursor && { cursor: { after: cursor } }) });
        expect(page.data?.map(({ id }) => id)).toEqual(keys.map(kvId));
        if (index === pages.length - 1) {
          expect(page).toHaveProperty('nextCursor', null);
        } else {
          cursor = page.nextCursor ?? null;
          expect(cursor).not.toBeNull();
        }
      }

      const grouped = await queryKv({ groupBy: ['id'], sort: ['id'] });
      expect(grouped.groups).toEqual(pages.flat().map((key) => ({ id: kvId(key) })));
    });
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
    const mismatched = { ...mutation, record: { ...mutation.record, id: kvId(privateKey) } };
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
      const body = await postOkBody(fetchApp, path, headers, request);
      expect(body).toContain(kvId(sessionKey));
      expect(body).toContain(kvId(itemsKey));
      expectHidden(body, kvId(privateKey), privateSetting);
    }
    expect(await postOkBody(fetchApp, path, cookie, request)).toContain(kvId(privateKey));
    expect((await post(path, pointron, request)).status).toBe(403);
  });

  it.each(['nucleum:read', 'nucleum:*'])('searches ordinary records but no KV value for %s without named resources', async (scope) => {
    const isolated = createAccountTestHarness({ enableRateLimit: false });
    const handle = (request: Request) => isolated.app.fetch(request);
    try {
      const owner = await signUpAccount(handle, 'search-focus@example.test');
      const goal = {
        resource: 'objective', version: 1, operation: 'insert', id: 'objective:test-search',
        record: { label: privateSetting, type: 'goal', status: 'active' }, clientId: 'test-focus-search', mutationId: 'test-search-task'
      };
      await expectPostOkJson('/datafn/mutation', owner, goal, { ok: true, result: { ok: true } }, handle);
      await seedKv(privateKey, { setting: privateSetting }, owner, handle);
      const headers = await createAppKey(handle, owner, [scope]);
      const search = async (actor: HeadersInit) => {
        const body = await postOkBody(handle, '/datafn/search', actor, { query: privateSetting });
        const { result } = JSON.parse(body) as { result: { results: { resource: string; id: string }[] } };
        return result.results.map(({ id }) => id).sort();
      };
      expect(await search(owner)).toEqual([kvId(privateKey), goal.id]);
      expect(await search(headers)).toEqual([goal.id]);
      for (const selection of [
        { resources: ['kv'] }, { resources: ['objective', 'kv'] },
        { filters: { kv: {} } }, { temporalByResource: { kv: {} } }
      ]) {
        const denied = await postJson(handle, '/datafn/search', headers, { query: privateSetting, ...selection });
        expect(denied.status, JSON.stringify(selection)).toBe(403);
      }
    } finally {
      await isolated.services.close();
    }
  });

  it('applies a time window like a cookie search when an API key names no resources', async () => {
    const isolated = createAccountTestHarness({ enableRateLimit: false });
    const handle = (request: Request) => isolated.app.fetch(request);
    try {
      await assertWindowedSearchMatchesCookie(handle, await signUpAccount(handle, 'window-focus@example.test'));
    } finally {
      await isolated.services.close();
    }
  });

  it('counts only focus KV rows in a Nucleum reconcile response', async () => {
    const request = { clientId: 'test-focus-reader', resources: ['kv'] };
    await expectPostOkJson('/datafn/reconcile', writer, request, { result: { counts: { kv: 2 } } });
    await expectPostOkJson('/datafn/reconcile', cookie, request, { result: { counts: { kv: 3 } } });
    expect((await post('/datafn/reconcile', nucleum, request)).status).toBe(403);
  });

  it('leaves KV rows unchanged when Nucleum records a seed marker', async () => {
    const before = await readKv(cookie);
    const rows = { kv: [{ id: kvId(privateKey), value: { setting: 'test-seed-value' } }] };
    const request = { clientId: 'test-focus-seed', rows };
    await expectPostOkJson('/datafn/seed', writer, request, { ok: true, result: { ok: true } });
    expect(await readKv(cookie)).toEqual(before);
  });

  it.each(['cookie', 'nucleum'] as const)('creates only a seed marker in a fresh %s namespace', async (grant) => {
    const owner = await signUpAccount(fetchApp, `focus-seed-${grant}@example.test`);
    const auth = await harness.services.auth.provider.authenticate(new Request(ACCOUNT_TEST_ORIGIN, { headers: owner }));
    if (!auth) throw new Error('Expected a signed-in account');
    const namespace = resolveAccountUserNamespace(auth.actorId);
    const marker = () => harness.datafnDatabase.internal.findOne('__datafn_seed', [
      { field: 'namespace', op: 'eq', value: namespace }
    ]);
    const headers = grant === 'cookie' ? owner : await createAppKey(fetchApp, owner, ['nucleum:*']);
    expect(await readKv(owner)).toEqual([]);
    expect(await marker()).toBeFalsy();
    const response = await post('/datafn/seed', headers, {
      clientId: 'test-fresh-focus-seed',
      rows: { kv: [itemsKey, privateKey].map((key) => ({ id: kvId(key), value: { items: [] } })) }
    });
    await expectPostOk(response);
    expect(await marker()).toMatchObject({ namespace, status: 'completed' });
    expect(await readKv(owner)).toEqual([]);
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
  it('does not read a running snapshot from another namespace', async () => {
    await seedKv(sessionKey, { ...running, type: 'COUNTUP', plannedDuration: 0 });
    const owner = await signUpAccount(fetchApp, 'empty-focus-session@example.test');
    await expectFocusResult('pointron', await createAppKey(fetchApp, owner, ['pointron:read']), null);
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

    describe.each(['pointron', 'nucleum'] as const)('%s running sessions', (app) => {
      const countdown = { type: 'COUNTDOWN', start: startedAt, end: undefined, plannedDuration: 1500, expectedDuration: 1500, storedItems: undefined };
      const countup = { type: 'COUNTUP', start: Date.parse(startedAt), end: undefined, plannedDuration: 0, expectedDuration: null, storedItems: undefined };

      it.each([
        { ...countdown, name: 'matching countdown', itemSessionId: running.currentSessionId, expectedIds: ['task:test'] },
        { ...countdown, name: 'a stored numeric duration', plannedDuration: '1500', itemSessionId: running.currentSessionId, expectedIds: ['task:test'] },
        { ...countdown, name: 'a stored epoch wrapper', start: { epochMs: Date.parse(startedAt) }, itemSessionId: running.currentSessionId, expectedIds: ['task:test'] },
        { ...countdown, name: 'a deadline still ahead', end: '2999-01-01T00:00:00.000Z', itemSessionId: running.currentSessionId, expectedIds: ['task:test'] },
        { ...countup, name: 'an old deadline on an open-ended timer', end: startedAt, itemSessionId: running.currentSessionId, expectedIds: ['task:test'] },
        { ...countup, name: 'matching open-ended timer', itemSessionId: running.currentSessionId, expectedIds: ['task:test'] },
        { ...countdown, name: 'legacy items without a session ID', itemSessionId: undefined, expectedIds: null },
        { ...countdown, name: 'items from a different session', itemSessionId: 'session:previous', expectedIds: null },
        { ...countdown, name: 'encrypted focus items', itemSessionId: undefined, storedItems: encryptedValue, expectedIds: null }
      ])('returns the session with $name', async ({ itemSessionId, storedItems, expectedIds, expectedDuration, type, start, end, plannedDuration }) => {
        await seedKv(sessionKey, { ...running, type, start, end, plannedDuration }, owner, handle);
        const list = { items: [{ id: 'task:test' }], removedItems: [{ id: 'task:removed' }] };
        await seedKv(itemsKey, storedItems ?? { sessionId: itemSessionId, ...list }, owner, handle);
        const token = await createAppKey(handle, owner, [`${app}:read`]);
        await connect(app, token, async (client) => {
          const result = await client.callTool(toolName, {});
          expect(result.structuredContent).toEqual({
            session: {
              id: running.currentSessionId, startedAt, type,
              plannedDurationSeconds: expectedDuration, focusItemIds: expectedIds
            }
          });
        });
      });
    });

    it.each(['pointron', 'nucleum'] as const)('returns a running target-focus countdown with a leftover end to %s', async (app) => {
      await seedKv(sessionKey, { ...running, isSessionRunning: false, type: 'COUNTUP', end: startedAt }, owner, handle);
      const start = new Date(Date.now() - 60_000).toISOString();
      const target = {
        currentSessionId: 'session:target', isSessionRunning: true, type: 'COUNTDOWN',
        start, end: undefined, plannedDuration: 1500, composition: { type: 'Focus target' }
      };
      await seedKv(sessionKey, target, owner, handle);
      const stored = await readKv(owner, handle);
      expect(stored.find(({ id }) => id === kvId(sessionKey))?.value).toMatchObject({ end: startedAt });
      const token = await createAppKey(handle, owner, [`${app}:read`]);
      await connect(app, token, async (client) => {
        expect((await client.callTool(toolName, {})).structuredContent).toEqual({
          session: {
            id: target.currentSessionId, startedAt: start, type: 'COUNTDOWN',
            plannedDurationSeconds: 1500, focusItemIds: null
          }
        });
      });
    });

    describe.each(['pointron', 'nucleum'] as const)('%s target-focus sessions with scheduled breaks', (app) => {
      it.each([
        { name: 'is running before its planned length is over', startedSecondsAgo: 60, totalIdle: 0, isRunning: true },
        { name: 'is running while idle time extends it', startedSecondsAgo: 2000, totalIdle: 3600, isRunning: true },
        { name: 'is over once its planned length has passed', startedSecondsAgo: 2000, totalIdle: 0, isRunning: false },
        { name: 'is over once its idle time has passed too', startedSecondsAgo: 2000, totalIdle: 60, isRunning: false }
      ])('$name', async ({ startedSecondsAgo, totalIdle, isRunning }) => {
        const end = isRunning ? startedAt : '2999-01-01T00:00:00.000Z';
        await seedKv(sessionKey, { ...running, isSessionRunning: false, type: 'COUNTUP', end }, owner, handle);
        const start = new Date(Date.now() - startedSecondsAgo * 1000).toISOString();
        await seedKv(sessionKey, {
          currentSessionId: 'session:target', isSessionRunning: true, type: 'PREDEFINED_INTERVALS',
          start, end: undefined, plannedDuration: 1500, totalIdle, composition: { type: 'Focus target' }
        }, owner, handle);
        const stored = await readKv(owner, handle);
        expect(stored.find(({ id }) => id === kvId(sessionKey))?.value).toMatchObject({ end });
        const token = await createAppKey(handle, owner, [`${app}:read`]);
        await connect(app, token, async (client) => {
          expect((await client.callTool(toolName, {})).structuredContent).toEqual({
            session: isRunning
              ? {
                id: 'session:target', startedAt: start, type: 'PREDEFINED_INTERVALS',
                plannedDurationSeconds: 1500, focusItemIds: null
              }
              : null
          });
        });
      });
    });

    describe.each(['pointron', 'nucleum'] as const)('%s target-focus countdowns', (app) => {
      const block = (id: string, type: number, duration: unknown) => ({ id, type, duration });
      const focus = (id: string, duration: unknown) => block(id, 1, duration);
      const pause = (duration: unknown) => block('break', 0, duration);
      const whole = [focus('focus', 1500)];
      const resumed = [focus('before', 600), pause(600), focus('focus', 900)];
      const paused = [focus('before', 600), pause(0), focus('after', 900)];

      it.each([
        { name: 'is running before its length is over', startedSecondsAgo: 1380, intervals: whole, isRunning: true },
        { name: 'is over once its length has passed', startedSecondsAgo: 1620, intervals: whole, isRunning: false },
        { name: 'is running while a completed break extends it', startedSecondsAgo: 1980, intervals: resumed, isRunning: true },
        { name: 'is over once its completed break has passed too', startedSecondsAgo: 2220, intervals: resumed, isRunning: false },
        { name: 'is running during a break however long', startedSecondsAgo: 86_400, currentBlockId: 'break', intervals: paused, isRunning: true },
        { name: 'is running while idle time extends it', startedSecondsAgo: 1620, totalIdle: 600, intervals: whole, isRunning: true },
        { name: 'uses its planned length without usable intervals', startedSecondsAgo: 1620, intervals: [focus('focus', null)], isRunning: false }
      ])('$name', async ({ startedSecondsAgo, currentBlockId = 'focus', totalIdle = 0, intervals, isRunning }) => {
        const start = new Date(Date.now() - startedSecondsAgo * 1000).toISOString();
        const end = isRunning ? startedAt : '2999-01-01T00:00:00.000Z';
        await seedKv(sessionKey, {
          ...running, type: 'COUNTDOWN', start, end, plannedDuration: 1500, totalIdle,
          composition: { type: 'Focus target' }, currentBlockId, intervals
        }, owner, handle);
        const token = await createAppKey(handle, owner, [`${app}:read`]);
        await connect(app, token, async (client) => {
          expect((await client.callTool(toolName, {})).structuredContent).toEqual({
            session: isRunning
              ? {
                id: running.currentSessionId, startedAt: start, type: 'COUNTDOWN',
                plannedDurationSeconds: 1500, focusItemIds: null
              }
              : null
          });
        });
      });
    });

    describe.each(['pointron', 'nucleum'] as const)('%s sessions with saved intervals', (app) => {
      const future = '2999-01-01T00:00:00.000Z';
      const target = { type: 'Focus target' };
      const pomodoro = { type: 'Pomodoro' };
      const intervals = (...durations: unknown[]) => durations.map((duration, index) => ({ id: `block:${index}`, duration }));
      const shortened = intervals(600, 60, 600);

      it.each([
        { name: 'target focus is over after a shortened break', composition: target, end: future, intervals: shortened, isRunning: false },
        { name: 'other intervals are over after a shortened break', composition: pomodoro, end: future, intervals: shortened, isRunning: false },
        { name: 'durations stored as text are added up', composition: target, end: future, intervals: intervals('600', '60', '600'), isRunning: false },
        { name: 'idle time extends the shortened intervals', composition: target, end: startedAt, intervals: shortened, totalIdle: 600, isRunning: true },
        { name: 'full intervals are still running', composition: pomodoro, end: startedAt, intervals: intervals(600, 300, 600), isRunning: true },
        { name: 'target focus without intervals uses its planned length', composition: target, end: startedAt, intervals: [], isRunning: true },
        { name: 'target focus with an unusable interval uses its planned length', composition: target, end: startedAt, intervals: intervals(600, null), isRunning: true },
        { name: 'other intervals with an unusable duration use the saved end', composition: pomodoro, end: startedAt, intervals: intervals(600, -1, 1800), isRunning: false }
      ])('$name', async ({ composition, end, intervals: saved, totalIdle = 0, isRunning }) => {
        const start = new Date(Date.now() - 1380_000).toISOString();
        await seedKv(sessionKey, {
          ...running, type: 'PREDEFINED_INTERVALS', start, end, plannedDuration: 1500, totalIdle, composition, intervals: saved
        }, owner, handle);
        const token = await createAppKey(handle, owner, [`${app}:read`]);
        await connect(app, token, async (client) => {
          expect((await client.callTool(toolName, {})).structuredContent).toEqual({
            session: isRunning
              ? {
                id: running.currentSessionId, startedAt: start, type: 'PREDEFINED_INTERVALS',
                plannedDurationSeconds: 1500, focusItemIds: null
              }
              : null
          });
        });
      });
    });

    type Case = { name: string; app: 'pointron' | 'nucleum'; snapshot?: unknown; items?: unknown; error: { code: string } | null };
    it.each<Case>([
      { name: 'absent snapshot', app: 'pointron', error: null },
      { name: 'idle snapshot', app: 'nucleum', snapshot: { isSessionRunning: false }, error: null },
      { name: 'draft snapshot', app: 'nucleum', snapshot: { timeElapsed: 0 }, error: null },
      { name: 'snapshot without a session ID', app: 'nucleum', snapshot: { isSessionRunning: true, currentSessionId: null, start: startedAt, type: 'COUNTUP' }, error: null },
      { name: 'stopped snapshot', app: 'nucleum', snapshot: { ...running, isSessionRunning: false }, error: null },
      { name: 'stopped snapshot with a malformed session ID', app: 'pointron', snapshot: { isSessionRunning: false, currentSessionId: 5 }, error: null },
      { name: 'countdown past its deadline', app: 'pointron', snapshot: { ...running, type: 'COUNTDOWN', plannedDuration: 60, end: '2026-01-01T10:01:00.000Z' }, error: null },
      { name: 'intervals past their deadline', app: 'nucleum', snapshot: { ...running, type: 'PREDEFINED_INTERVALS', plannedDuration: 60, end: { epochMs: Date.parse(startedAt) + 60_000 } }, error: null },
      { name: 'plaintext draft with encrypted focus items', app: 'pointron', snapshot: { timeElapsed: 0 }, items: encryptedValue, error: null },
      { name: 'encrypted snapshot', app: 'pointron', snapshot: encryptedValue, error: { code: 'end_to_end_encrypted' } },
      { name: 'non-object snapshot', app: 'pointron', snapshot: 'test-invalid-snapshot', error: { code: 'invalid_focus_session' } },
      { name: 'non-boolean running flag', app: 'pointron', snapshot: { isSessionRunning: 'true' }, error: { code: 'invalid_focus_session' } },
      { name: 'timestamp that cannot be converted', app: 'pointron', snapshot: { ...running, start: [{ toString: null }], type: 'COUNTUP' }, error: { code: 'invalid_focus_session' } },
      { name: 'timestamp in an array', app: 'pointron', snapshot: { ...running, start: [startedAt], type: 'COUNTUP' }, error: { code: 'invalid_focus_session' } },
      { name: 'invalid start with a past end', app: 'pointron', snapshot: { ...running, start: 'invalid-date', type: 'COUNTDOWN', plannedDuration: 60, end: startedAt }, error: { code: 'invalid_focus_session' } },
      { name: 'invalid planned length with a past end', app: 'nucleum', snapshot: { ...running, type: 'COUNTDOWN', plannedDuration: -1, end: startedAt }, error: { code: 'invalid_focus_session' } },
      { name: 'countdown with an unreadable end', app: 'pointron', snapshot: { ...running, type: 'COUNTDOWN', plannedDuration: 60, end: 'invalid-date' }, error: { code: 'invalid_focus_session' } },
      { name: 'target-focus countdown whose deadline overflows', app: 'nucleum', snapshot: { ...running, type: 'COUNTDOWN', plannedDuration: 1e306, composition: { type: 'Focus target' } }, error: { code: 'invalid_focus_session' } },
      { name: 'non-string running session ID', app: 'pointron', snapshot: { ...running, currentSessionId: 5 }, error: { code: 'invalid_focus_session' } }
    ])('classifies $name', async ({ app, snapshot, items, error }) => {
      if (snapshot !== undefined) await seedKv(sessionKey, snapshot, owner, handle);
      if (items !== undefined) await seedKv(itemsKey, items, owner, handle);
      const token = await createAppKey(handle, owner, [`${app}:read`]);
      await expectFocusResult(app, token, error, connect);
    });
  });

  it('preserves the DataFn status and retry delay in a tool error', async () => {
    const server = await harness.services.getSyncServer();
    const handle = vi.spyOn(server.router, 'handle').mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { 'retry-after': '15' } }));
    try {
      await expectFocusResult('pointron', pointron, {
        code: 'focus_session_unavailable', details: { status: 429, retryAfter: '15' }
      });
    } finally {
      handle.mockRestore();
    }
  });

  it('reports an invalid running snapshot as a tool error and hides the tool from Memotron', async () => {
    await seedKv(sessionKey, { ...running, start: 'invalid-date', type: 'COUNTUP' });
    await expectFocusResult('pointron', pointron, { code: 'invalid_focus_session' });
    await withClient('memotron', memotron, async (client) => {
      expect((await client.listTools()).some(({ name }) => name === toolName)).toBe(false);
    });
  });
});
