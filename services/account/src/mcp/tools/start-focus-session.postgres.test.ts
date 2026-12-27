import { fileURLToPath } from 'node:url';
import { kvId } from '@datafn/core';
import { Resource } from '@nucleum/schema/resource.enum';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { Hono } from 'hono';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildAccountServices, registerCoreRoutes, type AccountServices } from '../../app.js';
import { createNodeSyncDatabase } from '../../db/datafn-node.js';
import { startDisposablePostgres, type DisposablePostgres } from '../../testing/disposable-postgres.js';
import { createAccountTestHarness } from '../../testing/harness.js';
import { createAppKey, expectPostOk, kvMergeMutation, mcpClientFor, postJson, signUpAccount } from '../../testing/interface-requests.js';

const ROUNDS = 5;
const harness = createAccountTestHarness({ enableRateLimit: false });
const app = new Hono();
const fetchApp = (request: Request) => app.fetch(request);
const withClient = mcpClientFor(fetchApp);
const sessionKey = Resource.pointSessionSnapshotv2;
const appStart = { currentSessionId: 'session:test-app', isSessionRunning: true, state: 1, type: 'COUNTUP', start: '2026-01-01T10:00:00.000Z' };
let postgres: DisposablePostgres;
let database: ReturnType<typeof createNodeSyncDatabase>;
let services: AccountServices;

beforeAll(async () => {
  postgres = await startDisposablePostgres();
  postgres.sql('postgres', 'CREATE DATABASE start_focus');
  const migrationsFolder = fileURLToPath(new URL('../../../drizzle/datafn', import.meta.url));
  for (const migration of readMigrationFiles({ migrationsFolder })) postgres.sql('start_focus', migration.sql.join('\n'));
  database = createNodeSyncDatabase(postgres.url('start_focus'));
  const { infra, deployment, integrations } = harness.services;
  services = buildAccountServices({ infra: { ...infra, syncDatabase: database.adapter }, deployment, integrations });
  registerCoreRoutes(app, services);
}, 60_000);

afterAll(async () => {
  await services?.close();
  await harness.services.close();
  await database?.close();
  postgres?.stop();
});

it('commits one of several starts that race each other and the app on Postgres', async () => {
  for (let round = 0; round < ROUNDS; round += 1) {
    const owner = await signUpAccount(fetchApp, `postgres-start-${round}@example.test`);
    const token = await createAppKey(fetchApp, owner, ['pointron:read', 'pointron:write']);
    const write = (value: object, id: string) =>
      postJson(fetchApp, '/datafn/mutation', owner, kvMergeMutation(sessionKey, value, 'test-app', `${id}-${round}`));
    if (round > 0) await expectPostOk(await write({ isSessionRunning: false, state: 0 }, 'test-seed'));
    const [saved, ...starts] = await Promise.all([
      write(appStart, 'test-app-start'),
      ...Array.from({ length: 3 }, () => withClient('pointron', token, (client) => client.callTool('start_focus_session', {})))
    ] as const);
    await expectPostOk(saved);
    const won = starts.filter((result) => !result.isError);
    expect(won.length).toBeLessThanOrEqual(1);
    for (const lost of starts.filter((result) => result.isError)) {
      expect(lost.structuredContent).toMatchObject({ error: { code: 'focus_session_running' } });
    }
    const response = await postJson(fetchApp, '/datafn/query', owner, { resource: 'kv', version: 1, filters: { id: { eq: kvId(sessionKey) } } });
    const { result } = await response.json() as { result: { data: { value: Record<string, unknown> }[] } };
    expect(result.data[0].value.currentSessionId).toBe(appStart.currentSessionId);
  }
}, 60_000);
