import { fileURLToPath } from 'node:url';
import { kvId } from '@datafn/core';
import { Resource } from '@nucleum/schema/resource.enum';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createNodeSyncDatabase } from '../db/datafn-node.js';
import { startDisposablePostgres, type DisposablePostgres } from '../testing/disposable-postgres.js';
import { createAccountTestHarness } from '../testing/harness.js';
import { createAppKey, postJson, signUpAccount } from '../testing/interface-requests.js';
import { createSyncServer } from './server.js';

const harness = createAccountTestHarness();
const fetchApp = (request: Request) => harness.app.fetch(request);
const migrations = readMigrationFiles({
  migrationsFolder: fileURLToPath(new URL('../../drizzle/datafn', import.meta.url))
});
const revisionMigrationIndex = 6;
const snapshotId = kvId(Resource.pointSessionSnapshotv2);
const privateId = kvId('unrelated-setting');
let postgres: DisposablePostgres;

function applyMigrations(database: string, history = migrations) {
  for (const migration of history) {
    postgres.sql(database, migration.sql.join('\n'));
  }
}

function kvMutation(id: string, mutationId: string) {
  return {
    resource: 'kv',
    version: 1,
    id,
    operation: 'merge',
    record: { value: { isSessionRunning: false } },
    clientId: 'test-postgres-focus',
    mutationId
  };
}

async function syncHandler(database: ReturnType<typeof createNodeSyncDatabase>) {
  const auth = harness.services.auth;
  const server = await createSyncServer({
    database: database.adapter,
    auth: {
      authenticate: (request) => auth.provider.authenticate(request),
      authorizeMutation: (request) => auth.authorizeMutation(request)
    },
    rateLimit: false
  });
  return (request: Request) => server.router.handle(request);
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
  const dbName = 'fresh_focus';
  postgres.sql('postgres', 'CREATE DATABASE fresh_focus');
  applyMigrations(dbName);
  expect(postgres.sql(dbName, "SELECT to_regclass('__datafn_revisions')")).toBe('__datafn_revisions');
  const database = createNodeSyncDatabase(postgres.url(dbName));
  try {
    const owner = await signUpAccount(fetchApp, 'postgres-focus@example.test');
    const writer = await createAppKey(fetchApp, owner, ['pointron:read', 'pointron:write']);
    const handle = await syncHandler(database);
    const seed = await postJson(handle, '/datafn/mutation', owner, kvMutation(privateId, 'test-private-seed'));
    expect(seed.status, await seed.clone().text()).toBe(200);
    const write = await postJson(handle, '/datafn/mutation', writer, kvMutation(snapshotId, 'test-focus-write'));
    expect(write.status, await write.clone().text()).toBe(200);
    expect(await write.json()).toMatchObject({ ok: true, result: { ok: true } });
    const query = { resource: 'kv', version: 1 };
    const read = await postJson(handle, '/datafn/query', writer, query);
    expect(read.status, await read.clone().text()).toBe(200);
    const body = await read.json() as { result: { data: unknown[] } };
    expect(body.result.data).toEqual([
      expect.objectContaining({ id: snapshotId, value: { isSessionRunning: false } })
    ]);
    const denied = await postJson(handle, '/datafn/mutation', writer, kvMutation(privateId, 'test-private-denied'));
    expect(denied.status).toBe(403);

    postgres.sql(dbName, 'ALTER TABLE "__datafn_changes" ALTER COLUMN "record_id" TYPE varchar');
    const unattested = await syncHandler(database);
    const blocked = await postJson(unattested, '/datafn/mutation', writer, kvMutation(snapshotId, 'test-unattested-write'));
    expect(blocked.status).toBe(403);
  } finally {
    await database.close();
  }
}, 60_000);

it('preserves KV data and revision rows when runtime DDL preceded the forward migration', async () => {
  const dbName = 'upgraded_focus';
  postgres.sql('postgres', 'CREATE DATABASE upgraded_focus');
  applyMigrations(dbName, migrations.slice(0, revisionMigrationIndex));
  expect(postgres.sql(dbName, "SELECT to_regclass('__datafn_revisions')")).toBe('');
  const database = createNodeSyncDatabase(postgres.url(dbName));
  try {
    const owner = await signUpAccount(fetchApp, 'postgres-upgrade@example.test');
    const handle = await syncHandler(database);
    const write = await postJson(handle, '/datafn/mutation', owner, kvMutation(snapshotId, 'test-focus-before-migration'));
    expect(write.status, await write.clone().text()).toBe(200);
    const revisionRows = 'SELECT record_id FROM "__datafn_revisions" ORDER BY record_id';
    expect(postgres.sql(dbName, revisionRows)).toBe(snapshotId);

    applyMigrations(dbName, [migrations[revisionMigrationIndex]]);
    expect(postgres.sql(dbName, revisionRows)).toBe(snapshotId);
    expect(postgres.sql(dbName, 'SELECT id FROM kv')).toBe(snapshotId);
  } finally {
    await database.close();
  }
}, 60_000);
