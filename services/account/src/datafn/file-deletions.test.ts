import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getSchema } from '@filefn/server';
import { memoryAdapter } from '@superfunctions/db/adapters/memory';
import { wrapWithSchema, type Adapter } from '@superfunctions/db';
import type { StorageAdapter } from '@superfunctions/storage';
import {
  createFileMutations,
  fileTestRecord,
  fileTestMutation,
  postAs,
  startFileDeletionServer,
  storedFileEvents,
  TEST_COMMIT_EVENT_SECRET
} from '../testing/file-deletion-server.js';
import { createAccountTestHarness, type AccountTestHarness } from '../testing/harness.js';
import { createCapturedLogger } from '../testing/logger.js';
import { runScheduledFileCleanup } from '../files/processing.js';
import type { FileFn } from '@filefn/server';
import { nucleumDatafnSchema } from '@nucleum/schema/datafn';
import { ACCOUNT_PURGES_MODEL, runScheduledAccountPurges } from './account-purges.js';
import {
  createFileDeletionCascade,
  drainFileDeletionEvents,
  fileRecordDeletions,
  FILE_DELETIONS_MODEL
} from './file-deletions.js';

const base = 'http://127.0.0.1:8787';
type Headers = Record<string, string>;

interface Fixture {
  harness: AccountTestHarness;
  fileDatabase: Adapter;
  deletedKeys: string[];
  failFileFn: { next: boolean };
  holdFileFn: FileFnHold;
  deferred: Promise<unknown>[];
}

/** While `held`, FileFn `files` lookups wait until {@link releaseFileFn}. */
interface FileFnHold {
  held: boolean;
  waiting: (() => void)[];
}

function releaseFileFn(hold: FileFnHold): void {
  hold.held = false;
  for (const resume of hold.waiting.splice(0)) resume();
}

/**
 * FileFn database that throws on the next `files` lookup while
 * `failFileFn.next` is set and holds `files` lookups while `hold.held` is set.
 */
function failingWhenFlagged(
  database: Adapter,
  failFileFn: { next: boolean },
  hold: FileFnHold
): Adapter {
  return {
    ...database,
    findOne: async (params) => {
      if (failFileFn.next && params.model === 'files') {
        failFileFn.next = false;
        throw new Error('FileFn database unavailable');
      }
      if (hold.held && params.model === 'files') {
        await new Promise<void>((resume) => { hold.waiting.push(resume); });
      }
      return database.findOne(params);
    }
  } as Adapter;
}

/**
 * Builds an account app with FileFn; `inline` omits the Worker `defer` hook,
 * as on Node. While FileFn is held, the `defer` hook drops its work, as when
 * a Worker's `waitUntil` budget runs out.
 */
function createFixture(options: { inline?: boolean; fileDatabase?: Adapter } = {}): Fixture {
  const fileDatabase = options.fileDatabase ?? memoryAdapter({ debug: false });
  const deletedKeys: string[] = [];
  const failFileFn = { next: false };
  const holdFileFn: FileFnHold = { held: false, waiting: [] };
  const deferred: Promise<unknown>[] = [];
  const storage = {
    name: 'test-storage',
    capabilities: {
      signedUploadUrls: false,
      signedDownloadUrls: false,
      multipart: false,
      proxyStreamingUpload: false,
      proxyStreamingDownload: false
    },
    statObject: async ({ key }: { key: string }) => ({ key, size: 0 }),
    deleteObject: async ({ key }: { key: string }) => {
      deletedKeys.push(key);
    }
  } as unknown as StorageAdapter;
  const harness = createAccountTestHarness({
    enableRateLimit: false,
    files: {
      database: failingWhenFlagged(fileDatabase, failFileFn, holdFileFn),
      storage: () => storage,
      runtime: options.inline
        ? undefined
        : { defer: (work) => { if (!holdFileFn.held) deferred.push(work); } }
    }
  });
  return { harness, fileDatabase, deletedKeys, failFileFn, holdFileFn, deferred };
}

/** Sends a request and waits for the work it deferred past the response. */
async function call(
  target: AccountTestHarness | Fixture,
  path: string,
  headers: Headers,
  body?: unknown
) {
  const harness = 'harness' in target ? target.harness : target;
  const response = await harness.app.fetch(new Request(`${base}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  }));
  if ('harness' in target) {
    while (target.deferred.length > 0) {
      await Promise.all(target.deferred.splice(0));
    }
  }
  return response;
}

async function signUp(harness: AccountTestHarness): Promise<Headers> {
  const response = await call(harness, '/auth/sign-up/password', { origin: base }, {
    email: `files-${randomUUID()}@example.test`,
    password: [randomUUID().toUpperCase(), randomUUID(), '!'].join(''),
    sessionMode: 'hybrid'
  });
  expect(response.status).toBe(200);
  const cookies = response.headers.getSetCookie().map((cookie) => cookie.split(';')[0]);
  const csrf = cookies.find((cookie) => cookie.startsWith('nucleus.csrf='))?.split('=')[1] ?? '';
  return { cookie: cookies.join('; '), 'x-authfn-csrf': csrf, origin: base };
}

const fileMutation = createFileMutations('file-deletions');

async function pushAll(
  fixture: Fixture,
  user: Headers,
  mutations: Record<string, unknown>[]
): Promise<Response> {
  return call(fixture, '/datafn/push', user, { clientId: 'file-deletions-test', mutations });
}

async function push(
  fixture: Fixture,
  user: Headers,
  operation: string,
  id: string,
  record?: Record<string, unknown>
): Promise<Response> {
  return pushAll(fixture, user, [fileMutation(operation, id, record)]);
}

function fileRecord(recordId: string, fileId: string): Record<string, unknown> {
  return { id: recordId, ...fileTestRecord(fileId, 'photo.png') };
}

/** Creates a `file` record pointing at a new FileFn file owned by the record's actor. */
async function createFileRecord(
  fixture: Fixture,
  user: Headers,
  fileId = `file_${randomUUID()}`,
  ownerOverride?: string
): Promise<{ recordId: string; fileId: string; storageKey: string; ownerId: string }> {
  const recordId = `file:${randomUUID()}`;
  const response = await push(fixture, user, 'insert', recordId, fileRecord(recordId, fileId));
  expect(response.status).toBe(200);
  const [row] = await fixture.harness.datafnDatabase.findMany<Record<string, unknown>>({
    model: 'file',
    where: [{ field: 'id', operator: 'eq', value: recordId }]
  });
  const ownerId = ownerOverride ?? String(row?.createdBy);
  const storageKey = await createFileFnFile(fixture, fileId, ownerId);
  return { recordId, fileId, storageKey, ownerId };
}

/** Stores a FileFn file with one version, unless it already exists. */
async function createFileFnFile(
  fixture: Fixture,
  fileId: string,
  ownerId: string
): Promise<string> {
  const storageKey = `files/${fileId}/v1`;
  if (!(await fileExists(fixture, fileId))) {
    const files = wrapWithSchema(fixture.fileDatabase, getSchema({ namespace: 'filefn' }));
    const now = new Date().toISOString();
    await files.create({
      model: 'files',
      namespace: 'filefn',
      data: {
        fileId,
        currentVersionId: `${fileId}_v1`,
        ownerId,
        tenantId: null,
        visibility: 'private',
        policy: 'default',
        mimeType: 'image/png',
        size: 4,
        name: 'photo.png',
        metadata: {},
        createdAt: now,
        updatedAt: now
      }
    });
    await files.create({
      model: 'fileVersions',
      namespace: 'filefn',
      data: {
        versionId: `${fileId}_v1`,
        fileId,
        storageKey,
        mimeType: 'image/png',
        size: 4,
        checksumSha256Base64: null,
        tenantId: null,
        createdAt: now
      }
    });
  }
  return storageKey;
}

async function recordExists(fixture: Fixture, recordId: string): Promise<boolean> {
  const rows = await fixture.harness.datafnDatabase.findMany({
    model: 'file',
    where: [{ field: 'id', operator: 'eq', value: recordId }]
  });
  return rows.length > 0;
}

async function fileExists(fixture: Fixture, fileId: string): Promise<boolean> {
  const files = wrapWithSchema(fixture.fileDatabase, getSchema({ namespace: 'filefn' }));
  const file = await files.findOne({
    model: 'files',
    where: [{ field: 'fileId', operator: 'eq', value: fileId }],
    namespace: 'filefn'
  });
  return file !== null;
}

async function pendingDeletions(fixture: Fixture): Promise<Record<string, unknown>[]> {
  return fixture.harness.datafnDatabase.findMany<Record<string, unknown>>({
    model: FILE_DELETIONS_MODEL,
    where: []
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('file deletion commit event delivery', () => {
  async function prepareDeletion(fixture: Fixture, ownerOverride?: string) {
    const actor = 'test-commit-owner';
    const fileId = 'file_test_commit_delivery';
    const recordId = 'file:test-commit-delivery';
    const storageKey = await createFileFnFile(fixture, fileId, ownerOverride ?? actor);
    const file = { fileId, recordId, storageKey };
    const database = fixture.harness.datafnDatabase;
    const server = await startFileDeletionServer(database);
    const seed = fileTestMutation('insert', recordId, fileTestRecord(fileId));
    expect((await postAs(server, actor, 'mutation', seed)).status).toBe(200);
    const drain = (now = Date.now) => drainFileDeletionEvents({
      database, secret: [TEST_COMMIT_EVENT_SECRET], getFileFn: fixture.harness.services.getFileFn, now
    });
    return { database, file, server, actor, drain };
  }

  it.each(['surviving reference', 'restored record', 'another owner'] as const)(
    'retains the stored object for %s', async (reason) => {
      const fixture = createFixture();
      const { file, server, actor, database, drain } = await prepareDeletion(
        fixture, reason === 'another owner' ? 'test-other-owner' : undefined
      );
      try {
        if (reason === 'surviving reference') {
          const reference = fileTestMutation('insert', 'file:test-surviving', fileTestRecord(file.fileId));
          expect((await postAs(server, actor, 'mutation', reference)).status).toBe(200);
        }
        expect((await postAs(server, actor, 'mutation', fileTestMutation('delete', file.recordId))).status).toBe(200);
        if (reason === 'restored record') {
          const restored = fileTestMutation('insert', file.recordId, fileTestRecord(file.fileId));
          expect((await postAs(server, actor, 'mutation', restored)).status).toBe(200);
        }
        expect(await storedFileEvents(database)).toHaveLength(1);
        expect(await drain()).toMatchObject({ skipped: reason === 'another owner' ? 0 : 1 });
        expect(await storedFileEvents(database)).toEqual([]);
        expect(await fileExists(fixture, file.fileId)).toBe(true);
        expect(fixture.deletedKeys).toEqual([]);
      } finally {
        await server.close();
      }
    }
  );

  it.each(['before the drain', 'after a failed attempt'] as const)(
    'deletes the old file when its record id is reused for another file %s', async (moment) => {
      const fixture = createFixture();
      const { file, server, actor, database, drain } = await prepareDeletion(fixture);
      const replacementId = 'file_test_commit_replacement';
      await createFileFnFile(fixture, replacementId, actor);
      try {
        expect((await postAs(server, actor, 'mutation', fileTestMutation('delete', file.recordId))).status).toBe(200);
        if (moment === 'after a failed attempt') {
          fixture.failFileFn.next = true;
          expect(await drain()).toMatchObject({ retried: 1, delivered: 0 });
        }
        const reused = fileTestMutation('insert', file.recordId, fileTestRecord(replacementId));
        expect((await postAs(server, actor, 'mutation', reused)).status).toBe(200);
        expect(await drain(() => Date.now() + 60_000)).toMatchObject({ delivered: 1, skipped: 0 });
        expect(await storedFileEvents(database)).toEqual([]);
        expect(await fileExists(fixture, file.fileId)).toBe(false);
        expect(await fileExists(fixture, replacementId)).toBe(true);
        expect(fixture.deletedKeys).toEqual([file.storageKey]);
      } finally {
        await server.close();
      }
    }
  );

  it.each([false, true])('retries FileFn failure with reattachment=%s', async (reattached) => {
    const fixture = createFixture();
    const { file, server, actor, database, drain } = await prepareDeletion(fixture);
    try {
      expect((await postAs(server, actor, 'mutation', fileTestMutation('delete', file.recordId))).status).toBe(200);
      fixture.failFileFn.next = true;
      expect(await drain()).toMatchObject({ retried: 1, delivered: 0 });
      expect(await storedFileEvents(database)).toEqual([expect.objectContaining({ state: 'authorized' })]);
      expect(await fileExists(fixture, file.fileId)).toBe(true);
      if (reattached) {
        const reference = fileTestMutation('insert', 'file:test-retry-reference', fileTestRecord(file.fileId));
        expect((await postAs(server, actor, 'mutation', reference)).status).toBe(200);
      }
      const later = () => Date.now() + 60_000;
      expect(await drain(later)).toMatchObject({ delivered: 1, retried: 0 });
      expect(await drain(later)).toMatchObject({ claimed: 0 });
      expect(await storedFileEvents(database)).toEqual([]);
      expect(await fileExists(fixture, file.fileId)).toBe(reattached);
      expect(fixture.deletedKeys).toEqual(reattached ? [] : [file.storageKey]);
    } finally {
      await server.close();
    }
  });

  it('leaves a deletion without an authorized account pending', async () => {
    const fixture = createFixture();
    const { file, server, actor, database, drain } = await prepareDeletion(fixture);
    try {
      const deletion = fileTestMutation('delete', file.recordId);
      const response = await postAs(server, actor, 'mutation', deletion, ['memotron:read', 'memotron:write']);
      expect(response.status).toBe(200);
      expect(await drain()).toMatchObject({ deferred: 1, delivered: 0 });
      expect(await storedFileEvents(database)).toEqual([expect.objectContaining({ state: 'queued' })]);
      expect(await fileExists(fixture, file.fileId)).toBe(true);
      expect(fixture.deletedKeys).toEqual([]);
    } finally {
      await server.close();
    }
  });
});

describe('file record deletion cascade', () => {
  it('deletes the FileFn file and its stored object when a file record is permanently deleted', async () => {
    const fixture = createFixture();
    const user = await signUp(fixture.harness);
    const file = await createFileRecord(fixture, user);

    expect((await push(fixture, user, 'trash', file.recordId)).status).toBe(200);
    expect((await push(fixture, user, 'delete', file.recordId)).status).toBe(200);

    expect(await fileExists(fixture, file.fileId)).toBe(false);
    expect(fixture.deletedKeys).toEqual([file.storageKey]);
    expect(await pendingDeletions(fixture)).toEqual([]);
  });

  it('keeps the FileFn file when the record is only trashed', async () => {
    const fixture = createFixture();
    const user = await signUp(fixture.harness);
    const file = await createFileRecord(fixture, user);

    expect((await push(fixture, user, 'trash', file.recordId)).status).toBe(200);

    expect(await fileExists(fixture, file.fileId)).toBe(true);
    expect(fixture.deletedKeys).toEqual([]);
    expect(await pendingDeletions(fixture)).toEqual([]);
  });

  it('deletes through the mutation route, singly and in a batch', async () => {
    const fixture = createFixture();
    const user = await signUp(fixture.harness);
    const single = await createFileRecord(fixture, user);
    const batched = await createFileRecord(fixture, user);
    const trashed = await createFileRecord(fixture, user);

    expect((await call(fixture, '/datafn/mutation', user,
      fileMutation('delete', single.recordId))).status).toBe(200);
    expect((await call(fixture, '/datafn/mutation', user, [
      fileMutation('trash', trashed.recordId),
      fileMutation('delete', batched.recordId)
    ])).status).toBe(200);

    expect(await recordExists(fixture, single.recordId)).toBe(false);
    expect(await recordExists(fixture, batched.recordId)).toBe(false);
    expect(await fileExists(fixture, single.fileId)).toBe(false);
    expect(await fileExists(fixture, batched.fileId)).toBe(false);
    expect(await fileExists(fixture, trashed.fileId)).toBe(true);
    expect(await pendingDeletions(fixture)).toEqual([]);
  });

  it('deletes through the transact route, with wrapped and bare mutation steps', async () => {
    const fixture = createFixture();
    const user = await signUp(fixture.harness);
    const wrapped = await createFileRecord(fixture, user);
    const bare = await createFileRecord(fixture, user);

    const response = await call(fixture, '/datafn/transact', user, {
      atomic: false,
      steps: [
        { mutation: fileMutation('delete', wrapped.recordId) },
        fileMutation('delete', bare.recordId)
      ]
    });

    expect(response.status).toBe(200);
    expect(await recordExists(fixture, wrapped.recordId)).toBe(false);
    expect(await recordExists(fixture, bare.recordId)).toBe(false);
    expect(await fileExists(fixture, wrapped.fileId)).toBe(false);
    expect(await fileExists(fixture, bare.fileId)).toBe(false);
    expect(await pendingDeletions(fixture)).toEqual([]);
  });

  it('deletes the file a record pointed at when it was deleted later in the same request', async () => {
    const fixture = createFixture();
    const user = await signUp(fixture.harness);
    const existing = await createFileRecord(fixture, user);
    const replacementId = `file_${randomUUID()}`;
    await createFileFnFile(fixture, replacementId, existing.ownerId);
    const insertedRecordId = `file:${randomUUID()}`;
    const insertedFileId = `file_${randomUUID()}`;
    await createFileFnFile(fixture, insertedFileId, existing.ownerId);

    const response = await pushAll(fixture, user, [
      fileMutation('merge', existing.recordId, { fileId: replacementId }),
      fileMutation('delete', existing.recordId),
      fileMutation('insert', insertedRecordId, fileRecord(insertedRecordId, insertedFileId)),
      fileMutation('delete', insertedRecordId)
    ]);

    expect(response.status).toBe(200);
    expect(await recordExists(fixture, existing.recordId)).toBe(false);
    expect(await recordExists(fixture, insertedRecordId)).toBe(false);
    expect(await fileExists(fixture, existing.fileId)).toBe(false);
    expect(await fileExists(fixture, replacementId)).toBe(false);
    expect(await fileExists(fixture, insertedFileId)).toBe(false);
    expect(await pendingDeletions(fixture)).toEqual([]);
  });

  it('answers the push when the FileFn delete fails and retries it after a later request', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fixture = createFixture();
    const user = await signUp(fixture.harness);
    const file = await createFileRecord(fixture, user);

    fixture.failFileFn.next = true;
    const response = await push(fixture, user, 'delete', file.recordId);

    expect(response.status).toBe(200);
    expect(await recordExists(fixture, file.recordId)).toBe(false);
    expect(await fileExists(fixture, file.fileId)).toBe(true);
    const [pending] = await pendingDeletions(fixture);
    expect(pending).toMatchObject({ fileId: file.fileId, attempts: 1 });
    expect(String(pending?.lastError)).toContain('FileFn database unavailable');

    vi.setSystemTime(Date.now() + 2 * 60 * 1000);
    expect((await pushAll(fixture, user, [])).status).toBe(200);

    expect(await fileExists(fixture, file.fileId)).toBe(false);
    expect(fixture.deletedKeys).toEqual([file.storageKey]);
    expect(await pendingDeletions(fixture)).toEqual([]);
  });

  it('keeps a FileFn file that another file record still references', async () => {
    const fixture = createFixture();
    const user = await signUp(fixture.harness);
    const first = await createFileRecord(fixture, user);
    const second = await createFileRecord(fixture, user, first.fileId);

    expect((await push(fixture, user, 'delete', first.recordId)).status).toBe(200);

    expect(await fileExists(fixture, first.fileId)).toBe(true);
    expect(await pendingDeletions(fixture)).toEqual([]);

    expect((await push(fixture, user, 'delete', second.recordId)).status).toBe(200);
    expect(await fileExists(fixture, first.fileId)).toBe(false);
  });

  it('never deletes a FileFn file owned by another account', async () => {
    const fixture = createFixture();
    const owner = await signUp(fixture.harness);
    const other = await signUp(fixture.harness);
    const victim = await createFileRecord(fixture, owner);
    const attacker = await createFileRecord(fixture, other, victim.fileId);
    const insertedRecordId = `file:${randomUUID()}`;

    expect((await push(fixture, other, 'delete', attacker.recordId)).status).toBe(200);
    expect((await pushAll(fixture, other, [
      fileMutation('insert', insertedRecordId, fileRecord(insertedRecordId, victim.fileId)),
      fileMutation('delete', insertedRecordId)
    ])).status).toBe(200);

    expect(await fileExists(fixture, victim.fileId)).toBe(true);
    expect(fixture.deletedKeys).toEqual([]);
    expect(await pendingDeletions(fixture)).toEqual([]);
  });

  it('keeps a file named only by writes DataFn rejected or rolled back', async () => {
    const fixture = createFixture();
    const user = await signUp(fixture.harness);
    const existing = await createFileRecord(fixture, user);
    const upload = `file_${randomUUID()}`;
    const replacement = `file_${randomUUID()}`;
    await createFileFnFile(fixture, upload, existing.ownerId);
    await createFileFnFile(fixture, replacement, existing.ownerId);
    const rejectedId = `file:${randomUUID()}`;
    const rolledBackId = `file:${randomUUID()}`;
    const { mutationId: _omitted, ...unidentifiedDelete } =
      fileMutation('delete', existing.recordId);

    const withoutClient = await call(fixture, '/datafn/push', user, { mutations: [
      fileMutation('insert', rejectedId, fileRecord(rejectedId, upload)),
      fileMutation('delete', rejectedId)
    ] });
    const rolledBack = await call(fixture, '/datafn/transact', user, {
      atomic: true,
      steps: [
        { mutation: fileMutation('insert', rolledBackId, fileRecord(rolledBackId, upload)) },
        { mutation: fileMutation('delete', rolledBackId) },
        { mutation: fileMutation('merge', `file:${randomUUID()}`, { label: 'missing' }) }
      ]
    });
    const partial = await pushAll(fixture, user, [
      fileMutation('merge', existing.recordId, { fileId: replacement }),
      unidentifiedDelete
    ]);

    expect(withoutClient.status).toBe(400);
    expect(rolledBack.status).toBe(200);
    expect(await rolledBack.json()).toMatchObject({ result: { ok: false } });
    expect(partial.status).toBe(400);
    expect(await recordExists(fixture, rolledBackId)).toBe(false);
    expect(await recordExists(fixture, existing.recordId)).toBe(true);
    expect(await fileExists(fixture, upload)).toBe(true);
    expect(await fileExists(fixture, existing.fileId)).toBe(true);
    expect(await fileExists(fixture, replacement)).toBe(true);
    expect(fixture.deletedKeys).toEqual([]);
    expect(await pendingDeletions(fixture)).toEqual([]);
  });

  it('keeps an owner file a grantee allowed to delete it names in a record the grantee deletes', async () => {
    const fixture = createFixture();
    const owner = await signUp(fixture.harness);
    const grantee = await signUp(fixture.harness);
    const shared = await createFileRecord(fixture, owner);
    const granteeActor = (await createFileRecord(fixture, grantee)).ownerId;
    const granted = await call(fixture, `/files/${shared.fileId}/permissions`, owner, {
      userId: granteeActor,
      canRead: true,
      canWrite: true,
      canDelete: true
    });
    expect(granted.status).toBe(201);
    const synced = `file:${randomUUID()}`;
    const transient = `file:${randomUUID()}`;

    expect((await push(fixture, grantee, 'insert', synced, fileRecord(synced, shared.fileId)))
      .status).toBe(200);
    expect((await push(fixture, grantee, 'delete', synced)).status).toBe(200);
    expect((await pushAll(fixture, grantee, [
      fileMutation('insert', transient, fileRecord(transient, shared.fileId)),
      fileMutation('delete', transient)
    ])).status).toBe(200);

    expect(await recordExists(fixture, synced)).toBe(false);
    expect(await fileExists(fixture, shared.fileId)).toBe(true);
    expect(await recordExists(fixture, shared.recordId)).toBe(true);
    expect(fixture.deletedKeys).toEqual([]);
    expect(await pendingDeletions(fixture)).toEqual([]);
  });

  it('never deletes a FileFn file for an app-scoped key that /files refuses', async () => {
    const fixture = createFixture();
    const user = await signUp(fixture.harness);
    const ownerId = (await createFileRecord(fixture, user)).ownerId;
    const created = await call(fixture, '/auth/api-keys', user, {
      name: 'memotron',
      scopes: ['memotron:read', 'memotron:write']
    });
    expect(created.status).toBe(201);
    const { data } = await created.json() as { data: { secret: string } };
    const memotronKey = { authorization: `Bearer ${data.secret}` };
    const together = `file_${randomUUID()}`;
    const apart = `file_${randomUUID()}`;
    await createFileFnFile(fixture, together, ownerId);
    await createFileFnFile(fixture, apart, ownerId);
    const oneRequest = `file:${randomUUID()}`;
    const twoRequests = `file:${randomUUID()}`;

    expect((await pushAll(fixture, memotronKey, [
      fileMutation('insert', oneRequest, fileRecord(oneRequest, together)),
      fileMutation('delete', oneRequest)
    ])).status).toBe(200);
    expect((await push(fixture, memotronKey, 'insert', twoRequests,
      fileRecord(twoRequests, apart))).status).toBe(200);
    expect((await push(fixture, memotronKey, 'delete', twoRequests)).status).toBe(200);

    expect(await recordExists(fixture, oneRequest)).toBe(false);
    expect(await recordExists(fixture, twoRequests)).toBe(false);
    expect(await fileExists(fixture, together)).toBe(true);
    expect(await fileExists(fixture, apart)).toBe(true);
    expect(fixture.deletedKeys).toEqual([]);
    expect(await pendingDeletions(fixture)).toEqual([]);
  });

  it('records every owed deletion before FileFn work that the Worker cuts off', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fixture = createFixture();
    const user = await signUp(fixture.harness);
    const stored = await createFileRecord(fixture, user);
    const transientId = `file:${randomUUID()}`;
    const upload = `file_${randomUUID()}`;
    await createFileFnFile(fixture, upload, stored.ownerId);

    fixture.holdFileFn.held = true;
    const response = await pushAll(fixture, user, [
      fileMutation('delete', stored.recordId),
      fileMutation('insert', transientId, fileRecord(transientId, upload)),
      fileMutation('delete', transientId)
    ]);

    expect(response.status).toBe(200);
    expect(await recordExists(fixture, transientId)).toBe(false);
    expect((await pendingDeletions(fixture))
      .map(({ fileId, recordId }) => ({ fileId, recordId }))
      .sort((a, b) => String(a.fileId).localeCompare(String(b.fileId))))
      .toEqual([
        { fileId: stored.fileId, recordId: stored.recordId },
        { fileId: upload, recordId: transientId }
      ].sort((a, b) => a.fileId.localeCompare(b.fileId)));

    fixture.holdFileFn.held = false;
    vi.setSystemTime(Date.now() + 11 * 60 * 1000);
    expect((await pushAll(fixture, user, [])).status).toBe(200);

    expect(await fileExists(fixture, stored.fileId)).toBe(false);
    expect(await fileExists(fixture, upload)).toBe(false);
    expect(await pendingDeletions(fixture)).toEqual([]);
  });

  it('answers the push without waiting for FileFn on a host without deferred work', async () => {
    const fixture = createFixture({ inline: true });
    const user = await signUp(fixture.harness);
    const stored = await createFileRecord(fixture, user);
    const transientId = `file:${randomUUID()}`;
    const upload = `file_${randomUUID()}`;
    await createFileFnFile(fixture, upload, stored.ownerId);

    fixture.holdFileFn.held = true;
    const answered = await Promise.race([
      pushAll(fixture, user, [
        fileMutation('delete', stored.recordId),
        fileMutation('insert', transientId, fileRecord(transientId, upload)),
        fileMutation('delete', transientId)
      ]).then((response) => response.status),
      new Promise((resolve) => { setTimeout(() => resolve('held'), 1000); })
    ]);

    expect(answered).toBe(200);
    expect((await pendingDeletions(fixture)).map(({ fileId }) => fileId).sort())
      .toEqual([stored.fileId, upload].sort());
    expect(await fileExists(fixture, stored.fileId)).toBe(true);

    releaseFileFn(fixture.holdFileFn);

    await vi.waitFor(async () => {
      expect(await pendingDeletions(fixture)).toEqual([]);
    });
    expect(await fileExists(fixture, stored.fileId)).toBe(false);
    expect(await fileExists(fixture, upload)).toBe(false);
    expect(fixture.deletedKeys.sort()).toEqual([stored.storageKey, `files/${upload}/v1`].sort());
  });

  it('owes a file id set on several records by whichever of them DataFn applied', async () => {
    const fixture = createFixture();
    const user = await signUp(fixture.harness);
    const ownerId = (await createFileRecord(fixture, user)).ownerId;
    const upload = `file_${randomUUID()}`;
    await createFileFnFile(fixture, upload, ownerId);
    const missingId = `file:${randomUUID()}`;
    const appliedId = `file:${randomUUID()}`;

    const response = await call(fixture, '/datafn/transact', user, {
      atomic: false,
      steps: [
        { mutation: fileMutation('merge', missingId, { fileId: upload }) },
        { mutation: fileMutation('delete', missingId) },
        { mutation: fileMutation('insert', appliedId, fileRecord(appliedId, upload)) },
        { mutation: fileMutation('delete', appliedId) }
      ]
    });

    expect(response.status).toBe(200);
    const { result } = await response.json() as { result: { results: { ok: boolean }[] } };
    expect(result.results.map(({ ok }) => ok)).toEqual([false, expect.any(Boolean), true, true]);
    expect(await recordExists(fixture, appliedId)).toBe(false);
    expect(await fileExists(fixture, upload)).toBe(false);
    expect(await pendingDeletions(fixture)).toEqual([]);
  });
});

describe('retrying pending deletions', () => {
  it('settles each due deletion once when cleanup runs overlap', async () => {
    const database = memoryAdapter({ debug: false });
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const deleteFile = vi.fn(async (_fileId: string) => released);
    const getFile = async (fileId: string) => ({ fileId, ownerId: 'user_1' });
    const fileFn = { services: { files: { getFile, deleteFile } } } as unknown as FileFn;
    let clock = 1_000_000;
    const cascade = createFileDeletionCascade({
      database,
      getFileFn: async () => fileFn,
      now: () => clock,
      sweepThrottle: { lastSweepAt: Number.NEGATIVE_INFINITY }
    });
    for (const fileId of ['file_a', 'file_b']) {
      await database.create({
        model: FILE_DELETIONS_MODEL,
        data: {
          id: randomUUID(),
          principalId: 'user_1',
          fileId,
          recordId: `file:${fileId}`,
          attempts: 0,
          nextAttemptAt: clock - 1,
          lastError: null,
          createdAt: clock - 1
        }
      });
    }
    clock += 1;

    const runs = Promise.all([cascade.retryDue(), cascade.retryDue()]);
    await vi.waitFor(() => expect(deleteFile).toHaveBeenCalledTimes(2));
    release();
    const results = await runs;

    expect(results.reduce((total, result) => total + result.deleted, 0)).toBe(2);
    expect(deleteFile.mock.calls.map(([fileId]) => fileId).sort()).toEqual(['file_a', 'file_b']);
    expect(await database.findMany({ model: FILE_DELETIONS_MODEL, where: [] })).toEqual([]);
  });
});

describe('fileRecordDeletions', () => {
  it('lists permanent file deletes from push, mutation and transact payloads only', () => {
    const remove = { resource: 'file', operation: 'delete', id: 'file:a', mutationId: 'm1' };
    const deletedAt = (slot: number) => [{
      recordId: 'file:a',
      write: { slot, recordId: 'file:a', mutationId: 'm1' },
      fileIds: []
    }];
    expect(fileRecordDeletions('push', { mutations: [
      { resource: 'file', operation: 'trash', id: 'file:b' },
      remove,
      { resource: 'node', operation: 'delete', id: 'node:c' }
    ] })).toEqual(deletedAt(1));
    expect(fileRecordDeletions('mutation', remove)).toEqual(deletedAt(0));
    expect(fileRecordDeletions('mutation', [remove])).toEqual(deletedAt(0));
    expect(fileRecordDeletions('transact', { steps: [{ query: {} }, { mutation: remove }] }))
      .toEqual(deletedAt(1));
    expect(fileRecordDeletions('transact', { steps: [remove] })).toEqual(deletedAt(0));
    expect(fileRecordDeletions('transact', { steps: [{ query: {}, mutation: remove }] }))
      .toEqual([]);
    expect(fileRecordDeletions('pull', { mutations: [remove] })).toEqual([]);
    expect(fileRecordDeletions('push', { mutations: [{ ...remove, id: 7 }, null] })).toEqual([]);
  });

  it('carries file ids set earlier in the request, with the write that set each, to the deletion', () => {
    const write = (slot: number) => ({ slot, recordId: 'file:a' });
    expect(fileRecordDeletions('push', { mutations: [
      { resource: 'file', operation: 'delete', id: 'file:a' },
      { resource: 'file', operation: 'insert', id: 'file:a', record: { fileId: 'F1' } },
      { resource: 'file', operation: 'merge', id: 'file:a', record: { fileId: 'F2' } },
      { resource: 'file', operation: 'merge', id: 'file:b', record: { fileId: 'F3' } },
      { resource: 'file', operation: 'delete', id: 'file:a' }
    ] })).toEqual([
      { recordId: 'file:a', write: write(0), fileIds: [] },
      {
        recordId: 'file:a',
        write: write(4),
        fileIds: [{ fileId: 'F1', write: write(1) }, { fileId: 'F2', write: write(2) }]
      }
    ]);
  });
});

async function deleteAccount(fixture: Fixture, user: Headers): Promise<Response> {
  return fixture.harness.app.fetch(new Request(`${base}/auth/account`, {
    method: 'DELETE',
    headers: user
  }));
}

/** Row counts of `namespace` in every DataFn resource table and the change and revision logs. */
async function namespaceRows(fixture: Fixture, namespace: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const database = fixture.harness.datafnDatabase;
  for (const { name } of nucleumDatafnSchema.resources) {
    const rows = await database.findMany({
      model: name,
      where: [{ field: '__ns', operator: 'eq', value: namespace }]
    });
    if (rows.length > 0) counts[name] = rows.length;
  }
  for (const table of ['__datafn_changes', '__datafn_revisions']) {
    const rows = await database.internal.findMany(table, [
      { field: 'namespace', op: 'eq', value: namespace }
    ]);
    if (rows.length > 0) counts[table] = rows.length;
  }
  return counts;
}

async function searchObjectiveIds(fixture: Fixture, namespace: string): Promise<string[]> {
  const index = fixture.harness.services.getSyncSearchIndex?.();
  if (!index) throw new Error('Search index is not configured');
  return index.provider.search({
    resource: 'objective',
    query: 'gamma',
    namespaceFilter: [namespace],
    limit: 100
  });
}

/** Stores a completed upload session `ownerId` started for `fileId`, with one part. */
async function createCompletedUpload(fixture: Fixture, fileId: string, ownerId: string): Promise<string> {
  const files = wrapWithSchema(fixture.fileDatabase, getSchema({ namespace: 'filefn' }));
  const uploadSessionId = `upload_${randomUUID()}`;
  const now = new Date().toISOString();
  await files.create({
    model: 'uploadSessions',
    namespace: 'filefn',
    data: {
      uploadSessionId,
      fileId,
      ownerId,
      tenantId: null,
      policy: 'default',
      fileName: 'photo.png',
      mimeType: 'image/png',
      size: 4,
      chunkSizeBytes: 4,
      totalParts: 1,
      uploadMode: 'proxy',
      storageKey: `files/${fileId}/v1`,
      status: 'completed',
      metadata: {},
      createdAt: now,
      expiresAt: now
    }
  });
  await files.create({
    model: 'uploadParts',
    namespace: 'filefn',
    data: { uploadSessionId, partNumber: 1, etag: 'test-etag', size: 4, checksumSha256Base64: null }
  });
  return uploadSessionId;
}

/** Seeds the durable state of a FileFn process interrupted during completion. */
async function seedInterruptedUpload(
  fixture: Fixture,
  fileId: string,
  ownerId: string,
  status: 'completing' | 'publishing',
  baseVersionId: string | null = null
) {
  const uploadSessionId = await createCompletedUpload(fixture, fileId, ownerId);
  const files = wrapWithSchema(fixture.fileDatabase, getSchema({ namespace: 'filefn' }));
  const query = {
    model: 'uploadSessions',
    namespace: 'filefn',
    where: [{ field: 'uploadSessionId', operator: 'eq' as const, value: uploadSessionId }]
  };
  const versionId = `${fileId}_v2`;
  const storageKey = `files/${fileId}/v2`;
  const time = new Date().toISOString();
  await files.update({
    ...query,
    data: {
      status,
      storageKey,
      metadata: { label: 'test private upload' },
      completionVersionId: versionId,
      completionClaim: status === 'publishing' ? `${time}/test-revision test-claim` : `${time} test-claim`,
      completionPublication: status === 'publishing'
        ? { versionId, storageKey, checksumSha256Base64: null, baseVersionId, unusedKeys: [] }
        : null
    }
  });
  return { read: () => files.findOne(query), uploadSessionId, versionId, storageKey };
}

async function uploadRows(fixture: Fixture, ownerId: string): Promise<number> {
  const files = wrapWithSchema(fixture.fileDatabase, getSchema({ namespace: 'filefn' }));
  const sessions = await files.findMany<{ uploadSessionId: string }>({
    model: 'uploadSessions',
    where: [{ field: 'ownerId', operator: 'eq', value: ownerId }],
    namespace: 'filefn'
  });
  let parts = 0;
  for (const { uploadSessionId } of sessions) {
    parts += (await files.findMany({
      model: 'uploadParts',
      where: [{ field: 'uploadSessionId', operator: 'eq', value: uploadSessionId }],
      namespace: 'filefn'
    })).length;
  }
  return sessions.length + parts;
}

/** Moves the clock past the wait between an account deletion and its purge. */
function passSettleDelay(): void {
  vi.setSystemTime(Date.now() + 16 * 60 * 1000);
}

async function pendingPurges(fixture: Fixture): Promise<Record<string, unknown>[]> {
  return fixture.harness.datafnDatabase.findMany<Record<string, unknown>>({
    model: ACCOUNT_PURGES_MODEL,
    where: []
  });
}

/**
 * An account with two file records, a searchable objective, an unreferenced
 * FileFn file, a completed upload and a pending file deletion.
 */
async function createAccountWithData(fixture: Fixture) {
  const user = await signUp(fixture.harness);
  const first = await createFileRecord(fixture, user);
  const second = await createFileRecord(fixture, user);
  const objectiveId = `objective:${randomUUID()}`;
  expect((await call(fixture, '/datafn/mutation', user, {
    resource: 'objective',
    version: 1,
    operation: 'insert',
    id: objectiveId,
    clientId: 'file-deletions-test',
    mutationId: `${objectiveId}-insert`,
    record: { label: 'Gamma purge search', type: 'INDEFINITE', status: 'NOT_STARTED' }
  })).status).toBe(200);
  const orphanFileId = `file_${randomUUID()}`;
  const orphanKey = await createFileFnFile(fixture, orphanFileId, first.ownerId);
  await createCompletedUpload(fixture, first.fileId, first.ownerId);
  await fixture.harness.datafnDatabase.create({
    model: FILE_DELETIONS_MODEL,
    data: {
      id: randomUUID(),
      principalId: first.ownerId,
      fileId: orphanFileId,
      recordId: `file:${randomUUID()}`,
      attempts: 0,
      nextAttemptAt: Date.now() + 60 * 60 * 1000,
      lastError: null,
      createdAt: Date.now()
    }
  });
  return {
    user,
    principalId: first.ownerId,
    namespace: `user:${first.ownerId}`,
    fileIds: [first.fileId, second.fileId, orphanFileId],
    storageKeys: [first.storageKey, second.storageKey, orphanKey]
  };
}

describe('deleted account purge', () => {
  it('anonymizes a completed fence and still cleans up late publication rows', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fixture = createFixture();
    const deleted = await createAccountWithData(fixture);
    const fileId = `file_${randomUUID()}`;
    const session = await seedInterruptedUpload(fixture, fileId, deleted.principalId, 'publishing');
    const { services } = fixture.harness;
    const { logger } = createCapturedLogger();
    const files = wrapWithSchema(fixture.fileDatabase, getSchema({ namespace: 'filefn' }));
    const resultQueries = ['files', 'fileVersions'].map((model) => ({
      model, namespace: 'filefn', where: [{ field: 'fileId', operator: 'eq' as const, value: fileId }]
    }));

    expect((await deleteAccount(fixture, deleted.user)).status).toBe(200);
    expect((await services.runAccountPurges()).waiting).toBe(1);
    passSettleDelay();
    await runScheduledFileCleanup(services, logger);
    const publishedRows = await Promise.all(resultQueries.map((query) => files.findOne(query)));
    expect(await session.read()).toMatchObject({ status: 'completed', ownerId: deleted.principalId });
    await runScheduledAccountPurges(services, logger);

    expect(await pendingPurges(fixture)).toEqual([]);
    expect.soft(await session.read()).toMatchObject({
      status: 'completed',
      completionClaim: 'file-deleted',
      completionPublication: { versionId: session.versionId },
      fileName: '',
      metadata: null,
      ownerId: expect.not.stringContaining(deleted.principalId)
    });
    for (const [index, query] of resultQueries.entries()) {
      expect(await files.findOne(query)).toBeNull();
      const data = publishedRows[index];
      if (!data) throw new Error(`Missing publication in ${query.model}`);
      await files.create({ ...query, data });
    }
    await runScheduledFileCleanup(services, logger);
    for (const query of resultQueries) {
      expect(await files.findOne(query)).toBeNull();
    }
  });

  it.each(['publishing', 'completing'] as const)(
    'finishes after scheduled cleanup settles an expired %s upload',
    async (status) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const fixture = createFixture();
      const deleted = await createAccountWithData(fixture);
      const fileId = `file_${randomUUID()}`;
      const session = await seedInterruptedUpload(fixture, fileId, deleted.principalId, status);
      const { services } = fixture.harness;
      const { logger } = createCapturedLogger();

      expect((await deleteAccount(fixture, deleted.user)).status).toBe(200);
      expect((await services.runAccountPurges()).waiting).toBe(1);
      passSettleDelay();
      expect((await services.runAccountPurges()).continuing).toBe(1);
      expect(await session.read()).toMatchObject({ status });

      await runScheduledFileCleanup(services, logger);
      if (status === 'publishing') {
        expect(await session.read()).toMatchObject({ status: 'completed' });
        expect(await fileExists(fixture, fileId)).toBe(true);
      } else {
        expect(await session.read()).toBeNull();
      }
      await runScheduledAccountPurges(services, logger);

      expect(await pendingPurges(fixture)).toEqual([]);
      expect(await uploadRows(fixture, deleted.principalId)).toBe(0);
      for (const id of [...deleted.fileIds, fileId]) {
        expect(await fileExists(fixture, id)).toBe(false);
      }
    }
  );

  it.each([
    { recordedBase: false, grantMs: 1000 },
    { recordedBase: false, grantMs: 60 * 60 * 1000 },
    { recordedBase: true, grantMs: 1000 }
  ])(
    'settles another account file replacement (recorded base: $recordedBase, grant duration: $grantMs)',
    async ({ recordedBase, grantMs }) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const fixture = createFixture();
      const deleted = await createAccountWithData(fixture);
      const other = await createFileRecord(fixture, await signUp(fixture.harness));
      const { services } = fixture.harness;
      const fileFn = await services.getFileFn();
      if (!fileFn) throw new Error('Missing test FileFn');
      const owner = { principalId: other.ownerId };
      const uploader = { principalId: deleted.principalId };
      const before = await fileFn.services.files.getFile(other.fileId, owner);
      const files = wrapWithSchema(fixture.fileDatabase, getSchema({ namespace: 'filefn' }));
      const grant = await files.create({
        model: 'filePermissions',
        namespace: 'filefn',
        data: {
          permissionId: 'test-write-grant',
          fileId: other.fileId,
          userId: deleted.principalId,
          canRead: true,
          canWrite: true,
          canDelete: false,
          canShare: false,
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + grantMs).toISOString()
        }
      });
      expect(grant).toBeDefined();
      await expect(fileFn.services.files.canWriteFile(other.fileId, uploader)).resolves.toBe(true);
      if (grantMs > 1000) {
        const lookup = vi.spyOn(fixture.harness.database, 'findOne').mockRejectedValueOnce(new Error('account database unavailable'));
        await expect.soft(fileFn.services.files.canWriteFile(other.fileId, uploader)).rejects.toThrow('account database unavailable');
        lookup.mockRestore();
      }
      const session = await seedInterruptedUpload(
        fixture, other.fileId, deleted.principalId, 'publishing',
        recordedBase ? before.currentVersionId : null
      );
      const { logger } = createCapturedLogger();

      expect((await deleteAccount(fixture, deleted.user)).status).toBe(200);
      expect(await services.accountExists(deleted.principalId)).toBe(false);
      expect((await services.runAccountPurges()).waiting).toBe(1);
      passSettleDelay();
      await expect.soft(fileFn.services.files.canWriteFile(other.fileId, uploader)).resolves.toBe(false);
      await expect(fileFn.services.files.canWriteFile(deleted.fileIds[0]!, uploader)).resolves.toBe(true);
      await runScheduledFileCleanup(services, logger);
      if (recordedBase) {
        expect(await session.read()).toMatchObject({ status: 'completed' });
      }
      await runScheduledAccountPurges(services, logger);

      expect(await pendingPurges(fixture)).toEqual([]);
      if (recordedBase) {
        expect(await fileFn.services.files.getFile(other.fileId, owner)).toMatchObject({
          ownerId: other.ownerId,
          currentVersionId: session.versionId
        });
        expect((await fileFn.services.files.listVersions(other.fileId, owner)).versions).toEqual([
          expect.objectContaining({ versionId: session.versionId, storageKey: session.storageKey }),
          expect.objectContaining({ versionId: before.currentVersionId, storageKey: other.storageKey })
        ]);
        expect(fixture.deletedKeys).not.toContain(session.storageKey);
        expect(fixture.deletedKeys).not.toContain(other.storageKey);
      } else {
        expect(await fileFn.services.files.getFile(other.fileId, owner)).toEqual(before);
        expect(await session.read()).toMatchObject({
          status: 'refused',
          completionPublication: { versionId: session.versionId },
          fileName: '',
          metadata: null,
          ownerId: expect.not.stringContaining(deleted.principalId)
        });
      }
    }
  );

  it('retries a granted replacement after a temporary account lookup failure', async () => {
    const fixture = createFixture();
    const uploader = await createFileRecord(fixture, await signUp(fixture.harness));
    const other = await createFileRecord(fixture, await signUp(fixture.harness));
    const fileFn = await fixture.harness.services.getFileFn();
    if (!fileFn) throw new Error('Missing test FileFn');
    const owner = { principalId: other.ownerId };
    const grantee = { principalId: uploader.ownerId };
    const before = await fileFn.services.files.getFile(other.fileId, owner);
    await fileFn.services.grants.createGrant({
      fileId: other.fileId, userId: uploader.ownerId, canRead: true, canWrite: true
    }, owner);
    const session = await seedInterruptedUpload(fixture, other.fileId, uploader.ownerId, 'publishing');
    const complete = () => fileFn.services.uploads.completeSession(session.uploadSessionId, grantee);
    const lookup = vi.spyOn(fixture.harness.database, 'findOne')
      .mockRejectedValueOnce(new Error('account database unavailable'));

    try {
      await expect(complete()).rejects.toThrow('account database unavailable');
    } finally {
      lookup.mockRestore();
    }
    expect(await session.read()).toMatchObject({ status: 'publishing' });
    expect(await fileFn.services.files.getFile(other.fileId, owner)).toEqual(before);

    await complete();
    expect(await session.read()).toMatchObject({ status: 'completed' });
    expect(await fileFn.services.files.getFile(other.fileId, owner)).toMatchObject({
      ownerId: other.ownerId, currentVersionId: session.versionId
    });
    expect(fixture.deletedKeys).not.toContain(session.storageKey);
  });

  it('anonymizes a completed publication while the surviving owner deletes the file', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fileDatabase = memoryAdapter({ debug: false });
    const update = fileDatabase.update.bind(fileDatabase);
    const updateSpy = vi.spyOn(fileDatabase, 'update');
    const fixture = createFixture({ fileDatabase });
    const deleted = await createAccountWithData(fixture);
    const other = await createFileRecord(fixture, await signUp(fixture.harness));
    const { services } = fixture.harness;
    const fileFn = await services.getFileFn();
    if (!fileFn) throw new Error('Missing test FileFn');
    const owner = { principalId: other.ownerId };
    const before = await fileFn.services.files.getFile(other.fileId, owner);
    const session = await seedInterruptedUpload(
      fixture, other.fileId, deleted.principalId, 'publishing', before.currentVersionId
    );
    await fileFn.services.uploads.completeSession(session.uploadSessionId, { principalId: deleted.principalId });
    expect((await deleteAccount(fixture, deleted.user)).status).toBe(200);
    expect((await services.runAccountPurges()).waiting).toBe(1);
    passSettleDelay();

    let purgedDuringDelete = false;
    updateSpy.mockImplementation(async (params) => {
      if (params.model === 'uploadSessions' && params.data.completionPublication && !purgedDuringDelete) {
        purgedDuringDelete = true;
        expect((await services.runAccountPurges()).purged).toBe(1);
      }
      return update(params);
    });
    try {
      await fileFn.services.files.deleteFile(other.fileId, owner);
    } finally {
      updateSpy.mockRestore();
    }

    expect(purgedDuringDelete).toBe(true);
    expect(await pendingPurges(fixture)).toEqual([]);
    expect(await fileExists(fixture, other.fileId)).toBe(false);
    expect(await session.read()).toMatchObject({
      status: 'completed',
      completionClaim: 'file-deleted',
      completionPublication: { versionId: session.versionId, fileDeleted: true, fileDeletedAt: expect.any(String) },
      fileName: '',
      metadata: null,
      ownerId: ''
    });
  });

  it('warns once with an opaque purge id when a publication remains pending a day after expiry', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fixture = createFixture();
    const deleted = await createAccountWithData(fixture);
    const expiresAt = Date.now();
    await seedInterruptedUpload(fixture, `file_${randomUUID()}`, deleted.principalId, 'publishing');
    const { services } = fixture.harness;
    const warnings = () => fixture.harness.logEvents().filter((event) =>
      JSON.stringify(event).includes('nucleus account purge still waiting for an expired upload')
    );

    expect((await deleteAccount(fixture, deleted.user)).status).toBe(200);
    expect((await services.runAccountPurges()).waiting).toBe(1);
    vi.setSystemTime(expiresAt + 24 * 60 * 60 * 1000 - 1);
    expect((await services.runAccountPurges()).continuing).toBe(1);
    expect(warnings()).toEqual([]);

    vi.setSystemTime(expiresAt + 24 * 60 * 60 * 1000 + 1);
    expect((await services.runAccountPurges()).continuing).toBe(1);
    expect(warnings()).toEqual([expect.objectContaining({
      level: 'warn',
      ctx: { purgeId: expect.stringMatching(/^[0-9a-f-]{36}$/) }
    })]);
    expect(JSON.stringify(warnings())).not.toContain(deleted.principalId);

    expect((await services.runAccountPurges()).continuing).toBe(1);
    expect(warnings()).toHaveLength(1);
    expect(await pendingPurges(fixture)).toHaveLength(1);
  });

  it('removes the account data, change log, search entries and files and leaves other accounts alone', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fixture = createFixture();
    const deleted = await createAccountWithData(fixture);
    const kept = await createAccountWithData(fixture);
    const keptRows = await namespaceRows(fixture, kept.namespace);
    expect(await namespaceRows(fixture, deleted.namespace)).toMatchObject({
      file: 2,
      objective: 1,
      __datafn_changes: expect.any(Number)
    });
    expect(await searchObjectiveIds(fixture, deleted.namespace)).toHaveLength(1);

    expect((await deleteAccount(fixture, deleted.user)).status).toBe(200);
    expect(await pendingPurges(fixture)).toEqual([
      expect.objectContaining({ principalId: deleted.principalId, namespace: deleted.namespace })
    ]);
    expect(await fixture.harness.services.runAccountPurges()).toEqual({
      purged: 0, continuing: 0, waiting: 1, dropped: 0, retrying: 0
    });
    expect(await namespaceRows(fixture, deleted.namespace)).toMatchObject({ file: 2 });

    passSettleDelay();
    expect(await fixture.harness.services.runAccountPurges()).toEqual({
      purged: 1, continuing: 0, waiting: 0, dropped: 0, retrying: 0
    });

    expect(await namespaceRows(fixture, deleted.namespace)).toEqual({});
    expect(await searchObjectiveIds(fixture, deleted.namespace)).toEqual([]);
    for (const fileId of deleted.fileIds) {
      expect(await fileExists(fixture, fileId)).toBe(false);
    }
    expect([...fixture.deletedKeys].sort()).toEqual([...deleted.storageKeys].sort());
    expect(await uploadRows(fixture, deleted.principalId)).toBe(0);
    expect(await pendingPurges(fixture)).toEqual([]);
    expect((await pendingDeletions(fixture)).map((row) => row.principalId))
      .toEqual([kept.principalId]);

    expect(await namespaceRows(fixture, kept.namespace)).toEqual(keptRows);
    expect(await searchObjectiveIds(fixture, kept.namespace)).toHaveLength(1);
    for (const fileId of kept.fileIds) {
      expect(await fileExists(fixture, fileId)).toBe(true);
    }
    expect(await uploadRows(fixture, kept.principalId)).toBe(2);
  });

  it('completes a purge that failed half-way on the next run', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fixture = createFixture();
    const deleted = await createAccountWithData(fixture);
    expect((await deleteAccount(fixture, deleted.user)).status).toBe(200);
    expect((await fixture.harness.services.runAccountPurges()).waiting).toBe(1);
    passSettleDelay();

    fixture.failFileFn.next = true;
    expect(await fixture.harness.services.runAccountPurges()).toEqual({
      purged: 0, continuing: 0, waiting: 0, dropped: 0, retrying: 1
    });
    expect(await namespaceRows(fixture, deleted.namespace)).toEqual({});
    expect(fixture.deletedKeys).toEqual([]);
    const [pending] = await pendingPurges(fixture);
    expect(pending).toMatchObject({ principalId: deleted.principalId, attempts: 1 });
    expect(String(pending?.lastError)).toContain('FileFn database unavailable');

    expect(await fixture.harness.services.runAccountPurges()).toEqual({
      purged: 0, continuing: 0, waiting: 0, dropped: 0, retrying: 0
    });

    vi.setSystemTime(Date.now() + 2 * 60 * 1000);
    expect(await fixture.harness.services.runAccountPurges()).toEqual({
      purged: 1, continuing: 0, waiting: 0, dropped: 0, retrying: 0
    });
    for (const fileId of deleted.fileIds) {
      expect(await fileExists(fixture, fileId)).toBe(false);
    }
    expect(await namespaceRows(fixture, deleted.namespace)).toEqual({});
    expect(await pendingPurges(fixture)).toEqual([]);
    expect(await pendingDeletions(fixture)).toEqual([]);
  });

  it('spreads a large account over several runs without counting a failure', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fixture = createFixture();
    const deleted = await createAccountWithData(fixture);
    const extraFileIds = Array.from({ length: 200 }, () => `file_${randomUUID()}`);
    for (const fileId of extraFileIds) {
      await createFileFnFile(fixture, fileId, deleted.principalId);
    }
    expect((await deleteAccount(fixture, deleted.user)).status).toBe(200);
    expect((await fixture.harness.services.runAccountPurges()).waiting).toBe(1);
    passSettleDelay();

    expect(await fixture.harness.services.runAccountPurges()).toEqual({
      purged: 0, continuing: 1, waiting: 0, dropped: 0, retrying: 0
    });
    expect(fixture.deletedKeys).toHaveLength(200);
    expect(await pendingPurges(fixture)).toEqual([
      expect.objectContaining({ attempts: 0, lastError: null })
    ]);

    expect(await fixture.harness.services.runAccountPurges()).toEqual({
      purged: 1, continuing: 0, waiting: 0, dropped: 0, retrying: 0
    });
    for (const fileId of [...deleted.fileIds, ...extraFileIds]) {
      expect(await fileExists(fixture, fileId)).toBe(false);
    }
    expect(await pendingPurges(fixture)).toEqual([]);
  });

  it('keeps retrying while a region holding the account files has no storage configured', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fileDatabase = memoryAdapter({ debug: false });
    const fixture: Fixture = {
      harness: createAccountTestHarness({
        enableRateLimit: false,
        files: { database: fileDatabase, storage: () => null }
      }),
      fileDatabase,
      deletedKeys: [],
      failFileFn: { next: false },
      holdFileFn: { held: false, waiting: [] },
      deferred: []
    };
    const user = await signUp(fixture.harness);
    const file = await createFileRecord(fixture, user);
    expect((await deleteAccount(fixture, user)).status).toBe(200);
    expect((await fixture.harness.services.runAccountPurges()).waiting).toBe(1);
    passSettleDelay();

    expect(await fixture.harness.services.runAccountPurges()).toEqual({
      purged: 0, continuing: 0, waiting: 0, dropped: 0, retrying: 1
    });

    expect(await fileExists(fixture, file.fileId)).toBe(true);
    const [pending] = await pendingPurges(fixture);
    expect(String(pending?.lastError)).toContain('FileFn storage is not configured');
  });

  it('refuses the account deletion when the purge cannot be recorded', async () => {
    const fixture = createFixture();
    const account = await createAccountWithData(fixture);
    const create = fixture.harness.datafnDatabase.create.bind(fixture.harness.datafnDatabase);
    vi.spyOn(fixture.harness.datafnDatabase, 'create').mockImplementation(async (params) => {
      if (params.model === ACCOUNT_PURGES_MODEL) throw new Error('sync database unavailable');
      return create(params);
    });

    expect((await deleteAccount(fixture, account.user)).status).toBeGreaterThanOrEqual(400);

    expect((await call(fixture, '/auth/session', account.user)).status).toBe(200);
    expect(await pendingPurges(fixture)).toEqual([]);
    expect(await namespaceRows(fixture, account.namespace)).toMatchObject({ file: 2 });
  });

  it('never purges an account that still exists and drops its purge a day later', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const fixture = createFixture();
    const account = await createAccountWithData(fixture);
    const rows = await namespaceRows(fixture, account.namespace);
    await fixture.harness.datafnDatabase.create({
      model: ACCOUNT_PURGES_MODEL,
      data: {
        principalId: account.principalId,
        namespace: account.namespace,
        regionId: fixture.harness.services.regionId,
        attempts: 0,
        nextAttemptAt: Date.now(),
        lastError: null,
        createdAt: Date.now()
      }
    });

    expect(await fixture.harness.services.runAccountPurges()).toEqual({
      purged: 0, continuing: 0, waiting: 1, dropped: 0, retrying: 0
    });
    vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
    expect(await fixture.harness.services.runAccountPurges()).toEqual({
      purged: 0, continuing: 0, waiting: 0, dropped: 1, retrying: 0
    });

    expect(await pendingPurges(fixture)).toEqual([]);
    expect(await namespaceRows(fixture, account.namespace)).toEqual(rows);
    for (const fileId of account.fileIds) {
      expect(await fileExists(fixture, fileId)).toBe(true);
    }
  });
});
