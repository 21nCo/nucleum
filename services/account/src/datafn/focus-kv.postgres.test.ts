import { fileURLToPath } from 'node:url';
import { kvId } from '@datafn/core';
import { Resource } from '@nucleum/schema/resource.enum';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createNodeSyncDatabase } from '../db/datafn-node.js';
import { startDisposablePostgres, type DisposablePostgres } from '../testing/disposable-postgres.js';
import { createAccountTestHarness } from '../testing/harness.js';
import { createAppKey, expectPostOk, kvMergeMutation, postJson, signUpAccount } from '../testing/interface-requests.js';
import { createSyncServer } from './server.js';

const harness = createAccountTestHarness();
const fetchApp = (request: Request) => harness.app.fetch(request);
const migrations = readMigrationFiles({
  migrationsFolder: fileURLToPath(new URL('../../drizzle/datafn', import.meta.url))
});
const revisionMigrationIndex = 6;
const snapshotKey = Resource.pointSessionSnapshotv2;
const snapshotId = kvId(snapshotKey);
const privateKey = 'unrelated-setting';
let postgres: DisposablePostgres;

function applyMigrations(database: string, history = migrations) {
  for (const migration of history) {
    postgres.sql(database, migration.sql.join('\n'));
  }
}

function kvMutation(key: string, mutationId: string) {
  return kvMergeMutation(key, { isSessionRunning: false }, 'test-postgres-focus', mutationId);
}

async function postKvOk(handle: Parameters<typeof postJson>[0], headers: HeadersInit, key: string, mutationId: string) {
  const response = await postJson(handle, '/datafn/mutation', headers, kvMutation(key, mutationId));
  await expectPostOk(response);
  return response;
}

async function withMigratedDatabase(
  setup: { name: string; history?: typeof migrations; expectedRevisionTable?: string },
  run: (database: ReturnType<typeof createNodeSyncDatabase>, name: string) => Promise<void>
) {
  const { name, history, expectedRevisionTable } = setup;
  postgres.sql('postgres', `CREATE DATABASE ${name}`);
  applyMigrations(name, history);
  if (expectedRevisionTable !== undefined) {
    expect(postgres.sql(name, "SELECT to_regclass('__datafn_revisions')")).toBe(expectedRevisionTable);
  }
  const database = createNodeSyncDatabase(postgres.url(name));
  try {
    await run(database, name);
  } finally {
    await database.close();
  }
}

async function withSyncServer(
  database: ReturnType<typeof createNodeSyncDatabase>,
  run: (handle: Parameters<typeof postJson>[0]) => Promise<void>
) {
  const auth = harness.services.auth;
  const server = await createSyncServer({
    database: database.adapter,
    auth: {
      authenticate: (request) => auth.provider.authenticate(request),
      authorizeMutation: (request) => auth.authorizeMutation(request)
    },
    rateLimit: false
  });
  try {
    await run((request) => server.router.handle(request));
  } finally {
    await server.close();
  }
}

beforeAll(async () => {
  postgres = await startDisposablePostgres();
}, 60_000);

afterAll(async () => {
  try {
    await harness.services.close();
  } finally {
    postgres?.stop();
  }
});

it('allows scoped focus writes only when the Postgres KV identity is attested', async () => {
  await withMigratedDatabase({ name: 'fresh_focus', expectedRevisionTable: '__datafn_revisions' }, async (database, dbName) => {
    const owner = await signUpAccount(fetchApp, 'postgres-focus@example.test');
    const writer = await createAppKey(fetchApp, owner, ['pointron:read', 'pointron:write']);
    await withSyncServer(database, async (handle) => {
      await postKvOk(handle, owner, privateKey, 'test-private-seed');
      const write = await postKvOk(handle, writer, snapshotKey, 'test-focus-write');
      expect(await write.json()).toMatchObject({ ok: true, result: { ok: true } });
      const query = { resource: 'kv', version: 1 };
      const read = await postJson(handle, '/datafn/query', writer, query);
      await expectPostOk(read);
      const body = await read.json() as { result: { data: unknown[] } };
      expect(body.result.data).toEqual([
        expect.objectContaining({ id: snapshotId, value: { isSessionRunning: false } })
      ]);
      const denied = await postJson(handle, '/datafn/mutation', writer, kvMutation(privateKey, 'test-private-denied'));
      expect(denied.status).toBe(403);
    });

    postgres.sql(dbName, 'ALTER TABLE "__datafn_changes" ALTER COLUMN "record_id" TYPE varchar');
    await withSyncServer(database, async (handle) => {
      const blocked = await postJson(handle, '/datafn/mutation', writer, kvMutation(snapshotKey, 'test-unattested-write'));
      expect(blocked.status).toBe(403);
    });
  });
}, 60_000);

it('applies the focus key allowlist to routed transaction query steps', async () => {
  await withMigratedDatabase({ name: 'focus_transact' }, async (database) => {
    const owner = await signUpAccount(fetchApp, 'postgres-transact@example.test');
    const focusKeys = [snapshotKey, Resource.sessionFocusItems];
    const focusIds = focusKeys.map((key) => kvId(key)).sort();
    const privateId = kvId(privateKey);
    await withSyncServer(database, async (handle) => {
      for (const key of [...focusKeys, privateKey]) {
        await postKvOk(handle, owner, key, `test-transact-seed-${key}`);
      }
      const query = { resource: 'kv', version: 1 };
      const steps = [
        { query },
        { query: { ...query, filters: { id: { eq: privateId } } } }
      ];
      const actors = [
        { scope: 'pointron:read', expected: [focusIds, []] },
        { scope: 'nucleum:read', expected: [focusIds, []] },
        { scope: 'memotron:read', expected: [[], []] },
        { scope: null, expected: [[...focusIds, privateId].sort(), [privateId]] }
      ];
      for (const { scope, expected } of actors) {
        const headers = scope ? await createAppKey(fetchApp, owner, [scope]) : owner;
        const response = await postJson(handle, '/datafn/transact', headers, { steps });
        await expectPostOk(response);
        const body = await response.json() as {
          result: { results: { data: { id: string }[] }[] }
        };
        expect(body, scope ?? 'cookie').toMatchObject({ ok: true, result: { ok: true } });
        expect(body.result.results.map(({ data }) => data.map(({ id }) => id).sort())).toEqual(expected);
      }
    });
  });
}, 60_000);

it('requires explicit non-KV resources for Nucleum API-key search on Postgres', async () => {
  await withMigratedDatabase({ name: 'focus_search' }, async (database) => {
    const owner = await signUpAccount(fetchApp, 'postgres-search@example.test');
    await withSyncServer(database, async (handle) => {
      await postKvOk(handle, owner, privateKey, 'test-search-seed');
      const path = '/datafn/search';
      const query = { query: 'test document' };
      for (const scope of ['nucleum:read', 'nucleum:*']) {
        const headers = await createAppKey(fetchApp, owner, [scope]);
        for (const selection of [{}, { resources: [] }, { resources: ['kv'] }]) {
          const result = await postJson(handle, path, headers, { ...query, ...selection });
          expect(result.status, JSON.stringify({ scope, selection })).toBe(403);
        }
        await expectPostOk(await postJson(handle, path, headers, { ...query, resources: ['node'] }));
      }
      await expectPostOk(await postJson(handle, path, owner, query));
    });
  });
}, 60_000);

it('preserves KV data and revision rows when runtime DDL preceded the forward migration', async () => {
  await withMigratedDatabase({
    name: 'upgraded_focus',
    history: migrations.slice(0, revisionMigrationIndex),
    expectedRevisionTable: ''
  }, async (database, dbName) => {
    const owner = await signUpAccount(fetchApp, 'postgres-upgrade@example.test');
    await withSyncServer(database, async (handle) => {
      await postKvOk(handle, owner, snapshotKey, 'test-focus-before-migration');
    });
    const revisionRows = 'SELECT record_id FROM "__datafn_revisions" ORDER BY record_id';
    expect(postgres.sql(dbName, revisionRows)).toBe(snapshotId);

    applyMigrations(dbName, [migrations[revisionMigrationIndex]]);
    expect(postgres.sql(dbName, revisionRows)).toBe(snapshotId);
    expect(postgres.sql(dbName, 'SELECT id FROM kv')).toBe(snapshotId);
  });
}, 60_000);
