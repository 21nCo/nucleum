import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { mock } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { memoryAdapter } from "@superfunctions/db/adapters/memory";
import type { Adapter } from "@superfunctions/db";
import { DISCOUNT_TIER_MODEL } from "../billing/eligibility/discount-tiers.schema";
import { importDiscountTiers, parseLegacyTierExport } from "../billing/eligibility/import-discount-tiers";
import { createCloudflareDatabase } from "../db/cloudflare";
import { createNodeDatabase } from "../db/node";
import { ACCOUNT_PURGE_SETTLE_MS, createAccountPurges, type AccountPurgeRunResult } from "../datafn/account-purges";
import type { SyncServer } from "../datafn/server";
import { onInterrupt, run, type DisposablePostgres } from "./disposable-postgres";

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
  for (const [adapterName, database] of [
    ["Node", createNodeDatabase(databaseUrl)],
    ["Worker", createCloudflareDatabase({ ACCOUNT_DB: { connectionString: databaseUrl } })]
  ] as const) {
    try {
      await assertPurgeDeletesTier(database.adapter, sql, adapterName);
    } finally {
      await database.close();
    }
  }
  console.log(`${DATABASE}: the earlier BillFn history upgraded, and the fixture export imported once`);
}

/**
 * Asserts that the purge of a deleted account finishes without the table,
 * keeps the tier of an account that still exists, and removes the row of an
 * import that was running while the account was deleted and committed after it.
 * The tier of another account stays. An import that outlasts its limit, or
 * stalls between its last check and its COMMIT, is rolled back.
 */
async function assertPurgeDeletesTier(adapter: Adapter, sql: (input: string) => string, adapterName: string): Promise<void> {
  const userId = "test-purged-user";
  const tiers = () => sql("SELECT user_id || ' ' || tier FROM billing_discount_tiers ORDER BY user_id");
  const others = tiers();
  assert.notEqual(others, "");

  sql("ALTER TABLE billing_discount_tiers RENAME TO test_hidden_tiers");
  assert.equal((await runPurge(adapter, userId)).purged, 1, `${adapterName}: a purge without the table did not finish`);
  sql("ALTER TABLE test_hidden_tiers RENAME TO billing_discount_tiers");

  sql(`INSERT INTO nucleus_account_users (id, created_at, updated_at) VALUES ('${userId}', now(), now())`);
  const deletedDuringImport: Adapter = {
    ...adapter,
    transaction: (callback) => adapter.transaction(async (trx) => {
      const result = await callback(trx);
      sql(`DELETE FROM nucleus_account_users WHERE id = '${userId}'`);
      assert.equal(tiers(), others, `${adapterName}: the import committed before the deletion`);
      return result;
    })
  };
  const legacyExport = { accounts: [{ userId, tier: 35 as const }], unmapped: 0 };
  const start = Date.now();
  const slowInsert: Adapter = {
    ...adapter,
    transaction: (callback) => adapter.transaction((trx) => callback({
      ...trx,
      createMany: async (params) => {
        const created = await trx.createMany(params);
        clock.mock.mockImplementation(() => start + ACCOUNT_PURGE_SETTLE_MS);
        return created;
      }
    }))
  };
  const clock = mock.method(Date, "now", () => start);
  try {
    await assert.rejects(importDiscountTiers(slowInsert, legacyExport), { code: "IMPORT_TIMED_OUT" });
  } finally {
    clock.mock.restore();
  }
  assert.equal(tiers(), others, `${adapterName}: an import past its limit was not rolled back`);

  const stalledBeforeCommit: Adapter = {
    ...adapter,
    transaction: (callback) => adapter.transaction(async (trx) => {
      const { rawSql } = trx;
      assert(rawSql, `${adapterName}: the transaction runs no raw SQL`);
      const result = await callback({
        ...trx,
        rawSql: { ...rawSql, execute: (statement) => rawSql.execute(statement.replace(/\d+$/, "200")) }
      });
      await delay(1000);
      return result;
    })
  };
  await assert.rejects(importDiscountTiers(stalledBeforeCommit, legacyExport));
  assert.equal(tiers(), others, `${adapterName}: an import that stalled before its commit was not rolled back`);

  await importDiscountTiers(adapter, legacyExport);
  const withTier = tiers();
  assert.match(withTier, /^test-purged-user 35$/m);
  assert.equal((await runPurge(adapter, userId)).purged, 0, `${adapterName}: a purge ran for an account that exists`);
  assert.equal(tiers(), withTier, `${adapterName}: an account that exists lost its tier`);

  sql(`DELETE FROM billing_discount_tiers WHERE user_id = '${userId}'`);
  assert.equal((await importDiscountTiers(deletedDuringImport, legacyExport)).inserted, 1);
  assert.equal(tiers(), withTier);
  assert.equal((await runPurge(adapter, userId)).purged, 1, `${adapterName}: the purge did not finish`);
  assert.equal(tiers(), others, `${adapterName}: the purge did not delete only the deleted account's tier`);
}

/** Records and runs the purge of `userId`, whose DataFn data is already empty, past the settle time. */
async function runPurge(accountDatabase: Adapter, userId: string): Promise<AccountPurgeRunResult> {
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
  await purges.enqueue(userId);
  await purges.runDue();
  time += ACCOUNT_PURGE_SETTLE_MS;
  return purges.runDue();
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
