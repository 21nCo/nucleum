import { fileURLToPath } from 'node:url';
import { FileFnError, type FileFn } from '@filefn/server';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { expect, it, vi } from 'vitest';
import { withSyncWriteChecks } from '../app.js';
import { createNodeSyncDatabase } from '../db/datafn-node.js';
import { startDisposablePostgres } from '../testing/disposable-postgres.js';
import {
  fileTestMutation,
  insertTestFile,
  postAs,
  startFileDeletionServer,
  storedFileEvents,
  TEST_COMMIT_EVENT_SECRET
} from '../testing/file-deletion-server.js';
import { drainFileDeletionEvents } from './file-deletions.js';

it('preserves a committed reattachment and settles an interrupted delivery across instances', async () => {
  const postgres = await startDisposablePostgres();
  try {
    const migrationsFolder = fileURLToPath(new URL('../../drizzle/datafn', import.meta.url));
    for (const migration of readMigrationFiles({ migrationsFolder })) {
      postgres.sql('postgres', migration.sql.join('\n'));
    }
    postgres.sql('postgres', "ALTER DATABASE postgres SET default_transaction_isolation = 'repeatable read'");
    const first = createNodeSyncDatabase(postgres.url('postgres'));
    const second = createNodeSyncDatabase(postgres.url('postgres'));
    const writer = await startFileDeletionServer(withSyncWriteChecks(second.adapter));
    try {
      const actor = 'test-postgres-owner';
      const enqueue = async (recordId: string, fileId: string) => {
        expect((await postAs(writer, actor, 'mutation', insertTestFile(recordId, fileId))).status).toBe(200);
        expect((await postAs(writer, actor, 'mutation', fileTestMutation('delete', recordId))).status).toBe(200);
      };
      const objects = new Set(['file_test_reattached', 'file_test_interrupted']);
      const deleteFile = vi.fn(async (id: string) => { objects.delete(id); });
      const fileFn = { services: { files: {
        getFile: async (id: string) => {
          if (!objects.has(id)) throw new FileFnError('NOT_FOUND', 'File not found', 404);
          return { ownerId: actor, fileId: id };
        },
        deleteFile
      } } } as unknown as FileFn;
      const secret = [TEST_COMMIT_EVENT_SECRET];
      const drain = (database = first.adapter, now = Date.now) => drainFileDeletionEvents({
        database, secret, now, getFileFn: async () => fileFn
      });

      await enqueue('file:test-before-delivery', 'file_test_reattached');
      const result = await drainFileDeletionEvents({
        database: first.adapter,
        secret,
        getFileFn: async () => {
          expect(await storedFileEvents(second.adapter)).toEqual([expect.objectContaining({ state: 'authorized' })]);
          const reattach = insertTestFile('file:test-new-reference', 'file_test_reattached');
          expect((await postAs(writer, actor, 'mutation', reattach)).status).toBe(200);
          return fileFn;
        }
      });
      expect(result).toMatchObject({ delivered: 1 });
      expect(deleteFile).not.toHaveBeenCalled();

      await enqueue('file:test-interrupted-delivery', 'file_test_interrupted');
      postgres.sql('postgres', `
        CREATE FUNCTION test_refuse_ack() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'test acknowledgement interrupted'; END; $$;
        CREATE TRIGGER test_refuse_ack BEFORE DELETE ON __datafn_commit_events
        FOR EACH ROW EXECUTE FUNCTION test_refuse_ack();
      `);
      expect(await drain()).toMatchObject({ lost: 1 });
      expect(await storedFileEvents(second.adapter)).toEqual([expect.objectContaining({ state: 'authorized' })]);
      expect(objects).toEqual(new Set(['file_test_reattached']));
      postgres.sql('postgres', 'DROP TRIGGER test_refuse_ack ON __datafn_commit_events');
      const later = () => Date.now() + 10 * 60_000;
      const results = await Promise.all([drain(first.adapter, later), drain(second.adapter, later)]);
      expect(results.map(({ delivered }) => delivered).sort()).toEqual([0, 1]);
      expect(deleteFile.mock.calls).toEqual([['file_test_interrupted', { principalId: actor }]]);
      expect(await storedFileEvents(first.adapter)).toEqual([]);
      expect(objects).toEqual(new Set(['file_test_reattached']));
    } finally {
      await writer.close();
      await Promise.allSettled([first.close(), second.close()]);
    }
  } finally {
    postgres.stop();
  }
}, 60_000);
