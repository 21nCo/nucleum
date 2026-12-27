import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createDatafnServer, drainCommitEvents } from "@datafn/server";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { withSyncWriteChecks } from "../app.js";
import {
  countPendingFileDeletionEvents,
  createFileDeletionEvents,
  FILE_DELETION_EVENT_TYPE,
  FILE_DELETIONS_MODEL
} from "../datafn/file-deletions.js";
import { createNodeSyncDatabase } from "../db/datafn-node.js";
import { startDatafnStorageServer, type DatafnStorageContext } from "./datafn-storage.js";
import { startDisposablePostgres } from "./disposable-postgres.js";
import {
  fileTestMutation,
  insertTestFile,
  postAs,
  startFileDeletionServer,
  storedFileEvents,
  TEST_COMMIT_EVENT_SECRET
} from "./file-deletion-server.js";

/**
 * Verifies the file deletion commit events against the checked-in DataFn
 * migrations on a disposable PostgreSQL: an event is stored only with a
 * committed permanent delete, once per record however often or from however
 * many servers it is attempted, never without its event, and one without an
 * ownership mapping stays pending until a later drain can decide it. A file
 * replaced in the request that deletes its record gets its own event, also
 * when the record had it before the request, and when only a retry of that
 * request, or of its deletion alone, can delete the record. A deletion its
 * guard refuses leaves nothing for a later one. The servers use the
 * wrapped adapter of the account service, on a database that defaults to
 * repeatable read, so competing deletes need the isolation level DataFn asks
 * for.
 */
const actor = "test-owner";
const namespace = `user:${actor}`;
const migrations = readMigrationFiles({
  migrationsFolder: fileURLToPath(new URL("../../drizzle/datafn", import.meta.url))
});
const postgres = await startDisposablePostgres();
try {
  for (const migration of migrations) postgres.sql("postgres", migration.sql.join(";\n"));
  postgres.sql("postgres", "ALTER DATABASE postgres SET default_transaction_isolation = 'repeatable read';");
  const first = createNodeSyncDatabase(postgres.url("postgres"));
  const second = createNodeSyncDatabase(postgres.url("postgres"));
  const servers = await Promise.all([first, second].map(({ adapter }) => startFileDeletionServer(withSyncWriteChecks(adapter))));
  const [server, competing] = servers;
  const recordCount = (id: string) => postgres.sql("postgres", `SELECT count(*) FROM file WHERE id = '${id}';`);
  const eventsFor = async (id: string) =>
    (await storedFileEvents(first.adapter)).filter(({ recordId }) => recordId === id);
  const insert = async (id: string) => {
    assert.equal((await postAs(server, actor, "mutation", insertTestFile(id, `object_${id}`))).status, 200);
    assert.equal(recordCount(id), "1");
  };
  const deleteAtomically = (id: string, ...after: object[]) =>
    postAs(server, actor, "transact", {
      atomic: true,
      steps: [fileTestMutation("delete", id), ...after].map((mutation) => ({ mutation }))
    });
  try {
    const committed = "file:committed";
    await insert(committed);
    assert.equal((await postAs(server, actor, "mutation", fileTestMutation("trash", committed))).status, 200);
    assert.deepEqual(await eventsFor(committed), []);
    const deletion = fileTestMutation("delete", committed);
    for (const target of [server, server, competing]) {
      assert.equal((await postAs(target, actor, "mutation", deletion)).status, 200);
    }
    await postAs(server, actor, "mutation", fileTestMutation("delete", committed));
    assert.equal(recordCount(committed), "0");
    const [event, ...extra] = await eventsFor(committed);
    assert.deepEqual(extra, []);
    assert.equal(event.type, FILE_DELETION_EVENT_TYPE);
    assert.equal(event.namespace, namespace);
    assert.deepEqual(event.payload, { fileId: `object_${committed}`, principalId: actor });
    console.log("commit: trash owes nothing; repeated deletes store one event");

    const rolledBack = "file:rolled-back";
    await insert(rolledBack);
    const failing = () => fileTestMutation("merge", "file:missing", { label: "missing" });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await deleteAtomically(rolledBack, failing());
      const { result } = (await response.json()) as { result: { ok: boolean; results: { rolledBack?: boolean }[] } };
      assert.deepEqual([result.ok, result.results[0].rolledBack], [false, true]);
      assert.equal(recordCount(rolledBack), "1");
      assert.deepEqual(await eventsFor(rolledBack), []);
    }
    assert.equal((await deleteAtomically(rolledBack)).status, 200);
    assert.equal(recordCount(rolledBack), "0");
    assert.equal((await eventsFor(rolledBack)).length, 1);
    console.log("rollback: a rolled-back delete stores no event; its retry stores one");

    const unstored = "file:unstored";
    await insert(unstored);
    postgres.sql("postgres", `ALTER TABLE __datafn_commit_events ADD CONSTRAINT test_refuse CHECK (record_id <> '${unstored}');`);
    const refused = fileTestMutation("delete", unstored);
    await postAs(server, actor, "mutation", refused);
    assert.equal(recordCount(unstored), "1");
    postgres.sql("postgres", "ALTER TABLE __datafn_commit_events DROP CONSTRAINT test_refuse;");
    assert.equal((await postAs(server, actor, "mutation", refused)).status, 200);
    assert.equal(recordCount(unstored), "0");
    assert.equal((await eventsFor(unstored)).length, 1);
    console.log("outbox failure: the record survives until its event can be stored");

    const contested = "file:contested";
    await insert(contested);
    const answers = await Promise.all([server, competing, server, competing].map(async (target) => {
      const response = await postAs(target, actor, "mutation", fileTestMutation("delete", contested));
      return ((await response.json()) as { result?: { ok?: boolean } }).result?.ok;
    }));
    assert.deepEqual(answers, [true, true, true, true]);
    assert.equal(recordCount(contested), "0");
    assert.equal((await eventsFor(contested)).length, 1);
    assert.equal((await first.adapter.findMany({ model: FILE_DELETIONS_MODEL, where: [] })).length, 0);
    console.log("competing servers: one event, and no request-time row");

    const unmapped = "file:unmapped";
    await insert(unmapped);
    const { plugin } = createFileDeletionEvents([TEST_COMMIT_EVENT_SECRET]);
    const untracked = await startDatafnStorageServer(second.adapter, (config) =>
      createDatafnServer<DatafnStorageContext>({ ...config, plugins: [plugin] }));
    try {
      await untracked.executor.mutate(fileTestMutation("delete", unmapped), { namespace });
    } finally {
      await untracked.close();
    }
    assert.equal(recordCount(unmapped), "0");
    const pending = { fileId: `object_${unmapped}`, principalId: null };
    assert.deepEqual((await eventsFor(unmapped)).map(({ payload }) => payload), [pending]);
    const delivered: string[] = [];
    const drain = (mapped: boolean) => drainCommitEvents(second.adapter, {
      secret: TEST_COMMIT_EVENT_SECRET,
      resolve: ({ recordId }) =>
        Promise.resolve(recordId === unmapped && !mapped ? { action: "defer", delayMs: 0 } : { action: "cleanup" }),
      deliver: ({ recordId }) => {
        delivered.push(recordId);
        return Promise.resolve();
      }
    });
    assert.equal((await drain(false)).deferred, 1);
    assert.equal(delivered.length, 4);
    assert.deepEqual(new Set(delivered), new Set([committed, contested, rolledBack, unstored]));
    assert.equal((await eventsFor(unmapped)).length, 1);
    assert.equal((await drain(true)).delivered, 1);
    assert.equal(delivered.at(-1), unmapped);
    assert.deepEqual(await storedFileEvents(first.adapter), []);
    console.log("missing mapping: the event stays pending and a later drain settles it");

    const replacing = (id: string) => [
      insertTestFile(id, `object_${id}`),
      fileTestMutation("merge", id, { fileId: `replacement_${id}` }),
      fileTestMutation("delete", id)
    ];
    const owedFiles = async (id: string) =>
      (await eventsFor(id)).map(({ payload }) => (payload as { fileId: string }).fileId).sort();
    const bothFiles = (id: string) => [`object_${id}`, `replacement_${id}`];
    const replacedAtOnce = "file:replaced-at-once";
    const steps = replacing(replacedAtOnce).map((mutation) => ({ mutation }));
    assert.equal((await postAs(server, actor, "transact", { atomic: true, steps })).status, 200);
    assert.deepEqual(await owedFiles(replacedAtOnce), bothFiles(replacedAtOnce));
    const replacedOnRetry = "file:replaced-on-retry";
    postgres.sql("postgres", `ALTER TABLE __datafn_commit_events ADD CONSTRAINT test_refuse CHECK (record_id <> '${replacedOnRetry}');`);
    const push = { clientId: "file-deletion-events-test", mutations: replacing(replacedOnRetry) };
    await postAs(server, actor, "push", push);
    assert.equal(recordCount(replacedOnRetry), "1");
    assert.equal(postgres.sql("postgres", `SELECT file_id FROM file WHERE id = '${replacedOnRetry}';`), `replacement_${replacedOnRetry}`);
    postgres.sql("postgres", "ALTER TABLE __datafn_commit_events DROP CONSTRAINT test_refuse;");
    assert.equal((await postAs(competing, actor, "push", push)).status, 200);
    assert.equal(recordCount(replacedOnRetry), "0");
    assert.deepEqual(await owedFiles(replacedOnRetry), bothFiles(replacedOnRetry));
    for (const [storedBefore, resent] of [["file:stored-before", 0], ["file:delete-resent", 1]] as const) {
      await insert(storedBefore);
      postgres.sql("postgres", `ALTER TABLE __datafn_commit_events ADD CONSTRAINT test_refuse CHECK (record_id <> '${storedBefore}');`);
      const mutations = [
        fileTestMutation("merge", storedBefore, { fileId: `replacement_${storedBefore}` }),
        fileTestMutation("delete", storedBefore)
      ];
      const clientId = "file-deletion-events-test";
      await postAs(server, actor, "push", { clientId, mutations });
      assert.equal(recordCount(storedBefore), "1");
      assert.equal(postgres.sql("postgres", `SELECT file_id FROM file WHERE id = '${storedBefore}';`), `replacement_${storedBefore}`);
      assert.deepEqual(await owedFiles(storedBefore), []);
      postgres.sql("postgres", "ALTER TABLE __datafn_commit_events DROP CONSTRAINT test_refuse;");
      const retry = { clientId, mutations: mutations.slice(resent) };
      assert.equal((await postAs(competing, actor, "push", retry)).status, 200);
      assert.equal(recordCount(storedBefore), "0");
      assert.deepEqual(await owedFiles(storedBefore), bothFiles(storedBefore));
    }
    const keptRows = () => postgres.sql("postgres", "SELECT count(*) FROM __datafn_idempotency WHERE id LIKE 'nucleum-replaced-files:%';");
    assert.equal(keptRows(), "0");
    console.log("replaced file: each file of the request gets one event, also when the delete is retried");

    const guarded = "file:guarded";
    await insert(guarded);
    await postAs(server, actor, "mutation", [
      fileTestMutation("merge", guarded, { fileId: `replacement_${guarded}` }),
      { ...fileTestMutation("delete", guarded), if: { name: "other.png" } }
    ]);
    assert.equal(recordCount(guarded), "1");
    assert.equal(keptRows(), "0");
    await postAs(competing, actor, "mutation", fileTestMutation("delete", guarded));
    assert.deepEqual(await owedFiles(guarded), [`replacement_${guarded}`]);
    console.log("refused delete: a later delete owes only the file the record has");

    const retried = "file:guarded-retry";
    await insert(retried);
    const guardedDelete = { ...fileTestMutation("delete", retried), if: { name: "test.png" } };
    const retryAtomically = () => postAs(competing, actor, "transact", { atomic: true, steps: [{ mutation: guardedDelete }] });
    postgres.sql("postgres", `ALTER TABLE __datafn_commit_events ADD CONSTRAINT test_refuse CHECK (record_id <> '${retried}');`);
    await postAs(server, actor, "mutation", [fileTestMutation("merge", retried, { fileId: `replacement_${retried}` }), guardedDelete]);
    postgres.sql("postgres", "ALTER TABLE __datafn_commit_events DROP CONSTRAINT test_refuse;");
    await postAs(server, actor, "mutation", fileTestMutation("merge", retried, { name: "renamed.png" }));
    await retryAtomically();
    assert.equal(recordCount(retried), "1");
    assert.equal(keptRows(), "1");
    await postAs(server, actor, "mutation", fileTestMutation("merge", retried, { name: "test.png" }));
    await retryAtomically();
    assert.equal(recordCount(retried), "0");
    assert.deepEqual(await owedFiles(retried), bothFiles(retried));
    assert.equal(keptRows(), "0");
    console.log("rolled-back retry: a guard that fails in a transact keeps the replaced file for the next retry");

    const scoped = "file:scoped-token";
    await insert(scoped);
    const scopes = ["memotron:read", "memotron:write"];
    const scopedResponse = await postAs(
      server, actor, "mutation", fileTestMutation("delete", scoped), scopes, { "x-test-api-key": "yes" }
    );
    assert.equal(scopedResponse.status, 200);
    assert.deepEqual((await eventsFor(scoped)).map(({ payload }) => payload), [{ fileId: `object_${scoped}`, principalId: null }]);
    assert.deepEqual(await countPendingFileDeletionEvents(first.adapter), { withAccount: 11, withoutAccount: 1 });
    assert.equal(postgres.sql("postgres", `SELECT count(*) FROM __datafn_commit_events
      WHERE type = '${FILE_DELETION_EVENT_TYPE}' AND payload::jsonb ->> 'principalId' IS NULL;`), "1");
    console.log("app-scoped token: the event has no account and is counted apart");
  } finally {
    await Promise.allSettled(servers.map((target) => target.close()));
    await Promise.allSettled([first.close(), second.close()]);
  }
} finally {
  postgres.stop();
}
