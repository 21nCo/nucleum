import { fileURLToPath } from 'node:url';
import type { Adapter } from '@superfunctions/db';
import type { AuthFnSession } from 'authfn';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createNodeSyncDatabase } from '../db/datafn-node.js';
import { startDisposablePostgres, type DisposablePostgres } from '../testing/disposable-postgres.js';
import { withOverrides } from './file-deletions.js';
import { createSyncServer } from './server.js';

const spaceId = 'space:test-guard';
const subject = { actorType: 'user', actorId: 'user:test-guard' } as const;
const session: AuthFnSession = {
  ...subject, subject, id: 'test-session', type: 'session', methods: [], scopes: ['*']
};
let postgres: DisposablePostgres;
let database: ReturnType<typeof createNodeSyncDatabase>;

beforeAll(async () => {
  postgres = await startDisposablePostgres();
  postgres.sql('postgres', 'CREATE DATABASE space_guard');
  for (const migration of readMigrationFiles({
    migrationsFolder: fileURLToPath(new URL('../../drizzle/datafn', import.meta.url))
  })) {
    postgres.sql('space_guard', migration.sql.join('\n'));
  }
  database = createNodeSyncDatabase(postgres.url('space_guard'));
}, 60_000);

afterAll(async () => {
  try {
    await database?.close();
  } finally {
    postgres?.stop();
  }
});

/** Runs `beforeUpdate` between a transaction's guard read of the space and its write of the items. */
function pauseBeforeUpdate(adapter: Adapter, beforeUpdate: () => Promise<void>): Adapter {
  return withOverrides(adapter, {
    transaction: (callback, options) => adapter.transaction((trx) => callback(withOverrides(trx, {
      update: async (params) => {
        if (params.model === 'space') await beforeUpdate();
        return trx.update(params);
      }
    })), options)
  });
}

it('keeps an edit saved between the guard check and the guarded write of a space', async () => {
  let concurrentEdit: Promise<unknown> | undefined;
  let isRacing = false;
  const server = await createSyncServer({
    database: pauseBeforeUpdate(database.adapter, async () => {
      if (!isRacing || concurrentEdit) return;
      concurrentEdit = database.adapter.rawSql!.execute(
        `UPDATE "space" SET "items" = "items" || '[{"id":"saved-edit"}]'::jsonb, "updated_at" = "updated_at" + 1 WHERE "id" = '${spaceId}'`
      );
      await Promise.race([concurrentEdit, new Promise((resolve) => setTimeout(resolve, 500))]);
    }),
    auth: { authenticate: () => session, authorizeMutation: async () => session },
    rateLimit: false
  });
  const post = async <Result>(endpoint: string, body: unknown): Promise<Result> => {
    const response = await server.router.handle(new Request(`https://datafn.test/datafn/${endpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    }));
    const { result } = await response.json() as { result: Result };
    return result;
  };
  const readSpace = async () => {
    const { data } = await post<{ data: { updatedAt: number; items: unknown[] }[] }>('query', {
      resource: 'space', version: 1, filters: { id: spaceId }
    });
    return data[0];
  };
  try {
    const created = await post('mutation', {
      resource: 'space', version: 1, operation: 'insert', id: spaceId,
      record: { label: 'Example space', view: 'sidenav', items: [] }
    });
    expect(created).toMatchObject({ ok: true });
    const { updatedAt } = await readSpace();
    isRacing = true;

    await post('transact', {
      atomic: true,
      steps: [{ mutation: {
        resource: 'space', version: 1, operation: 'merge', id: spaceId,
        record: { items: [{ id: 'moved-item' }] }, if: { updatedAt: Number(updatedAt) }
      } }]
    });
    await concurrentEdit;

    expect(concurrentEdit).toBeDefined();
    expect((await readSpace()).items).toEqual([{ id: 'moved-item' }, { id: 'saved-edit' }]);
  } finally {
    await server.close();
  }
});
