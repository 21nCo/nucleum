import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createBillfnQueue } from "../db/billfn-queue";
import { createCloudflareDatabase } from "../db/cloudflare";
import { createNodeDatabase } from "../db/node";
import { migrateBillfnHistoryPrefix, readBillfnMigrationJournal } from "./billfn-migration-history";
import { run, startDisposablePostgres } from "./disposable-postgres";

const serviceDir = fileURLToPath(new URL("../..", import.meta.url));
const historyDir = path.join(serviceDir, "drizzle/billfn");
const migrationsTable = "__drizzle_migrations_billfn";
const journal = readBillfnMigrationJournal(historyDir);
const queueMigration = journal.entries.findIndex(({ tag }) => tag === "0001_queue_billfn_jobs");
assert(queueMigration > 0, "The queue must follow the existing BillFn history");

/** Enqueues from Node and drains from a new Worker-style connection to the same regional database. */
async function assertQueueRoundTrip(databaseUrl: string): Promise<void> {
  const name = "billfn-reconciliation";
  const payload = { accountId: "test-account", provider: "test-provider" };
  const producer = createNodeDatabase(databaseUrl);
  let enqueuedId: string;
  try {
    const queue = createBillfnQueue<typeof payload>(producer.adapter);
    const options = { dedupeKey: payload.accountId };
    const { id } = await queue.enqueue(name, payload, options);
    assert.deepEqual(await queue.enqueue(name, payload, options), { id, deduplicated: true });
    enqueuedId = id;
  } finally {
    await producer.close();
  }

  const consumer = createCloudflareDatabase({ ACCOUNT_DB: { connectionString: databaseUrl } });
  try {
    const queue = createBillfnQueue<typeof payload>(consumer.adapter);
    const job = await queue.claim(name, { leaseMs: 30_000 });
    assert(job, "The worker must be able to claim the persisted reconciliation job");
    assert.deepEqual(job, { id: enqueuedId, payload, attempt: 1 });
    await queue.ack(job.id, { attempt: job.attempt });
    assert.equal(await queue.size(name), 0);
  } finally {
    await consumer.close();
  }
}

const pg = await startDisposablePostgres();
try {
  for (const mode of ["fresh", "upgrade"]) {
    const database = `billfn_queue_${mode}`;
    run(pg.docker, ["exec", pg.container, "createdb", "-U", "postgres", database]);
    const databaseUrl = pg.url(database);
    const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: databaseUrl };
    delete env.AUTHFN_DEPLOY_ENVIRONMENT;
    const runMigration = (script: string) =>
      run("npm", ["run", "--silent", script], { cwd: serviceDir, env, secrets: [pg.password] });
    const journalCount = () => pg.sql(database, `SELECT count(*) FROM drizzle.${migrationsTable}`);

    runMigration("authfn:migrate");
    if (mode === "upgrade") {
      await migrateBillfnHistoryPrefix(databaseUrl, historyDir, journal, queueMigration);
      pg.sql(database, "CREATE SCHEMA queue_shadow");
      for (const [kind, columns] of [["TABLE", "(id bigint)"], ["SEQUENCE", ""]]) {
        pg.sql(database, `CREATE ${kind} queue_shadow.queue_billfn_jobs ${columns}`);
        assert.throws(() => runMigration("billfn:migrate"), /queue_billfn_jobs exists outside public in schema queue_shadow/);
        assert.equal(journalCount(), String(queueMigration));
        pg.sql(database, `DROP ${kind} queue_shadow.queue_billfn_jobs`);
      }
    }
    assert.equal(pg.sql(database, "SELECT to_regclass('public.queue_billfn_jobs') IS NULL"), "t");

    runMigration("billfn:migrate");
    await assertQueueRoundTrip(databaseUrl);
    runMigration("billfn:migrate");
    assert.equal(journalCount(), String(journal.entries.length));
    console.log(`${mode}: regional migrations applied and reconciliation job enqueued, claimed and acknowledged`);
  }
} finally {
  pg.stop();
}
