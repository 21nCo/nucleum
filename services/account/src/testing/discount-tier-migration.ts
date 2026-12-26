import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { memoryAdapter } from "@superfunctions/db/adapters/memory";
import type { Adapter } from "@superfunctions/db";
import { DISCOUNT_TIER_MODEL } from "../billing/eligibility/discount-tiers.schema";
import { importDiscountTiers, parseLegacyTierExport } from "../billing/eligibility/import-discount-tiers";
import { createCloudflareDatabase } from "../db/cloudflare";
import { createNodeDatabase } from "../db/node";
import { createAccountPurges, type AccountPurgeRunResult } from "../datafn/account-purges";
import type { SyncServer } from "../datafn/server";
import { onInterrupt, run, waitUntil, type DisposablePostgres } from "./disposable-postgres";

const DATABASE = "discount_tiers_upgrade";
const MIGRATION_TAG = "0002_billing_discount_tiers";
const FIXTURE = "src/billing/eligibility/fixtures/legacy-tier-export.json";

/**
 * Verifies `billing_discount_tiers` in a disposable PostgreSQL database that
 * already holds the BillFn history from before the table, with the job queue as
 * its newest part: the rest of the history upgrades it, the table accepts only
 * the tiers Nucleum sells, and `scripts/import-discount-tiers.ts` loads the
 * fixture export once, prints no account identifier, not even when the database
 * refuses it, and changes nothing on a second run. The Node and Worker database
 * adapters then both read the imported tier, and the account purge deletes it
 * through each (`assertPurgeDeletesTier`).
 */
export async function assertDiscountTierMigration(pg: DisposablePostgres, serviceDir: string): Promise<void> {
  run(pg.docker, ["exec", pg.container, "createdb", "-U", "postgres", DATABASE]);
  const databaseUrl = pg.url(DATABASE);
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: databaseUrl };
  delete env.AUTHFN_DEPLOY_ENVIRONMENT;
  const options = { cwd: serviceDir, env, secrets: [pg.password] };
  const sql = (input: string) => pg.sql(DATABASE, input);

  const importTiers = () => run("npx", ["tsx", "scripts/import-discount-tiers.ts", FIXTURE], options);

  await migrateBefore(databaseUrl, path.join(serviceDir, "drizzle/billfn"));
  assert.equal(
    sql("SELECT to_regclass('public.queue_billfn_jobs') IS NOT NULL AND to_regclass('public.billing_discount_tiers') IS NULL"),
    "t"
  );
  assertImportFails(importTiers, "42P01");
  run("npm", ["run", "--silent", "billfn:migrate"], options);
  run("npm", ["run", "--silent", "authfn:migrate"], options);
  assert.equal(
    sql(`SELECT string_agg(column_name || ' ' || data_type || ' ' || is_nullable, ', ' ORDER BY ordinal_position)
      FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'billing_discount_tiers'`),
    "user_id text NO, tier integer NO"
  );
  assert.throws(
    () => sql("INSERT INTO billing_discount_tiers (user_id, tier) VALUES ('test-user', 20)"),
    /billing_discount_tiers_tier_check/
  );

  const { accounts } = parseLegacyTierExport(readFileSync(path.join(serviceDir, FIXTURE), "utf8"));
  const users = accounts.filter(({ userId }) => userId !== "test-not-a-user").map(({ userId }) => `('${userId}', now(), now())`);
  sql(`INSERT INTO nucleus_account_users (id, created_at, updated_at) VALUES ${users.join(", ")}`);
  const stored = () => sql("SELECT user_id || ' ' || tier || ' ' || xmin FROM billing_discount_tiers ORDER BY user_id");
  sql("ALTER TABLE billing_discount_tiers ADD CONSTRAINT test_refuse_rows CHECK (false)");
  assertImportFails(importTiers, "23514");
  assert.equal(stored(), "");
  sql("ALTER TABLE billing_discount_tiers DROP CONSTRAINT test_refuse_rows");
  const firstOutput = importTiers();
  const first = stored();
  assert.match(first, /^test-early-adopter 50 \d+\ntest-early-user 35 \d+$/);
  const secondOutput = importTiers();
  assert.equal(stored(), first, "A second import changed billing_discount_tiers");
  assert.deepEqual([firstOutput, secondOutput].map((output) => {
    const { inserted, updated, removed, unchanged, unmapped } = JSON.parse(output);
    return { inserted, updated, removed, unchanged, unmapped };
  }), [
    { inserted: 2, updated: 0, removed: 0, unchanged: 0, unmapped: 2 },
    { inserted: 0, updated: 0, removed: 0, unchanged: 2, unmapped: 2 }
  ]);
  assert.doesNotMatch(firstOutput + secondOutput, /test-|user:/, "The import printed an account identifier");

  for (const database of [
    createNodeDatabase(databaseUrl),
    createCloudflareDatabase({ ACCOUNT_DB: { connectionString: databaseUrl } })
  ]) {
    try {
      assert.deepEqual(
        await database.adapter.findOne({
          model: DISCOUNT_TIER_MODEL,
          where: [{ field: "userId", operator: "eq", value: "test-early-user" }]
        }),
        { userId: "test-early-user", tier: 35 }
      );
    } finally {
      await database.close();
    }
  }
  for (const [adapterName, open] of [
    ["Node", () => createNodeDatabase(databaseUrl)],
    ["Worker", () => createCloudflareDatabase({ ACCOUNT_DB: { connectionString: databaseUrl } })]
  ] as const) {
    const database = open();
    const importing = open();
    try {
      await assertPurgeDeletesTier(database.adapter, importing.adapter, sql, adapterName);
    } finally {
      await Promise.all([database.close(), importing.close()]);
    }
  }
  await assertPurgeSeesTierCommittedWhileWaiting(databaseUrl, sql);
  console.log(`${DATABASE}: the earlier BillFn history upgraded, and the fixture export imported once`);
}

/**
 * Asserts that the purge of a deleted account finishes without the table,
 * keeps the tier of an account that still exists, and removes the row of an
 * import that was running while the account was deleted and committed after it.
 * From the import's read of the users on, a purge past its settle time waits for
 * the table lock of the import, which is open on its own connection, and gives up;
 * its queued retry deletes the row after the import commits. The tier of another account stays.
 */
async function assertPurgeDeletesTier(
  adapter: Adapter,
  importing: Adapter,
  sql: (input: string) => string,
  adapterName: string
): Promise<void> {
  const userId = "test-purged-user";
  const tiers = () => sql("SELECT user_id || ' ' || tier FROM billing_discount_tiers ORDER BY user_id");
  const others = tiers();
  assert.notEqual(others, "");

  sql("ALTER TABLE billing_discount_tiers RENAME TO test_hidden_tiers");
  assert.equal((await runPurge(adapter, userId)).purged, 1, `${adapterName}: a purge without the table did not finish`);
  sql("ALTER TABLE test_hidden_tiers RENAME TO billing_discount_tiers");

  sql(`INSERT INTO nucleus_account_users (id, created_at, updated_at) VALUES ('${userId}', now(), now())`);
  const blocked = createPurgeRunner(adapter);
  const deletedDuringImport: Adapter = {
    ...importing,
    transaction: (callback) => importing.transaction(async (trx) => {
      const result = await callback({
        ...trx,
        findMany: async (params) => {
          const rows = await trx.findMany<never>(params);
          if (params.model === "users") {
            sql(`DELETE FROM nucleus_account_users WHERE id = '${userId}'`);
            const purge = blocked.purge(userId);
            assert(await waitUntil(() => isWaiting(sql), 20), `${adapterName}: a purge did not wait for an open import`);
            assert.equal((await purge).retrying, 1, `${adapterName}: a purge finished during an open import`);
          }
          return rows;
        }
      });
      assert.equal(tiers(), others, `${adapterName}: the import committed before the deletion`);
      return result;
    })
  };
  const legacyExport = { accounts: [{ userId, tier: 35 as const }], unmapped: 0 };
  await importDiscountTiers(adapter, legacyExport);
  const withTier = tiers();
  assert.match(withTier, /^test-purged-user 35$/m);
  assert.equal((await runPurge(adapter, userId)).purged, 0, `${adapterName}: a purge ran for an account that exists`);
  assert.equal(tiers(), withTier, `${adapterName}: an account that exists lost its tier`);

  sql(`DELETE FROM billing_discount_tiers WHERE user_id = '${userId}'`);
  assert.equal((await importDiscountTiers(deletedDuringImport, legacyExport)).inserted, 1);
  assert.equal(tiers(), withTier);
  assert.equal((await blocked.retry()).purged, 1, `${adapterName}: the queued purge did not finish on its retry`);
  assert.equal(tiers(), others, `${adapterName}: the purge did not delete only the deleted account's tier`);
}

/**
 * Asserts that a purge which waits for an open import deletes the row that
 * import commits, through both adapters, in a database whose transactions
 * default to repeatable read.
 */
async function assertPurgeSeesTierCommittedWhileWaiting(
  databaseUrl: string,
  sql: (input: string) => string
): Promise<void> {
  const userId = "test-waiting-user";
  const tierOf = () => sql(`SELECT tier FROM billing_discount_tiers WHERE user_id = '${userId}'`);
  sql(`ALTER DATABASE ${DATABASE} SET default_transaction_isolation TO 'repeatable read'`);
  try {
    for (const [adapterName, open] of [
      ["Node", () => createNodeDatabase(databaseUrl)],
      ["Worker", () => createCloudflareDatabase({ ACCOUNT_DB: { connectionString: databaseUrl } })]
    ] as const) {
      const database = open();
      const importing = open();
      try {
        const [isolation] = await database.adapter.rawSql!.query("SHOW default_transaction_isolation");
        assert.equal(isolation.default_transaction_isolation, "repeatable read");
        let purge: Promise<AccountPurgeRunResult> | undefined;
        await importing.adapter.transaction(async (trx) => {
          await trx.rawSql!.execute("LOCK TABLE billing_discount_tiers IN ROW EXCLUSIVE MODE");
          await trx.create({ model: DISCOUNT_TIER_MODEL, data: { userId, tier: 35 } });
          purge = runPurge(database.adapter, userId);
          assert(await waitUntil(() => isWaiting(sql), 20), `${adapterName}: the purge did not wait for the import`);
        });
        assert.equal((await purge)?.purged, 1, `${adapterName}: the waiting purge did not finish`);
        assert.equal(tierOf(), "", `${adapterName}: the waiting purge missed the tier the import committed`);
      } finally {
        await Promise.all([database.close(), importing.close()]);
      }
    }
  } finally {
    sql(`ALTER DATABASE ${DATABASE} RESET default_transaction_isolation`);
  }
}

/** Whether a transaction is waiting for a lock on the discount tier table. */
function isWaiting(sql: (input: string) => string): boolean {
  return sql("SELECT count(*) > 0 FROM pg_locks WHERE relation = 'billing_discount_tiers'::regclass AND NOT granted") === "t";
}

/** Records and runs the purge of `userId` in a queue of its own, past the settle time. */
function runPurge(accountDatabase: Adapter, userId: string): Promise<AccountPurgeRunResult> {
  return createPurgeRunner(accountDatabase).purge(userId);
}

/**
 * A purge queue of its own, for accounts whose DataFn data is already empty.
 * `purge` records a purge and runs it past the settle time; `retry` records
 * nothing and runs what is still queued, past the backoff of a first failure.
 */
function createPurgeRunner(accountDatabase: Adapter): {
  purge(userId: string): Promise<AccountPurgeRunResult>;
  retry(): Promise<AccountPurgeRunResult>;
} {
  let time = Date.now();
  const queue = memoryAdapter({ debug: false });
  const purges = createAccountPurges({
    database: async () => queue,
    accountDatabase,
    regionId: "test-region",
    getSyncServer: async () => ({
      eraseNamespace: async () => ({ total: 0, pendingPlanParts: 0, pendingDirectoryTasks: 0 })
    }) as unknown as SyncServer,
    getFiles: async () => null,
    accountExists: async (id) =>
      (await accountDatabase.findOne({ model: "users", where: [{ field: "id", operator: "eq", value: id }] })) !== null,
    now: () => time
  });
  return {
    async purge(userId) {
      await purges.enqueue(userId);
      await purges.runDue();
      time += 15 * 60 * 1000;
      return purges.runDue();
    },
    retry() {
      time += 60 * 60 * 1000;
      return purges.runDue();
    }
  };
}

/** Asserts that the import fails with only the database's error code, and no account identifier. */
function assertImportFails(importTiers: () => string, code: string): void {
  assert.throws(importTiers, (error: Error) => {
    assert.match(error.message, new RegExp(`Discount tier import failed: the database refused the import \\(${code}\\)\\s*$`));
    assert.doesNotMatch(error.message, /test-|user:/, "The import printed an account identifier");
    return true;
  });
}

/** Applies the BillFn migrations that precede the discount tier table. */
async function migrateBefore(databaseUrl: string, historyDir: string): Promise<void> {
  const folder = mkdtempSync(path.join(tmpdir(), "billfn-before-tiers-"));
  const removeFolder = () => rmSync(folder, { recursive: true, force: true });
  const unregister = onInterrupt(removeFolder);
  const sql = postgres(databaseUrl, { max: 1, onnotice: () => undefined });
  try {
    cpSync(historyDir, folder, { recursive: true });
    const journalFile = path.join(folder, "meta/_journal.json");
    const journal = JSON.parse(readFileSync(journalFile, "utf8")) as { entries: { tag: string }[] };
    const index = journal.entries.findIndex(({ tag }) => tag === MIGRATION_TAG);
    assert(index > 0, `${MIGRATION_TAG} must follow the existing BillFn history`);
    writeFileSync(journalFile, JSON.stringify({ ...journal, entries: journal.entries.slice(0, index) }));
    await migrate(drizzle(sql), { migrationsFolder: folder, migrationsTable: "__drizzle_migrations_billfn" });
  } finally {
    try {
      await sql.end({ timeout: 5 });
    } finally {
      unregister();
      removeFolder();
    }
  }
}
