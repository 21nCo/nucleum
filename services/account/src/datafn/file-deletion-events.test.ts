import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryAdapter } from '@superfunctions/db/adapters/memory';
import { withSyncWriteChecks } from '../app.js';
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
  createFileDeletionCascade,
  createFileDeletionEvents,
  FILE_DELETION_EVENT_TYPE,
  FILE_DELETIONS_MODEL,
  readCommitDeletionSecrets
} from './file-deletions.js';
import type { SyncServer } from './server.js';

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

  it('stores nothing for an app-scoped token, which /files refuses', async () => {
    const response = await postAs(
      server, actor, 'mutation', fileTestMutation('delete', recordId), ['memotron:read', 'memotron:write']
    );
    expect(response.status).toBe(200);
    expect(await database.findMany({ model: 'file', where: [] })).toEqual([]);
    expect(await storedFileEvents(database)).toEqual([]);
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
