import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { DISCOUNT_TIER_MODEL } from "../billing/eligibility/discount-tiers.schema";
import { parseLegacyTierExport } from "../billing/eligibility/import-discount-tiers";
import { createCloudflareDatabase } from "../db/cloudflare";
import { createNodeDatabase } from "../db/node";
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
 * adapters then both read the imported tier.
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
  console.log(`${DATABASE}: the earlier BillFn history upgraded, and the fixture export imported once`);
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
