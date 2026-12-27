import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DATAFN_E2EE_ENVELOPE_MARKER, kvId } from '@datafn/core';
import { Resource } from '@nucleum/schema/resource.enum';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { updateKv, type InterfaceApiServices, type KvUpdate } from '../../api/router.js';
import { createMapAtomicKv } from '../../testing/atomic-kv.js';
import { createAccountTestHarness } from '../../testing/harness.js';
import {
  ACCOUNT_TEST_ORIGIN, createAppKey, expectPostOk, kvMergeMutation, mcpClientFor, postJson, signUpAccount
} from '../../testing/interface-requests.js';
import { startFocusSession, type StartFocusSessionInput } from './start-focus-session.js';

type Value = Record<string, unknown>;
type Client = Parameters<Parameters<ReturnType<typeof mcpClientFor>>[2]>[0];

interface StartFixture {
  durationSeconds?: number;
  startedAt: string;
  before: Value;
  items: Value;
  started: Value;
  /** Keys the app leaves out of its own snapshot and the tool writes as empty, by name. */
  cleared: Value;
}

/**
 * What the app's `startSession` leaves in its store and persists, captured by
 * running it on the `before` snapshot and items; `client/features/focus/
 * session-start-fixtures.test.ts` checks that it still does.
 */
const fixtures = JSON.parse(readFileSync(new URL('./start-focus-session.fixtures.json', import.meta.url), 'utf8')) as
  Record<'countdown' | 'openEnded' | 'withoutItems', StartFixture>;
const cases = Object.entries(fixtures).map(([name, fixture]) => ({ name, ...fixture }));

const toolName = 'start_focus_session';
const sessionKey = Resource.pointSessionSnapshotv2;
const itemsKey = Resource.sessionFocusItems;
const FINISHED = 7;
const PRE_FINISHED = 8;
const preparedItems = { items: [{ id: 'objective:test', tasks: [], blocks: [] }], removedItems: [] };
const running = {
  currentSessionId: 'session:test-running', isSessionRunning: true, state: 1, type: 'COUNTUP',
  start: '2026-01-01T10:00:00.000Z', plannedDuration: 0
};
const encryptedValue = {
  [DATAFN_E2EE_ENVELOPE_MARKER]: 1, alg: 'AES-GCM', keyRef: 'test-key-ref', iv: 'test-iv', data: 'test-ciphertext'
};

let harness: ReturnType<typeof createAccountTestHarness>;
let owner: Record<string, string>;
let pointron: Record<string, string>;
let sequence = 0;
const fetchApp = (request: Request) => harness.app.fetch(request);
const withClient = mcpClientFor(fetchApp);

async function seed(key: string, value: unknown) {
  await expectPostOk(await postJson(fetchApp, '/datafn/mutation', owner,
    kvMergeMutation(key, value, 'test-start-focus', `test-start-${++sequence}`)));
}

async function readKv(): Promise<Record<string, Value>> {
  const response = await postJson(fetchApp, '/datafn/query', owner, { resource: 'kv', version: 1 });
  await expectPostOk(response);
  const { result } = await response.json() as { result: { data: { id: string; value: Value }[] } };
  return Object.fromEntries(result.data.map(({ id, value }) => [id, value]));
}

const storedSnapshot = async () => (await readKv())[kvId(sessionKey)];

async function start(client: Client, input: Value = {}): Promise<Value> {
  const result = await client.callTool(toolName, input);
  expect(result.isError, JSON.stringify(result.structuredContent)).toBeFalsy();
  return (result.structuredContent as { session: Value }).session;
}

async function expectFailure(client: Client, input: Value, error: Value) {
  const before = await readKv();
  expect(await client.callTool(toolName, input)).toMatchObject({ isError: true, structuredContent: { error } });
  expect(await readKv()).toEqual(before);
}

/** The services the account app hands the API, with `overrides` in place of some. */
function apiServices(overrides: Partial<InterfaceApiServices> = {}): InterfaceApiServices {
  const { services } = harness;
  return {
    authenticate: (request) => services.auth.provider.authenticate(request),
    getSyncServer: services.getSyncServer,
    idempotencyStore: services.infra.stores.atomicKv,
    readStored: services.readSyncRecord,
    findStored: services.findSyncRecords,
    inWriteTransaction: services.inSyncWriteTransaction,
    ...overrides
  };
}

function startWith(services: InterfaceApiServices, input: StartFocusSessionInput = {}) {
  const request = new Request(`${ACCOUNT_TEST_ORIGIN}/mcp/pointron`, { headers: pointron });
  return startFocusSession((update) => updateKv('pointron', services, request, update), input);
}

/** Services whose first read of the stored values is followed by `write`, as another writer's. */
function interruptedServices(write: () => Promise<void>, times = 1) {
  let reads = 0;
  let writes = 0;
  return apiServices({
    readStored: async (resource, id, namespace) => {
      const row = await harness.services.readSyncRecord(resource, id, namespace);
      if (id === kvId(itemsKey) && (reads += 1) > writes && writes < times) {
        writes += 1;
        await write();
      }
      return row;
    }
  });
}

beforeEach(async () => {
  harness = createAccountTestHarness({ enableRateLimit: false });
  owner = await signUpAccount(fetchApp, 'start-focus@example.test');
  pointron = await createAppKey(fetchApp, owner, ['pointron:read', 'pointron:write']);
});

afterEach(async () => {
  vi.useRealTimers();
  await harness.services.close();
});

describe('starting snapshot', () => {
  it.each(cases)('matches the snapshot the app writes for a $name session, with the keys it leaves out empty', async (fixture) => {
    vi.useFakeTimers({ now: new Date(fixture.startedAt), toFake: ['Date'] });
    let planned: readonly Value[] = [];
    await startFocusSession(async (update: KvUpdate) => {
      planned = update.plan([fixture.before, fixture.items], '#session');
      return Response.json(update.answer(planned, '#session'));
    }, { durationSeconds: fixture.durationSeconds });
    const [snapshot, items] = JSON.parse(JSON.stringify(planned)) as Value[];
    const blockId = String(snapshot.currentBlockId);
    expect(JSON.parse(JSON.stringify(snapshot).replaceAll(blockId, '#block'))).toEqual({ ...fixture.started, ...fixture.cleared });
    expect(items).toEqual({ ...fixture.items, sessionId: '#session' });
  });

  it.each([59, 86_401, 90.5, Number.NaN])('refuses a length of %s seconds before writing', async (durationSeconds) => {
    const update = vi.fn();
    const response = await startFocusSession(update, { durationSeconds });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: 'validation_failed', errors: [{ pointer: '/durationSeconds' }] });
    expect(update).not.toHaveBeenCalled();
  });
});

describe(toolName, () => {
  it.each([
    { app: 'pointron', scopes: ['pointron:read', 'pointron:write'] },
    { app: 'pointron', scopes: ['nucleum:*'] },
    { app: 'nucleum', scopes: ['nucleum:*'] }
  ] as const)('starts a session on $app with $scopes that current_focus_session returns', async ({ app, scopes }) => {
    await seed(itemsKey, preparedItems);
    const token = await createAppKey(fetchApp, owner, [...scopes]);
    await withClient(app, token, async (client) => {
      const earliest = Date.now();
      const session = await start(client, { durationSeconds: 1500 });
      expect(session).toEqual({
        id: expect.stringMatching(/^session:/) as string, type: 'COUNTDOWN', startedAt: expect.any(String) as string,
        plannedDurationSeconds: 1500, focusItemIds: ['objective:test']
      });
      expect(Date.parse(String(session.startedAt))).toBeGreaterThanOrEqual(earliest);
      expect((await client.callTool('current_focus_session', {})).structuredContent).toEqual({ session });
    });
    expect((await readKv())[kvId(itemsKey)]).toEqual({ ...preparedItems, sessionId: expect.any(String) as string });
  });

  it('starts an open-ended session in an account that never used Focus', async () => {
    await withClient('pointron', pointron, async (client) => {
      const session = await start(client);
      expect(session).toMatchObject({ type: 'COUNTUP', plannedDurationSeconds: null, focusItemIds: [] });
      expect((await client.callTool('current_focus_session', {})).structuredContent).toEqual({ session });
    });
    expect(await storedSnapshot()).toMatchObject({ currentFocusItem: { id: '', start: 0 } });
  });

  it('is hidden from Memotron tokens and refused to read tokens', async () => {
    const memotron = await createAppKey(fetchApp, owner, ['memotron:read', 'memotron:write']);
    await withClient('memotron', memotron, async (client) => {
      expect((await client.listTools()).some(({ name }) => name === toolName)).toBe(false);
    });
    for (const app of ['pointron', 'nucleum'] as const) {
      await withClient(app, await createAppKey(fetchApp, owner, [`${app}:read`]), async (client) => {
        expect((await client.listTools()).some(({ name }) => name === toolName)).toBe(false);
        await expectFailure(client, {}, { code: 'insufficient_scope' });
      });
    }
  });

  it.each([
    { name: 'a session is running', snapshot: running },
    { name: 'a countdown is over but still marked running', snapshot: { ...running, type: 'COUNTDOWN', plannedDuration: 60, end: '2026-01-01T10:01:00.000Z' } },
    { name: 'a session waits to be saved', snapshot: { ...running, isSessionRunning: false, state: PRE_FINISHED } }
  ])('fails and writes nothing while $name', async ({ snapshot }) => {
    await seed(sessionKey, snapshot);
    await seed(itemsKey, { ...preparedItems, sessionId: running.currentSessionId });
    await withClient('pointron', pointron, (client) =>
      expectFailure(client, { idempotencyKey: 'test-refused' }, { code: 'focus_session_running', details: { status: 409 } }));
  });

  it.each([
    { name: 'an encrypted snapshot', key: sessionKey, value: encryptedValue, code: 'end_to_end_encrypted' },
    { name: 'encrypted items', key: itemsKey, value: encryptedValue, code: 'end_to_end_encrypted' },
    { name: 'end-to-end encryption turned on', key: 'nucleum:e2ee', value: { enabled: true }, code: 'end_to_end_encrypted' },
    { name: 'an unreadable item list', key: itemsKey, value: { items: [{ label: 'no id' }] }, code: 'invalid_focus_session' }
  ])('refuses $name and writes nothing', async ({ key, value, code }) => {
    await seed(key, value);
    await withClient('pointron', pointron, (client) => expectFailure(client, {}, { code }));
  });

  it('drops what a closed or finished session left, notes included', async () => {
    const notes = { blocks: [{ id: 'block:test-note' }] };
    await seed(sessionKey, { ...running, notes });
    await seed(sessionKey, { isSessionRunning: false, state: 0 });
    expect(await storedSnapshot()).toMatchObject({ notes });
    await withClient('pointron', pointron, (client) => start(client));
    expect(await storedSnapshot()).toMatchObject({ isSessionRunning: true, notes: { blocks: [] } });

    await seed(sessionKey, { isSessionRunning: false, state: FINISHED, notes });
    await seed(itemsKey, { items: [{ id: 'task:old', blocks: [{ start: 1, end: 2 }] }], removedItems: [{ id: 'task:older' }] });
    await withClient('pointron', pointron, async (client) => {
      expect(await start(client)).toMatchObject({ focusItemIds: [] });
    });
    const stored = await readKv();
    expect(stored[kvId(sessionKey)]).toMatchObject({ notes: { blocks: [] } });
    expect(stored[kvId(itemsKey)]).toMatchObject({ items: [], removedItems: [] });
  });
});

describe('repeated and racing starts', () => {
  it('returns the first result for a repeated key without writing, also after the session ended', async () => {
    const input = { durationSeconds: 1500, idempotencyKey: `test-${randomUUID()}` };
    await withClient('pointron', pointron, async (client) => {
      const first = await start(client, input);
      const written = await readKv();
      expect(await start(client, input)).toEqual(first);
      expect(await readKv()).toEqual(written);
      await expectFailure(client, { ...input, durationSeconds: 3000 }, { code: 'idempotency_key_reused' });

      await seed(sessionKey, { ...running, isSessionRunning: false, state: 0 });
      const ended = await readKv();
      expect(await start(client, input)).toEqual(first);
      expect(await readKv()).toEqual(ended);
    });
  });

  it.each([
    { name: 'a countdown with another length', first: 1500, again: 3000 },
    { name: 'a countdown with the same length', first: 1500, again: 1500 },
    { name: 'an open-ended session again', first: undefined, again: undefined }
  ])('never starts $name under a saved session id once the key is forgotten', async ({ first, again }) => {
    const idempotencyKey = 'test-forgotten';
    const started = await startWith(apiServices(), { durationSeconds: first, idempotencyKey });
    const answer = await started.json() as { session: Value };
    await expectPostOk(await postJson(fetchApp, '/datafn/mutation', owner, {
      resource: Resource.session, version: 1, operation: 'insert', id: answer.session.id,
      record: { type: 'COUNTDOWN', startUnix: 1, endUnix: 2, elapsed: 1, extended: 0, blocks: [] }, clientId: 'test-app', mutationId: 'test-save'
    }));
    await seed(sessionKey, { isSessionRunning: false, state: 0, type: 'COUNTUP', plannedDuration: 0 });
    const closed = await readKv();

    const repeated = await startWith(apiServices(), { durationSeconds: first, idempotencyKey });
    expect(await repeated.json()).toEqual(answer);

    await harness.datafnDatabase.internal.delete('__datafn_idempotency', []);
    expect(await harness.datafnDatabase.internal.findMany('__datafn_idempotency', [])).toEqual([]);
    const forgotten = await startWith(apiServices({ idempotencyStore: createMapAtomicKv() }), { durationSeconds: again, idempotencyKey });
    expect(forgotten.status).toBe(409);
    expect(await forgotten.json()).toMatchObject({ code: 'idempotency_conflict' });
    expect(await readKv()).toEqual(closed);
  });

  it.each([
    { name: 'closed, for an open-ended start', left: { state: 0, type: 'COUNTUP', plannedDuration: 0 }, again: undefined },
    { name: 'closed, for the same length', left: { state: 0, type: 'COUNTUP', plannedDuration: 0 }, again: 1500 },
    { name: 'finished, for another length', left: { state: FINISHED }, again: 3000 }
  ])('takes no session the app could not save as proof of a forgotten key when it is $name', async ({ left, again }) => {
    const idempotencyKey = 'test-unsaved';
    expect((await startWith(apiServices(), { durationSeconds: 1500, idempotencyKey })).status).toBe(201);
    await seed(sessionKey, { isSessionRunning: false, ...left });
    const ended = await readKv();
    await harness.datafnDatabase.internal.delete('__datafn_idempotency', []);
    const forgotten = await startWith(apiServices({ idempotencyStore: createMapAtomicKv() }), { durationSeconds: again, idempotencyKey });
    expect(forgotten.status).toBe(409);
    expect(await forgotten.json()).toMatchObject({ code: 'idempotency_conflict' });
    expect(await readKv()).toEqual(ended);
  });

  it('lets one of several racing starts win', async () => {
    const results = await Promise.all(Array.from({ length: 4 }, (_, index) =>
      withClient('pointron', pointron, (client) => client.callTool(toolName, { idempotencyKey: `test-race-${index}` }))));
    const won = results.filter((result) => !result.isError);
    expect(won).toHaveLength(1);
    for (const lost of results.filter((result) => result.isError)) {
      expect(lost.structuredContent).toMatchObject({ error: { code: 'focus_session_running' } });
    }
    expect((await storedSnapshot()).currentSessionId)
      .toBe((won[0].structuredContent as { session: Value }).session.id);
  });

  it.each([
    { name: 'the snapshot exists', isSeeded: true },
    { name: 'no snapshot exists', isSeeded: false }
  ])('never replaces a session the app starts meanwhile when $name', async ({ isSeeded }) => {
    if (isSeeded) await seed(sessionKey, { isSessionRunning: false, state: 0 });
    const response = await startWith(interruptedServices(() => seed(sessionKey, running)));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'focus_session_running' });
    expect(await storedSnapshot()).toMatchObject(running);
    expect(await readKv()).not.toHaveProperty([kvId(itemsKey)]);
  });

  it('keeps an item the user adds meanwhile and gives up when the values never settle', async () => {
    await seed(itemsKey, { items: [], removedItems: [] });
    const response = await startWith(interruptedServices(() => seed(itemsKey, preparedItems)));
    expect(await response.json()).toMatchObject({ session: { focusItemIds: ['objective:test'] } });

    await seed(sessionKey, { isSessionRunning: false, state: 0 });
    let edits = 0;
    const unsettled = await startWith(interruptedServices(() => seed(itemsKey, { edits: ++edits }), 10));
    expect(unsettled.status).toBe(409);
    expect(await unsettled.json()).toMatchObject({ code: 'conflict' });
    expect(edits).toBe(3);
    expect(await storedSnapshot()).toMatchObject({ isSessionRunning: false });
  });

  it('finds its own session after a commit whose answer was lost', async () => {
    const lost = apiServices({
      inWriteTransaction: async (...args) => {
        await harness.services.inSyncWriteTransaction(...args);
        throw new Error('test connection lost after commit');
      }
    });
    const input = { durationSeconds: 1500, idempotencyKey: 'test-lost-answer' };
    expect((await startWith(lost, input)).status).toBe(500);
    const written = await readKv();
    const retry = await startWith(apiServices(), input);
    expect(retry.status).toBe(201);
    expect(retry.headers.get('idempotent-replayed')).toBe('true');
    expect(await retry.json()).toMatchObject({ session: { id: written[kvId(sessionKey)].currentSessionId } });
    expect(await readKv()).toEqual(written);
  });
});
