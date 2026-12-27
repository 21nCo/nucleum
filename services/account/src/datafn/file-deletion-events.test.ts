import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryAdapter } from '@superfunctions/db/adapters/memory';
import { withSyncWriteChecks, type CreateAccountAppInput } from '../app.js';
import { createAccountTestHarness } from '../testing/harness.js';
import {
  fileTestMutation,
  fileTestSession,
  insertTestFile,
  postAs,
  startFileDeletionServer,
  storedFileEvents,
  TEST_COMMIT_EVENT_SECRET
} from '../testing/file-deletion-server.js';
import {
  countPendingFileDeletionEvents,
  createFileDeletionCascade,
  createFileDeletionEvents,
  FILE_DELETION_EVENT_TYPE,
  FILE_DELETIONS_MODEL,
  readCommitDeletionSecrets
} from './file-deletions.js';
import type { SyncServer } from './server.js';

const workerScope = vi.hoisted(() => ({
  inputs: [] as unknown[],
  syncDatabase: undefined as unknown,
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }
}));

vi.mock('../app.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../app.js')>();
  return {
    ...actual,
    buildAccountServices: (input: CreateAccountAppInput) => {
      workerScope.inputs.push(input);
      return actual.buildAccountServices(input);
    }
  };
});
vi.mock('../db/sync-cloudflare.js', () => ({
  createCloudflareSyncDatabase: () => ({ adapter: workerScope.syncDatabase, close: async () => undefined })
}));
vi.mock('../files/processing-container.js', () => ({ FileProcessingContainer: class {} }));
vi.mock('../logging.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../logging.js')>()),
  createLogger: () => workerScope.logger
}));

const actor = 'test-owner';
const recordId = 'file:test-record';
const fileId = 'file_test_object';

describe('file deletion commit events', () => {
  let database: ReturnType<typeof memoryAdapter>;
  let server: SyncServer;

  beforeEach(async () => {
    database = memoryAdapter({ debug: false });
    server = await startFileDeletionServer(database);
    expect((await postAs(server, actor, 'mutation', insertTestFile(recordId, fileId))).status).toBe(200);
  });

  afterEach(async () => {
    await server.close();
  });

  const owed = {
    type: FILE_DELETION_EVENT_TYPE,
    namespace: `user:${actor}`,
    recordId,
    state: 'queued',
    payload: { fileId, principalId: actor }
  };

  it.each([
    ['push', (mutation: object) => ({ clientId: 'file-deletion-events-test', mutations: [mutation] })],
    ['mutation', (mutation: object) => mutation],
    ['transact', (mutation: object) => ({ atomic: true, steps: [{ mutation }] })]
  ] as const)('stores one event for a permanent delete through %s, also when repeated', async (route, wrap) => {
    const body = wrap(fileTestMutation('delete', recordId));
    for (const attempt of [body, body, wrap(fileTestMutation('delete', recordId))]) {
      expect((await postAs(server, actor, route, attempt)).status).toBe(200);
    }
    expect(await storedFileEvents(database)).toEqual([expect.objectContaining(owed)]);
  });

  it('stores an event for a delete run in-process', async () => {
    const context = {
      request: new Request('http://account.test/v1'),
      session: fileTestSession(actor),
      publicLink: null
    };
    await server.executor.transact({ steps: [{ mutation: fileTestMutation('delete', recordId) }] }, context);
    expect(await storedFileEvents(database)).toEqual([expect.objectContaining(owed)]);
  });

  it('stores nothing when the record is only trashed or has no FileFn file', async () => {
    const local = 'file:test-local';
    await postAs(server, actor, 'mutation', fileTestMutation('insert', local, { label: 'local.png', name: 'local.png', type: 'image/png', size: 4 }));
    expect((await postAs(server, actor, 'mutation', fileTestMutation('trash', recordId))).status).toBe(200);
    expect((await postAs(server, actor, 'mutation', fileTestMutation('delete', local))).status).toBe(200);
    expect(await database.findMany({ model: 'file', where: [] })).toHaveLength(1);
    expect(await storedFileEvents(database)).toEqual([]);
  });

  it('stores an event without an account for an app-scoped token, which /files refuses', async () => {
    const response = await postAs(
      server, actor, 'mutation', fileTestMutation('delete', recordId), ['memotron:read', 'memotron:write']
    );
    expect(response.status).toBe(200);
    expect(await database.findMany({ model: 'file', where: [] })).toEqual([]);
    expect(await storedFileEvents(database)).toEqual([
      expect.objectContaining({ ...owed, payload: { fileId, principalId: null } })
    ]);
  });

  const routes = [
    ['push', (mutations: object[]) => ({ clientId: 'file-deletion-events-test', mutations })],
    ['mutation', (mutations: object[]) => mutations],
    ['transact', (mutations: object[]) => ({ atomic: true, steps: mutations.map((mutation) => ({ mutation })) })]
  ] as const;
  const replacing = 'file:test-replacing';
  const pendingFiles = async (id: string) => (await storedFileEvents(database))
    .filter((event) => event.recordId === id)
    .map(({ payload }) => payload as { fileId: string; principalId: string | null })
    .sort((a, b) => a.fileId.localeCompare(b.fileId));

  it.each(routes.flatMap(([route, wrap]) => (['merge', 'replace'] as const).map((write) => [route, write, wrap] as const)))(
    'stores one event per file through %s when a %s replaced the file in the same request',
    async (route, write, wrap) => {
      const second = write === 'merge' ? { fileId: 'file_test_b' } : insertTestFile(replacing, 'file_test_b').record;
      const response = await postAs(server, actor, route, wrap([
        insertTestFile(replacing, 'file_test_a'),
        fileTestMutation(write, replacing, second),
        fileTestMutation('delete', replacing)
      ]));
      expect(response.status).toBe(200);
      expect(await pendingFiles(replacing)).toEqual([
        { fileId: 'file_test_a', principalId: actor },
        { fileId: 'file_test_b', principalId: actor }
      ]);
    }
  );

  it.each(routes.flatMap(([route, wrap]) => (['merge', 'replace'] as const).map((write) => [route, write, wrap] as const)))(
    'stores an event for the file a stored record had before a %s with a %s and a delete',
    async (route, write, wrap) => {
      const replacement = write === 'merge' ? { fileId: 'file_test_b' } : insertTestFile(recordId, 'file_test_b').record;
      const body = wrap([fileTestMutation(write, recordId, replacement), fileTestMutation('delete', recordId)]);
      for (const attempt of [body, body]) {
        expect((await postAs(server, actor, route, attempt)).status).toBe(200);
      }
      expect(await pendingFiles(recordId)).toEqual([
        { fileId: 'file_test_b', principalId: actor },
        { fileId, principalId: actor }
      ]);
    }
  );

  it('stores an event for a file the request removed from the record before deleting it', async () => {
    const response = await postAs(server, actor, 'mutation', [
      fileTestMutation('replace', recordId, { label: 'test.png', name: 'test.png', type: 'image/png', size: 4 }),
      fileTestMutation('delete', recordId)
    ]);
    expect(response.status).toBe(200);
    expect(await pendingFiles(recordId)).toEqual([{ fileId, principalId: actor }]);
  });

  it.each(routes.slice(0, 2))('ignores a refused %s insert that names a file an earlier request replaced', async (route, wrap) => {
    await postAs(server, actor, 'mutation', fileTestMutation('merge', recordId, { fileId: 'file_test_b' }));
    await postAs(server, actor, route, wrap([
      insertTestFile(recordId, fileId),
      fileTestMutation('delete', recordId)
    ]));
    expect(await pendingFiles(recordId)).toEqual([{ fileId: 'file_test_b', principalId: actor }]);
  });

  it('stores each file when another request deletes the record after the push reserved its sequence numbers', async () => {
    const transaction = database.transaction.bind(database);
    const opening = vi.spyOn(database, 'transaction').mockImplementation(async (callback, options) => {
      const reserved = (await database.findMany({ model: 'file', where: [] })).length === 2;
      if (reserved) {
        opening.mockRestore();
        expect((await postAs(server, actor, 'mutation', fileTestMutation('delete', recordId))).status).toBe(200);
      }
      return transaction(callback, options);
    });
    const response = await postAs(server, actor, 'push', routes[0][1]([
      insertTestFile(replacing, 'file_test_other'),
      insertTestFile(recordId, 'file_test_a'),
      fileTestMutation('merge', recordId, { fileId: 'file_test_b' }),
      fileTestMutation('delete', recordId)
    ]));
    expect(response.status).toBe(200);
    expect((await pendingFiles(recordId)).map((event) => event.fileId)).toEqual(['file_test_a', 'file_test_b', fileId]);
  });

  const keptRows = async () => (await database.internal.findMany('__datafn_idempotency', []))
    .filter(({ id }) => String(id).startsWith('nucleum-replaced-files:'));
  const failNextEvent = () => {
    const transaction = database.transaction.bind(database);
    const failing = vi.spyOn(database, 'transaction').mockImplementation((callback, options) =>
      transaction((trx) => callback(new Proxy(trx, {
        get(target, property) {
          if (property !== 'internal') return Reflect.get(target, property, target);
          return { ...target.internal, create: async (table: string, data: Record<string, unknown>) => {
            if (table === '__datafn_commit_events') throw new Error('test outbox unavailable');
            return target.internal.create(table, data);
          } };
        }
      })), options));
    return () => failing.mockRestore();
  };

  it.each(routes.slice(0, 2))('stores each file when only the failed deletion of a %s is sent again', async (route, wrap) => {
    const deletion = fileTestMutation('delete', recordId);
    const restore = failNextEvent();
    await postAs(server, actor, route, wrap([
      fileTestMutation('merge', recordId, { fileId: 'file_test_b' }),
      deletion
    ]));
    restore();
    expect(await database.findMany({ model: 'file', where: [] })).toEqual([
      expect.objectContaining({ fileId: 'file_test_b' })
    ]);
    expect(await storedFileEvents(database)).toEqual([]);
    expect(await keptRows()).toHaveLength(1);
    expect((await postAs(server, actor, route, wrap([deletion]))).status).toBe(200);
    expect(await pendingFiles(recordId)).toEqual([
      { fileId: 'file_test_b', principalId: actor },
      { fileId, principalId: actor }
    ]);
    expect(await keptRows()).toEqual([]);
  });

  /** Runs `between` once, right before the transaction that deletes a record. */
  const beforeDeletion = (between: () => Promise<unknown>) => {
    const transaction = database.transaction.bind(database);
    let ran = false;
    vi.spyOn(database, 'transaction').mockImplementation(async (callback, options) => {
      const [stored] = await database.findMany<{ fileId: string }>({
        model: 'file', where: [{ field: 'fileId', operator: 'eq', value: 'file_test_b' }]
      });
      if (stored && !ran) {
        ran = true;
        await between();
      }
      return transaction(callback, options);
    });
  };

  it.each(routes.slice(0, 2).flatMap(([route, wrap]) => (['insert', 'merge', 'replace'] as const).map((write) => [route, write, wrap] as const)))(
    'stores an event for the file a %s %s set when another request replaces it before the delete',
    async (route, write, wrap) => {
      const id = write === 'insert' ? replacing : recordId;
      const record = write === 'merge' ? { fileId: 'file_test_b' } : insertTestFile(id, 'file_test_b').record;
      beforeDeletion(() => postAs(server, actor, 'mutation', fileTestMutation('merge', id, { fileId: 'file_test_c' })));
      const response = await postAs(server, actor, route, wrap([
        fileTestMutation(write, id, record),
        fileTestMutation('delete', id)
      ]));
      expect(response.status).toBe(200);
      expect((await pendingFiles(id)).map((event) => event.fileId)).toEqual([
        'file_test_b', 'file_test_c', ...(write === 'insert' ? [] : [fileId])
      ]);
      expect(await keptRows()).toEqual([]);
    }
  );

  const guardedDeletion = (id: string, name: string) =>
    ({ ...fileTestMutation('delete', id), if: { name } });
  const stepwise = [
    ['mutation', routes[1][1]],
    ['transact', (mutations: object[]) => ({ ...routes[2][1](mutations), atomic: false })]
  ] as const;

  it.each(stepwise)('forgets the replaced file when a %s delete is refused by its guard', async (route, wrap) => {
    await postAs(server, actor, route, wrap([
      fileTestMutation('merge', recordId, { fileId: 'file_test_b' }),
      guardedDeletion(recordId, 'other.png')
    ]));
    expect(await database.findMany({ model: 'file', where: [] })).toEqual([
      expect.objectContaining({ fileId: 'file_test_b' })
    ]);
    expect(await keptRows()).toEqual([]);
    await postAs(server, actor, 'mutation', fileTestMutation('delete', recordId));
    expect(await pendingFiles(recordId)).toEqual([{ fileId: 'file_test_b', principalId: actor }]);
  });

  it('forgets the replaced file when the guard refuses the retry of a delete that failed before', async () => {
    const deletion = guardedDeletion(recordId, 'test.png');
    const restore = failNextEvent();
    await postAs(server, actor, 'mutation', [
      fileTestMutation('merge', recordId, { fileId: 'file_test_b' }),
      deletion
    ]);
    restore();
    expect(await keptRows()).toHaveLength(1);
    await postAs(server, actor, 'mutation', fileTestMutation('merge', recordId, { name: 'renamed.png' }));
    expect((await postAs(server, actor, 'mutation', deletion)).status).toBe(409);
    expect(await keptRows()).toEqual([]);
  });

  /** Runs `between` once, right after a guard refused a write and before its request goes on. */
  const afterRefusal = (between: () => Promise<unknown>) => {
    const transaction = database.transaction.bind(database);
    let ran = false;
    vi.spyOn(database, 'transaction').mockImplementation(async (callback, options) => {
      try {
        return await transaction(callback, options);
      } catch (error) {
        if (!ran) {
          ran = true;
          await between();
        }
        throw error;
      }
    });
    return () => ran;
  };

  it.each(stepwise)('owes no replaced file to another delete that runs before a refused %s request ends', async (route, wrap) => {
    const competed = afterRefusal(() => postAs(server, actor, 'mutation', fileTestMutation('delete', recordId)));
    await postAs(server, actor, route, wrap([
      fileTestMutation('merge', recordId, { fileId: 'file_test_b' }),
      guardedDeletion(recordId, 'other.png'),
      insertTestFile(replacing, 'file_test_other')
    ]));
    expect(competed()).toBe(true);
    expect(await pendingFiles(recordId)).toEqual([{ fileId: 'file_test_b', principalId: actor }]);
    expect(await keptRows()).toEqual([]);
  });

  it('owes no replaced file when another delete makes the guard refuse its own', async () => {
    beforeDeletion(() => postAs(server, actor, 'mutation', fileTestMutation('delete', recordId)));
    await postAs(server, actor, 'mutation', [
      fileTestMutation('merge', recordId, { fileId: 'file_test_b' }),
      guardedDeletion(recordId, 'test.png')
    ]);
    expect(await pendingFiles(recordId)).toEqual([{ fileId: 'file_test_b', principalId: actor }]);
    expect(await keptRows()).toEqual([]);
  });

  it('keeps the replaced file when a transact that retries the delete rolls back on its guard', async () => {
    const deletion = guardedDeletion(recordId, 'test.png');
    const restore = failNextEvent();
    await postAs(server, actor, 'mutation', [
      fileTestMutation('merge', recordId, { fileId: 'file_test_b' }),
      deletion
    ]);
    restore();
    await postAs(server, actor, 'mutation', fileTestMutation('merge', recordId, { name: 'renamed.png' }));
    const response = await postAs(server, actor, 'transact', routes[2][1]([deletion]));
    expect(((await response.json()) as { result: { error: unknown } }).result.error)
      .toEqual(expect.objectContaining({ code: 'TRANSACTION_ROLLED_BACK' }));
    expect(await keptRows()).toHaveLength(1);
    await postAs(server, actor, 'mutation', fileTestMutation('merge', recordId, { name: 'test.png' }));
    expect((await postAs(server, actor, 'transact', routes[2][1]([deletion]))).status).toBe(200);
    expect((await pendingFiles(recordId)).map((event) => event.fileId)).toEqual(['file_test_b', fileId]);
    expect(await keptRows()).toEqual([]);
  });

  it('keeps the replaced file for a delete that can be retried when another delete of the record is refused', async () => {
    const deletion = fileTestMutation('delete', recordId);
    const restore = failNextEvent();
    await postAs(server, actor, 'mutation', [
      fileTestMutation('merge', recordId, { fileId: 'file_test_b' }),
      deletion,
      guardedDeletion(recordId, 'other.png')
    ]);
    restore();
    await postAs(server, actor, 'mutation', [
      fileTestMutation('merge', recordId, { fileId: 'file_test_c' }),
      guardedDeletion(recordId, 'other.png')
    ]);
    expect(await keptRows()).toHaveLength(1);
    expect((await postAs(server, actor, 'mutation', deletion)).status).toBe(200);
    expect((await pendingFiles(recordId)).map((event) => event.fileId)).toEqual(['file_test_b', 'file_test_c', fileId]);
    expect(await keptRows()).toEqual([]);
  });

  it('keeps nothing for files set after the last delete of the request', async () => {
    await postAs(server, actor, 'mutation', [
      fileTestMutation('delete', recordId),
      insertTestFile(recordId, 'file_test_a'),
      fileTestMutation('merge', recordId, { fileId: 'file_test_b' })
    ]);
    expect(await keptRows()).toEqual([]);
    await postAs(server, actor, 'mutation', fileTestMutation('delete', recordId));
    expect((await pendingFiles(recordId)).map((event) => event.fileId)).toEqual(['file_test_b', fileId]);
  });

  it('reads the deletions of a request only once it is authorized', async () => {
    const events = createFileDeletionEvents([TEST_COMMIT_EVENT_SECRET]);
    const authorize = vi.spyOn(events, 'authorize');
    const guarded = await startFileDeletionServer(database, undefined, events);
    try {
      const deletion = fileTestMutation('delete', recordId);
      expect((await postAs(guarded, actor, 'mutation', deletion, ['nucleum:read'])).status).toBe(403);
      expect(authorize).not.toHaveBeenCalled();
      expect((await postAs(guarded, actor, 'mutation', deletion)).status).toBe(200);
      expect(authorize).toHaveBeenCalledOnce();
    } finally {
      await guarded.close();
    }
  });

  it('collects the deletions of a request without reading the files its writes set', async () => {
    const events = createFileDeletionEvents([TEST_COMMIT_EVENT_SECRET]);
    const readRecord = vi.fn(() => ({ fileId }));
    const payload = Array.from({ length: 4 }, (_, index) => Object.defineProperty(
      fileTestMutation(index % 2 ? 'delete' : 'merge', recordId), 'record', { get: readRecord }
    ));
    await events.track(async () => events.authorize({
      action: 'mutation', payload, namespace: `user:${actor}`, principalId: actor
    }));
    expect(readRecord).not.toHaveBeenCalled();
  });

  it('keeps no replaced file for a request that does not delete the record', async () => {
    await postAs(server, actor, 'mutation', fileTestMutation('merge', recordId, { fileId: 'file_test_b' }));
    expect(await keptRows()).toEqual([]);
    await postAs(server, actor, 'mutation', fileTestMutation('delete', recordId));
    expect(await pendingFiles(recordId)).toEqual([{ fileId: 'file_test_b', principalId: actor }]);
  });

  it('ignores a write DataFn refuses because its receipt belongs to another record', async () => {
    const merge = fileTestMutation('merge', recordId, { fileId: 'file_test_b' });
    await postAs(server, actor, 'mutation', merge);
    const response = await postAs(server, actor, 'push', routes[0][1]([
      { ...merge, id: replacing },
      fileTestMutation('delete', recordId)
    ]), undefined, { 'x-test-api-key': 'yes' });
    const { result } = (await response.json()) as { result: { errors: { code: string }[] } };
    expect(result.errors).toEqual([expect.objectContaining({ code: 'CONFLICT' })]);
    expect(await pendingFiles(recordId)).toEqual([{ fileId: 'file_test_b', principalId: actor }]);
  });

  it('ignores the files an earlier transact replaced when only its identified step is sent again', async () => {
    const { clientId: _client, mutationId: _mutation, ...anonymous } =
      fileTestMutation('merge', recordId, { fileId: 'file_test_b' });
    const identified = fileTestMutation('merge', recordId, { fileId: 'file_test_c' });
    expect((await postAs(server, actor, 'transact', routes[2][1]([anonymous, identified]))).status).toBe(200);
    expect((await postAs(server, actor, 'transact', routes[2][1]([
      identified,
      fileTestMutation('delete', recordId)
    ]))).status).toBe(200);
    expect(await pendingFiles(recordId)).toEqual([{ fileId: 'file_test_c', principalId: actor }]);
  });

  it.each(routes.slice(0, 2))('stores no event for a file a refused %s write names', async (route, wrap) => {
    await postAs(server, actor, route, wrap([
      insertTestFile(replacing, 'file_test_a'),
      insertTestFile(replacing, 'file_test_refused'),
      fileTestMutation('merge', replacing, { fileId: 'file_test_b' }),
      fileTestMutation('delete', replacing)
    ]));
    expect(await database.findMany({ model: 'file', where: [] })).toHaveLength(1);
    expect((await pendingFiles(replacing)).map((event) => event.fileId)).toEqual(['file_test_a', 'file_test_b']);
  });

  it('stores no event when the transaction that replaced the file and deleted the record rolls back', async () => {
    const response = await postAs(server, actor, 'transact', routes[2][1]([
      fileTestMutation('merge', recordId, { fileId: 'file_test_b' }),
      fileTestMutation('delete', recordId),
      fileTestMutation('merge', 'file:test-missing', { label: 'missing' })
    ]));
    expect(((await response.json()) as { result: { ok: boolean } }).result.ok).toBe(false);
    expect(await storedFileEvents(database)).toEqual([]);
  });

  it('stores each file once when one request deletes the same record twice', async () => {
    const response = await postAs(server, actor, 'push', routes[0][1]([
      insertTestFile(replacing, 'file_test_a'),
      fileTestMutation('delete', replacing),
      insertTestFile(replacing, 'file_test_b'),
      fileTestMutation('delete', replacing)
    ]));
    expect(response.status).toBe(200);
    expect((await pendingFiles(replacing)).map((event) => event.fileId)).toEqual(['file_test_a', 'file_test_b']);
  });

  it('keeps the event of an app-scoped token pending without an account and deletes no file', async () => {
    const getFileFn = vi.fn(async () => null);
    const cascade = createFileDeletionCascade({ database, getFileFn });
    const scoped = await startFileDeletionServer(database, cascade);
    try {
      const response = await postAs(
        scoped, actor, 'push', routes[0][1]([
          fileTestMutation('merge', recordId, { fileId: 'file_test_b' }),
          fileTestMutation('delete', recordId)
        ]), ['memotron:read', 'memotron:write']
      );
      expect(response.status).toBe(200);
      expect(await cascade.retryDue()).toEqual({ deleted: 0, kept: 0, retrying: 0 });
      expect(getFileFn).not.toHaveBeenCalled();
      expect(await pendingFiles(recordId)).toEqual([
        { fileId: 'file_test_b', principalId: null },
        { fileId, principalId: null }
      ]);
    } finally {
      await scoped.close();
    }
  });

  it('counts the pending events without an account apart from the others', async () => {
    expect(await countPendingFileDeletionEvents(database)).toEqual({ withAccount: 0, withoutAccount: 0 });
    for (const id of ['file:test-one', 'file:test-two']) {
      await postAs(server, actor, 'mutation', insertTestFile(id, `object_${id}`));
      await postAs(server, actor, 'mutation', fileTestMutation('delete', id));
    }
    await postAs(server, actor, 'mutation', fileTestMutation('delete', recordId), ['memotron:read', 'memotron:write']);
    expect(await countPendingFileDeletionEvents(database)).toEqual({ withAccount: 2, withoutAccount: 1 });
  });

  it('captures no request-time row but still retries the rows an older revision left', async () => {
    const deleteFile = vi.fn(async () => undefined);
    const files = { getFile: async (id: string) => ({ fileId: id, ownerId: actor }), deleteFile };
    const cascade = createFileDeletionCascade({
      database,
      getFileFn: async () => ({ services: { files } }) as never,
      sweepThrottle: { lastSweepAt: Number.NEGATIVE_INFINITY }
    });
    const capture = vi.spyOn(cascade, 'capture');
    await database.create({
      model: FILE_DELETIONS_MODEL,
      data: {
        id: 'legacy-row', principalId: actor, fileId: 'file_test_legacy', recordId: 'file:test-legacy',
        attempts: 0, nextAttemptAt: 0, lastError: null, createdAt: 0
      }
    });
    const both = await startFileDeletionServer(database, cascade);
    try {
      expect((await postAs(both, actor, 'mutation', fileTestMutation('delete', recordId))).status).toBe(200);
      await vi.waitFor(async () => {
        expect(await database.findMany({ model: FILE_DELETIONS_MODEL, where: [] })).toEqual([]);
      });
      expect(capture).not.toHaveBeenCalled();
      expect(deleteFile.mock.calls).toEqual([['file_test_legacy', { principalId: actor }]]);
      expect(await storedFileEvents(database)).toEqual([expect.objectContaining(owed)]);
    } finally {
      await both.close();
    }
  });
});

describe('sync database transactions', () => {
  it('keep the isolation level DataFn asks for', async () => {
    const database = memoryAdapter({ debug: false });
    const transaction = vi.spyOn(database, 'transaction').mockResolvedValue(undefined);
    const options = { isolationLevel: 'read_committed' } as const;
    await withSyncWriteChecks(database).transaction(async () => undefined, options);
    expect(transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), options);
  });
});

describe('file deletion producer selection', () => {
  const secret = TEST_COMMIT_EVENT_SECRET;

  it.each([
    [{}, undefined],
    [{ FILEFN_DELETION_MODE: ' ', DATAFN_COMMIT_EVENT_SECRET: secret }, undefined],
    [{ FILEFN_DELETION_MODE: 'request' }, undefined],
    [{ FILEFN_DELETION_MODE: 'Commit', DATAFN_COMMIT_EVENT_SECRET: `${secret}, old-${secret}` }, [secret, `old-${secret}`]]
  ])('reads %j', (env, expected) => {
    expect(readCommitDeletionSecrets(env)).toEqual(expected);
  });

  it('refuses an unknown mode and a missing or short secret', () => {
    expect(() => readCommitDeletionSecrets({ FILEFN_DELETION_MODE: 'both' })).toThrow(/^FILEFN_DELETION_MODE must be request or commit$/);
    expect(readCommitDeletionSecrets({ FILEFN_DELETION_MODE: 'commit' })).toEqual([]);
    expect(() => createFileDeletionEvents([])).toThrow(/secret/);
    expect(() => createFileDeletionEvents(['short'])).toThrow(/secret/);
  });

  it('fails the sync server instead of dropping deletions when the secret is missing', async () => {
    const harness = createAccountTestHarness({
      files: {
        database: memoryAdapter({ debug: false }),
        storage: () => null,
        commitDeletionSecrets: () => readCommitDeletionSecrets({ FILEFN_DELETION_MODE: 'commit' })
      }
    });
    await expect(harness.services.getSyncServer()).rejects.toThrow(/secret/);
  });
});

describe('file deletions in the account Worker', () => {
  const processEnv = { ...process.env };
  const ctx = () => ({ waitUntil: vi.fn(), passThroughOnException: vi.fn(), props: {} }) as unknown as ExecutionContext;
  const workerEnv = (env: Record<string, unknown>) => ({ DATABASE_URL: 'postgres://localhost:5432/account', ...env });
  let worker: typeof import('../worker.js').default;

  beforeAll(async () => {
    worker = (await import('../worker.js')).default;
  }, 60_000);

  beforeEach(() => {
    workerScope.inputs.length = 0;
    workerScope.syncDatabase = memoryAdapter({ debug: false });
    vi.clearAllMocks();
  });

  afterEach(() => {
    for (const key of Object.keys(process.env)) if (!(key in processEnv)) delete process.env[key];
    Object.assign(process.env, processEnv);
  });

  const fetchWith = async (mode: string | undefined, get: () => Promise<string>) => {
    await worker.fetch(
      new Request('http://account.test/__not-a-route'),
      workerEnv({ DATAFN_COMMIT_EVENT_SECRET: { get }, ...(mode !== undefined && { FILEFN_DELETION_MODE: mode }) }),
      ctx()
    );
    return (workerScope.inputs as CreateAccountAppInput[])[0].infra.files!.commitDeletionSecrets!();
  };

  it.each([undefined, ' ', 'request', 'Request'])('never asks for the event secret in mode %j', async (mode) => {
    const get = vi.fn(() => Promise.reject(new Error('Secrets Store unavailable')));
    expect(await fetchWith(mode, get)).toBeUndefined();
    expect(get).not.toHaveBeenCalled();
  });

  it('reads the event secret in commit mode and fails without it', async () => {
    expect(await fetchWith('commit', async () => TEST_COMMIT_EVENT_SECRET)).toEqual([TEST_COMMIT_EVENT_SECRET]);
    delete process.env.DATAFN_COMMIT_EVENT_SECRET;
    workerScope.inputs.length = 0;
    const missing = await fetchWith('commit', async () => '');
    expect(() => createFileDeletionEvents(missing!)).toThrow(/secret/);
    await expect(fetchWith('commit', () => Promise.reject(new Error('Secrets Store unavailable')))).rejects.toThrow(/unavailable/);
  });

  it('uses the current invocation when an earlier invocation had a commit event secret', async () => {
    const readSecret = async () => TEST_COMMIT_EVENT_SECRET;
    expect(await fetchWith('commit', readSecret)).toEqual([TEST_COMMIT_EVENT_SECRET]);
    workerScope.inputs.length = 0;
    const missing = await fetchWith('commit', async () => '');
    expect(() => createFileDeletionEvents(missing!)).toThrow(/secret/);
    workerScope.inputs.length = 0;
    const unexpectedRead = vi.fn(readSecret);
    expect(await fetchWith(undefined, unexpectedRead)).toBeUndefined();
    expect(unexpectedRead).not.toHaveBeenCalled();
  });

  it('logs the pending event count from the cron in commit mode only', async () => {
    const message = 'nucleus account file deletion events pending';
    await worker.scheduled({} as ScheduledController, workerEnv({}), ctx());
    expect(workerScope.logger.info).not.toHaveBeenCalledWith(message, expect.anything());
    await worker.scheduled({} as ScheduledController, workerEnv({
      FILEFN_DELETION_MODE: 'commit', DATAFN_COMMIT_EVENT_SECRET: TEST_COMMIT_EVENT_SECRET
    }), ctx());
    expect(workerScope.logger.info).toHaveBeenCalledWith(message, { withAccount: 0, withoutAccount: 0 });
  });
});
